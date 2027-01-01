part of 'native_database_bridge.dart';

extension LocalPortalSales on NativeDatabaseBridge {
  /// One person keeps one history: a phone number identifies a customer however
  /// it is written, and without one only the same name with no phone matches.
  Future<String?> _findOrCreateCustomer(
    String merchant,
    dynamic nameValue,
    dynamic phoneValue, {
    bool repair = false,
  }) async {
    String digits(dynamic value) =>
        value?.toString().replaceAll(RegExp(r'[^0-9]'), '') ?? '';
    final phone = phoneValue?.toString().trim() ?? '';
    final wanted = digits(phone);
    var name = nameValue?.toString().trim() ?? '';
    if (name.isEmpty) {
      if (wanted.isEmpty) return null;
      // Until the shop learns the name, the number identifies them.
      name = phone;
    }
    final existing = (await _records(merchant, 'CUSTOMER')).where((customer) {
      if (wanted.isNotEmpty) return digits(customer['phone']) == wanted;
      return (customer['phone']?.toString().trim() ?? '').isEmpty &&
          customer['display_name']?.toString().trim().toLowerCase() ==
              name.toLowerCase();
    }).firstOrNull;
    final now = DateTime.now().toUtc().toIso8601String();
    final id = existing?['id']?.toString() ?? NativeDatabaseBridge._uuid.v4();
    final orders = existing?['order_count'] as num? ?? 0;
    final repairs = existing?['repair_count'] as num? ?? 0;
    await _putRecord(merchant, 'CUSTOMER', {
      'merchant_id': merchant,
      'display_name': name,
      'phone': phone.isEmpty ? null : phone,
      'customer_type': 'GUEST',
      'is_active': true,
      'created_at': now,
      ...?existing,
      'id': id,
      'order_count': orders + (repair ? 0 : 1),
      'repair_count': repairs + (repair ? 1 : 0),
      'updated_at': now,
    });
    return id;
  }

  Future<Map<String, dynamic>> _localHistoryDetail(
    Map<String, dynamic> scope,
  ) => _db.transaction(() => _readLocalHistoryDetail(scope));

  Future<Map<String, dynamic>> _readLocalHistoryDetail(
    Map<String, dynamic> scope,
  ) async {
    final merchant = scope['merchant_id'] as String;
    final event = scope['id'] as String;
    var orderId = event;
    final refund = (await _sql(
      'SELECT order_id FROM local_refunds WHERE merchant_id=? AND id=?',
      [merchant, event],
    )).firstOrNull;
    if (refund != null) orderId = refund['order_id'] as String;
    final payment = await _record(merchant, 'REPAIR_PAYMENT', event);
    if (payment != null) {
      final repair = await _repairRecord(
        merchant,
        payment['repair_order_id'] as String,
        scope['shop_id'] as String,
      );
      orderId = repair['order_id'] as String;
    }
    final timeline = await _localHistory({
      ...scope,
      'query': '',
      'filter': 'id:$event',
      'page_index': 0,
      'page_size': 1,
    });
    final entry = (timeline['data'] as List).firstOrNull;
    if (entry == null) {
      throw StateError('Transaction event not found in this shop.');
    }
    final result = await _deliveryHistory({
      ...scope,
      'id': orderId,
    }, detail: true);
    final detail = result['data'] as Map<String, dynamic>;
    detail['entry'] = entry;
    final orderMetadata = await _record(merchant, 'ORDER', orderId);
    if (orderMetadata?['channel'] == 'SERVICE') {
      final lines = await _canonicalOrderLines(merchant, orderId);
      detail['lines'] = [
        for (final line in lines)
          {
            ...line,
            'description': line['description'] ?? line['name'],
            'product_name': line['name'] ?? line['description'],
          },
      ];
      (detail['entry'] as Map)['channel'] = 'SERVICE';
      (detail['order'] as Map)['channel'] = 'SERVICE';
    }
    var totalCost = BigInt.zero;
    for (final raw in detail['lines'] as List) {
      final line = raw as Map<String, dynamic>;
      final asset = await _record(
        merchant,
        'ORDER_LINE_ASSET',
        line['id'] as String,
      );
      if (asset != null) line['asset_id'] = asset['asset_id'];
      final movements = await _sql(
        'SELECT total_cost FROM local_inventory_movements WHERE merchant_id=? AND order_line_id=?',
        [merchant, line['id']],
      );
      final cost = movements.fold<BigInt>(
        BigInt.zero,
        (sum, row) => sum + _moneyMinor(row['total_cost'].toString()),
      );
      totalCost += cost;
      final quantity = _repairQuantity(line['quantity']);
      final net =
          _repairLineGross(line) -
          _moneyMinor(line['discount_amount'].toString());
      final variant = line['variant_id'] == null
          ? null
          : (await _sql(
              'SELECT is_stock_tracked FROM cached_catalog_variants WHERE merchant_id=? AND id=?',
              [merchant, line['variant_id']],
            )).firstOrNull;
      line['cost_posted'] =
          movements.isNotEmpty ||
          line['variant_id'] == null ||
          variant?['is_stock_tracked'] == 0;
      line['original_cost'] = _moneyText(cost);
      line['original_unit_cost'] = _moneyText(
        _roundedDivide(cost * BigInt.from(1000000), quantity),
      );
      line['gross_profit'] = _moneyText(net - cost);
      line['gross_margin'] = net == BigInt.zero
          ? '0'
          : ((net - cost).toDouble() / net.toDouble() * 100).toStringAsFixed(2);
    }
    final order = detail['order'] as Map;
    final net =
        _moneyMinor(order['subtotal'].toString()) -
        _moneyMinor(order['discount_total'].toString());
    detail['total_cost'] = _moneyText(totalCost);
    detail['gross_profit'] = _moneyText(net - totalCost);
    detail['gross_margin'] = net == BigInt.zero
        ? '0'
        : ((net - totalCost).toDouble() / net.toDouble() * 100).toStringAsFixed(
            2,
          );
    return result;
  }

