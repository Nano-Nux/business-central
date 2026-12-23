part of 'native_database_bridge.dart';

extension LocalPortalAssets on NativeDatabaseBridge {
  Future<void> _validateSaleAsset(
    String merchant,
    String shop,
    String variant,
    String? assetId,
    int quantity,
  ) async {
    final policy = await _record(merchant, 'INVENTORY_POLICY', variant);
    if (_serialized(policy) && assetId == null) {
      throw StateError('Select or scan a specific stock asset for this item.');
    }
    if (assetId == null) return;
    final asset = await _record(merchant, 'ASSET', assetId);
    final stockTracked =
        (await _sql(
          'SELECT is_stock_tracked FROM cached_catalog_variants WHERE merchant_id=? AND id=?',
          [merchant, variant],
        )).firstOrNull?['is_stock_tracked'] ==
        1;
    if (quantity != 1 ||
        !stockTracked ||
        asset == null ||
        asset['variant_id'] != variant ||
        asset['shop_id'] != shop ||
        asset['status'] != 'ACTIVE') {
      throw StateError(
        'This stock asset is unavailable or requires quantity one.',
      );
    }
    if (policy?['track_serials'] == true && asset['serial_id'] == null) {
      throw StateError('Serial traceability is missing for this asset.');
    }
  }

  Future<void> _recordAssetSale(
    String merchant,
    String shop,
    String order,
    String line,
    String movement,
    String assetId,
  ) async {
    final asset = (await _record(merchant, 'ASSET', assetId))!;
    await _validateSaleAsset(
      merchant,
      shop,
      asset['variant_id'] as String,
      assetId,
      1,
    );
    await _putRecord(merchant, 'ASSET', {
      ...asset,
      'status': 'SOLD',
      'last_location_id': asset['location_id'],
      'location_id': null,
      'order_line_id': line,
    });
    await _putRecord(merchant, 'ORDER_LINE_ASSET', {
      'id': line,
      'order_id': order,
      'asset_id': assetId,
    });
    await _putRecord(merchant, 'MOVEMENT_ASSET', {
      'id': NativeDatabaseBridge._uuid.v4(),
      'movement_id': movement,
      'asset_id': assetId,
    });
    if (asset['serial_id'] != null) {
      final serial = (await _record(
        merchant,
        'INVENTORY_SERIAL',
        asset['serial_id'] as String,
      ))!;
      await _putRecord(merchant, 'INVENTORY_SERIAL', {
        ...serial,
        'status': 'SOLD',
        'location_id': null,
      });
      await _putRecord(merchant, 'MOVEMENT_SERIAL', {
        'id': NativeDatabaseBridge._uuid.v4(),
        'movement_id': movement,
        'serial_id': serial['id'],
      });
    }
  }

  Future<void> _releaseAssetLine(String merchant, String line) async {
    final link = await _record(merchant, 'ORDER_LINE_ASSET', line);
    if (link == null) return;
    final asset = await _record(merchant, 'ASSET', link['asset_id'] as String);
    if (asset == null ||
        asset['status'] != 'SOLD' ||
        asset['order_line_id'] != line) {
      throw StateError('The stock asset cannot be restored from this sale.');
    }
    await _putRecord(merchant, 'ASSET', {
      ...asset,
      'status': 'ACTIVE',
      'location_id': asset['last_location_id'],
      'order_line_id': null,
    });
    if (asset['serial_id'] != null) {
      final serial = (await _record(
        merchant,
        'INVENTORY_SERIAL',
        asset['serial_id'] as String,
      ))!;
      await _putRecord(merchant, 'INVENTORY_SERIAL', {
        ...serial,
        'status': 'AVAILABLE',
        'location_id': asset['last_location_id'],
      });
    }
    await _removeRecord(merchant, 'ORDER_LINE_ASSET', line);
  }

  bool _serialized(Map<String, dynamic>? policy) =>
      policy?['track_serials'] == true ||
      policy?['track_unique_assets'] == true;

