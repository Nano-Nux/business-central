part of 'native_database_bridge.dart';

extension LocalPortalConversions on NativeDatabaseBridge {
  Future<Map<String, dynamic>?> _conversionRequest(
    Uri uri,
    String method,
    Map<String, dynamic> body,
    Map<String, dynamic> actor,
    String? shop,
  ) async {
    if (!uri.path.startsWith('/inventory/stock-conversion')) return null;
    final merchant = actor['merchant_id'] as String;
    final rules = await _records(merchant, 'STOCK_CONVERSION_RULE');
    if (uri.path == '/inventory/stock-conversion-rules') {
      if (method == 'GET') return _page(rules, uri);
      _permission(actor, 'tenant.write', ownerOnly: true);
      if (method != 'POST') throw StateError('Unsupported pack setup action.');
      final sourceId = _required(body, 'source_variant_id');
      final destinationId = _required(body, 'destination_variant_id');
      final variants = await _localVariants(merchant);
      final source = variants.where((v) => v['id'] == sourceId).firstOrNull;
      final destination = variants
          .where((v) => v['id'] == destinationId)
          .firstOrNull;
      final ratio = int.tryParse(body['destination_quantity'].toString());
      if (source == null ||
          destination == null ||
          sourceId == destinationId ||
          source['product_id'] != destination['product_id'] ||
          source['is_stock_tracked'] != true ||
          destination['is_stock_tracked'] != true ||
          ratio == null ||
          ratio < 1 ||
          ratio > 1000000) {
        throw StateError(
          'Choose two stock-tracked options of the same product and a valid whole pack ratio.',
        );
      }
      if (rules.any(
        (r) =>
            r['source_variant_id'] == sourceId &&
            r['destination_variant_id'] == destinationId,
      )) {
        throw StateError('This pack rule already exists.');
      }
      await _requirePackVariants(merchant, [sourceId, destinationId]);
      final product = (await _record(
        merchant,
        'PRODUCT',
        source['product_id'] as String,
      ))!;
      final rule = {
        ...body,
        'id': NativeDatabaseBridge._uuid.v4(),
        'product_id': product['id'],
        'product_name': product['name'],
        'source_variant_name': source['name'],
        'source_sku': source['sku'],
        'destination_variant_name': destination['name'],
        'destination_sku': destination['sku'],
        'destination_quantity': ratio,
        'is_active': true,
      };
      await _db.transaction(() async {
        await _putRecord(merchant, 'STOCK_CONVERSION_RULE', rule);
        await _auditLocal(
          actor,
          'CREATE',
          'STOCK_CONVERSION_RULE',
          rule['id'] as String,
        );
      });
      return _envelope(rule);
    }
    if (shop == null) throw StateError('Select a shop.');
    if (uri.path == '/inventory/stock-conversions' && method == 'GET') {
      return _page(
        (await _records(
          merchant,
          'INVENTORY_TRANSFORMATION',
        )).where((r) => r['shop_id'] == shop).toList(),
        uri,
      );
    }
    final preview =
        uri.path == '/inventory/stock-conversions/preview' && method == 'GET';
    if (!preview &&
        !(uri.path == '/inventory/stock-conversions' && method == 'POST')) {
      throw StateError('Unsupported stock conversion action.');
    }
    _permission(actor, preview ? 'tenant.read' : 'tenant.write');
    final parameters = preview ? uri.queryParameters : body;
    final ruleId = parameters['rule_id']?.toString();
    final rule = rules
        .where((r) => r['id'] == ruleId && r['is_active'] == true)
        .firstOrNull;
    final locationId = parameters['location_id']?.toString();
    final quantity = int.tryParse(parameters['quantity'].toString());
    if (rule == null ||
        quantity == null ||
        quantity < 1 ||
        quantity > 1000000 ||
        (await _sql(
          'SELECT id FROM locations WHERE merchant_id=? AND shop_id=? AND id=? AND is_active=1',
          [merchant, shop, locationId],
        )).isEmpty) {
      throw StateError(
        'Choose an active pack rule, shop location and positive whole quantity.',
      );
    }
    final sourceId = rule['source_variant_id'] as String;
    final destinationId = rule['destination_variant_id'] as String;
    final produced = quantity * (rule['destination_quantity'] as int);
    return _db.transaction(() async {
      final key = preview ? '' : _required(body, 'idempotency_key');
      final marker = 'local-conversion:$merchant:$shop:$key';
      final hash = sha256.convert(utf8.encode(jsonEncode(body))).toString();
      final previous = preview ? null : await _getSetting({'key': marker});
      if (previous != null) {
        final saved = jsonDecode(previous) as Map<String, dynamic>;
        if (saved['hash'] != hash) {
          throw StateError('Stock conversion idempotency conflict.');
        }
        return _envelope(saved['result']);
      }
      await _requirePackVariants(merchant, [sourceId, destinationId]);
      final sourceBefore = await _shopBalance(merchant, shop, sourceId);
      final destinationBefore = await _shopBalance(
        merchant,
        shop,
        destinationId,
      );
      if (sourceBefore < quantity) {
        throw StateError('Insufficient source stock.');
      }
      final result = {
        'id': NativeDatabaseBridge._uuid.v4(),
        'rule_id': ruleId,
        'shop_id': shop,
        'location_id': locationId,
        'source_quantity': quantity,
        'destination_quantity': produced,
        'source_before': '$sourceBefore',
        'source_after': '${sourceBefore - quantity}',
        'destination_before': '$destinationBefore',
        'destination_after': '${destinationBefore + produced}',
        'applied_at': DateTime.now().toUtc().toIso8601String(),
      };
      if (preview) return _envelope(result);
      final outId = NativeDatabaseBridge._uuid.v4();
      final inId = NativeDatabaseBridge._uuid.v4();
      final cost = await _consumeLocalCost(
        merchant,
        shop,
        sourceId,
        quantity.toDouble(),
        outId,
      );
      final now = result['applied_at'] as String;
      for (final outgoing in [true, false]) {
        await _db
            .into(_db.localInventoryMovements)
            .insert(
              LocalInventoryMovementsCompanion.insert(
                id: outgoing ? outId : inId,
                merchantId: merchant,
                shopId: shop,
                variantId: outgoing ? sourceId : destinationId,
                movementType: outgoing ? 'CONVERSION_OUT' : 'CONVERSION_IN',
                sourceLocationId: Value(outgoing ? locationId : null),
                destinationLocationId: Value(outgoing ? null : locationId),
                quantity: outgoing ? '-$quantity' : '$produced',
                totalCost: _moneyText(cost),
                eventKey: 'conversion:$key:${outgoing ? 'out' : 'in'}',
                occurredAt: now,
                createdAt: now,
              ),
            );
        final variantId = outgoing ? sourceId : destinationId;
        final variant = (await _sql(
          'SELECT quantity_on_hand FROM cached_catalog_variants WHERE merchant_id=? AND id=?',
          [merchant, variantId],
        )).single;
        final old = double.parse(
          variant['quantity_on_hand']?.toString() ?? '0',
        );
        await (_db.update(_db.cachedCatalogVariants)..where(
              (t) => t.merchantId.equals(merchant) & t.id.equals(variantId),
            ))
            .write(
              CachedCatalogVariantsCompanion(
                quantityOnHand: Value(
                  '${old + (outgoing ? -quantity : produced)}',
                ),
              ),
            );
      }
      final micro = _roundedDivide(
        cost * BigInt.from(10000),
        BigInt.from(produced),
      );
      final digits = micro.toString().padLeft(7, '0');
      final unitCost =
          '${digits.substring(0, digits.length - 6)}.${digits.substring(digits.length - 6)}';
      await _db
          .into(_db.localInventoryCostLayers)
          .insert(
            LocalInventoryCostLayersCompanion.insert(
              id: NativeDatabaseBridge._uuid.v4(),
              merchantId: merchant,
              variantId: destinationId,
              locationId: locationId!,
              receiptMovementId: inId,
              quantityReceived: '$produced',
              quantityRemaining: '$produced',
              unitCost: unitCost,
              createdAt: now,
            ),
          );
      await _putRecord(merchant, 'INVENTORY_TRANSFORMATION', result);
      await _saveSetting({
        'key': marker,
        'value': jsonEncode({'hash': hash, 'result': result}),
      });
      await _auditLocal(
        actor,
        'CONVERT',
        'INVENTORY_TRANSFORMATION',
        result['id'] as String,
        shop: shop,
      );
      return _envelope(result);
    });
  }
}