  BigInt _moneyMinor(String text) {
    text = text.trim();
    final match = RegExp(r'^\d+(?:\.(\d{1,2}))?$').firstMatch(text.trim());
    if (match == null) {
      throw StateError(
        'Enter a nonnegative amount with at most two decimal places.',
      );
    }
    return BigInt.parse(text.split('.').first) * BigInt.from(100) +
        BigInt.parse((match.group(1) ?? '').padRight(2, '0'));
  }

  String _moneyText(BigInt value) {
    final digits = value.abs().toString().padLeft(3, '0');
    return '${value.isNegative ? '-' : ''}${digits.substring(0, digits.length - 2)}.${digits.substring(digits.length - 2)}';
  }

  BigInt _roundedDivide(BigInt numerator, BigInt denominator) =>
      (numerator + denominator ~/ BigInt.two) ~/ denominator;

  BigInt _costMicro(String text) {
    final match = RegExp(r'^(\d+)(?:\.(\d{1,6}))?$').firstMatch(text);
    if (match == null) throw StateError('Invalid stock unit cost.');
    return BigInt.parse(match[1]!) * BigInt.from(1000000) +
        BigInt.parse((match[2] ?? '').padRight(6, '0'));
  }

  Future<double> _shopBalance(
    String merchant,
    String shop,
    String variant,
  ) async {
    final rows = await _sql(
      'SELECT quantity FROM local_inventory_movements WHERE merchant_id=? AND shop_id=? AND variant_id=?',
      [merchant, shop, variant],
    );
    return rows.fold<double>(
      0,
      (value, row) => value + double.parse(row['quantity'].toString()),
    );
  }

  /// Stock on hand of every item in a shop.
  Future<Map<String, double>> _shopBalances(
    String merchant,
    String shop,
  ) async {
    final balances = <String, double>{};
    for (final row in await _sql(
      'SELECT variant_id,quantity FROM local_inventory_movements WHERE merchant_id=? AND shop_id=?',
      [merchant, shop],
    )) {
      final variant = row['variant_id'] as String;
      balances[variant] =
          (balances[variant] ?? 0) + double.parse(row['quantity'].toString());
    }
    return balances;
  }

  Future<BigInt> _consumeLocalCost(
    String merchant,
    String shop,
    String variant,
    double quantity,
    String movement,
  ) async {
    final layers = await _sql(
      '''SELECT l.*, receipt.total_cost AS received_total_cost FROM local_inventory_cost_layers l JOIN locations loc ON loc.id=l.location_id AND loc.merchant_id=l.merchant_id
      JOIN local_inventory_movements receipt ON receipt.id=l.receipt_movement_id AND receipt.merchant_id=l.merchant_id
      WHERE l.merchant_id=? AND loc.shop_id=? AND l.variant_id=? ORDER BY l.created_at,l.id''',
      [merchant, shop, variant],
    );
    var remaining = quantity;
    var total = BigInt.zero;
    for (final layer in layers) {
      if (remaining <= 0.0000001) break;
      final available = double.parse(layer['quantity_remaining'].toString());
      if (available <= 0) continue;
      final take = remaining < available ? remaining : available;
      var cost = _roundedDivide(
        _costMicro(layer['unit_cost'].toString()) *
            BigInt.from((take * 1000000).round()),
        BigInt.from(10000000000),
      );
      if ((available - take).abs() < 0.0000001) {
        final allocated = await _sql(
          'SELECT total_cost FROM local_inventory_cost_allocations WHERE merchant_id=? AND cost_layer_id=?',
          [merchant, layer['id']],
        );
        cost =
            _moneyMinor(layer['received_total_cost'].toString()) -
            allocated.fold<BigInt>(
              BigInt.zero,
              (sum, a) => sum + _moneyMinor(a['total_cost'].toString()),
            );
      }
      await (_db.update(_db.localInventoryCostLayers)..where(
            (t) =>
                t.id.equals(layer['id'] as String) &
                t.merchantId.equals(merchant),
          ))
          .write(
            LocalInventoryCostLayersCompanion(
              quantityRemaining: Value((available - take).toStringAsFixed(6)),
            ),
          );
      await _db
          .into(_db.localInventoryCostAllocations)
          .insert(
            LocalInventoryCostAllocationsCompanion.insert(
              id: NativeDatabaseBridge._uuid.v4(),
              merchantId: merchant,
              consumptionMovementId: movement,
              costLayerId: layer['id'] as String,
              quantity: take.toStringAsFixed(6),
              unitCost: layer['unit_cost'].toString(),
              totalCost: _moneyText(cost),
              createdAt: DateTime.now().toUtc().toIso8601String(),
            ),
          );
      remaining -= take;
      total += cost;
    }
    if (remaining > 0.0000001) {
      throw StateError(
        'Stock cost layers are incomplete. Restore a consistent backup before selling.',
      );
    }
    return total;
  }

