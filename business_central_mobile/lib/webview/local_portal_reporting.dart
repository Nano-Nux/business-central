part of 'native_database_bridge.dart';

extension LocalPortalReporting on NativeDatabaseBridge {
  BigInt _signedMoney(String value) => value.startsWith('-')
      ? -_moneyMinor(value.substring(1))
      : _moneyMinor(value);
  String _quantityText(BigInt micro) => (micro.toDouble() / 1000000)
      .toStringAsFixed(6)
      .replaceFirst(RegExp(r'\.?0+$'), '');

  Future<Map<String, dynamic>> _localHistory(Map<String, dynamic> scope) async {
    return _db.transaction(() => _readLocalHistory(scope));
  }

  Future<Map<String, dynamic>> _readLocalHistory(
    Map<String, dynamic> scope,
  ) async {
    final merchant = scope['merchant_id'] as String;
    final entries = <Map<String, dynamic>>[];
    var page = 0;
    var total = 0;
    do {
      final result = await _deliveryHistory({
        ...scope,
        'filter': '',
        'query': '',
        'page_index': page,
        'page_size': 200,
      });
      entries.addAll(
        (result['data'] as List).map(
          (r) => Map<String, dynamic>.from(r as Map),
        ),
      );
      total = (result['meta'] as Map)['total'] as int;
      page++;
    } while (page * 200 < total);
    final orders = {
      for (final row in await _sql(
        'SELECT * FROM local_orders WHERE merchant_id=? AND shop_id=?',
        [merchant, scope['shop_id']],
      ))
        row['id'] as String: row,
    };
    for (final entry in entries) {
      final metadata = await _record(merchant, 'ORDER', entry['id'].toString());
      if (metadata?['channel'] != 'SERVICE') continue;
      final repair = await _record(
        merchant,
        'REPAIR_ORDER',
        metadata!['repair_order_id'].toString(),
      );
      final lines = await _canonicalOrderLines(
        merchant,
        entry['id'].toString(),
      );
      entry['channel'] = 'SERVICE';
      entry['payment_status'] = repair?['payment_status'];
      entry['quantity'] = _quantityText(
        lines.fold<BigInt>(
          BigInt.zero,
          (s, l) => s + _repairQuantity(l['quantity']),
        ),
      );
      entry['details'] = lines
          .map((l) => l['name'] ?? l['description'])
          .join(', ');
      entry['product_name'] = entry['details'];
    }
    entries.removeWhere(
      (entry) => ['DRAFT', 'CANCELLED'].contains(entry['status']),
    );
    for (final refund in await _sql(
      'SELECT * FROM local_refunds WHERE merchant_id=?',
      [merchant],
    )) {
      final order = orders[refund['order_id']];
      if (order == null) continue;
      final metadata = await _record(merchant, 'ORDER', order['id'] as String);
      entries.add({
        'id': refund['id'],
        'event_type': 'REFUND',
        'reference': '${order['number']} · refund',
        'occurred_at': refund['created_at'],
        'status': refund['status'],
        'channel': metadata?['channel'] ?? 'POS',
        'customer_name': order['customer_name'],
        'customer_phone': order['customer_phone'],
        'amount': refund['amount'],
        'currency_code': order['currency_code'],
        'shop_id': order['shop_id'],
        'quantity': '0',
        'details': refund['reason'] ?? 'Payment refund',
      });
    }
    for (final payment in await _records(merchant, 'REPAIR_PAYMENT')) {
      final repair = await _record(
        merchant,
        'REPAIR_ORDER',
        payment['repair_order_id'] as String,
      );
      final order = orders[repair?['order_id']];
      if (order == null) continue;
      entries.add({
        'id': payment['id'],
        'event_type': 'REPAIR_PAYMENT',
        'reference': '${order['number']} · ${payment['kind']}',
        'occurred_at': payment['created_at'],
        'status': payment['status'],
        'channel': 'SERVICE',
        'customer_name': order['customer_name'],
        'customer_phone': order['customer_phone'],
        'amount': payment['amount'],
        'currency_code': order['currency_code'],
        'shop_id': order['shop_id'],
        'payment_method': payment['method'],
        'quantity': '0',
        'details': 'Repair ${payment['kind']} payment for ${order['number']}',
      });
    }
    final uri = Uri(
      queryParameters: {
        'filter': scope['filter']?.toString() ?? '',
        'query': scope['query']?.toString() ?? '',
        'page_index': scope['page_index']?.toString() ?? '0',
        'page_size': scope['page_size']?.toString() ?? '100',
      },
    );
    final filters = _filters(uri);
    entries.removeWhere(
      (entry) => filters.entries.any((f) {
        if (f.key == 'from' || f.key == 'to') {
          final boundary = DateTime.tryParse(f.value);
          final occurred = DateTime.tryParse(entry['occurred_at'].toString());
          return boundary != null &&
              occurred != null &&
              (f.key == 'from'
                  ? occurred.isBefore(boundary)
                  : !occurred.isBefore(boundary));
        }
        return [
              'id',
              'event_type',
              'channel',
              'shop_id',
              'status',
            ].contains(f.key) &&
            entry[f.key]?.toString() != f.value;
      }),
    );
    entries.sort(
      (a, b) =>
          b['occurred_at'].toString().compareTo(a['occurred_at'].toString()),
    );
    return _page(entries, uri);
  }

