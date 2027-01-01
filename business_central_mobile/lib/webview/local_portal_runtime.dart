part of 'native_database_bridge.dart';

/// Local domain adapter for the shared portal. No HTTP listener, backend client
/// or synchronization is involved. Existing canonical SQLite tables are reused.
extension LocalPortalRuntime on NativeDatabaseBridge {
  Map<String, dynamic> _envelope(Object? data) => {'data': data};
  String _required(Map<String, dynamic> data, String key) {
    final value = data[key]?.toString().trim() ?? '';
    if (value.isEmpty) throw StateError('$key is required.');
    return value;
  }

  Future<List<Map<String, dynamic>>> _sql(
    String sql, [
    List<Object?> args = const [],
  ]) async =>
      (await _db
              .customSelect(
                sql,
                variables: args.map((v) => Variable(v)).toList(),
              )
              .get())
          .map((r) => r.data)
          .toList();

  Future<Map<String, dynamic>?> _record(
    String merchant,
    String type,
    String id,
  ) async {
    final rows = await _sql(
      'SELECT payload_json FROM local_canonical_records WHERE merchant_id=? AND entity_type=? AND entity_id=? AND is_deleted=0',
      [merchant, type, id],
    );
    return rows.isEmpty
        ? null
        : jsonDecode(rows.first['payload_json'] as String)
              as Map<String, dynamic>;
  }

  Future<List<Map<String, dynamic>>> _records(
    String merchant,
    String type,
  ) async => [
    for (final row in await _sql(
      'SELECT payload_json FROM local_canonical_records WHERE merchant_id=? AND entity_type=? AND is_deleted=0 ORDER BY created_at, entity_id',
      [merchant, type],
    ))
      jsonDecode(row['payload_json'] as String) as Map<String, dynamic>,
  ];

  /// Reads every record of a type once, for lists that would otherwise look up
  /// one record per row.
  Future<Map<String, Map<String, dynamic>>> _recordsById(
    String merchant,
    String type,
  ) async => {
    for (final row in await _sql(
      'SELECT entity_id,payload_json FROM local_canonical_records WHERE merchant_id=? AND entity_type=? AND is_deleted=0',
      [merchant, type],
    ))
      row['entity_id'] as String:
          jsonDecode(row['payload_json'] as String) as Map<String, dynamic>,
  };

  /// Records that refer to [id] in [field]. The database discards the other
  /// rows by their text, so only matching records are decoded.
  Future<List<Map<String, dynamic>>> _recordsWith(
    String merchant,
    String type,
    String field,
    String id,
  ) async {
    final text = jsonEncode(id);
    return [
      for (final row in await _sql(
        'SELECT payload_json FROM local_canonical_records WHERE merchant_id=? AND entity_type=? AND is_deleted=0 AND instr(payload_json,?)>0 ORDER BY created_at, entity_id',
        [merchant, type, text],
      ))
        if (jsonDecode(row['payload_json'] as String)
            case final Map<String, dynamic> record when record[field] == id)
          record,
    ];
  }

  Map<String, List<Map<String, dynamic>>> _groupBy(
    Iterable<Map<String, dynamic>> rows,
    String key,
  ) => _grouped(rows, (row) => row[key].toString());

  Future<void> _putRecord(
    String merchant,
    String type,
    Map<String, dynamic> value,
  ) async {
    final id = _required(value, 'id');
    final now = DateTime.now().toUtc().toIso8601String();
    await _db
        .into(_db.localCanonicalRecords)
        .insertOnConflictUpdate(
          LocalCanonicalRecordsCompanion.insert(
            id: '$merchant:$type:$id',
            merchantId: merchant,
            entityType: type,
            entityId: id,
            shopId: Value(value['shop_id']?.toString()),
            payloadJson: jsonEncode(value),
            createdAt: now,
            updatedAt: now,
          ),
        );
  }

  Future<void> _auditLocal(
    Map<String, dynamic> actor,
    String action,
    String type,
    String id, {
    String? shop,
    Map<String, dynamic>? details,
  }) async {
    await _db
        .into(_db.localAuditEvents)
        .insert(
          LocalAuditEventsCompanion.insert(
            id: NativeDatabaseBridge._uuid.v4(),
            merchantId: actor['merchant_id'] as String,
            actorMembershipId: Value(actor['membership_id'] as String),
            shopId: Value(shop),
            action: action,
            entityType: type,
            entityId: Value(id),
            afterData: Value(details == null ? null : jsonEncode(details)),
            occurredAt: DateTime.now().toUtc().toIso8601String(),
          ),
        );
  }