  Future<Map<String, dynamic>> _quoteLocal(
    Map<String, dynamic> body,
    String merchant,
    String shop,
  ) async {
    final settings = (await _record(merchant, 'SHOP', shop))!;
    final variants = await _localVariants(merchant);
    final products = await _localProducts(merchant);
    final quantities = <String, int>{};
    final variantIds = <String, String>{};
    final assetIds = <String, String?>{};
    final totals = <String, int>{};
    for (final raw in body['lines'] as List? ?? []) {
      final line = Map<String, dynamic>.from(raw as Map);
      final id = _required(line, 'variant_id');
      final quantity = int.tryParse(line['quantity'].toString());
      if (quantity == null || quantity <= 0) {
        throw StateError('Checkout quantities must be positive whole numbers.');
      }
      final asset = line['asset_id']?.toString().isNotEmpty == true
          ? line['asset_id'].toString()
          : null;
      final group = asset == null ? id : '$id:$asset';
      quantities[group] = (quantities[group] ?? 0) + quantity;
      variantIds[group] = id;
      assetIds[group] = asset;
      totals[id] = (totals[id] ?? 0) + quantity;
    }
    if (quantities.isEmpty) throw StateError('The cart is empty.');
    final lines = <Map<String, dynamic>>[];
    var subtotal = BigInt.zero;
    for (final entry in quantities.entries) {
      final variantId = variantIds[entry.key]!;
      final variant = variants.where((v) => v['id'] == variantId).firstOrNull;
      if (variant == null ||
          !products.any(
            (p) => p['id'] == variant['product_id'] && p['is_active'] == true,
          )) {
        throw StateError('Product is unavailable.');
      }
      if (variant['has_price'] != true) {
        throw StateError(
          '${variant['name']} has no selling price. Add it to the default price list before selling it.',
        );
      }
      if (variant['is_stock_tracked'] == true &&
          await _shopBalance(merchant, shop, variantId) < totals[variantId]!) {
        throw StateError('${variant['name']} has insufficient stock.');
      }
      final price = _moneyMinor(variant['price']?.toString() ?? '0');
      await _validateSaleAsset(
        merchant,
        shop,
        variantId,
        assetIds[entry.key],
        entry.value,
      );
      final amount = price * BigInt.from(entry.value);
      subtotal += amount;
      lines.add({
        'id': NativeDatabaseBridge._uuid.v4(),
        'variant_id': variantId,
        if (assetIds[entry.key] != null) 'asset_id': assetIds[entry.key],
        'sku': variant['sku'],
        'name': variant['name'],
        'unit_price': _moneyText(price),
        'quantity': entry.value,
        'line_total': _moneyText(amount),
        'stock_tracked': variant['is_stock_tracked'],
      });
    }
    var discount = _moneyMinor(body['manual_promotion']?.toString() ?? '0');
    final promotionId = body['promotion_id']?.toString();
    if (promotionId != null && promotionId.isNotEmpty) {
      final promotion = await _record(merchant, 'PROMOTION', promotionId);
      final now = DateTime.now().toUtc();
      if (promotion == null ||
          promotion['is_active'] != true ||
          (promotion['starts_at'] != null &&
              DateTime.parse(promotion['starts_at'].toString()).isAfter(now)) ||
          (promotion['ends_at'] != null &&
              !DateTime.parse(promotion['ends_at'].toString()).isAfter(now)) ||
          (promotion['usage_limit'] != null &&
              (promotion['redemption_count'] as num? ?? 0) >=
                  (promotion['usage_limit'] as num)) ||
          subtotal <
              _moneyMinor(promotion['minimum_subtotal']?.toString() ?? '0')) {
        throw StateError('Promotion is unavailable.');
      }
      final scopes = (await _records(
        merchant,
        'PROMOTION_SCOPE',
      )).where((s) => s['promotion_id'] == promotionId).toList();
      var eligible = BigInt.zero;
      for (final line in lines) {
        final variant = variants.firstWhere(
          (v) => v['id'] == line['variant_id'],
        );
        if (scopes.isEmpty ||
            scopes.any(
              (s) =>
                  s['product_id'] == variant['product_id'] &&
                  (s['variant_id'] == null || s['variant_id'] == variant['id']),
            )) {
          eligible += _moneyMinor(line['line_total'].toString());
        }
      }
      if (eligible == BigInt.zero) {
        throw StateError('No cart items qualify for this promotion.');
      }
      final promotionDiscount =
          promotion['promotion_type'].toString().toUpperCase() == 'PERCENTAGE'
          ? _roundedDivide(
              eligible * _moneyMinor(promotion['value'].toString()),
              BigInt.from(10000),
            )
          : _moneyMinor(promotion['value'].toString());
      discount += promotionDiscount > eligible ? eligible : promotionDiscount;
    }
    if (discount > subtotal) throw StateError('Discount exceeds subtotal.');
    final tax = settings['include_tax'] == true
        ? _roundedDivide(
            (subtotal - discount) *
                _moneyMinor(settings['tax_rate']?.toString() ?? '0'),
            BigInt.from(10000),
          )
        : BigInt.zero;
    final delivery = _moneyMinor(body['delivery_fee']?.toString() ?? '0');
    final total = subtotal - discount + tax + delivery;
    // A full discount makes a free sale: stock still moves, no money does.
    if (subtotal <= BigInt.zero) {
      throw StateError('Add at least one priced item before checkout.');
    }
    var allocatedDiscount = BigInt.zero;
    var allocatedTax = BigInt.zero;
    var cumulativeGross = BigInt.zero;
    for (var index = 0; index < lines.length; index++) {
      final gross = _moneyMinor(lines[index]['line_total'].toString());
      cumulativeGross += gross;
      final lineDiscount =
          discount * cumulativeGross ~/ subtotal - allocatedDiscount;
      final lineTax = tax * cumulativeGross ~/ subtotal - allocatedTax;
      allocatedDiscount += lineDiscount;
      allocatedTax += lineTax;
      lines[index]['discount_amount'] = _moneyText(lineDiscount);
      lines[index]['tax_amount'] = _moneyText(lineTax);
      lines[index]['line_total'] = _moneyText(gross - lineDiscount + lineTax);
    }
    final profile = (await _record(merchant, 'MERCHANT', merchant))!;
    return {
      'subtotal': _moneyText(subtotal),
      'discount_total': _moneyText(discount),
      'tax_total': _moneyText(tax),
      'grand_total': _moneyText(total),
      'currency_code': profile['default_currency_code'],
      'delivery_payment_status':
          settings['delivery_payment_status_auto_complete'] == true
          ? 'COMPLETE'
          : body['delivery_payment_status'] ?? 'UN_PAID',
      'lines': lines,
    };
  }

