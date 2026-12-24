part of 'native_database_bridge.dart';

extension LocalPortalCatalog on NativeDatabaseBridge {
  Future<List<Map<String, dynamic>>> _localProducts(String merchant) async {
    final categories = await _recordsById(merchant, 'CATEGORY');
    final records = await _recordsById(merchant, 'PRODUCT');
    final links = _groupBy(
      await _sql(
        'SELECT product_id,category_id FROM cached_catalog_product_categories WHERE merchant_id=?',
        [merchant],
      ),
      'product_id',
    );
    return [
      for (final row in await _sql(
        "SELECT * FROM cached_catalog_products WHERE merchant_id=? AND id NOT IN (SELECT entity_id FROM local_canonical_records WHERE merchant_id=? AND entity_type='PRODUCT' AND is_deleted=1) ORDER BY name",
        [merchant, merchant],
      ))
        {
          ...?records[row['id']],
          ...row,
          'is_active': row['is_active'] == 1,
          'category_ids': [
            for (final link in links[row['id']] ?? const [])
              link['category_id'],
          ],
          'category_names': [
            for (final link in links[row['id']] ?? const [])
              if (categories[link['category_id']] case final category?)
                category['name'],
          ],
        },
    ];
  }

  Future<List<Map<String, dynamic>>> _localVariants(
    String merchant, {
    String? product,
  }) async {
    final rows = await _sql(
      'SELECT * FROM cached_catalog_variants WHERE merchant_id=?${product == null ? '' : ' AND product_id=?'} ORDER BY name',
      [merchant, ?product],
    );
    final records = await _recordsById(merchant, 'VARIANT');
    final prices = await _activeLocalPrices(merchant);
    return [
      for (final row in rows)
        {
          ...?records[row['id']],
          ...row,
          'is_stock_tracked': row['is_stock_tracked'] == 1,
          'price': prices[row['id']] ?? '0',
          // A price of zero is a decision; a missing price is not.
          'has_price': prices.containsKey(row['id']),
        },
    ];
  }

  /// The current retail price of every variant that has one.
  Future<Map<String, String>> _activeLocalPrices(String merchant) async {
    final retail = (await _records(
      merchant,
      'PRICE_LIST',
    )).where((p) => p['code'] == 'RETAIL').firstOrNull;
    if (retail == null) return {};
    final now = DateTime.now().toUtc();
    final current = <String, Map<String, dynamic>>{};
    for (final price in await _records(merchant, 'PRODUCT_PRICE')) {
      if (price['price_list_id'] != retail['id'] ||
          price['amount'] == null ||
          DateTime.parse(price['valid_from'].toString()).isAfter(now) ||
          (price['valid_until'] != null &&
              !DateTime.parse(price['valid_until'].toString()).isAfter(now))) {
        continue;
      }
      final variant = price['variant_id'].toString();
      final newest = current[variant];
      if (newest == null ||
          price['valid_from'].toString().compareTo(
                newest['valid_from'].toString(),
              ) >
              0) {
        current[variant] = price;
      }
    }
    return {
      for (final entry in current.entries)
        entry.key: entry.value['amount'].toString(),
    };
  }