  Future<String> _passwordHash(String password, String salt) async {
    final key =
        await cryptography.Argon2id(
          parallelism: 1,
          memory: 19 * 1024,
          iterations: 2,
          hashLength: 32,
        ).deriveKey(
          secretKey: cryptography.SecretKey(utf8.encode(password)),
          nonce: base64Url.decode(salt),
        );
    return base64UrlEncode(await key.extractBytes());
  }

  Future<Map<String, dynamic>> _localUser(String membershipId) async {
    final rows = await _sql(
      '''SELECT um.*, ui.email, ui.phone FROM user_memberships um
      JOIN user_identities ui ON ui.id=um.identity_id
      WHERE um.id=? AND um.is_active=1 AND ui.is_active=1''',
      [membershipId],
    );
    if (rows.isEmpty) throw StateError('Your local account is inactive.');
    final row = rows.single;
    final roles = await _sql(
      '''SELECT r.* FROM roles r JOIN membership_roles mr ON mr.role_id=r.id AND mr.merchant_id=r.merchant_id
      WHERE mr.membership_id=? AND r.merchant_id=?''',
      [membershipId, row['merchant_id']],
    );
    return {
      'id': row['identity_id'],
      'membership_id': membershipId,
      'merchant_id': row['merchant_id'],
      'email': row['email'],
      'phone': row['phone'],
      'display_name': row['display_name'],
      'shop_id': row['shop_id'],
      'is_active': true,
      'platform_admin': false,
      'roles': [
        for (final role in roles)
          {
            'id': role['id'],
            'code': role['code'],
            'name': role['name'],
            'permission_codes': [
              for (final p in await _sql(
                'SELECT permission_code FROM role_permissions WHERE role_id=?',
                [role['id']],
              ))
                p['permission_code'],
            ],
          },
      ],
    };
  }

  bool _owner(Map<String, dynamic> user) => (user['roles'] as List).any(
    (r) => ['owner', 'merchant'].contains(r['code']),
  );
  void _permission(
    Map<String, dynamic> user,
    String permission, {
    bool ownerOnly = false,
  }) {
    final allowed = (user['roles'] as List).any(
      (r) => (r['permission_codes'] as List).contains(permission),
    );
    if (!allowed || (ownerOnly && !_owner(user))) {
      throw StateError('This account cannot perform this action.');
    }
  }

  Future<Map<String, dynamic>> _sessionFor(String membership) async {
    final token =
        NativeDatabaseBridge._uuid.v4() + NativeDatabaseBridge._uuid.v4();
    await _saveSetting({
      'key': 'local-session:${sha256.convert(utf8.encode(token))}',
      'value': membership,
    });
    return {
      'access_token': token,
      'refresh_token': '',
      'token_type': 'Bearer',
      'expires_at': '9999-12-31T00:00:00Z',
      'user': await _localUser(membership),
    };
  }

  Future<Map<String, dynamic>> _authenticateLocal(
    Map<String, dynamic> request,
  ) async {
    final token = request['access_token']?.toString() ?? '';
    if (token.isEmpty) throw StateError('Sign in to your local workspace.');
    final membership = await _getSetting({
      'key': 'local-session:${sha256.convert(utf8.encode(token))}',
    });
    if (membership == null || membership.isEmpty) {
      throw StateError('Sign in to your local workspace.');
    }
    return _localUser(membership);
  }

  /// The time zone name of this device, which only the web view knows.
  String? _deviceTimezone(Object? value) {
    final zone = value?.toString().trim() ?? '';
    return zone.isEmpty ? null : zone;
  }

  /// Shops set up by older versions were always given UTC. They take the zone of
  /// this device once; a zone the owner chose, UTC included, is kept.
  Future<void> _correctShopTimezones(String merchant, String? zone) async {
    if (zone == null) return;
    for (final shop in await _records(merchant, 'SHOP')) {
      if (shop['timezone_chosen'] == true) continue;
      await _putRecord(merchant, 'SHOP', {
        ...shop,
        if ((shop['timezone'] ?? 'UTC') == 'UTC') 'timezone': zone,
        'timezone_chosen': true,
      });
    }
  }