  Map<String, dynamic> _invoice(
    Map<String, dynamic> order,
    Map<String, dynamic>? repair,
    List<Map<String, dynamic>> lines,
    Map<String, dynamic> profile,
    Map<String, dynamic> settings,
  ) {
    final grandTotal = _moneyMinor(order['grand_total'].toString());
    final settled = repair == null
        ? grandTotal -
              (order['delivery_payment_status'] == 'COMPLETE'
                  ? BigInt.zero
                  : _moneyMinor(order['delivery_fee']?.toString() ?? '0'))
        : _moneyMinor(repair['deposit_paid'].toString());
    final due =
        ['REFUNDED', 'CANCELLED'].contains(order['status']) ||
            settled >= grandTotal
        ? BigInt.zero
        : grandTotal - settled;
    return {
      ...order,
      'customer': order['customer_name'],
      'merchant_name': profile['name'],
      'shop_name': settings['name'],
      'kind': repair == null ? 'pos' : 'repair',
      'channel': repair == null ? 'POS' : 'SERVICE',
      if (repair != null) ...{
        'payment_status': repair['payment_status'],
        'ticket_status': repair['status'],
        'ticket_fields': repair['fields'],
      },
      'status': order['status'] == 'REFUNDED'
          ? 'Refunded'
          : due == BigInt.zero
          ? 'Paid'
          : due < grandTotal
          ? 'Partially paid'
          : 'Pending',
      'amount_due': _moneyText(due),
      'shop_logo_url':
          settings['logo_url'] ?? (settings['address'] as Map?)?['logo_url'],
      'show_shop_logo': settings['show_logo_in_printed_invoice'] != false,
      'items': [
        for (final line in lines)
          {...line, 'description': line['name'], 'total': line['line_total']},
      ],
      'lines': lines,
    };
  }