  Future<void> _requireSerialTraceability(
    String merchant,
    String variantId,
    Iterable<Map<String, dynamic>> assets,
  ) async {
    final seen = <String>{};
    for (final asset in assets.where((a) => a['status'] == 'ACTIVE')) {
      final serialId = asset['serial_id'];
      final serial = serialId is String && serialId.isNotEmpty
          ? await _record(merchant, 'INVENTORY_SERIAL', serialId)
          : null;
      if (serial == null ||
          !seen.add(serialId as String) ||
          serial['variant_id'] != variantId ||
          serial['location_id'] != asset['location_id'] ||
          serial['status'] != 'AVAILABLE' ||
          serial['serial_number'] is! String ||
          (serial['serial_number'] as String).trim().isEmpty ||
          serial['serial_number'] != asset['serial_number']) {
        throw StateError(
          'Existing stock must have complete serial traceability before enabling serial tracking.',
        );
      }
    }
  }

  Future<void> _requirePackVariants(
    String merchant,
    List<String> variants,
  ) async {
    for (final variant in variants) {
      final policy = await _record(merchant, 'INVENTORY_POLICY', variant);
      if (_serialized(policy) ||
          policy?['track_batches'] == true ||
          policy?['track_expiry'] == true ||
          policy?['allow_pack_breaking'] == false) {
        throw StateError(
          'Pack conversion requires variants without batch, serial or unique-asset tracking.',
        );
      }
    }
  }

  Future<List<Map<String, dynamic>>> _localAssets(
    String merchant,
    String? shop,
  ) async {
    final barcodes = await _records(merchant, 'BARCODE');
    final variants = await _localVariants(merchant);
    final products = await _localProducts(merchant);
    final locations = await _sql(
      'SELECT id,name,shop_id FROM locations WHERE merchant_id=?',
      [merchant],
    );
    final rows = <Map<String, dynamic>>[];
    for (final asset in await _records(merchant, 'ASSET')) {
      final location = locations
          .where(
            (l) =>
                l['id'] == (asset['location_id'] ?? asset['last_location_id']),
          )
          .firstOrNull;
      if (shop != null && location?['shop_id'] != shop) continue;
      final variant = variants
          .where((v) => v['id'] == asset['variant_id'])
          .firstOrNull;
      if (variant == null) continue;
      final product = products
          .where((p) => p['id'] == variant['product_id'])
          .firstOrNull;
      final codes =
          barcodes
              .where(
                (b) =>
                    b['target_type'] == 'ASSET' &&
                    b['target_id'] == asset['id'] &&
                    b['is_active'] == true,
              )
              .toList()
            ..sort(
              (a, b) => (b['is_primary'] == true ? 1 : 0).compareTo(
                a['is_primary'] == true ? 1 : 0,
              ),
            );
      rows.add({
        ...asset,
        'merchant_id': merchant,
        'shop_id': location?['shop_id'],
        'location_name': location?['name'],
        'product_name': product?['name'] ?? variant['name'],
        'variant_name': variant['name'],
        'sku': variant['sku'],
        'barcode': codes.firstOrNull?['code'],
        'barcode_id': codes.firstOrNull?['id'],
      });
    }
    return rows;
  }