  Future<Map<String, dynamic>> _setupLocal(Map<String, dynamic> body) async {
    final merchantName = _required(body, 'merchant_name');
    final shopName = _required(body, 'shop_name');
    final email = _required(body, 'email').toLowerCase();
    final password = body['password']?.toString() ?? '';
    final currency = (body['currency_code'] ?? 'USD').toString().toUpperCase();
    if (!email.contains('@') || password.length < 8) {
      throw StateError(
        'Enter a valid email and a password of at least 8 characters.',
      );
    }
    if (!['USD', 'MMK', 'THB'].contains(currency)) {
      throw StateError('Choose USD, MMK or THB.');
    }
    final salt = base64Encode(
      cryptography.SecretKeyData.random(length: 32).bytes,
    );
    final hash = await _passwordHash(password, salt);
    return _db.transaction(() async {
      if ((await _sql('SELECT id FROM merchants LIMIT 1')).isNotEmpty) {
        throw StateError('This device is already configured. Sign in instead.');
      }
      final merchant = NativeDatabaseBridge._uuid.v4();
      final identity = NativeDatabaseBridge._uuid.v4();
      final membership = NativeDatabaseBridge._uuid.v4();
      final shop = NativeDatabaseBridge._uuid.v4();
      final role = NativeDatabaseBridge._uuid.v4();
      final now = DateTime.now().toUtc().toIso8601String();
      await _db
          .into(_db.merchants)
          .insert(
            MerchantsCompanion.insert(
              id: merchant,
              name: merchantName,
              slug: merchant,
              currencyCode: currency,
              createdAt: now,
            ),
          );
      await _db
          .into(_db.userIdentities)
          .insert(
            UserIdentitiesCompanion.insert(
              id: identity,
              email: email,
              passwordHash: hash,
              passwordSalt: salt,
              createdAt: now,
            ),
          );
      await _db
          .into(_db.userMemberships)
          .insert(
            UserMembershipsCompanion.insert(
              id: membership,
              merchantId: merchant,
              identityId: identity,
              displayName: body['display_name']?.toString() ?? merchantName,
              createdAt: now,
            ),
          );
      await _db
          .into(_db.shops)
          .insert(
            ShopsCompanion.insert(
              id: shop,
              merchantId: merchant,
              name: shopName,
              code: 'MAIN',
              createdAt: now,
            ),
          );
      await _db
          .into(_db.roles)
          .insert(
            RolesCompanion.insert(
              id: role,
              merchantId: merchant,
              code: 'merchant',
              name: 'Merchant owner',
              isSystem: const Value(true),
            ),
          );
      await _db
          .into(_db.membershipRoles)
          .insert(
            MembershipRolesCompanion.insert(
              merchantId: merchant,
              membershipId: membership,
              roleId: role,
              grantedAt: now,
            ),
          );
      for (final permission in LocalBackupService.ownerPermissions) {
        await _db
            .into(_db.permissions)
            .insertOnConflictUpdate(
              PermissionsCompanion.insert(code: permission),
            );
        await _db
            .into(_db.rolePermissions)
            .insert(
              RolePermissionsCompanion.insert(
                roleId: role,
                permissionCode: permission,
              ),
            );
      }
      await _db
          .into(_db.locations)
          .insert(
            LocationsCompanion.insert(
              id: NativeDatabaseBridge._uuid.v4(),
              merchantId: merchant,
              shopId: Value(shop),
              code: 'MAIN',
              name: shopName,
              locationType: 'SHOP',
              createdAt: now,
            ),
          );
      await _putRecord(merchant, 'MERCHANT', {
        'id': merchant,
        'name': merchantName,
        'slug': merchant,
        'default_currency_code': currency,
        'pos_complexity_level': 'NANO',
        'is_active': true,
        'ai_assistant_enabled': false,
      });
      await _putRecord(merchant, 'SHOP', {
        'id': shop,
        'name': shopName,
        'code': 'MAIN',
        'timezone': _deviceTimezone(body['device_timezone']) ?? 'UTC',
        'timezone_chosen': _deviceTimezone(body['device_timezone']) != null,
        'module_codes': <String>['repair'],
        'include_tax': false,
        'tax_rate': '0',
        'is_active': true,
        'address': <String, dynamic>{},
      });
      await _putRecord(merchant, 'PRICE_LIST', {
        'id': NativeDatabaseBridge._uuid.v4(),
        'code': 'RETAIL',
        'currency_code': currency,
        'is_default': true,
      });
      await _putRecord(merchant, 'PAYMENT_TYPE', {
        'id': NativeDatabaseBridge._uuid.v4(),
        'merchant_id': merchant,
        'category_code': 'CASH',
        'name': 'Cash',
        'is_active': true,
        'created_at': now,
        'updated_at': now,
      });
      final unit = NativeDatabaseBridge._uuid.v4();
      await _db
          .into(_db.localMeasurementUnits)
          .insert(
            LocalMeasurementUnitsCompanion.insert(
              id: unit,
              merchantId: merchant,
              code: 'PCS',
              name: 'Piece',
              symbol: const Value('pcs'),
              dimensionCode: 'COUNT',
              allowsDecimal: const Value(false),
              createdAt: now,
            ),
          );
      await _auditLocal(
        {'merchant_id': merchant, 'membership_id': membership},
        'SETUP',
        'MERCHANT',
        merchant,
        shop: shop,
      );
      return _envelope(await _sessionFor(membership));
    });
  }