  Future<void> _saveLocalVariant(
    String merchant,
    Map<String, dynamic> value,
  ) async {
    final product = _required(value, 'product_id');
    if ((await _sql(
          'SELECT id FROM cached_catalog_products WHERE id=? AND merchant_id=?',
          [product, merchant],
        )).isEmpty ||
        await _record(merchant, 'PRODUCT', product) == null) {
      throw StateError('Product not found.');
    }
    var unit = value['base_unit_id']?.toString() ?? '';
    if (unit.isEmpty) {
      unit =
          (await _sql(
                'SELECT id FROM local_measurement_units WHERE merchant_id=? ORDER BY created_at LIMIT 1',
                [merchant],
              )).first['id']
              as String;
    }
    if ((await _sql(
      'SELECT id FROM local_measurement_units WHERE merchant_id=? AND id=?',
      [merchant, unit],
    )).isEmpty) {
      throw StateError('Unit not found.');
    }
    final id = _required(value, 'id');
    if ((await _sql(
      'SELECT id FROM cached_catalog_variants WHERE id=? AND merchant_id<>?',
      [id, merchant],
    )).isNotEmpty) {
      throw StateError('Variant belongs to another merchant.');
    }
    final given = [value['price'], value['sell_price']]
        .map((amount) => amount?.toString().trim() ?? '')
        .where((amount) => amount.isNotEmpty)
        .firstOrNull;
    final price = given ?? '0';
    _moneyMinor(price);
    final existing = await _sql(
      'SELECT * FROM cached_catalog_variants WHERE merchant_id=? AND id=?',
      [merchant, id],
    );
    await _db
        .into(_db.cachedCatalogVariants)
        .insertOnConflictUpdate(
          CachedCatalogVariantsCompanion.insert(
            id: id,
            merchantId: merchant,
            productId: product,
            sku: value['sku']?.toString().isNotEmpty == true
                ? value['sku'].toString()
                : 'OPT-${id.replaceAll('-', '')}',
            barcode: Value(value['barcode']?.toString()),
            name: _required(value, 'name'),
            baseUnitId: unit,
            unitOfMeasure: value['unit_of_measure']?.toString() ?? 'pcs',
            isStockTracked: Value(value['is_stock_tracked'] == true),
            quantityOnHand: Value(
              existing.isEmpty
                  ? '0'
                  : existing.single['quantity_on_hand']?.toString() ?? '0',
            ),
            price: Value(
              existing.isNotEmpty &&
                      !value.containsKey('price') &&
                      !value.containsKey('sell_price')
                  ? existing.single['price']?.toString() ?? '0'
                  : price,
            ),
            updatedAt: DateTime.now().toUtc().toIso8601String(),
          ),
        );
    await _putRecord(merchant, 'VARIANT', {...value, 'base_unit_id': unit});
    // Without a price the item stays unpriced and cannot be sold yet.
    if (existing.isEmpty && given != null) {
      final retail = (await _records(
        merchant,
        'PRICE_LIST',
      )).where((p) => p['code'] == 'RETAIL').firstOrNull;
      if (retail != null) {
        await _putRecord(merchant, 'PRODUCT_PRICE', {
          'id': NativeDatabaseBridge._uuid.v4(),
          'price_list_id': retail['id'],
          'variant_id': id,
          'amount': price,
          'valid_from': DateTime.now().toUtc().toIso8601String(),
        });
      }
    }
  }

