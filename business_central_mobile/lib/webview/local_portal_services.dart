part of 'native_database_bridge.dart';

/// Service/repair extensions refer to the same local order/payment/inventory
/// identities as retail. Canonical records preserve fields absent from legacy
/// typed SQLite tables; they do not create another order or customer master.
extension LocalPortalServices on NativeDatabaseBridge {
  Future<void> _removeRecord(String merchant, String type, String id) async {
    await (_db.delete(_db.localCanonicalRecords)..where(
          (r) =>
              r.merchantId.equals(merchant) &
              r.entityType.equals(type) &
              r.entityId.equals(id),
        ))
        .go();
  }

  Map<String, String> _filters(Uri uri) => {
    for (final filter in (uri.queryParameters['filter'] ?? '').split(','))
      if (filter.contains(':'))
        filter.substring(0, filter.indexOf(':')): filter.substring(
          filter.indexOf(':') + 1,
        ),
  };

  Future<Map<String, dynamic>> _localCommand(
    String merchant,
    String scope,
    Map<String, dynamic> body,
    Future<Map<String, dynamic>> Function() apply,
  ) => _db.transaction(() async {
    final key = body['idempotency_key']?.toString();
    final marker = 'local-command:$merchant:$scope:$key';
    final hash = sha256.convert(utf8.encode(jsonEncode(body))).toString();
    if (key != null && key.isNotEmpty) {
      final saved = await _getSetting({'key': marker});
      if (saved != null) {
        final receipt = jsonDecode(saved) as Map;
        if (receipt['hash'] != hash) throw StateError('Idempotency conflict.');
        return Map<String, dynamic>.from(receipt['response'] as Map);
      }
    }
    final response = await apply();
    if (key != null && key.isNotEmpty) {
      await _saveSetting({
        'key': marker,
        'value': jsonEncode({'hash': hash, 'response': response}),
      });
    }
    return response;
  });

  bool _fieldVisible(dynamic configuration, Map<String, dynamic> values) {
    if (configuration is! Map || configuration.isEmpty) return true;
    if (configuration['all'] is List) {
      return (configuration['all'] as List).every(
        (r) => _fieldVisible(r, values),
      );
    }
    if (configuration['any'] is List) {
      final rules = configuration['any'] as List;
      return rules.isEmpty || rules.any((r) => _fieldVisible(r, values));
    }
    if (configuration['when'] is Map) {
      return _fieldVisible(configuration['when'], values);
    }
    final field = configuration['field'] ?? configuration['field_code'];
    if (field == null) return true;
    final exists = values.containsKey(field);
    final operator = configuration['operator'] ?? 'equals';
    final expected = configuration['value'] ?? configuration['equals'];
    if (operator == 'exists') return exists == (expected ?? true);
    if (!exists) return ['not_equals', 'not_in'].contains(operator);
    final same = jsonEncode(values[field]) == jsonEncode(expected);
    if (operator == 'not_equals') return !same;
    if (operator == 'in' || operator == 'not_in') {
      final contains = expected is List && expected.contains(values[field]);
      return operator == 'in' ? contains : !contains;
    }
    return same;
  }

  void _validateField(Map<String, dynamic> definition, dynamic value) {
    final type = definition['value_type'];
    final valid = switch (type) {
      'TEXT' || 'DATE' || 'SELECT' => value is String,
      'NUMBER' => value is num && value.isFinite,
      'BOOLEAN' => value is bool,
      _ => false,
    };
    if (!valid) throw StateError('Invalid value for ${definition['label']}.');
    if (type == 'DATE') {
      final parsed = DateTime.tryParse(value as String);
      if (parsed == null ||
          (value.length == 10 &&
              parsed.toIso8601String().substring(0, 10) != value)) {
        throw StateError('Invalid custom field date.');
      }
    }
    if (type == 'SELECT' &&
        !(definition['options'] as List? ?? []).any(
          (option) =>
              option == value || (option is Map && option['value'] == value),
        )) {
      throw StateError(
        'Choose a configured option for ${definition['label']}.',
      );
    }
    final rules = definition['validation_rules'] as Map? ?? {};
    if (value is num &&
        ((rules['min'] is num && value < (rules['min'] as num)) ||
            (rules['max'] is num && value > (rules['max'] as num)))) {
      throw StateError('Custom field value is outside its allowed range.');
    }
    if (value is String &&
        rules['pattern'] is String &&
        !RegExp(rules['pattern'] as String).hasMatch(value)) {
      throw StateError(
        'Custom field value does not match its validation rule.',
      );
    }
  }