  /// Sets up an empty device from an encrypted backup file. The owner chooses a
  /// new sign-in, because a backup never contains passwords.
  Future<Map<String, dynamic>> _restoreLocal(Map<String, dynamic> body) async {
    final email = _required(body, 'email').toLowerCase();
    final password = body['password']?.toString() ?? '';
    final backupPassword = body['backup_password']?.toString() ?? '';
    if (!email.contains('@') || password.length < 8) {
      throw StateError(
        'Enter a valid email and a password of at least 8 characters.',
      );
    }
    if (backupPassword.isEmpty) throw StateError('Enter the backup password.');
    Future<void> requireEmptyDevice() async {
      if ((await _sql('SELECT id FROM merchants LIMIT 1')).isNotEmpty) {
        throw StateError(
          'This device already has a workspace. Restore the backup on a new installation.',
        );
      }
    }

    await requireEmptyDevice();
    final String? payload;
    try {
      payload = await _backupFiles.open();
    } on FormatException {
      throw StateError('This file is not a Business Central backup.');
    }
    if (payload == null) return _envelope({'status': 'dismissed'});
    final salt = base64Encode(
      cryptography.SecretKeyData.random(length: 32).bytes,
    );
    final hash = await _passwordHash(password, salt);
    try {
      return await _db.transaction(() async {
        await requireEmptyDevice();
        final (
          :merchantId,
          :membershipId,
        ) = await LocalEncryptedBackupService(_db).restoreToNewDevice(
          password: backupPassword,
          payload: payload!,
          ownerEmail: email,
          passwordHash: hash,
          passwordSalt: salt,
        );
        await _auditLocal(
          {'merchant_id': merchantId, 'membership_id': membershipId},
          'RESTORE_BACKUP',
          'MERCHANT',
          merchantId,
        );
        return _envelope({
          'status': 'restored',
          ...await _sessionFor(membershipId),
        });
      });
    } on LocalBackupException catch (error) {
      throw StateError(error.message);
    }
  }

  Future<Map<String, dynamic>> _loginLocal(Map<String, dynamic> body) async {
    final email = _required(body, 'email').toLowerCase();
    final throttle = 'local-login:${sha256.convert(utf8.encode(email))}';
    final attempts =
        jsonDecode(
              await _getSetting({'key': throttle}) ?? '{"count":0,"until":0}',
            )
            as Map<String, dynamic>;
    if ((attempts['until'] as num) > DateTime.now().millisecondsSinceEpoch) {
      throw StateError('Too many attempts. Try again in one minute.');
    }
    final rows = await _sql(
      'SELECT * FROM user_identities WHERE lower(email)=? AND is_active=1',
      [email],
    );
    var valid = false;
    if (rows.isNotEmpty) {
      final expected = base64Url.decode(rows.single['password_hash'] as String);
      final actual = base64Url.decode(
        await _passwordHash(
          body['password']?.toString() ?? '',
          rows.single['password_salt'] as String,
        ),
      );
      var difference = expected.length ^ actual.length;
      for (var i = 0; i < expected.length && i < actual.length; i++) {
        difference |= expected[i] ^ actual[i];
      }
      valid = difference == 0;
    }
    if (!valid) {
      final count = (attempts['count'] as int) + 1;
      await _saveSetting({
        'key': throttle,
        'value': jsonEncode({
          'count': count >= 5 ? 0 : count,
          'until': count >= 5
              ? DateTime.now().millisecondsSinceEpoch + 60000
              : 0,
        }),
      });
      throw StateError('Invalid email or password.');
    }
    final memberships = await _sql(
      'SELECT id,merchant_id FROM user_memberships WHERE identity_id=? AND is_active=1',
      [rows.single['id']],
    );
    if (memberships.length != 1) {
      throw StateError('No active local membership.');
    }
    await _saveSetting({'key': throttle, 'value': '{"count":0,"until":0}'});
    await _correctShopTimezones(
      memberships.single['merchant_id'] as String,
      _deviceTimezone(body['device_timezone']),
    );
    return _envelope(await _sessionFor(memberships.single['id'] as String));
  }

