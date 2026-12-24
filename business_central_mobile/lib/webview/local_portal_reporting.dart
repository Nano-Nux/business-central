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
    final entries =
        (await _deliveryHistory({
              ...scope,
              'filter': '',
              'query': '',
            }, everything: true))['data']
            as List<Map<String, dynamic>>;
    final orders = {
      for (final row in await _sql(
        'SELECT * FROM local_orders WHERE merchant_id=? AND shop_id=?',
        [merchant, scope['shop_id']],
      ))
        row['id'] as String: row,
    };
    final records = await _recordsById(merchant, 'ORDER');
    final repairs = await _recordsById(merchant, 'REPAIR_ORDER');
    final repairLines = _groupBy([
      if (repairs.isNotEmpty) ...await _records(merchant, 'ORDER_LINE'),
    ], 'order_id');
    for (final entry in entries) {
      final metadata = records[entry['id']];
      if (metadata?['channel'] != 'SERVICE') continue;
      final repair = repairs[metadata!['repair_order_id']];
      final lines = repairLines[entry['id']] ?? const [];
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
      final metadata = records[order['id']];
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
      final repair = repairs[payment['repair_order_id']];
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

  /// Repairs whose deposit was returned before they were paid in full. They
  /// never were a sale, so reports leave them out.
  Future<Set<String>> _returnedDeposits(String merchant) async {
    final refunded = (await _records(
      merchant,
      'REPAIR_ORDER',
    )).where((repair) => repair['status'] == 'REFUNDED');
    final result = <String>{};
    for (final repair in refunded) {
      final order = repair['order_id'].toString();
      final paid =
          (await _sql(
            'SELECT amount FROM local_payments WHERE merchant_id=? AND order_id=?',
            [merchant, order],
          )).fold<BigInt>(
            BigInt.zero,
            (sum, row) => sum + _moneyMinor(row['amount'].toString()),
          );
      if (_moneyMinor(repair['total_cost']?.toString() ?? '0') > paid) {
        result.add(order);
      }
    }
    return result;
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
    final records = await _recordsById(merchant, 'ORDER');
    final linesByOrder = await _linesByOrder(
      merchant,
      shop,
      from: from,
      to: to,
    );
    final costs = <String, BigInt>{};
    for (final row in await _sql(
      'SELECT order_line_id,total_cost FROM local_inventory_movements WHERE merchant_id=? AND shop_id=? AND order_line_id IS NOT NULL',
      [merchant, shop],
    )) {
      final line = row['order_line_id'] as String;
      costs[line] =
          (costs[line] ?? BigInt.zero) +
          _signedMoney(row['total_cost'].toString());
    }
    final names = await _productNames(merchant);
    final returnedDeposits = await _returnedDeposits(merchant);
    // Sales are finished under either name, depending on where they were made.
    String statusOf(Object? status) =>
        status == 'COMPLETED' ? 'FULFILLED' : status.toString();
    bool included(Object? order, Object? status) =>
        !returnedDeposits.contains(order) &&
        (filters['channel'] == null ||
            filters['channel'] == (records[order]?['channel'] ?? 'POS')) &&
        (filters['status'] == null ||
            statusOf(filters['status']) == statusOf(status));
    final days = <String, Map<String, dynamic>>{};
    final top = <String, Map<String, dynamic>>{};
    // The day follows this device's clock, which is the shop's own time.
    Map<String, dynamic> dayBucket(Object? moment) => days.putIfAbsent(
      DateTime.parse(
        moment.toString(),
      ).toLocal().toIso8601String().substring(0, 10),
      () => {
        'order_count': 0,
        'sales': BigInt.zero,
        'cost': BigInt.zero,
        'refunds': BigInt.zero,
      },
    );
    Map<String, dynamic> productBucket(
      String variant,
      Map<String, dynamic> line,
    ) => top.putIfAbsent(
      variant,
      () => {
        'variant_id': variant,
        'product_name': names[variant] ?? line['name'] ?? line['description'],
        'variant_name': line['name'] ?? line['description'],
        'sku': line['sku'] ?? '',
        'quantity': BigInt.zero,
        'sales': BigInt.zero,
        'refunds': BigInt.zero,
        'cost': BigInt.zero,
      },
    );
    BigInt lineSales(Map<String, dynamic> line) =>
        _repairLineGross(line) -
        _moneyMinor(line['discount_amount']?.toString() ?? '0');
    for (final order in orders) {
      if (!included(order['id'], order['status'])) continue;
      final channel = records[order['id']]?['channel'] ?? 'POS';
      orderCount++;
      if (channel == 'POS') posCount++;
      if (channel == 'SERVICE' && order['status'] == 'FULFILLED') repairCount++;
      final orderDiscount = _moneyMinor(order['discount_total'].toString());
      final orderTax = _moneyMinor(order['tax_total'].toString());
      final revenue = _moneyMinor(order['subtotal'].toString()) - orderDiscount;
      var orderCost = BigInt.zero;
      for (final line in linesByOrder[order['id']] ?? const []) {
        final count = _repairQuantity(line['quantity']);
        quantity += count;
        final lineCost = costs[line['id']] ?? BigInt.zero;
        orderCost += lineCost;
        final variant = line['variant_id']?.toString();
        if (variant == null || variant.isEmpty) continue;
        final bucket = productBucket(variant, line);
        bucket['quantity'] = (bucket['quantity'] as BigInt) + count;
        bucket['sales'] = (bucket['sales'] as BigInt) + lineSales(line);
        bucket['cost'] = (bucket['cost'] as BigInt) + lineCost;
      }
      sales += revenue;
      discounts += orderDiscount;
      taxes += orderTax;
      cost += orderCost;
      final bucket = dayBucket(order['created_at']);
      bucket['order_count'] = (bucket['order_count'] as int) + 1;
      bucket['sales'] = (bucket['sales'] as BigInt) + revenue;
      bucket['cost'] = (bucket['cost'] as BigInt) + orderCost;
    }
    // A refund counts on the day it was given, even for an older sale.
    for (final refund in await _sql(
      'SELECT r.amount, r.created_at, p.purpose, o.id AS order_id, o.status, '
      'o.subtotal, o.discount_total, o.tax_total FROM local_refunds r '
      'JOIN local_orders o ON o.merchant_id=r.merchant_id AND o.id=r.order_id '
      'LEFT JOIN local_payments p ON p.merchant_id=r.merchant_id AND p.id=r.payment_id '
      "WHERE r.merchant_id=? AND o.shop_id=? AND r.status='SUCCEEDED' "
      "AND o.status NOT IN ('DRAFT','CANCELLED')"
      '${from == null ? '' : ' AND r.created_at>=?'}${to == null ? '' : ' AND r.created_at<?'}',
      [merchant, shop, ?from, ?to],
    )) {
      if (!included(refund['order_id'], refund['status']) ||
          refund['purpose'] == 'DELIVERY') {
        continue;
      }
      // The refunded money contains tax in the same share as the sale did.
      final net =
          _moneyMinor(refund['subtotal'].toString()) -
          _moneyMinor(refund['discount_total'].toString());
      final withTax = net + _moneyMinor(refund['tax_total'].toString());
      if (withTax <= BigInt.zero) continue;
      final amount = _roundedDivide(
        _moneyMinor(refund['amount'].toString()) * net,
        withTax,
      );
      refunded += amount;
      // A refund belongs to the whole sale, so each item carries its share.
      final order = refund['order_id'] as String;
      for (final line
          in linesByOrder[order] ??
              await _canonicalOrderLines(merchant, order)) {
        final variant = line['variant_id']?.toString();
        if (variant == null || variant.isEmpty || net <= BigInt.zero) continue;
        final bucket = productBucket(variant, line);
        bucket['refunds'] =
            (bucket['refunds'] as BigInt) +
            _roundedDivide(amount * lineSales(line), net);
      }
      final bucket = dayBucket(refund['created_at']);
      bucket['refunds'] = (bucket['refunds'] as BigInt) + amount;
    }
    if (uri.path == '/reports/sales-summary') {
      return _envelope({
        'order_count': orderCount,
        'pos_order_count': posCount,
        'repair_count': repairCount,
        'item_quantity': _quantityText(quantity),
        'gross_sales': _moneyText(sales + discounts),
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
        for (final MapEntry(key: day, value: row)
            in days.entries.toList()..sort((a, b) => b.key.compareTo(a.key)))
          {
            'day': day,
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
      BigInt kept(Map<String, dynamic> row) =>
          (row['sales'] as BigInt) - (row['refunds'] as BigInt);
      final rows = top.values.toList()
        ..sort((a, b) => kept(b).compareTo(kept(a)));
      return _page([
        for (final row in rows)
          {
            'variant_id': row['variant_id'],
            'product_name': row['product_name'],
            'variant_name': row['variant_name'],
            'sku': row['sku'],
            'item_quantity': _quantityText(row['quantity'] as BigInt),
            'net_sales': _moneyText(row['sales'] as BigInt),
            'refunds': _moneyText(row['refunds'] as BigInt),
            'cost_of_goods_sold': _moneyText(row['cost'] as BigInt),
            'gross_profit': _moneyText(kept(row) - (row['cost'] as BigInt)),
          },
      ], uri);
    }
    throw StateError('Unknown local report.');
  }
}