  Future<Map<String, dynamic>> _assignLocalBarcode(
    String merchant,
    Map<String, dynamic> body,
    String? shop,
  ) async {
    final code = _required(body, 'code');
    final target = _required(body, 'target_id');
    final type = _required(body, 'target_type');
    if (!['PRODUCT', 'VARIANT', 'ASSET'].contains(type) || code.length > 255) {
      throw StateError('Invalid barcode target or code.');
    }
    final owner = await _record(merchant, type, target);
    if (owner == null) throw StateError('Barcode target not found.');
    if (type == 'ASSET' && shop != null && owner['shop_id'] != shop) {
      throw StateError('Stock asset belongs to another shop.');
    }
    final normalized = code.toLowerCase();
    final existing = await _records(merchant, 'BARCODE');
    if (existing.any(
      (b) => b['is_active'] == true && b['normalized_code'] == normalized,
    )) {
      throw StateError('Barcode is already assigned.');
    }
    final directProducts = await _localProducts(merchant);
    final directVariants = await _localVariants(merchant);
    if ([
      ...directProducts,
      ...directVariants,
    ].any((r) => r['barcode']?.toString().trim().toLowerCase() == normalized)) {
      throw StateError('Barcode is already assigned to a catalog item.');
    }
    if (body['is_primary'] != false) {
      for (final record in existing.where(
        (b) =>
            b['target_type'] == type &&
            b['target_id'] == target &&
            b['is_primary'] == true,
      )) {
        await _putRecord(merchant, 'BARCODE', {...record, 'is_primary': false});
      }
    }
    final barcode = {
      'id': NativeDatabaseBridge._uuid.v4(),
      'merchant_id': merchant,
      'code': code,
      'normalized_code': normalized,
      'target_type': type,
      'target_id': target,
      'is_primary': body['is_primary'] != false,
      'is_active': true,
      'created_at': DateTime.now().toUtc().toIso8601String(),
    };
    await _putRecord(merchant, 'BARCODE', barcode);
    return barcode;
  }