  Map<String, dynamic> _page(List<Map<String, dynamic>> rows, Uri uri) {
    final query = (uri.queryParameters['query'] ?? '').toLowerCase();
    final filtered = rows
        .where(
          (r) => query.isEmpty || jsonEncode(r).toLowerCase().contains(query),
        )
        .toList();
    final index = int.tryParse(uri.queryParameters['page_index'] ?? '') ?? 0;
    final size = (int.tryParse(uri.queryParameters['page_size'] ?? '') ?? 100)
        .clamp(1, 500);
    if (index < 0) throw StateError('Invalid page index.');
    return {
      'data': filtered.skip(index * size).take(size).toList(),
      'meta': {
        'page_index': index,
        'page_size': size,
        'total': filtered.length,
        'total_pages': (filtered.length / size).ceil(),
      },
    };
  }

  /// What the merchant paid for goods, and the profit made on them. The server
  /// keeps the same list in internal/app/costs.go.
  static const _costKeys = {
    'original_price',
    'unit_cost',
    'original_unit_cost',
    'original_cost',
    'total_cost',
    'cost_of_goods_sold',
    'gross_profit',
    'gross_margin',
    'gross_margin_percent',
    'profit',
    'cost_allocations',
  };

  /// Removes costs from answers to people who may not see them. Repairs and
  /// services are left alone: their total_cost is the customer's price.
  Future<Map<String, dynamic>> _localRequest(
    Map<String, dynamic> request,
  ) async {
    final response = await _routeLocalRequest(request);
    final path = Uri.parse(_required(request, 'path')).path;
    if (request['access_token'] == null ||
        path.startsWith('/auth/') ||
        path.startsWith('/repairs') ||
        path.startsWith('/services')) {
      return response;
    }
    // Most answers carry no costs; those need no second look at the session.
    if (!_hasCosts(response)) return response;
    final user = await _authenticateLocal(request);
    final seesCosts =
        _owner(user) ||
        (user['roles'] as List).any(
          (r) => (r['permission_codes'] as List).contains('reports.read'),
        );
    return seesCosts
        ? response
        : _withoutCosts(response) as Map<String, dynamic>;
  }

  bool _hasCosts(Object? value) {
    if (value is List) return value.any(_hasCosts);
    if (value is! Map) return false;
    return value.entries.any(
      (entry) => _costKeys.contains(entry.key) || _hasCosts(entry.value),
    );
  }

  Object? _withoutCosts(Object? value) {
    if (value is List) return [for (final item in value) _withoutCosts(item)];
    if (value is! Map) return value;
    final entity = value['entity_type']?.toString() ?? '';
    if (entity.startsWith('REPAIR') || entity.startsWith('SERVICE')) {
      return value;
    }
    return <String, dynamic>{
      for (final entry in value.entries)
        if (!_costKeys.contains(entry.key))
          entry.key.toString(): _withoutCosts(entry.value),
    };
  }

