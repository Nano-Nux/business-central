part of 'native_database_bridge.dart';

extension LocalPortalStaff on NativeDatabaseBridge {
  Future<Map<String, dynamic>?> _staffRequest(
    Uri uri,
    String method,
    Map<String, dynamic> body,
    Map<String, dynamic> actor,
  ) async {
    if (!['users', 'roles'].contains(uri.pathSegments.firstOrNull)) return null;
    if (uri.pathSegments.first == 'users' &&
        uri.pathSegments.length == 2 &&
        uri.pathSegments.last == actor['membership_id'] &&
        method == 'PATCH') {
      if (body.keys.any(
        (key) => !['display_name', 'phone', 'password'].contains(key),
      )) {
        throw StateError('Use staff management for role or shop changes.');
      }
      final password = body['password']?.toString();
      if (password != null && (!_owner(actor) || password.length < 8)) {
        throw StateError(
          'Only the merchant owner can change this password; use at least 8 characters.',
        );
      }
      final salt = password == null
          ? null
          : base64Encode(cryptography.SecretKeyData.random(length: 32).bytes);
      final hash = password == null
          ? null
          : await _passwordHash(password, salt!);
      await _db.transaction(() async {
        if (body.containsKey('display_name')) {
          await (_db.update(_db.userMemberships)..where(
                (t) =>
                    t.id.equals(actor['membership_id'] as String) &
                    t.merchantId.equals(actor['merchant_id'] as String),
              ))
              .write(
                UserMembershipsCompanion(
                  displayName: Value(_required(body, 'display_name')),
                ),
              );
        }
        await (_db.update(
          _db.userIdentities,
        )..where((t) => t.id.equals(actor['id'] as String))).write(
          UserIdentitiesCompanion(
            phone: body.containsKey('phone')
                ? Value(body['phone']?.toString())
                : const Value.absent(),
            passwordHash: hash == null ? const Value.absent() : Value(hash),
            passwordSalt: salt == null ? const Value.absent() : Value(salt),
          ),
        );
        await _auditLocal(
          actor,
          'UPDATE',
          'PROFILE',
          actor['membership_id'] as String,
        );
      });
      return _envelope(await _localUser(actor['membership_id'] as String));
    }
    _permission(
      actor,
      method == 'GET' ? 'tenant.read' : 'tenant.write',
      ownerOnly: true,
    );
    final merchant = actor['merchant_id'] as String;
    if (uri.pathSegments.first == 'roles') {
      final roles = await _sql('SELECT * FROM roles WHERE merchant_id=?', [
        merchant,
      ]);
      if (method == 'GET') {
        return _envelope([
          for (final r in roles)
            {
              ...r,
              'permission_codes': [
                for (final p in await _sql(
                  'SELECT permission_code FROM role_permissions WHERE role_id=?',
                  [r['id']],
                ))
                  p['permission_code'],
              ],
            },
        ]);
      }
      final id = uri.pathSegments.last;
      final role = roles.where((r) => r['id'] == id).firstOrNull;
      if (role == null || role['code'] != 'staff' || method != 'PATCH') {
        throw StateError('Only the local staff role can be edited.');
      }
      final codes = (body['permission_codes'] as List).cast<String>();
      if (codes.any((c) => !['tenant.read', 'tenant.write'].contains(c))) {
        throw StateError('Unsupported local staff permission.');
      }
      await _db.transaction(() async {
        await (_db.delete(
          _db.rolePermissions,
        )..where((t) => t.roleId.equals(id))).go();
        for (final code in codes) {
          await _db
              .into(_db.rolePermissions)
              .insert(
                RolePermissionsCompanion.insert(
                  roleId: id,
                  permissionCode: code,
                ),
              );
        }
        await _auditLocal(actor, 'UPDATE', 'ROLE', id);
      });
      return _envelope(null);
    }
    final memberships = await _sql(
      'SELECT id FROM user_memberships WHERE merchant_id=?',
      [merchant],
    );
    if (method == 'GET') {
      final users = <Map<String, dynamic>>[];
      for (final m in memberships) {
        final active = await _sql(
          'SELECT is_active FROM user_memberships WHERE id=?',
          [m['id']],
        );
        if (active.single['is_active'] == 1) {
          users.add(await _localUser(m['id'] as String));
        } else {
          final rows = await _sql(
            'SELECT um.*,ui.email FROM user_memberships um JOIN user_identities ui ON ui.id=um.identity_id WHERE um.id=?',
            [m['id']],
          );
          users.add({
            ...rows.single,
            'membership_id': m['id'],
            'id': rows.single['identity_id'],
            'is_active': false,
            'platform_admin': false,
            'roles': <Object>[],
          });
        }
      }
      return _page(users, uri);
    }
    if (!['POST', 'PATCH'].contains(method)) {
      throw StateError('Unsupported account action.');
    }
    final creating = method == 'POST';
    final id = creating
        ? NativeDatabaseBridge._uuid.v4()
        : uri.pathSegments.last;
    final current = creating
        ? null
        : (await _sql(
            'SELECT * FROM user_memberships WHERE merchant_id=? AND id=?',
            [merchant, id],
          )).firstOrNull;
    if (!creating && current == null) throw StateError('Account not found.');
    if (id == actor['membership_id']) {
      throw StateError('Use your account settings to change your own account.');
    }
    final shop = body['shop_id']?.toString() ?? current?['shop_id']?.toString();
    if (shop == null ||
        (await _sql(
          'SELECT id FROM shops WHERE merchant_id=? AND id=? AND is_active=1',
          [merchant, shop],
        )).isEmpty) {
      throw StateError('Assign staff to an active shop.');
    }
    final password = body['password']?.toString();
    if ((creating || password != null) &&
        (password == null || password.length < 8)) {
      throw StateError('Use a password of at least 8 characters.');
    }
    final salt = password == null
        ? null
        : base64Encode(cryptography.SecretKeyData.random(length: 32).bytes);
    final hash = password == null ? null : await _passwordHash(password, salt!);
    return _db.transaction(() async {
      if (creating) {
        final email = _required(body, 'email').toLowerCase();
        if (!email.contains('@')) throw StateError('Invalid email.');
        final identity = NativeDatabaseBridge._uuid.v4();
        final now = DateTime.now().toUtc().toIso8601String();
        await _db
            .into(_db.userIdentities)
            .insert(
              UserIdentitiesCompanion.insert(
                id: identity,
                email: email,
                passwordHash: hash!,
                passwordSalt: salt!,
                phone: Value(body['phone']?.toString()),
                createdAt: now,
              ),
            );
        await _db
            .into(_db.userMemberships)
            .insert(
              UserMembershipsCompanion.insert(
                id: id,
                merchantId: merchant,
                identityId: identity,
                displayName: _required(body, 'display_name'),
                shopId: Value(shop),
                createdAt: now,
              ),
            );
        var roles = await _sql(
          "SELECT * FROM roles WHERE merchant_id=? AND code='staff'",
          [merchant],
        );
        if (roles.isEmpty) {
          final roleId = NativeDatabaseBridge._uuid.v4();
          await _db
              .into(_db.roles)
              .insert(
                RolesCompanion.insert(
                  id: roleId,
                  merchantId: merchant,
                  code: 'staff',
                  name: 'Staff',
                  isSystem: const Value(true),
                ),
              );
          for (final code in ['tenant.read', 'tenant.write']) {
            await _db
                .into(_db.rolePermissions)
                .insert(
                  RolePermissionsCompanion.insert(
                    roleId: roleId,
                    permissionCode: code,
                  ),
                );
          }
          roles = [
            {'id': roleId},
          ];
        }
        await _db
            .into(_db.membershipRoles)
            .insert(
              MembershipRolesCompanion.insert(
                merchantId: merchant,
                membershipId: id,
                roleId: roles.single['id'] as String,
                grantedAt: now,
              ),
            );
      } else {
        final roles = await _sql(
          'SELECT r.code FROM roles r JOIN membership_roles mr ON mr.role_id=r.id WHERE mr.merchant_id=? AND mr.membership_id=?',
          [merchant, id],
        );
        if (roles.any((r) => r['code'] != 'staff')) {
          throw StateError('Only staff accounts can be edited here.');
        }
        await (_db.update(
          _db.userMemberships,
        )..where((t) => t.merchantId.equals(merchant) & t.id.equals(id))).write(
          UserMembershipsCompanion(
            shopId: Value(shop),
            isActive: body.containsKey('is_active')
                ? Value(body['is_active'] == true)
                : const Value.absent(),
          ),
        );
        if (hash != null) {
          await (_db.update(_db.userIdentities)
                ..where((t) => t.id.equals(current!['identity_id'] as String)))
              .write(
                UserIdentitiesCompanion(
                  passwordHash: Value(hash),
                  passwordSalt: Value(salt!),
                ),
              );
          // Password changes invalidate every persisted local session.
          await _db.customStatement(
            'DELETE FROM app_metadata WHERE key LIKE ? AND value=?',
            ['local-session:%', id],
          );
        }
      }
      await _auditLocal(actor, method, 'MEMBERSHIP', id, shop: shop);
      return _envelope({'id': id});
    });
  }
}