  Future<Map<String, dynamic>?> _assetRequest(
    Uri uri,
    String method,
    Map<String, dynamic> body,
    Map<String, dynamic> user,
    String? shop,
  ) async {
    final merchant = user['merchant_id'] as String;
    if (uri.path == '/inventory/assets' && method == 'GET') {
      return _page(await _localAssets(merchant, shop), uri);
    }
    if (uri.path == '/catalog/barcodes' && method == 'POST') {
      _permission(user, 'tenant.write', ownerOnly: true);
      return _db.transaction(
        () async => _envelope(await _assignLocalBarcode(merchant, body, shop)),
      );
    }
    if (uri.path.startsWith('/catalog/barcodes/') && method == 'DELETE') {
      _permission(user, 'tenant.write', ownerOnly: true);
      final id = uri.pathSegments.last;
      final barcode = await _record(merchant, 'BARCODE', id);
      if (barcode == null) throw StateError('Barcode not found.');
      if (barcode['target_type'] == 'ASSET') {
        final asset = await _record(
          merchant,
          'ASSET',
          barcode['target_id'].toString(),
        );
        if (asset == null || (shop != null && asset['shop_id'] != shop)) {
          throw StateError('Stock asset belongs to another shop.');
        }
      }
      await _removeRecord(merchant, 'BARCODE', id);
      return _envelope(null);
    }
    final policyRoute = RegExp(
      r'^/catalog/variants/([^/]+)/inventory-policy$',
    ).firstMatch(uri.path);
    if (policyRoute != null) {
      final variantId = policyRoute.group(1)!;
      final variant = (await _localVariants(
        merchant,
      )).where((v) => v['id'] == variantId).firstOrNull;
      if (variant == null) throw StateError('Variant not found.');
      final current = await _record(merchant, 'INVENTORY_POLICY', variantId);
      final next = <String, dynamic>{
        'id': variantId,
        'merchant_id': merchant,
        'variant_id': variantId,
        'track_batches': false,
        'track_expiry': false,
        'track_serials': false,
        'track_unique_assets': false,
        'track_reservations': false,
        'allow_unit_conversions': true,
        'allow_pack_breaking': true,
        'allow_multiple_barcodes': true,
        ...?current,
      };
      if (method == 'GET') return _envelope(next);
      _permission(user, 'tenant.write', ownerOnly: true);
      if (!['PUT', 'DELETE'].contains(method)) {
        throw StateError('Unsupported policy action.');
      }
      if (method == 'DELETE') {
        if ((await _localAssets(
          merchant,
          null,
        )).any((a) => a['variant_id'] == variantId)) {
          throw StateError(
            'Tracking cannot be removed while stock assets exist.',
          );
        }
        await _removeRecord(merchant, 'INVENTORY_POLICY', variantId);
        return _envelope(null);
      }
      for (final key in [
        'track_batches',
        'track_expiry',
        'track_serials',
        'track_unique_assets',
        'track_reservations',
        'allow_unit_conversions',
        'allow_pack_breaking',
        'allow_multiple_barcodes',
      ]) {
        if (body.containsKey(key)) {
          if (body[key] is! bool) {
            throw StateError('Inventory policy values must be boolean.');
          }
          next[key] = body[key];
        }
      }
      if (next['track_expiry'] == true && next['track_batches'] != true) {
        throw StateError('Expiry tracking requires batch tracking.');
      }
      if (next['allow_pack_breaking'] == true &&
          next['allow_unit_conversions'] != true) {
        throw StateError('Pack breaking requires unit conversions.');
      }
      final assets = (await _localAssets(
        merchant,
        null,
      )).where((a) => a['variant_id'] == variantId).toList();
      if ((!_serialized(next) && assets.isNotEmpty) ||
          (_serialized(next) &&
              double.parse(variant['quantity_on_hand'].toString()) !=
                  assets.where((a) => a['status'] == 'ACTIVE').length)) {
        throw StateError(
          'Existing stock must have complete per-unit traceability before changing tracking.',
        );
      }
      if (next['track_serials'] == true) {
        await _requireSerialTraceability(merchant, variantId, assets);
      }
      await _putRecord(merchant, 'INVENTORY_POLICY', next);
      return _envelope(next);
    }
    if (uri.path != '/inventory/serialized-receipts' || method != 'POST') {
      return null;
    }
    _permission(user, 'tenant.write', ownerOnly: true);
    if (shop == null) throw StateError('Select a shop.');
    final event = _required(body, 'event_key');
    if (event.length > 180 ||
        (body.containsKey('track_serials') && body['track_serials'] is! bool)) {
      throw StateError('Use a valid event key and serial tracking option.');
    }
    return _localCommand(
      merchant,
      'inventory.serialized',
      {...body, 'idempotency_key': event},
      () async {
        final variantId = _required(body, 'variant_id');
        final locationId = _required(body, 'destination_location_id');
        final originalCost = _required(body, 'unit_cost');
        _moneyMinor(originalCost);
        if (originalCost.split('.').first.length > 13) {
          throw StateError('Original cost is too large.');
        }
        final location = (await _sql(
          'SELECT * FROM locations WHERE merchant_id=? AND shop_id=? AND id=? AND is_active=1',
          [merchant, shop, locationId],
        )).firstOrNull;
        final variant = (await _localVariants(merchant))
            .where((v) => v['id'] == variantId && v['is_stock_tracked'] == true)
            .firstOrNull;
        if (location == null || variant == null) {
          throw StateError(
            'Select a stock-tracked variant and an active shop location.',
          );
        }
        final units = body['units'] as List? ?? [];
        if (units.isEmpty || units.length > 500) {
          throw StateError('Receive between one and 500 units at a time.');
        }
        final policy = await _record(merchant, 'INVENTORY_POLICY', variantId);
        if (policy?['track_batches'] == true ||
            policy?['track_expiry'] == true) {
          throw StateError(
            'This receipt requires a batch/expiry receiving workflow.',
          );
        }
        final trackSerials =
            body['track_serials'] == true || policy?['track_serials'] == true;
        final existingAssets = await _records(merchant, 'ASSET');
        final activeCount = existingAssets
            .where(
              (a) => a['variant_id'] == variantId && a['status'] == 'ACTIVE',
            )
            .length;
        if (double.parse(variant['quantity_on_hand'].toString()) !=
            activeCount) {
          throw StateError(
            'Existing untracked stock must be reconciled before enabling per-unit tracking.',
          );
        }
        if (trackSerials) {
          await _requireSerialTraceability(
            merchant,
            variantId,
            existingAssets.where((a) => a['variant_id'] == variantId),
          );
        }
        await _putRecord(merchant, 'INVENTORY_POLICY', {
          'id': variantId,
          'merchant_id': merchant,
          'variant_id': variantId,
          ...?policy,
          'track_unique_assets': true,
          'track_serials': trackSerials,
          'allow_pack_breaking': false,
          'allow_unit_conversions': policy?['allow_unit_conversions'] ?? true,
        });
        final assetIds = <String>[];
        final movements = <String>[];
        for (var index = 0; index < units.length; index++) {
          final unit = Map<String, dynamic>.from(units[index] as Map);
          final serial = unit['serial_number']?.toString().trim() ?? '';
          final tag = unit['asset_tag']?.toString().trim().isNotEmpty == true
              ? unit['asset_tag'].toString().trim()
              : serial;
          if (tag.isEmpty ||
              tag.length > 255 ||
              serial.length > 255 ||
              (trackSerials && serial.isEmpty)) {
            throw StateError(
              'Each unit needs an asset tag and every serial-tracked unit needs a serial number.',
            );
          }
          final allAssets = await _records(merchant, 'ASSET');
          if (allAssets.any(
            (a) =>
                a['asset_tag'] == tag ||
                (serial.isNotEmpty && a['serial_number'] == serial),
          )) {
            throw StateError('Asset tag or serial number already exists.');
          }
          final received = await _salesRequest(
            Uri.parse('/inventory/stock-in'),
            'POST',
            {
              'variant_id': variantId,
              'destination_location_id': locationId,
              'quantity': '1',
              'unit_cost': body['unit_cost'],
              'unit_id': variant['base_unit_id'],
              'event_key': '$event:unit:$index',
            },
            user,
            shop,
            serializedReceipt: true,
          );
          final movement = (received!['data'] as Map)['id'] as String;
          final id = NativeDatabaseBridge._uuid.v4();
          final serialId = serial.isEmpty
              ? null
              : NativeDatabaseBridge._uuid.v4();
          final now = DateTime.now().toUtc().toIso8601String();
          await _putRecord(merchant, 'ASSET', {
            'id': id,
            'merchant_id': merchant,
            'variant_id': variantId,
            'shop_id': shop,
            'location_id': locationId,
            'asset_tag': tag,
            'serial_id': serialId,
            'serial_number': serial.isEmpty ? null : serial,
            'status': 'ACTIVE',
            'created_at': now,
          });
          if (serialId != null) {
            await _putRecord(merchant, 'INVENTORY_SERIAL', {
              'id': serialId,
              'merchant_id': merchant,
              'variant_id': variantId,
              'location_id': locationId,
              'serial_number': serial,
              'status': 'AVAILABLE',
              'created_at': now,
            });
            await _putRecord(merchant, 'MOVEMENT_SERIAL', {
              'id': NativeDatabaseBridge._uuid.v4(),
              'movement_id': movement,
              'serial_id': serialId,
            });
          }
          await _putRecord(merchant, 'MOVEMENT_ASSET', {
            'id': NativeDatabaseBridge._uuid.v4(),
            'movement_id': movement,
            'asset_id': id,
          });
          await _assignLocalBarcode(merchant, {
            'target_type': 'ASSET',
            'target_id': id,
            'code': unit['barcode'] ?? tag,
            'is_primary': true,
          }, shop);
          assetIds.add(id);
          movements.add(movement);
        }
        await _auditLocal(
          user,
          'RECEIVE_SERIALIZED_STOCK',
          'INVENTORY',
          event,
          shop: shop,
          details: {'asset_ids': assetIds, 'movement_ids': movements},
        );
        return _envelope({
          'event_key': event,
          'asset_ids': assetIds,
          'movement_ids': movements,
        });
      },
    );
  }
}