  Future<Map<String, dynamic>> _routeLocalRequest(
    Map<String, dynamic> request,
  ) async {
    final uri = Uri.parse(_required(request, 'path'));
    if (uri.hasScheme || uri.hasAuthority || !uri.path.startsWith('/')) {
      throw StateError('Only local operation paths are allowed.');
    }
    final path = uri.path;
    final method = (request['method'] ?? 'GET').toString().toUpperCase();
    final body = Map<String, dynamic>.from(request['body'] as Map? ?? {});
    if (path == '/local/setup-status' && method == 'GET') {
      return _envelope({
        'configured': (await _sql(
          'SELECT id FROM merchants LIMIT 1',
        )).isNotEmpty,
      });
    }
    if (path == '/local/setup' && method == 'POST') return _setupLocal(body);
    if (path == '/local/restore' && method == 'POST') {
      return _restoreLocal(body);
    }
    if (path == '/auth/login' && method == 'POST') return _loginLocal(body);
    if (path == '/currencies' && method == 'GET') {
      return _envelope([
        for (final code in ['USD', 'MMK', 'THB'])
          {'code': code, 'name': code, 'symbol': code, 'decimal_places': 2},
      ]);
    }
    final user = await _authenticateLocal(request);
    if (path == '/auth/me' && method == 'GET') return _envelope(user);
    if (path == '/auth/logout' && method == 'POST') {
      await _saveSetting({
        'key':
            'local-session:${sha256.convert(utf8.encode(request['access_token'].toString()))}',
        'value': '',
      });
      return _envelope(null);
    }
    final merchant = user['merchant_id'] as String;
    final requestedShop =
        uri.queryParameters['shop_id'] ??
        body['shop_id']?.toString() ??
        request['shop_id']?.toString();
    final shop = user['shop_id']?.toString() ?? requestedShop;
    if (user['shop_id'] != null &&
        requestedShop != null &&
        requestedShop != user['shop_id']) {
      throw StateError('Shop access denied.');
    }
    if (shop != null &&
        (await _sql(
          'SELECT id FROM shops WHERE id=? AND merchant_id=? AND is_active=1',
          [shop, merchant],
        )).isEmpty) {
      throw StateError('Shop access denied.');
    }
    _permission(user, method == 'GET' ? 'tenant.read' : 'tenant.write');
    if (path == '/local/backups/export' && method == 'POST') {
      _permission(user, 'tenant.write', ownerOnly: true);
      final password = body['password']?.toString() ?? '';
      final payload = await _db.transaction(
        () => LocalEncryptedBackupService(
          _db,
        ).exportMerchant(merchantId: merchant, password: password),
      );
      final result = await _backupFiles.share(payload: payload);
      await _auditLocal(user, 'EXPORT_BACKUP', 'MERCHANT', merchant);
      return _envelope({'status': result.status.name});
    }
    if (path.startsWith('/local/metadata/')) {
      final name = uri.pathSegments.last;
      final key =
          'local-metadata:$merchant:${user['membership_id']}:$shop:$name';
      if (method == 'GET') {
        final saved = await _getSetting({'key': key});
        return _envelope(saved == null ? null : jsonDecode(saved));
      }
      if (method != 'POST') throw StateError('Unsupported metadata action.');
      await _saveSetting({'key': key, 'value': jsonEncode(body['value'])});
      return _envelope(null);
    }
    if (path == '/merchant') {
      if (method == 'GET') {
        return _envelope(await _record(merchant, 'MERCHANT', merchant));
      }
      _permission(user, 'tenant.write', ownerOnly: true);
      if (method != 'PATCH') throw StateError('Unsupported merchant action.');
      final current = (await _record(merchant, 'MERCHANT', merchant))!;
      final next = {
        ...current,
        ...body,
        'id': merchant,
        'ai_assistant_enabled': false,
      };
      if (![
        'NANO',
        'MINI',
        'SIMPLE',
        'COMPLEX',
      ].contains(next['pos_complexity_level'])) {
        throw StateError('Invalid POS mode.');
      }
      await _putRecord(merchant, 'MERCHANT', next);
      return _envelope(next);
    }
    if (path == '/shops' && method == 'GET') {
      return _page(
        (await _records(
          merchant,
          'SHOP',
        )).where((s) => user['shop_id'] == null || s['id'] == shop).toList(),
        uri,
      );
    }
    if (path.startsWith('/shops/') && method == 'PATCH') {
      _permission(user, 'tenant.write', ownerOnly: true);
      final id = uri.pathSegments[1];
      final current = await _record(merchant, 'SHOP', id);
      if (current == null) throw StateError('Shop not found.');
      final next = {
        ...current,
        ...body,
        'id': id,
        'module_codes': body.containsKey('module_codes')
            ? (body['module_codes'] as List)
                  .where((code) => code == 'repair')
                  .toList()
            : current['module_codes'],
        if (body.containsKey('timezone')) 'timezone_chosen': true,
      };
      final tax = double.tryParse(next['tax_rate'].toString());
      if (tax == null || !tax.isFinite || tax < 0 || tax > 100) {
        throw StateError('Invalid tax rate.');
      }
      await _db.transaction(() async {
        await _putRecord(merchant, 'SHOP', next);
        await _saveSetting({
          'key': 'shop:$merchant:$id:delivery_payment_status_auto_complete',
          'value': '${next['delivery_payment_status_auto_complete'] == true}',
        });
        await _auditLocal(user, 'UPDATE', 'SHOP', id, shop: id);
      });
      return _envelope(next);
    }
    if (path == '/inventory/locations' && method == 'GET') {
      return _page([
        for (final row in await _sql(
          'SELECT * FROM locations WHERE merchant_id=? AND (? IS NULL OR shop_id=?)',
          [merchant, shop, shop],
        ))
          {...row, 'is_active': row['is_active'] == 1},
      ], uri);
    }
    if (path == '/local/operations' && method == 'POST') {
      return _applyLocalOperation(body, user, request);
    }
    final historyDetail = RegExp(
      r'^/transaction-history/([^/]+)$',
    ).firstMatch(path);
    final deliveryPayment = RegExp(
      r'^/pos/orders/([^/]+)/delivery-payment$',
    ).firstMatch(path);
    final correction = RegExp(r'^/pos/orders/([^/]+)$').firstMatch(path);
    if (path == '/transaction-history' ||
        historyDetail != null ||
        deliveryPayment != null ||
        correction != null) {
      if (shop == null) throw StateError('Select a shop.');
      // Staff may read a sale. Changing it stays with the owner.
      if (historyDetail != null && method == 'GET') {
        _permission(user, 'tenant.read');
      } else if (historyDetail != null ||
          deliveryPayment != null ||
          correction != null) {
        _permission(
          user,
          method == 'GET' ? 'tenant.read' : 'tenant.write',
          ownerOnly: true,
        );
      }
      final scoped = {
        ...body,
        'local_runtime': true,
        'merchant_id': merchant,
        'membership_id': user['membership_id'],
        'shop_id': shop,
        'id':
            historyDetail?.group(1) ??
            deliveryPayment?.group(1) ??
            correction?.group(1),
        'query': uri.queryParameters['query'] ?? '',
        'filter': uri.queryParameters['filter'] ?? '',
        'page_index':
            int.tryParse(uri.queryParameters['page_index'] ?? '') ?? 0,
        'page_size':
            int.tryParse(uri.queryParameters['page_size'] ?? '') ?? 100,
      };
      if (method == 'GET' &&
          (path == '/transaction-history' || historyDetail != null)) {
        return historyDetail != null
            ? _localHistoryDetail(scoped)
            : _localHistory(scoped);
      }
      if (method == 'PATCH' && deliveryPayment != null) {
        final metadata = await _record(
          merchant,
          'ORDER',
          deliveryPayment.group(1)!,
        );
        if (metadata?['channel'] == 'SERVICE') {
          throw StateError(
            'Collect repair payments through the repair ticket workflow.',
          );
        }
        return _updateDeliveryPayment(scoped);
      }
      if (['PATCH', 'DELETE'].contains(method) && correction != null) {
        final metadata = await _record(merchant, 'ORDER', correction.group(1)!);
        if (metadata?['channel'] == 'SERVICE') {
          throw StateError(
            'Edit service orders through the repair ticket workflow.',
          );
        }
        return _correctTransaction(scoped, deleting: method == 'DELETE');
      }
      throw StateError('Unsupported transaction action.');
    }
    if (path == '/media/images/upload' && method == 'POST') {
      final file = body['file'] as Map?;
      final mime = file?['content_type']?.toString() ?? '';
      final base64 = file?['data_base64']?.toString() ?? '';
      if (!['image/png', 'image/jpeg', 'image/webp'].contains(mime) ||
          base64.length > 14000000) {
        throw StateError(
          'Choose a PNG, JPEG or WebP image smaller than 10 MB.',
        );
      }
      base64Decode(base64);
      return _envelope({'image_url': 'data:$mime;base64,$base64'});
    }
    if (path.startsWith('/catalog/') &&
        (path.endsWith('/images') || path.startsWith('/catalog/images/'))) {
      _permission(user, 'tenant.write', ownerOnly: true);
      final parts = uri.pathSegments;
      final id = parts[1] == 'images'
          ? parts[2]
          : body['id']?.toString() ?? NativeDatabaseBridge._uuid.v4();
      final current = await _record(merchant, 'IMAGE', id);
      final ownerType = parts[1] == 'images'
          ? (current == null ? null : current['owner_type']?.toString())
          : parts[1] == 'products'
          ? 'PRODUCT'
          : 'VARIANT';
      final ownerId = parts[1] == 'images'
          ? (current == null ? null : current['owner_id']?.toString())
          : parts[2];
      if (ownerType == null || ownerId == null) {
        throw StateError('Image not found.');
      }
      final owner = await _record(merchant, ownerType, ownerId);
      if (owner == null) throw StateError('Image owner not found.');
      final image = {
        ...?current,
        ...body,
        'id': id,
        'owner_type': ownerType,
        'owner_id': ownerId,
      };
      if (method != 'DELETE' &&
          !image['image_url'].toString().startsWith('data:image/')) {
        throw StateError('Upload an image to keep it available offline.');
      }
      await _db.transaction(() async {
        final images = List<Map<String, dynamic>>.from(
          (owner['images'] as List? ?? []).map(
            (i) => Map<String, dynamic>.from(i as Map),
          ),
        ).where((i) => i['id'] != id).toList();
        if (method != 'DELETE') {
          images.add(image);
          await _putRecord(merchant, 'IMAGE', image);
        }
        await _putRecord(merchant, ownerType, {...owner, 'images': images});
      });
      return _envelope(method == 'DELETE' ? null : image);
    }
    final result =
        await _assetRequest(uri, method, body, user, shop) ??
        await _serviceRequest(uri, method, body, user, shop) ??
        await _repairRequest(uri, method, body, user, shop) ??
        await _staffRequest(uri, method, body, user) ??
        await _catalogRequest(uri, method, body, user, shop) ??
        await _salesRequest(uri, method, body, user, shop);
    if (result != null) return result;
    throw StateError(
      'This workflow is not available in the local runtime: $method $path',
    );
  }