  Future<Map<String, dynamic>> _localReports(
    Uri uri,
    Map<String, dynamic> user,
    String shop,
  ) => _db.transaction(() => _readLocalReports(uri, user, shop));

  Future<Map<String, dynamic>> _readLocalReports(
    Uri uri,
    Map<String, dynamic> user,
    String shop,
  ) async {
    _permission(user, 'tenant.read', ownerOnly: true);
    final merchant = user['merchant_id'] as String;
    final filters = _filters(uri);
    final from = uri.queryParameters['from'] ?? filters['from'];
    final to = uri.queryParameters['to'] ?? filters['to'];
    final orders = await _sql(
      'SELECT * FROM local_orders WHERE merchant_id=? AND shop_id=? AND status NOT IN (\'DRAFT\',\'CANCELLED\')'
      '${from == null ? '' : ' AND created_at>=?'}${to == null ? '' : ' AND created_at<?'} ORDER BY created_at DESC',
      [merchant, shop, ?from, ?to],
    );
    var sales = BigInt.zero;
    var discounts = BigInt.zero;
    var taxes = BigInt.zero;
    var cost = BigInt.zero;
    var refunded = BigInt.zero;
    var quantity = BigInt.zero;
    var posCount = 0;
    var repairCount = 0;
    var orderCount = 0;
    final days = <String, Map<String, dynamic>>{};
    final top = <String, Map<String, dynamic>>{};
    for (final order in orders) {
      final metadata = await _record(merchant, 'ORDER', order['id'] as String);
      final channel = metadata?['channel'] ?? 'POS';
      if ((filters['channel'] != null && filters['channel'] != channel) ||
          (filters['status'] != null && filters['status'] != order['status'])) {
        continue;
      }
      orderCount++;
      if (channel == 'POS') posCount++;
      if (channel == 'SERVICE' && order['status'] == 'FULFILLED') repairCount++;
      final orderDiscount = _moneyMinor(order['discount_total'].toString());
      final orderTax = _moneyMinor(order['tax_total'].toString());
      final revenue =
          _moneyMinor(order['subtotal'].toString()) - orderDiscount + orderTax;
      final orderRefunds =
          (await _sql(
            'SELECT amount FROM local_refunds WHERE merchant_id=? AND order_id=? AND status=?',
            [merchant, order['id'], 'SUCCEEDED'],
          )).fold<BigInt>(
            BigInt.zero,
            (s, r) => s + _moneyMinor(r['amount'].toString()),
          );
      var orderCost = BigInt.zero;
      for (final line in await _canonicalOrderLines(
        merchant,
        order['id'] as String,
      )) {
        final count = _repairQuantity(line['quantity']);
        quantity += count;
        final lineCost =
            (await _sql(
              'SELECT total_cost FROM local_inventory_movements WHERE merchant_id=? AND order_line_id=?',
              [merchant, line['id']],
            )).fold<BigInt>(
              BigInt.zero,
              (s, r) => s + _signedMoney(r['total_cost'].toString()),
            );
        orderCost += lineCost;
        final variant = line['variant_id']?.toString();
        if (variant == null || variant.isEmpty) continue;
        final bucket = top.putIfAbsent(
          variant,
          () => {
            'product_name': line['name'] ?? line['description'],
            'variant_name': line['name'] ?? line['description'],
            'sku': line['sku'] ?? '',
            'quantity': BigInt.zero,
            'sales': BigInt.zero,
            'cost': BigInt.zero,
          },
        );
        bucket['quantity'] = (bucket['quantity'] as BigInt) + count;
        bucket['sales'] =
            (bucket['sales'] as BigInt) +
            _roundedDivide(
              _moneyMinor(line['unit_price'].toString()) * count,
              BigInt.from(1000000),
            ) -
            _moneyMinor(line['discount_amount']?.toString() ?? '0') +
            _moneyMinor(line['tax_amount']?.toString() ?? '0');
        bucket['cost'] = (bucket['cost'] as BigInt) + lineCost;
      }
      sales += revenue;
      discounts += orderDiscount;
      taxes += orderTax;
      cost += orderCost;
      refunded += orderRefunds;
      final day = order['created_at'].toString().substring(0, 10);
      final bucket = days.putIfAbsent(
        day,
        () => {
          'day': day,
          'order_count': 0,
          'sales': BigInt.zero,
          'cost': BigInt.zero,
          'refunds': BigInt.zero,
        },
      );
      bucket['order_count'] = (bucket['order_count'] as int) + 1;
      bucket['sales'] = (bucket['sales'] as BigInt) + revenue;
      bucket['cost'] = (bucket['cost'] as BigInt) + orderCost;
      bucket['refunds'] = (bucket['refunds'] as BigInt) + orderRefunds;
    }
    if (uri.path == '/reports/sales-summary') {
      return _envelope({
        'order_count': orderCount,
        'pos_order_count': posCount,
        'repair_count': repairCount,
        'item_quantity': _quantityText(quantity),
        'gross_sales': _moneyText(sales + discounts - taxes),
        'discounts': _moneyText(discounts),
        'tax': _moneyText(taxes),
        'net_sales': _moneyText(sales),
        'refunds': _moneyText(refunded),
        'cost_of_goods_sold': _moneyText(cost),
        'gross_profit': _moneyText(sales - refunded - cost),
        'gross_margin_percent': sales - refunded == BigInt.zero
            ? '0'
            : ((sales - refunded - cost).toDouble() /
                      (sales - refunded).toDouble() *
                      100)
                  .toStringAsFixed(2),
      });
    }
    if (uri.path == '/reports/sales-by-day') {
      return _page([
        for (final row in days.values)
          {
            'day': row['day'],
            'order_count': row['order_count'],
            'net_sales': _moneyText(row['sales'] as BigInt),
            'refunds': _moneyText(row['refunds'] as BigInt),
            'cost_of_goods_sold': _moneyText(row['cost'] as BigInt),
            'gross_profit': _moneyText(
              (row['sales'] as BigInt) -
                  (row['refunds'] as BigInt) -
                  (row['cost'] as BigInt),
            ),
          },
      ], uri);
    }
    if (uri.path == '/reports/top-products') {
      final rows = top.values.toList()
        ..sort(
          (a, b) => (b['sales'] as BigInt).compareTo(a['sales'] as BigInt),
        );
      return _page([
        for (final row in rows)
          {
            'product_name': row['product_name'],
            'variant_name': row['variant_name'],
            'sku': row['sku'],
            'item_quantity': _quantityText(row['quantity'] as BigInt),
            'net_sales': _moneyText(row['sales'] as BigInt),
            'gross_profit': _moneyText(
              (row['sales'] as BigInt) - (row['cost'] as BigInt),
            ),
          },
      ], uri);
    }
    throw StateError('Unknown local report.');
  }
}