  Future<Map<String, dynamic>?> _salesRequest(
    Uri uri,
    String method,
    Map<String, dynamic> body,
    Map<String, dynamic> user,
    String? shop, {
    bool serializedReceipt = false,
  }) async {
    final path = uri.path;
    final merchant = user['merchant_id'] as String;
    final conversion = await _conversionRequest(uri, method, body, user, shop);
    if (conversion != null) return conversion;
    if (path == '/pos/catalog' ||
        path == '/pos/barcode-lookup' ||
        path == '/inventory/storage') {
      if (shop == null) throw StateError('Select a shop.');
      final products = await _localProducts(merchant);
      final productsById = {for (final p in products) p['id']: p};
      final balances = await _shopBalances(merchant, shop);
      var rows = <Map<String, dynamic>>[];
      for (final variant in await _localVariants(merchant)) {
        final product = productsById[variant['product_id']];
        if (product == null || product['is_active'] != true) continue;
        final stock = (balances[variant['id']] ?? 0).toStringAsFixed(6);
        final price = double.tryParse('${variant['price']}');
        final cost = double.tryParse('${product['original_price']}') ?? 0;
        rows.add({
          ...variant,
          'product_name': product['name'],
          'category_ids': product['category_ids'],
          'category_names': product['category_names'],
          'quantity_on_hand': stock,
          'stock_count': stock,
          'catalog': (product['category_names'] as List).join(', '),
          'variant_name': variant['name'],
          'unit': variant['unit_of_measure'],
          'sell_price': variant['price'],
          'original_price': product['original_price'] ?? '0',
          // Unknown without a cost.
          'profit': price != null && cost > 0
              ? (price - cost).toStringAsFixed(2)
              : '0',
          'expired_date': product['expired_date'],
          'manufacture_date': product['manufacture_date'],
        });
      }
      final assets = path == '/inventory/storage'
          ? <Map<String, dynamic>>[]
          : await _localAssets(merchant, shop);
      if (path != '/inventory/storage') {
        final expanded = <Map<String, dynamic>>[];
        final policies = await _recordsById(merchant, 'INVENTORY_POLICY');
        for (final row in rows) {
          final policy = policies[row['id']];
          if (!_serialized(policy)) {
            expanded.add(row);
            continue;
          }
          for (final asset in assets.where(
            (a) => a['variant_id'] == row['id'] && a['status'] == 'ACTIVE',
          )) {
            expanded.add({
              ...row,
              'stock_asset_id': asset['id'],
              'barcode_match': 'STOCK',
              'barcode': asset['barcode'],
              'name': '${row['name']} · ${asset['asset_tag']}',
              'quantity_on_hand': '1',
              'asset_tag': asset['asset_tag'],
            });
          }
        }
        rows = expanded;
      }
      if (path == '/pos/barcode-lookup') {
        final barcode = uri.queryParameters['barcode'] ?? '';
        final matches = (await _records(merchant, 'BARCODE'))
            .where(
              (b) =>
                  b['is_active'] == true &&
                  b['normalized_code'] == barcode.trim().toLowerCase(),
            )
            .toList();
        return _envelope(
          rows
              .where(
                (row) =>
                    barcode.isNotEmpty &&
                    (row['barcode']?.toString().toLowerCase() ==
                            barcode.toLowerCase() ||
                        matches.any(
                          (b) =>
                              (b['target_type'] == 'ASSET' &&
                                  b['target_id'] == row['stock_asset_id']) ||
                              (b['target_type'] == 'VARIANT' &&
                                  b['target_id'] == row['id']) ||
                              (b['target_type'] == 'PRODUCT' &&
                                  b['target_id'] == row['product_id']),
                        ) ||
                        products.any(
                          (p) =>
                              p['id'] == row['product_id'] &&
                              p['barcode'] == barcode,
                        )),
              )
              .toList(),
        );
      }
      return _page(rows, uri);
    }
    if (path == '/inventory/stock-in' ||
        path == '/inventory/stock-reductions') {
      final receipt = path.endsWith('stock-in');
      // Staff may receive stock. Removing it stays with the owner.
      _permission(user, 'tenant.write', ownerOnly: !receipt);
      if (method != 'POST') throw StateError('Unsupported stock action.');
      // Only the owner may name what the goods cost; the latest cost applies.
      if (!_owner(user)) body.remove('unit_cost');
      if (!receipt) _required(body, 'reason');
      final locationId = _required(
        body,
        receipt ? 'destination_location_id' : 'source_location_id',
      );
      final locations = await _sql(
        'SELECT * FROM locations WHERE merchant_id=? AND id=? AND is_active=1',
        [merchant, locationId],
      );
      if (locations.isEmpty ||
          locations.single['shop_id'] == null ||
          (shop != null && locations.single['shop_id'] != shop)) {
        throw StateError('Stock location is outside the selected shop.');
      }
      final stockShop = locations.single['shop_id'] as String;
      final variantId = _required(body, 'variant_id');
      final variants = await _localVariants(merchant);
      final variant = variants.where((v) => v['id'] == variantId).firstOrNull;
      if (variant == null || variant['is_stock_tracked'] != true) {
        throw StateError('Stock-tracked variant required.');
      }
      final policy = await _record(merchant, 'INVENTORY_POLICY', variantId);
      final quantity = double.tryParse(_required(body, 'quantity'));
      if (quantity == null ||
          !quantity.isFinite ||
          quantity <= 0 ||
          quantity > 1000000000) {
        throw StateError('Invalid quantity.');
      }
      final event = _required(body, 'event_key');
      return _db.transaction(() async {
        final marker = 'local-stock:$merchant:$event';
        final hash = sha256
            .convert(utf8.encode(jsonEncode({'path': path, 'body': body})))
            .toString();
        final previous = await _getSetting({'key': marker});
        if (previous != null) {
          if (previous != hash) throw StateError('Stock idempotency conflict.');
          return _envelope({'id': event});
        }
        if ((_serialized(policy) && !serializedReceipt) ||
            policy?['track_batches'] == true ||
            policy?['track_expiry'] == true) {
          throw StateError(
            'This variant requires a traceable per-unit or batch stock workflow.',
          );
        }
        if (!receipt &&
            await _shopBalance(merchant, stockShop, variantId) < quantity) {
          throw StateError('Insufficient stock.');
        }
        final movement = NativeDatabaseBridge._uuid.v4();
        String? unitCost = body['unit_cost']?.toString();
        if (receipt && (unitCost == null || unitCost.isEmpty)) {
          final layers = await _sql(
            'SELECT unit_cost FROM local_inventory_cost_layers WHERE merchant_id=? AND variant_id=? AND location_id=? ORDER BY created_at DESC LIMIT 1',
            [merchant, variantId, locationId],
          );
          if (layers.isEmpty) {
            throw StateError(
              'Original cost is required for the first stock receipt.',
            );
          }
          unitCost = layers.single['unit_cost'].toString();
        }
        final cost = receipt
            ? _roundedDivide(
                _costMicro(unitCost!) *
                    BigInt.from((quantity * 1000000).round()),
                BigInt.from(10000000000),
              )
            : await _consumeLocalCost(
                merchant,
                stockShop,
                variantId,
                quantity,
                movement,
              );
        final now = DateTime.now().toUtc().toIso8601String();
        await _db
            .into(_db.localInventoryMovements)
            .insert(
              LocalInventoryMovementsCompanion.insert(
                id: movement,
                merchantId: merchant,
                shopId: stockShop,
                variantId: variantId,
                movementType: receipt ? 'RECEIPT' : 'ADJUSTMENT',
                sourceLocationId: Value(receipt ? null : locationId),
                destinationLocationId: Value(receipt ? locationId : null),
                quantity: (receipt ? quantity : -quantity).toStringAsFixed(6),
                unitCost: Value(unitCost),
                totalCost: _moneyText(cost),
                eventKey: event,
                occurredAt: now,
                createdAt: now,
              ),
            );
        if (receipt) {
          await _db
              .into(_db.localInventoryCostLayers)
              .insert(
                LocalInventoryCostLayersCompanion.insert(
                  id: NativeDatabaseBridge._uuid.v4(),
                  merchantId: merchant,
                  variantId: variantId,
                  locationId: locationId,
                  receiptMovementId: movement,
                  quantityReceived: quantity.toStringAsFixed(6),
                  quantityRemaining: quantity.toStringAsFixed(6),
                  unitCost: unitCost!,
                  createdAt: now,
                ),
              );
        }
        final currentQty = double.parse(
          variant['quantity_on_hand']?.toString() ?? '0',
        );
        await (_db.update(_db.cachedCatalogVariants)..where(
              (t) => t.merchantId.equals(merchant) & t.id.equals(variantId),
            ))
            .write(
              CachedCatalogVariantsCompanion(
                quantityOnHand: Value(
                  (currentQty + (receipt ? quantity : -quantity))
                      .toStringAsFixed(6),
                ),
              ),
            );
        await _saveSetting({'key': marker, 'value': hash});
        await _auditLocal(
          user,
          receipt ? 'RECEIVE' : 'REDUCE',
          'INVENTORY',
          movement,
          shop: stockShop,
          details: {
            'quantity': quantity,
            'reason': body['reason'],
            'event_key': event,
          },
        );
        return _envelope({'id': movement});
      });
    }
    if (path == '/pos/quote' || path == '/pos/orders') {
      if (method != 'POST' || shop == null) {
        throw StateError('Select a shop before checkout.');
      }
      _permission(user, 'tenant.write');
      return _db.transaction(() async {
        final key = path == '/pos/orders'
            ? _required(body, 'idempotency_key')
            : '';
        final signature = sha256
            .convert(utf8.encode(jsonEncode(body)))
            .toString();
        final marker = 'local-sale:$merchant:$shop:$key';
        final previous = key.isEmpty
            ? null
            : await _getSetting({'key': marker});
        if (key.isNotEmpty &&
            await _getSetting({'key': 'deleted-checkout:$merchant:$key'}) !=
                null) {
          throw StateError('This checkout was permanently removed.');
        }
        if (previous != null) {
          final saved = jsonDecode(previous) as Map<String, dynamic>;
          if (saved['hash'] != signature) {
            throw StateError('Checkout idempotency conflict.');
          }
          return _envelope(saved['result']);
        }
        final quote = await _quoteLocal(body, merchant, shop);
        if (path == '/pos/quote') return _envelope(quote);
        final payments = await _records(merchant, 'PAYMENT_TYPE');
        final requestedPayment = body['payment_type_id']?.toString();
        final paymentType = requestedPayment == null || requestedPayment.isEmpty
            ? payments.where((p) => p['category_code'] == 'CASH').firstOrNull
            : payments.where((p) => p['id'] == requestedPayment).firstOrNull;
        if (paymentType == null ||
            paymentType['is_active'] != true ||
            paymentType['category_code'] != 'CASH') {
          throw StateError(
            'This payment method requires provider authorization.',
          );
        }
        final id = key;
        final saved = await _checkout({
          'order': {
            ...body,
            ...quote,
            'id': id,
            'merchant_id': merchant,
            'shop_id': shop,
            'payment_method': paymentType['name'],
          },
        });
        final orderLines = await _sql(
          'SELECT * FROM local_order_lines WHERE merchant_id=? AND order_id=?',
          [merchant, id],
        );
        final quotedLines = quote['lines'] as List;
        for (final line in orderLines) {
          final movementRows = await _sql(
            'SELECT * FROM local_inventory_movements WHERE merchant_id=? AND order_line_id=?',
            [merchant, line['id']],
          );
          final quoted =
              quotedLines.firstWhere((l) => l['id'] == line['id']) as Map;
          if (quoted['stock_tracked'] != true) continue;
          final movement = movementRows.single['id'] as String;
          if (quoted['asset_id'] != null) {
            await _recordAssetSale(
              merchant,
              shop,
              id,
              line['id'] as String,
              movement,
              quoted['asset_id'] as String,
            );
          }
          final cost = quoted['stock_tracked'] == true
              ? await _consumeLocalCost(
                  merchant,
                  shop,
                  line['variant_id'] as String,
                  (line['quantity'] as num).toDouble(),
                  movement,
                )
              : BigInt.zero;
          if (quoted['stock_tracked'] != true) {
            await (_db.delete(_db.localInventoryMovements)..where(
                  (t) => t.id.equals(movement) & t.merchantId.equals(merchant),
                ))
                .go();
          } else {
            await (_db.update(_db.localInventoryMovements)..where(
                  (t) => t.id.equals(movement) & t.merchantId.equals(merchant),
                ))
                .write(
                  LocalInventoryMovementsCompanion(
                    totalCost: Value(_moneyText(cost)),
                  ),
                );
          }
        }
        await _findOrCreateCustomer(
          merchant,
          body['customer_name'],
          body['customer_phone'],
        );
        if (body['promotion_id']?.toString().isNotEmpty == true) {
          final p = (await _record(
            merchant,
            'PROMOTION',
            body['promotion_id'].toString(),
          ))!;
          await _putRecord(merchant, 'PROMOTION', {
            ...p,
            'redemption_count': (p['redemption_count'] as num? ?? 0) + 1,
          });
          await _putRecord(merchant, 'ORDER_PROMOTION', {
            'id': NativeDatabaseBridge._uuid.v4(),
            'order_id': id,
            'promotion_id': p['id'],
            'kind': 'SALE',
          });
        }
        final result = {
          'id': id,
          'order_number': saved['order_number'],
          ...quote,
        };
        await _saveSetting({
          'key': marker,
          'value': jsonEncode({'hash': signature, 'result': result}),
        });
        await _auditLocal(user, 'CHECKOUT', 'ORDER', id, shop: shop);
        return _envelope(result);
      });
    }
    if ((path == '/invoices' || path.startsWith('/invoices/')) &&
        method == 'GET') {
      final wantedInvoice = path == '/invoices'
          ? null
          : Uri.decodeComponent(path.substring('/invoices/'.length));
      if (shop == null) throw StateError('Select a shop.');
      final profile = (await _record(merchant, 'MERCHANT', merchant))!;
      final settings = (await _record(merchant, 'SHOP', shop))!;
      final records = await _recordsById(merchant, 'ORDER');
      final repairs = await _recordsById(merchant, 'REPAIR_ORDER');
      final lines = wantedInvoice == null
          ? await _linesByOrder(merchant, shop)
          : {
              wantedInvoice: await _canonicalOrderLines(
                merchant,
                wantedInvoice,
              ),
            };
      Map<String, dynamic>? repairOf(Object? order) =>
          records[order]?['channel'] == 'SERVICE'
          ? repairs[records[order]!['repair_order_id']]
          : null;
      final invoices = [
        for (final order in await _sql(
          'SELECT * FROM local_orders WHERE merchant_id=? AND shop_id=?'
          '${wantedInvoice == null ? '' : ' AND id=?'} ORDER BY created_at DESC',
          [merchant, shop, ?wantedInvoice],
        ))
          _invoice(
            order,
            repairOf(order['id']),
            lines[order['id']] ?? const [],
            profile,
            settings,
          ),
      ];
      if (wantedInvoice != null && invoices.isEmpty) {
        throw StateError('Invoice not found.');
      }
      final page = wantedInvoice == null
          ? _page(invoices, uri)
          : _envelope(invoices);
      // Repair tickets are assembled only for the invoices that are shown.
      for (final invoice in page['data'] as List<Map<String, dynamic>>) {
        final repair = repairOf(invoice['id']);
        if (repair == null) continue;
        final view = await _repairView(merchant, repair);
        invoice.addAll({
          'waiting_start_date': view['waiting_start_date'],
          'waiting_end_date': view['waiting_end_date'],
          'waiting_days': view['waiting_days'],
          'work_items': [
            for (final work in view['work_items'] as List)
              {
                ...work as Map,
                ...work['device'] as Map,
                'id': work['id'],
                ...work['financials'] as Map,
              },
          ],
        });
      }
      return wantedInvoice == null
          ? page
          : _envelope((page['data'] as List).single);
    }
    if (path == '/inventory/movements' && method == 'GET') {
      if (shop == null) throw StateError('Select a shop.');
      return _page(
        await _sql(
          'SELECT * FROM local_inventory_movements WHERE merchant_id=? AND shop_id=? ORDER BY occurred_at DESC',
          [merchant, shop],
        ),
        uri,
      );
    }
    if (uri.pathSegments.length == 3 &&
        uri.pathSegments[0] == 'inventory' &&
        uri.pathSegments[1] == 'movements' &&
        method == 'GET') {
      _permission(user, 'tenant.read', ownerOnly: true);
      if (shop == null) throw StateError('Select a shop.');
      final rows = await _sql(
        'SELECT * FROM local_inventory_movements WHERE merchant_id=? AND shop_id=? AND id=?',
        [merchant, shop, uri.pathSegments[2]],
      );
      if (rows.isEmpty) throw StateError('Stock movement not found.');
      final movement = rows.single;
      final variant = (await _localVariants(
        merchant,
      )).firstWhere((v) => v['id'] == movement['variant_id']);
      final product = await _record(
        merchant,
        'PRODUCT',
        variant['product_id'] as String,
      );
      final allocations = await _sql(
        '''SELECT a.*,l.quantity_received AS layer_quantity_received,l.quantity_remaining AS layer_quantity_remaining
        FROM local_inventory_cost_allocations a JOIN local_inventory_cost_layers l ON l.id=a.cost_layer_id AND l.merchant_id=a.merchant_id
        WHERE a.merchant_id=? AND a.consumption_movement_id=?''',
        [merchant, movement['id']],
      );
      final line = movement['order_line_id'] == null
          ? null
          : (await _sql(
                  'SELECT * FROM local_order_lines WHERE merchant_id=? AND id=?',
                  [merchant, movement['order_line_id']],
                )).firstOrNull ??
                await _record(
                  merchant,
                  'ORDER_LINE',
                  movement['order_line_id'].toString(),
                );
      final order = line == null
          ? null
          : (await _sql(
              'SELECT * FROM local_orders WHERE merchant_id=? AND shop_id=? AND id=?',
              [merchant, shop, line['order_id']],
            )).firstOrNull;
      return _envelope({
        'movement': movement,
        'product_name': product?['name'] ?? variant['name'],
        'variant_name': variant['name'],
        'sku': variant['sku'],
        'barcode': variant['barcode'],
        'unit_name': variant['unit_of_measure'],
        'total_cost': movement['total_cost'],
        'cost_allocations': allocations,
        if (order != null)
          'order': {
            ...order,
            'order_id': order['id'],
            'order_number': order['number'],
            'channel':
                (await _record(
                  merchant,
                  'ORDER',
                  order['id'] as String,
                ))?['channel'] ??
                'POS',
            'line_id': line!['id'],
            'description': line['name'],
            'ordered_quantity': '${line['quantity']}',
            'unit_price': line['unit_price'],
            'discount_amount': line['discount_amount'],
            'tax_amount': line['tax_amount'],
            'line_total': line['line_total'],
          },
      });
    }
    if (path.startsWith('/reports/') && method == 'GET') {
      if (shop == null) throw StateError('Select a shop.');
      return _localReports(uri, user, shop);
    }
    return null;
  }
}