  Future<Map<String, dynamic>> _applyLocalOperation(
    Map<String, dynamic> operation,
    Map<String, dynamic> user,
    Map<String, dynamic> request,
  ) async {
    final type = operation['entityType']?.toString() ?? '';
    final id = _required(operation, 'entityId');
    final payload = Map<String, dynamic>.from(
      operation['payload'] as Map? ?? {},
    );
    final action = operation['operationType'];
    final deferred = payload['portal_request'] as Map?;
    final bases = {
      'CATALOG_PRODUCT': '/catalog/products',
      'CATALOG_CATEGORY': '/catalog/categories',
      'CATALOG_VARIANT': '/catalog/variants',
      'CATALOG_UNIT': '/units',
      'CATALOG_CONVERSION': '/unit-conversions',
      'PRICE_LIST': '/pricing/price-lists',
      'DELIVERY': '/deliveries',
      'CATALOG_ATTRIBUTE_DEFINITION': '/catalog/attributes',
    };
    String? path;
    if (type == 'SHOP_SETTINGS') path = '/shops/$id';
    if (type == 'STOCK_RECEIPT') path = '/inventory/stock-in';
    if (type == 'PRODUCT_PRICE') path = '/pricing/prices';
    if (bases.containsKey(type)) {
      path = '${bases[type]}${action == 'CREATE' ? '' : '/$id'}';
    }
    if (type == 'CATALOG_VARIANT' && action == 'CREATE') {
      path = '/catalog/products/${payload['product_id']}/variants';
    }
    if (type == 'CATALOG_ATTRIBUTE_OPTION') {
      path = action == 'CREATE'
          ? '/catalog/attributes/${payload['definition_id']}/options'
          : '/catalog/attribute-options/$id';
    }
    path = deferred?['path']?.toString() ?? path;
    if (path == null) throw StateError('Unsupported local operation: $type');
    final method =
        deferred?['method']?.toString() ??
        (type == 'SHOP_SETTINGS'
            ? 'PATCH'
            : action == 'CREATE'
            ? 'POST'
            : action == 'DELETE'
            ? 'DELETE'
            : 'PATCH');
    final uploads = {
      for (final upload in payload['portal_image_uploads'] as List? ?? [])
        (upload as Map)['id'].toString():
            'data:${upload['content_type']};base64,${upload['data_base64']}',
    };
    dynamic materialize(dynamic value) {
      if (value is Map) {
        if (value.containsKey('__portal_image_upload_id')) {
          return uploads[value['__portal_image_upload_id']];
        }
        return value.map(
          (key, item) => MapEntry(key.toString(), materialize(item)),
        );
      }
      if (value is List) return value.map(materialize).toList();
      return value;
    }

    return _localRequest({
      ...request,
      'path': path,
      'method': method,
      'body': materialize({
        ...payload,
        ...Map<String, dynamic>.from(deferred?['body'] as Map? ?? {}),
        'id': id,
        'shop_id':
            operation['shopId'] ?? payload['shop_id'] ?? request['shop_id'],
      }),
    });
  }
}
