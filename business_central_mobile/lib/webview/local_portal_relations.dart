part of 'native_database_bridge.dart';

extension LocalPortalRelations on NativeDatabaseBridge {
  Future<Map<String, dynamic>?> _catalogRelationsRequest(
    Uri uri,
    String method,
    Map<String, dynamic> body,
    Map<String, dynamic> user,
    String? shop,
  ) async {
    final parts = uri.pathSegments;
    final merchant = user['merchant_id'] as String;
    if (uri.path == '/pricing/prices') {
      _permission(user, 'tenant.write', ownerOnly: true);
      final list = _required(body, 'price_list_id');
      final variant = _required(body, 'variant_id');
      if (method == 'DELETE') {
        final prices = (await _records(merchant, 'PRODUCT_PRICE'))
            .where(
              (p) =>
                  p['price_list_id'] == list &&
                  p['variant_id'] == variant &&
                  p['valid_from'] == body['valid_from'],
            )
            .toList();
        if (prices.isEmpty) throw StateError('Price not found.');
        await _db.transaction(() async {
          for (final price in prices) {
            await (_db.delete(_db.localCanonicalRecords)..where(
                  (t) =>
                      t.merchantId.equals(merchant) &
                      t.entityType.equals('PRODUCT_PRICE') &
                      t.entityId.equals(price['id'] as String),
                ))
                .go();
          }
          final remaining =
              (await _records(merchant, 'PRODUCT_PRICE'))
                  .where(
                    (p) =>
                        p['price_list_id'] == list &&
                        p['variant_id'] == variant,
                  )
                  .toList()
                ..sort(
                  (a, b) => b['valid_from'].toString().compareTo(
                    a['valid_from'].toString(),
                  ),
                );
          await (_db.update(_db.cachedCatalogVariants)..where(
                (t) => t.merchantId.equals(merchant) & t.id.equals(variant),
              ))
              .write(
                CachedCatalogVariantsCompanion(
                  price: Value(
                    remaining.firstOrNull?['amount']?.toString() ?? '0',
                  ),
                ),
              );
        });
        return _envelope(null);
      }
      return _catalogRequest(
        Uri.parse('/pricing/price-lists/$list/prices'),
        method,
        body,
        user,
        shop,
      );
    }
    if ((parts.length == 4 &&
            parts[0] == 'catalog' &&
            parts[1] == 'attributes' &&
            parts[3] == 'options') ||
        (parts.length == 3 &&
            parts[0] == 'catalog' &&
            parts[1] == 'attribute-options')) {
      _permission(user, 'tenant.write', ownerOnly: true);
      final creating = parts.length == 4;
      final id = creating
          ? body['id']?.toString() ?? NativeDatabaseBridge._uuid.v4()
          : parts[2];
      final attributes = await _records(merchant, 'ATTRIBUTE');
      final attribute = attributes
          .where(
            (a) => creating
                ? a['id'] == parts[2]
                : (a['options'] as List? ?? []).any(
                    (o) => (o as Map)['id'] == id,
                  ),
          )
          .firstOrNull;
      if (attribute == null) throw StateError('Attribute not found.');
      final options = (attribute['options'] as List? ?? [])
          .map((o) => Map<String, dynamic>.from(o as Map))
          .toList();
      final current = options.where((o) => o['id'] == id).firstOrNull;
      if (method != 'POST' && current == null) {
        throw StateError('Option not found.');
      }
      options.removeWhere((o) => o['id'] == id);
      final next = {
        ...?current,
        ...body,
        'id': id,
        'definition_id': attribute['id'],
        'position': body['position'] ?? 0,
      };
      if (method != 'DELETE') {
        _required(next, 'value');
        _required(next, 'label');
        options.add(next);
      }
      await _putRecord(merchant, 'ATTRIBUTE', {
        ...attribute,
        'options': options,
      });
      return _envelope(method == 'DELETE' ? null : next);
    }
    if (parts.firstOrNull == 'promotions' &&
        (parts.length == 3 ||
            parts.length == 2 && ['products', 'codes'].contains(parts[1]))) {
      final reading =
          parts.length == 3 &&
          ['products', 'codes'].contains(parts[2]) &&
          method == 'GET';
      final child = reading ? parts[2] : parts[1];
      if (!['products', 'codes'].contains(child)) return null;
      final type = child == 'products' ? 'PROMOTION_SCOPE' : 'PROMOTION_CODE';
      final rows = await _records(merchant, type);
      final promotion = reading ? parts[1] : body['promotion_id']?.toString();
      if (reading) {
        return _page(
          rows.where((r) => r['promotion_id'] == promotion).toList(),
          uri,
        );
      }
      _permission(user, 'tenant.write', ownerOnly: true);
      final id = parts.length == 3
          ? parts[2]
          : body['id']?.toString() ?? NativeDatabaseBridge._uuid.v4();
      if (method == 'DELETE') {
        if (!rows.any((r) => r['id'] == id)) {
          throw StateError('Promotion child not found.');
        }
        await (_db.delete(_db.localCanonicalRecords)..where(
              (t) =>
                  t.merchantId.equals(merchant) &
                  t.entityType.equals(type) &
                  t.entityId.equals(id),
            ))
            .go();
        return _envelope(null);
      }
      if (method != 'POST' ||
          promotion == null ||
          await _record(merchant, 'PROMOTION', promotion) == null) {
        throw StateError('Promotion not found.');
      }
      final next = {
        'redemption_count': 0,
        'is_active': true,
        ...body,
        'id': id,
      };
      if (child == 'products') {
        final product = await _record(
          merchant,
          'PRODUCT',
          _required(body, 'product_id'),
        );
        if (product == null) throw StateError('Product not found.');
        next['product_name'] = product['name'];
      } else {
        final code = _required(body, 'code');
        if (rows.any((r) => r['code'] == code)) {
          throw StateError('Promotion code already exists.');
        }
      }
      await _putRecord(merchant, type, next);
      return _envelope(next);
    }
    return null;
  }
}