  Future<int> _validateRepairFields(
    String merchant,
    String scope,
    Map<String, dynamic> fields,
  ) async {
    final definitions = <String, Map<String, dynamic>>{};
    var version = 1;
    final rows = await _records(merchant, 'FORM_DEFINITION');
    rows.sort(
      (a, b) => (a['entity_type'].toString().startsWith('REPAIR') ? 1 : 0)
          .compareTo(b['entity_type'].toString().startsWith('REPAIR') ? 1 : 0),
    );
    for (final definition in rows) {
      if (definition['is_active'] != true ||
          definition['field_scope'] != scope ||
          (definition['service_type'] != null &&
              definition['service_type'] != 'REPAIR')) {
        continue;
      }
      if (![
        (scope == 'TICKET' ? 'REPAIR_TICKET' : 'REPAIR_WORK_ITEM'),
        (scope == 'TICKET' ? 'SERVICE_TICKET' : 'SERVICE_WORK_ITEM'),
      ].contains(definition['entity_type'])) {
        continue;
      }
      definitions[definition['field_code'] as String] = definition;
      final current = definition['form_version'] as int? ?? 1;
      if (current > version) version = current;
    }
    for (final entry in fields.entries) {
      final definition = definitions[entry.key];
      if (definition == null) {
        throw StateError(
          'This field is not part of the active form: ${entry.key}.',
        );
      }
      _validateField(definition, entry.value);
    }
    for (final entry in definitions.entries) {
      if (entry.value['is_required'] == true &&
          _fieldVisible(entry.value['visibility_rules'], fields) &&
          !fields.containsKey(entry.key)) {
        throw StateError(
          'A required custom field is missing: ${entry.value['label']}.',
        );
      }
    }
    return version;
  }