  Future<Map<String, dynamic>?> _catalogRequest(
    Uri uri,
    String method,
    Map<String, dynamic> body,
    Map<String, dynamic> user,
    String? shop,
  ) async {
    final merchant = user['merchant_id'] as String;
    final path = uri.path;
    final segments = uri.pathSegments;
    final relation = await _catalogRelationsRequest(
      uri,
      method,
      body,
      user,
      shop,
    );
    if (relation != null) return relation;
    if (path == '/catalog/products' ||
        (segments.length == 3 && path.startsWith('/catalog/products/'))) {
      final id = segments.length == 3
          ? segments[2]
          : body['id']?.toString() ?? NativeDatabaseBridge._uuid.v4();
      final products = await _localProducts(merchant);
      final current = products.where((p) => p['id'] == id).firstOrNull;
      if (method == 'GET') {
        return segments.length == 3
            ? _envelope(current ?? (throw StateError('Product not found.')))
            : _page(products, uri);
      }
      _permission(user, 'tenant.write', ownerOnly: true);
      if (!['POST', 'PATCH', 'DELETE'].contains(method)) {
        throw StateError('Unsupported product action.');
      }
      if (method != 'POST' && current == null) {
        throw StateError('Product not found.');
      }
      if (method == 'POST' && current != null) {
        throw StateError('Product already exists.');
      }
      if (method == 'DELETE') {
        final variants = await _localVariants(merchant, product: id);
        if (variants.any(
          (v) =>
              (double.tryParse(v['quantity_on_hand']?.toString() ?? '0') ??
                  0) !=
              0,
        )) {
          throw StateError(
            'Reduce stock to zero before deleting this product.',
          );
        }
        await _db.transaction(() async {
          await (_db.update(_db.cachedCatalogProducts)
                ..where((t) => t.id.equals(id) & t.merchantId.equals(merchant)))
              .write(
                const CachedCatalogProductsCompanion(isActive: Value(false)),
              );
          await _auditLocal(user, 'DELETE', 'PRODUCT', id);
          await (_db.update(_db.localCanonicalRecords)..where(
                (t) =>
                    t.merchantId.equals(merchant) &
                    t.entityType.equals('PRODUCT') &
                    t.entityId.equals(id),
              ))
              .write(
                const LocalCanonicalRecordsCompanion(isDeleted: Value(true)),
              );
        });
        return _envelope(null);
      }
      final next = {...?current, ...body, 'id': id};
      _required(next, 'name');
      if ((await _sql(
        'SELECT id FROM cached_catalog_products WHERE id=? AND merchant_id<>?',
        [id, merchant],
      )).isNotEmpty) {
        throw StateError('Product belongs to another merchant.');
      }
      await _db.transaction(() async {
        for (final category in next['category_ids'] as List? ?? []) {
          if (await _record(merchant, 'CATEGORY', category.toString()) ==
              null) {
            throw StateError('Category not found.');
          }
        }
        if (next['brand_id'] != null &&
            next['brand_id'] != '' &&
            await _record(merchant, 'BRAND', next['brand_id'].toString()) ==
                null) {
          throw StateError('Brand not found.');
        }
        await _db
            .into(_db.cachedCatalogProducts)
            .insertOnConflictUpdate(
              CachedCatalogProductsCompanion.insert(
                id: id,
                merchantId: merchant,
                name: next['name'].toString(),
                productType: next['product_type']?.toString() ?? 'PHYSICAL',
                isActive: Value(next['is_active'] != false),
                updatedAt: DateTime.now().toUtc().toIso8601String(),
              ),
            );
        await _putRecord(merchant, 'PRODUCT', next);
        await (_db.delete(_db.cachedCatalogProductCategories)..where(
              (t) => t.merchantId.equals(merchant) & t.productId.equals(id),
            ))
            .go();
        for (final category in next['category_ids'] as List? ?? []) {
          await _db
              .into(_db.cachedCatalogProductCategories)
              .insert(
                CachedCatalogProductCategoriesCompanion.insert(
                  merchantId: merchant,
                  productId: id,
                  categoryId: category.toString(),
                ),
              );
        }
        if (method == 'POST' && body['standard_variant'] is Map) {
          final standard = Map<String, dynamic>.from(
            body['standard_variant'] as Map,
          );
          await _saveLocalVariant(merchant, {
            ...standard,
            'id': NativeDatabaseBridge._uuid.v4(),
            'product_id': id,
            'sku': 'STD-${id.replaceAll('-', '')}',
            'name': next['name'],
            'barcode': body['barcode'],
            'price': body['sell_price'] ?? standard['sell_price'],
          });
        }
        if (method == 'PATCH') {
          final standard = (await _localVariants(merchant, product: id))
              .where((v) => v['sku'] == 'STD-${id.replaceAll('-', '')}')
              .firstOrNull;
          if (standard != null) {
            await _saveLocalVariant(merchant, {
              ...standard,
              'name': next['name'],
              if (body.containsKey('barcode')) 'barcode': body['barcode'],
            });
          }
        }
        await _auditLocal(user, method, 'PRODUCT', id);
      });
      return _envelope(
        (await _localProducts(merchant)).where((p) => p['id'] == id).first,
      );
    }
    if ((segments.length == 4 &&
            segments[0] == 'catalog' &&
            segments[1] == 'products' &&
            segments[3] == 'variants') ||
        (segments.length == 3 && path.startsWith('/catalog/variants/'))) {
      final creating = segments.length == 4;
      final id = creating
          ? body['id']?.toString() ?? NativeDatabaseBridge._uuid.v4()
          : segments[2];
      final variants = await _localVariants(
        merchant,
        product: creating ? segments[2] : null,
      );
      final current = variants.where((v) => v['id'] == id).firstOrNull;
      if (method == 'GET') {
        return creating
            ? _page(variants, uri)
            : _envelope(current ?? (throw StateError('Variant not found.')));
      }
      _permission(user, 'tenant.write', ownerOnly: true);
      if (method == 'DELETE') {
        if (current == null) throw StateError('Variant not found.');
        if ((double.tryParse(current['quantity_on_hand']?.toString() ?? '0') ??
                    0) !=
                0 ||
            (await _sql(
              'SELECT id FROM local_order_lines WHERE merchant_id=? AND variant_id=? LIMIT 1',
              [merchant, id],
            )).isNotEmpty) {
          throw StateError('This variant has stock or transaction references.');
        }
        await (_db.delete(
          _db.cachedCatalogVariants,
        )..where((t) => t.merchantId.equals(merchant) & t.id.equals(id))).go();
        return _envelope(null);
      }
      if (method != 'POST' && method != 'PATCH') {
        throw StateError('Unsupported variant action.');
      }
      if (method == 'PATCH' && current == null) {
        throw StateError('Variant not found.');
      }
      await _db.transaction(() async {
        await _saveLocalVariant(merchant, {
          ...?current,
          ...body,
          'id': id,
          'product_id': creating ? segments[2] : current!['product_id'],
        });
        await _auditLocal(user, method, 'VARIANT', id);
      });
      return _envelope(
        (await _localVariants(merchant)).firstWhere((v) => v['id'] == id),
      );
    }
    if (path == '/units' ||
        (segments.firstOrNull == 'units' && segments.length == 2)) {
      final rows = [
        for (final row in await _sql(
          'SELECT * FROM local_measurement_units WHERE merchant_id=?',
          [merchant],
        ))
          {
            ...row,
            'is_active': row['is_active'] == 1,
            'allows_decimal': row['allows_decimal'] == 1,
          },
      ];
      if (method == 'GET') return _page(rows, uri);
      _permission(user, 'tenant.write', ownerOnly: true);
      final id = segments.length == 2
          ? segments[1]
          : body['id']?.toString() ?? NativeDatabaseBridge._uuid.v4();
      final current = rows.where((v) => v['id'] == id).firstOrNull;
      if (method != 'POST' && current == null) {
        throw StateError('Unit not found.');
      }
      if (method == 'DELETE') {
        if ((await _sql(
          'SELECT id FROM cached_catalog_variants WHERE merchant_id=? AND base_unit_id=?',
          [merchant, id],
        )).isNotEmpty) {
          throw StateError('Unit is used by variants.');
        }
        await (_db.delete(
          _db.localMeasurementUnits,
        )..where((t) => t.merchantId.equals(merchant) & t.id.equals(id))).go();
        return _envelope(null);
      }
      final next = {...?current, ...body, 'id': id};
      if ((await _sql(
        'SELECT id FROM local_measurement_units WHERE id=? AND merchant_id<>?',
        [id, merchant],
      )).isNotEmpty) {
        throw StateError('Unit belongs to another merchant.');
      }
      await _db
          .into(_db.localMeasurementUnits)
          .insertOnConflictUpdate(
            LocalMeasurementUnitsCompanion.insert(
              id: id,
              merchantId: merchant,
              code: _required(next, 'code'),
              name: _required(next, 'name'),
              symbol: Value(next['symbol']?.toString()),
              dimensionCode: next['dimension_code']?.toString() ?? 'COUNT',
              allowsDecimal: Value(next['allows_decimal'] == true),
              isActive: Value(next['is_active'] != false),
              createdAt: DateTime.now().toUtc().toIso8601String(),
            ),
          );
      return _envelope(next);
    }
    if (segments.length == 4 &&
        segments[0] == 'pricing' &&
        segments[1] == 'price-lists' &&
        segments[3] == 'prices') {
      final list = await _record(merchant, 'PRICE_LIST', segments[2]);
      if (list == null) throw StateError('Price list not found.');
      final prices = (await _records(
        merchant,
        'PRODUCT_PRICE',
      )).where((p) => p['price_list_id'] == segments[2]).toList();
      if (method == 'GET') return _page(prices, uri);
      _permission(user, 'tenant.write', ownerOnly: true);
      final variant = _required(body, 'variant_id');
      final variants = await _localVariants(merchant);
      if (!variants.any((v) => v['id'] == variant)) {
        throw StateError('Variant not found.');
      }
      _moneyMinor(_required(body, 'amount'));
      final validFrom =
          body['valid_from']?.toString() ??
          DateTime.now().toUtc().toIso8601String();
      DateTime.parse(validFrom);
      if (body['valid_until'] != null &&
          !DateTime.parse(
            body['valid_until'].toString(),
          ).isAfter(DateTime.parse(validFrom))) {
        throw StateError('Price end must follow its start.');
      }
      final id =
          body['sync_id']?.toString() ??
          body['id']?.toString() ??
          sha256
              .convert(
                utf8.encode('$merchant:${segments[2]}:$variant:$validFrom'),
              )
              .toString();
      final next = {
        ...body,
        'id': id,
        'price_list_id': segments[2],
        'valid_from': validFrom,
      };
      await _db.transaction(() async {
        await _putRecord(merchant, 'PRODUCT_PRICE', next);
        if (list['is_default'] == true || list['code'] == 'RETAIL') {
          await (_db.update(_db.cachedCatalogVariants)..where(
                (t) => t.merchantId.equals(merchant) & t.id.equals(variant),
              ))
              .write(
                CachedCatalogVariantsCompanion(
                  price: Value(body['amount'].toString()),
                ),
              );
        }
      });
      return _envelope(next);
    }
    final collections = {
      '/catalog/categories': 'CATEGORY',
      '/catalog/brands': 'BRAND',
      '/catalog/attributes': 'ATTRIBUTE',
      '/unit-conversions': 'CONVERSION',
      '/pricing/price-lists': 'PRICE_LIST',
      '/deliveries': 'DELIVERY',
      '/payment-types': 'PAYMENT_TYPE',
      '/promotions': 'PROMOTION',
      '/custom-themes': 'CUSTOM_THEME',
      '/customers': 'CUSTOMER',
    };
    for (final entry in collections.entries) {
      if (path != entry.key && !path.startsWith('${entry.key}/')) continue;
      final suffix = path.substring(entry.key.length);
      if (suffix.substring(suffix.isEmpty ? 0 : 1).contains('/')) continue;
      final type = entry.value;
      final id = suffix.isNotEmpty
          ? Uri.decodeComponent(suffix.substring(1))
          : body['id']?.toString() ?? NativeDatabaseBridge._uuid.v4();
      var rows = await _records(merchant, type);
      if (type == 'DELIVERY') {
        rows = rows.where((r) => r['shop_id'] == shop).toList();
      }
      if (method == 'GET') {
        if (uri.queryParameters['active_only'] == 'true' ||
            uri.queryParameters['filter'] == 'is_active:true') {
          rows = rows.where((r) => r['is_active'] == true).toList();
        }
        if (type == 'PROMOTION') {
          final scopes = _groupBy(
            await _records(merchant, 'PROMOTION_SCOPE'),
            'promotion_id',
          );
          rows = [
            for (final row in rows)
              {
                ...row,
                'products': [
                  for (final scope in scopes[row['id']] ?? const [])
                    {
                      'product_id': scope['product_id'],
                      if (scope['variant_id'] != null)
                        'variant_id': scope['variant_id'],
                    },
                ],
              },
          ];
        }
        if (type == 'ATTRIBUTE') {
          rows = [
            for (final row in rows)
              {...row, 'options': row['options'] ?? <Object>[]},
          ];
        }
        return suffix.isEmpty
            ? _page(rows, uri)
            : _envelope(
                rows.where((r) => r['id'] == id).firstOrNull ??
                    (throw StateError('Record not found.')),
              );
      }
      _permission(user, 'tenant.write', ownerOnly: true);
      final current = rows.where((r) => r['id'] == id).firstOrNull;
      if (method != 'POST' && current == null) {
        throw StateError('Record not found.');
      }
      if (method == 'DELETE') {
        if (type == 'PRICE_LIST' &&
            (await _records(
              merchant,
              'PRODUCT_PRICE',
            )).any((p) => p['price_list_id'] == id)) {
          throw StateError('Remove this price list’s prices first.');
        }
        if (type == 'CATEGORY' &&
            ((await _sql(
                  'SELECT product_id FROM cached_catalog_product_categories WHERE merchant_id=? AND category_id=? LIMIT 1',
                  [merchant, id],
                )).isNotEmpty ||
                rows.any((r) => r['parent_category_id'] == id))) {
          throw StateError('Category is in use.');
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
      if (!['POST', 'PATCH'].contains(method)) {
        throw StateError('Unsupported record action.');
      }
      final now = DateTime.now().toUtc().toIso8601String();
      final next = {
        'is_active': true,
        'created_at': now,
        ...?current,
        ...body,
        'id': id,
        'merchant_id': merchant,
        'updated_at': now,
        if (type == 'DELIVERY') 'shop_id': shop,
      };
      if (type == 'CUSTOMER') {
        next['display_name'] = next['display_name'] ?? '';
        next['order_count'] ??= 0;
        next['repair_count'] ??= 0;
      }
      if (type == 'PROMOTION') {
        next['redemption_count'] ??= 0;
        next['minimum_subtotal'] ??= '0';
        _moneyMinor(next['minimum_subtotal'].toString());
        final value = _moneyMinor(_required(next, 'value'));
        if (!['PERCENTAGE', 'FIXED_AMOUNT'].contains(next['promotion_type'])) {
          throw StateError('Unsupported promotion type.');
        }
        if (next['promotion_type'] == 'PERCENTAGE' &&
            value > BigInt.from(10000)) {
          throw StateError('A percentage discount cannot exceed 100%.');
        }
      }
      if ([
        'CATEGORY',
        'BRAND',
        'DELIVERY',
        'PAYMENT_TYPE',
        'PROMOTION',
      ].contains(type)) {
        _required(next, 'name');
      }
      if (type == 'CATEGORY') {
        next['sort_order'] ??= 0;
        final parent = next['parent_category_id'];
        final seen = <String>{id};
        var cursor = parent?.toString();
        while (cursor != null && cursor.isNotEmpty) {
          if (!seen.add(cursor)) {
            throw StateError('Category hierarchy cannot contain a cycle.');
          }
          final record = await _record(merchant, type, cursor);
          if (record == null) throw StateError('Parent category not found.');
          cursor = record['parent_category_id']?.toString();
        }
      }
      await _db.transaction(() async {
        await _putRecord(merchant, type, next);
        await _auditLocal(
          user,
          method,
          type,
          id,
          shop: type == 'DELIVERY' ? shop : null,
        );
      });
      return _envelope(next);
    }
    if (path == '/payment-type-categories' && method == 'GET') {
      return _envelope([
        {'code': 'CASH', 'name': 'Cash', 'is_available': true},
      ]);
    }
    return null;
  }
}