  Future<Map<String, dynamic>?> _serviceRequest(
    Uri uri,
    String method,
    Map<String, dynamic> body,
    Map<String, dynamic> user,
    String? shop,
  ) async {
    final merchant = user['merchant_id'] as String;
    const collections = {
      '/services/catalog': 'SERVICE_DEFINITION',
      '/services/categories': 'SERVICE_CATEGORY',
      '/services/forms/definitions': 'FORM_DEFINITION',
      '/repairs/presets': 'REPAIR_PRESET',
      '/repairs/devices': 'REPAIR_DEVICE',
    };
    for (final entry in collections.entries) {
      if (uri.path != entry.key && !uri.path.startsWith('${entry.key}/')) {
        continue;
      }
      final suffix = uri.path.substring(entry.key.length);
      if (suffix.isNotEmpty && suffix.substring(1).contains('/')) continue;
      final type = entry.value;
      var rows = await _records(merchant, type);
      final filters = _filters(uri);
      if (type == 'REPAIR_PRESET') {
        final selected =
            uri.queryParameters['shop_id'] ?? filters['shop_id'] ?? shop;
        if (shop != null && selected != null && shop != selected) {
          throw StateError('Shop access denied.');
        }
        rows = rows
            .where((r) => selected == null || r['shop_id'] == selected)
            .toList();
      }
      final id = suffix.isEmpty
          ? body['id']?.toString() ?? NativeDatabaseBridge._uuid.v4()
          : suffix.substring(1);
      final current = rows.where((r) => r['id'] == id).firstOrNull;
      if (method == 'GET') {
        rows = rows
            .where(
              (r) =>
                  filters.entries.every(
                    (f) => r[f.key]?.toString() == f.value,
                  ) &&
                  (uri.queryParameters['preset_type'] == null ||
                      r['preset_type'] == uri.queryParameters['preset_type']),
            )
            .toList();
        return suffix.isEmpty
            ? _page(rows, uri)
            : _envelope(current ?? (throw StateError('Record not found.')));
      }
      _permission(user, 'tenant.write', ownerOnly: true);
      if (method != 'POST' && current == null) {
        throw StateError('Record not found.');
      }
      if (method == 'DELETE') {
        if (type == 'FORM_DEFINITION') {
          await _putRecord(merchant, type, {
            ...current!,
            'is_active': false,
            'form_version': (current['form_version'] as int? ?? 1) + 1,
          });
          await _auditLocal(user, 'DEACTIVATE', type, id);
          return _envelope(null);
        }
        if (type == 'SERVICE_DEFINITION' &&
            (await _records(
              merchant,
              'SERVICE_ITEM',
            )).any((r) => r['service_id'] == id)) {
          throw StateError(
            'Deactivate a service used by a ticket instead of deleting it.',
          );
        }
        await _removeRecord(merchant, type, id);
        await _auditLocal(user, 'DELETE', type, id, shop: shop);
        return _envelope(null);
      }
      if (!['POST', 'PATCH'].contains(method)) {
        throw StateError('Unsupported service action.');
      }
      final now = DateTime.now().toUtc().toIso8601String();
      final next = <String, dynamic>{
        'is_active': true,
        'created_at': now,
        ...?current,
        ...body,
        'id': id,
        'merchant_id': merchant,
        'updated_at': now,
      };
      if (type == 'SERVICE_DEFINITION') {
        _required(next, 'name');
        next['code'] ??= 'SVC-${id.replaceAll('-', '')}';
        next['labor_fee'] = _moneyText(
          _moneyMinor(next['labor_fee']?.toString() ?? '0'),
        );
        if (rows.any((r) => r['id'] != id && r['code'] == next['code'])) {
          throw StateError('Service code already exists.');
        }
        if (next['category_id'] != null &&
            await _record(
                  merchant,
                  'SERVICE_CATEGORY',
                  next['category_id'].toString(),
                ) ==
                null) {
          throw StateError('Service category not found.');
        }
      }
      if (type == 'SERVICE_CATEGORY') _required(next, 'name');
      if (type == 'REPAIR_DEVICE') _required(next, 'device_type');
      if (type == 'REPAIR_PRESET') {
        next['shop_id'] = shop ?? _required(next, 'shop_id');
        if ((await _sql('SELECT id FROM shops WHERE merchant_id=? AND id=?', [
          merchant,
          next['shop_id'],
        ])).isEmpty) {
          throw StateError('Shop not found.');
        }
        next['value'] = _required(next, 'value');
        if (!['ISSUE', 'CONDITION'].contains(next['preset_type'])) {
          throw StateError('Choose ISSUE or CONDITION.');
        }
        if (rows.any(
          (r) =>
              r['id'] != id &&
              r['shop_id'] == next['shop_id'] &&
              r['preset_type'] == next['preset_type'] &&
              r['value'] == next['value'],
        )) {
          throw StateError('Preset already exists.');
        }
      }
      if (type == 'FORM_DEFINITION') {
        _required(next, 'label');
        _required(next, 'field_code');
        next['module_code'] ??= 'SERVICE';
        if (!['TICKET', 'WORK_ITEM'].contains(next['field_scope']) ||
            ![
              'TEXT',
              'NUMBER',
              'BOOLEAN',
              'DATE',
              'SELECT',
            ].contains(next['value_type'])) {
          throw StateError('Invalid custom field type or scope.');
        }
        if (![
          'REPAIR_TICKET',
          'SERVICE_TICKET',
          'REPAIR_WORK_ITEM',
          'SERVICE_WORK_ITEM',
        ].contains(next['entity_type'])) {
          throw StateError('Invalid custom field entity type.');
        }
        next['options'] ??= <dynamic>[];
        next['validation_rules'] ??= <String, dynamic>{};
        next['visibility_rules'] ??= <String, dynamic>{};
        next['is_required'] ??= false;
        next['display_order'] ??= 0;
        next['printable'] ??= true;
        next['form_version'] = (current?['form_version'] as int? ?? 0) + 1;
        if (rows.any(
          (r) =>
              r['id'] != id &&
              r['entity_type'] == next['entity_type'] &&
              r['field_scope'] == next['field_scope'] &&
              r['field_code'] == next['field_code'] &&
              r['service_type'] == next['service_type'],
        )) {
          throw StateError('Field code already exists in this form.');
        }
        if (next['value_type'] == 'SELECT' &&
            (next['options'] is! List || (next['options'] as List).isEmpty)) {
          throw StateError('Selection options are required.');
        }
        final pattern = (next['validation_rules'] as Map)['pattern'];
        if (pattern != null) RegExp(pattern.toString());
      }
      await _db.transaction(() async {
        await _putRecord(merchant, type, next);
        await _auditLocal(user, method, type, id, shop: shop);
      });
      return _envelope(next);
    }
    final items = RegExp(
      r'^/services/orders/([^/]+)/items$',
    ).firstMatch(uri.path);
    if (items != null && method == 'GET') {
      final service = await _record(merchant, 'SERVICE_ORDER', items.group(1)!);
      if (service == null || (shop != null && service['shop_id'] != shop)) {
        throw StateError('Service order not found.');
      }
      return _page(
        (await _records(
          merchant,
          'SERVICE_ITEM',
        )).where((r) => r['service_order_id'] == service['id']).toList(),
        uri,
      );
    }
    return null;
  }
}
