part of 'native_database_bridge.dart';

extension LocalPortalRepairs on NativeDatabaseBridge {
  Map<String, dynamic> _repairDetailsFields(Map<String, dynamic> body) => {
    for (final key in [
      'device',
      'issues',
      'conditions',
      'issue_description',
      'note',
      'waiting_days',
      'waiting_end_date',
      'fields',
      'status',
      'summary',
      'assigned_membership_id',
    ])
      if (body.containsKey(key)) key: body[key],
  };
  BigInt _repairQuantity(dynamic value) {
    final quantity = _costMicro(value?.toString() ?? '');
    if (quantity <= BigInt.zero || quantity > BigInt.from(1000000000000000)) {
      throw StateError(
        'Quantity must be positive and no greater than one billion.',
      );
    }
    return quantity;
  }

  BigInt _repairLineGross(Map<String, dynamic> line) =>
      line['billing_gross'] != null
      ? _moneyMinor(line['billing_gross'].toString())
      : _roundedDivide(
          _moneyMinor(line['unit_price'].toString()) *
              _repairQuantity(line['quantity']),
          BigInt.from(1000000),
        );

  Future<Map<String, dynamic>> _repairRecord(
    String merchant,
    String id,
    String? shop,
  ) async {
    final repair = await _record(merchant, 'REPAIR_ORDER', id);
    if (repair == null || (shop != null && repair['shop_id'] != shop)) {
      throw StateError('Repair ticket not found in this shop.');
    }
    return repair;
  }

  Future<List<Map<String, dynamic>>> _repairChildren(
    String merchant,
    String type,
    String id,
  ) => _recordsWith(merchant, type, 'repair_order_id', id);

  /// Lines of one order: retail lines and the service lines of repairs.
  Future<List<Map<String, dynamic>>> _canonicalOrderLines(
    String merchant,
    String order,
  ) async {
    final rows = <Map<String, dynamic>>[
      ...await _sql(
        'SELECT * FROM local_order_lines WHERE merchant_id=? AND order_id=?',
        [merchant, order],
      ),
      ...await _recordsWith(merchant, 'ORDER_LINE', 'order_id', order),
    ];
    for (final row in rows) {
      final asset = await _record(
        merchant,
        'ORDER_LINE_ASSET',
        row['id'] as String,
      );
      if (asset != null) row['asset_id'] = asset['asset_id'];
    }
    return rows;
  }

  /// Lines of every order of a shop, optionally only of orders in a period.
  Future<Map<String, List<Map<String, dynamic>>>> _linesByOrder(
    String merchant,
    String shop, {
    String? from,
    String? to,
  }) async {
    final rows = <Map<String, dynamic>>[
      ...await _sql(
        'SELECT l.* FROM local_orders o JOIN local_order_lines l ON l.merchant_id=o.merchant_id AND l.order_id=o.id '
        'WHERE o.merchant_id=? AND o.shop_id=?'
        '${from == null ? '' : ' AND o.created_at>=?'}${to == null ? '' : ' AND o.created_at<?'}',
        [merchant, shop, ?from, ?to],
      ),
      ...await _records(merchant, 'ORDER_LINE'),
    ];
    final assets = await _recordsById(merchant, 'ORDER_LINE_ASSET');
    for (final row in rows) {
      final asset = assets[row['id']];
      if (asset != null) row['asset_id'] = asset['asset_id'];
    }
    return _groupBy(rows, 'order_id');
  }

  Future<Map<String, dynamic>> _repairView(
    String merchant,
    Map<String, dynamic> repair,
  ) async {
    final workItems = await _repairChildren(
      merchant,
      'REPAIR_WORK_ITEM',
      repair['id'] as String,
    );
    workItems.sort(
      (a, b) =>
          (a['sequence_number'] as int).compareTo(b['sequence_number'] as int),
    );
    final lines = await _canonicalOrderLines(
      merchant,
      repair['order_id'] as String,
    );
    final payments = await _repairChildren(
      merchant,
      'REPAIR_PAYMENT',
      repair['id'] as String,
    );
    final refunds = await _sql(
      'SELECT * FROM local_refunds WHERE merchant_id=? AND order_id=? AND status=?',
      [merchant, repair['order_id'], 'SUCCEEDED'],
    );
    final subtotal = _moneyMinor(repair['subtotal'].toString());
    final discount = _moneyMinor(repair['discount_total'].toString());
    final tax = _moneyMinor(repair['tax_amount'].toString());
    for (final work in workItems) {
      var gross = BigInt.zero;
      for (final line in lines.where((l) => l['work_item_id'] == work['id'])) {
        gross += _repairLineGross(line);
      }
      final itemDiscount = subtotal == BigInt.zero
          ? BigInt.zero
          : _roundedDivide(discount * gross, subtotal);
      final itemTax = subtotal == BigInt.zero
          ? BigInt.zero
          : _roundedDivide(tax * gross, subtotal);
      final total = gross - itemDiscount + itemTax;
      var paid = BigInt.zero;
      for (final payment in payments) {
        final amount = _moneyMinor(payment['amount'].toString());
        final refunded = refunds
            .where((r) => r['payment_id'] == payment['id'])
            .fold<BigInt>(
              BigInt.zero,
              (s, r) => s + _moneyMinor(r['amount'].toString()),
            );
        for (final allocation in payment['allocations'] as List? ?? []) {
          if ((allocation as Map)['work_item_id'] == work['id'] &&
              amount > BigInt.zero) {
            paid += _roundedDivide(
              _moneyMinor(allocation['amount'].toString()) *
                  (amount - refunded),
              amount,
            );
          }
        }
      }
      work['financials'] = {
        'subtotal': _moneyText(gross),
        'discount_total': _moneyText(itemDiscount),
        'tax_amount': _moneyText(itemTax),
        'total': _moneyText(total),
        'paid': _moneyText(paid),
        'balance': _moneyText(total > paid ? total - paid : BigInt.zero),
      };
    }
    final starts =
        workItems.map((w) => w['waiting_start_date'].toString()).toList()
          ..sort();
    final ends = workItems.map((w) => w['waiting_end_date'].toString()).toList()
      ..sort();
    return {
      ...repair,
      'work_items': workItems,
      if (starts.isNotEmpty) 'waiting_start_date': starts.first,
      if (ends.isNotEmpty) 'waiting_end_date': ends.last,
      'waiting_days': starts.isEmpty
          ? 0
          : DateTime.parse(
              ends.last,
            ).difference(DateTime.parse(starts.first)).inDays,
    };
  }

  Future<BigInt> _repairPromotion(
    String merchant,
    Map<String, dynamic> repair,
    String id,
    BigInt gross, {
    Map<String, dynamic>? variant,
    BigInt? minimumBase,
  }) async {
    final previous = (await _records(merchant, 'ORDER_PROMOTION'))
        .where(
          (r) => r['order_id'] == repair['order_id'] && r['promotion_id'] == id,
        )
        .firstOrNull;
    if (previous != null &&
        (variant != null || previous['kind'] != 'SERVICE')) {
      throw StateError('This promotion is already applied to the repair.');
    }
    final promotion = await _record(merchant, 'PROMOTION', id);
    final now = DateTime.now().toUtc();
    if (promotion == null ||
        (previous == null &&
            (promotion['is_active'] != true ||
                (promotion['starts_at'] != null &&
                    DateTime.parse(
                      promotion['starts_at'].toString(),
                    ).isAfter(now)) ||
                (promotion['ends_at'] != null &&
                    !DateTime.parse(
                      promotion['ends_at'].toString(),
                    ).isAfter(now)) ||
                (promotion['usage_limit'] != null &&
                    (promotion['redemption_count'] as num? ?? 0) >=
                        (promotion['usage_limit'] as num))))) {
      throw StateError('Promotion is unavailable.');
    }
    if ((minimumBase ?? gross) <
        _moneyMinor(promotion['minimum_subtotal']?.toString() ?? '0')) {
      throw StateError('The repair total does not meet the promotion minimum.');
    }
    final scopes = (await _records(
      merchant,
      'PROMOTION_SCOPE',
    )).where((r) => r['promotion_id'] == id).toList();
    if (scopes.isNotEmpty &&
        (variant == null ||
            !scopes.any(
              (r) =>
                  r['product_id'] == variant['product_id'] &&
                  (r['variant_id'] == null || r['variant_id'] == variant['id']),
            ))) {
      throw StateError('This promotion does not apply to this repair line.');
    }
    var discount = promotion['promotion_type'] == 'PERCENTAGE'
        ? _roundedDivide(
            gross * _moneyMinor(promotion['value'].toString()),
            BigInt.from(10000),
          )
        : _moneyMinor(promotion['value'].toString());
    if (discount > gross) discount = gross;
    if (previous == null) {
      await _putRecord(merchant, 'ORDER_PROMOTION', {
        'id': NativeDatabaseBridge._uuid.v4(),
        'order_id': repair['order_id'],
        'promotion_id': id,
        'kind': variant == null ? 'SERVICE' : 'PART',
      });
      await _putRecord(merchant, 'PROMOTION', {
        ...promotion,
        'redemption_count': (promotion['redemption_count'] as num? ?? 0) + 1,
      });
    }
    return discount;
  }

  Future<void> _priceRepair(
    String merchant,
    Map<String, dynamic> repair, {
    bool reprice = true,
  }) async {
    final lines = await _canonicalOrderLines(
      merchant,
      repair['order_id'] as String,
    );
    var subtotal = BigInt.zero;
    for (final line in lines) {
      subtotal += _repairLineGross(line);
    }
    final serviceSubtotal = lines
        .where((l) => l['part_id'] == null)
        .fold<BigInt>(BigInt.zero, (sum, line) => sum + _repairLineGross(line));
    var serviceDiscount = reprice
        ? BigInt.zero
        : _moneyMinor(repair['service_discount']?.toString() ?? '0');
    final promotionId = repair['promotion_id']?.toString();
    if (reprice && promotionId != null && promotionId.isNotEmpty) {
      serviceDiscount = await _repairPromotion(
        merchant,
        repair,
        promotionId,
        serviceSubtotal,
      );
    }
    final partDiscount = lines
        .where((l) => l['part_id'] != null)
        .fold<BigInt>(
          BigInt.zero,
          (sum, line) =>
              sum + _moneyMinor(line['part_discount']?.toString() ?? '0'),
        );
    final discount = serviceDiscount + partDiscount;
    repair['service_discount'] = _moneyText(serviceDiscount);
    final settings = await _record(
      merchant,
      'SHOP',
      repair['shop_id'] as String,
    );
    final tax = !reprice
        ? _moneyMinor(repair['tax_amount'].toString())
        : settings?['include_tax'] == true
        ? _roundedDivide(
            (subtotal - discount) *
                _moneyMinor(settings?['tax_rate']?.toString() ?? '0'),
            BigInt.from(10000),
          )
        : BigInt.zero;
    final total = subtotal - discount + tax;
    final payments = await _sql(
      'SELECT * FROM local_payments WHERE merchant_id=? AND order_id=?',
      [merchant, repair['order_id']],
    );
    final refunds = await _sql(
      'SELECT * FROM local_refunds WHERE merchant_id=? AND order_id=? AND status=?',
      [merchant, repair['order_id'], 'SUCCEEDED'],
    );
    final paid =
        payments.fold<BigInt>(
          BigInt.zero,
          (s, p) => s + _moneyMinor(p['amount'].toString()),
        ) -
        refunds.fold<BigInt>(
          BigInt.zero,
          (s, r) => s + _moneyMinor(r['amount'].toString()),
        );
    if (paid > total) {
      throw StateError(
        'Ticket total cannot be lower than its captured payments.',
      );
    }
    repair.addAll({
      'subtotal': _moneyText(subtotal),
      'discount_total': _moneyText(discount),
      'tax_amount': _moneyText(tax),
      'total_cost': _moneyText(total),
      'deposit_paid': _moneyText(paid),
      // Work that was free of charge is settled once it is completed.
      'payment_status':
          paid >= total &&
              (total > BigInt.zero || repair['status'] == 'COMPLETED')
          ? 'PAID'
          : paid > BigInt.zero
          ? 'DEPOSIT_PAID'
          : 'UNPAID',
    });
    var allocatedDiscount = BigInt.zero;
    var allocatedTax = BigInt.zero;
    var cumulative = BigInt.zero;
    var cumulativeNet = BigInt.zero;
    for (final line in lines) {
      final gross = _repairLineGross(line);
      final isPart = line['part_id'] != null;
      if (!isPart) cumulative += gross;
      final shareDiscount = isPart
          ? _moneyMinor(line['part_discount']?.toString() ?? '0')
          : serviceSubtotal == BigInt.zero
          ? BigInt.zero
          : serviceDiscount * cumulative ~/ serviceSubtotal - allocatedDiscount;
      cumulativeNet += gross - shareDiscount;
      final shareTax = subtotal == discount
          ? BigInt.zero
          : tax * cumulativeNet ~/ (subtotal - discount) - allocatedTax;
      if (!isPart) allocatedDiscount += shareDiscount;
      allocatedTax += shareTax;
      await _putRecord(merchant, 'ORDER_LINE', {
        ...line,
        'discount_amount': _moneyText(shareDiscount),
        'tax_amount': _moneyText(shareTax),
        'line_total': _moneyText(gross - shareDiscount + shareTax),
      });
    }
    await (_db.update(_db.localOrders)..where(
          (r) =>
              r.merchantId.equals(merchant) &
              r.id.equals(repair['order_id'] as String),
        ))
        .write(
          LocalOrdersCompanion(
            subtotal: Value(_moneyText(subtotal)),
            discountTotal: Value(_moneyText(discount)),
            taxTotal: Value(_moneyText(tax)),
            grandTotal: Value(_moneyText(total)),
          ),
        );
    await _putRecord(merchant, 'REPAIR_ORDER', repair);
  }

  /// Dates are compared as UTC midnights, so that a clock change on this device
  /// cannot make a day longer or shorter.
  DateTime? _utcDate(String date) => DateTime.tryParse('${date}T00:00:00Z');

  /// The day a new work item's waiting starts: the shop's own day. The portal
  /// counts both values it sends from that day, and the shop's zone need not be
  /// this device's. No zone is more than a day away from UTC.
  String _waitingStartDate(String receivedAt, Map<String, dynamic> body) {
    final received = DateTime.parse(receivedAt);
    final days = body['waiting_days'];
    final end = _utcDate(body['waiting_end_date']?.toString() ?? '');
    if (days is int && days >= 0 && days <= 36500 && end != null) {
      final start = end.subtract(Duration(days: days));
      final utcDay = _utcDate(
        received.toUtc().toIso8601String().substring(0, 10),
      )!;
      if (start.difference(utcDay).inDays.abs() <= 1) {
        return start.toIso8601String().substring(0, 10);
      }
    }
    return received.toLocal().toIso8601String().substring(0, 10);
  }

  Future<Map<String, dynamic>> _repairWork(
    String merchant,
    Map<String, dynamic> repair,
    Map<String, dynamic> body,
    int sequence, {
    Map<String, dynamic>? current,
  }) async {
    final device = Map<String, dynamic>.from(
      body['device'] as Map? ?? current?['device'] as Map? ?? {},
    );
    _required(device, 'device_type');
    final issueValue =
        body['issues'] ??
        (body.containsKey('issue_description')
            ? [body['issue_description']]
            : current?['issues']);
    List<String> textList(dynamic value) {
      if (value is! List || value.length > 100) {
        throw StateError('Use a list of at most 100 values.');
      }
      final result = value
          .map((v) => v.toString().trim())
          .where((v) => v.isNotEmpty)
          .toList();
      if (result.any((v) => v.length > 1000)) {
        throw StateError('Issue and condition text is too long.');
      }
      return result;
    }

    final issues = textList(issueValue ?? []);
    if (issues.isEmpty) {
      throw StateError('At least one device issue is required.');
    }
    final conditions = textList(
      body['conditions'] ?? current?['conditions'] ?? [],
    );
    final type = body['type'] ?? current?['type'] ?? 'DEVICE';
    if (!['DEVICE', 'VEHICLE', 'PATIENT', 'OTHER'].contains(type)) {
      throw StateError('Invalid work item type.');
    }
    final status = body['status'] ?? current?['status'] ?? 'OPEN';
    if (!['OPEN', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'].contains(status)) {
      throw StateError('Invalid work item status.');
    }
    final start =
        current?['waiting_start_date']?.toString() ??
        _waitingStartDate(repair['received_at'].toString(), body);
    final days = body['waiting_days'] ?? current?['waiting_days'] ?? 0;
    if (days is! int || days < 0 || days > 36500) {
      throw StateError('Waiting days must be a nonnegative whole number.');
    }
    final end =
        body['waiting_end_date']?.toString() ??
        (body.containsKey('waiting_days') || current == null
            ? _utcDate(
                start,
              )!.add(Duration(days: days)).toIso8601String().substring(0, 10)
            : current['waiting_end_date'].toString());
    final endDate = _utcDate(end);
    if (endDate == null ||
        endDate.toIso8601String().substring(0, 10) != end ||
        endDate.isBefore(_utcDate(start)!)) {
      throw StateError('Waiting end date must follow its start.');
    }
    if (body.containsKey('waiting_days') &&
        body.containsKey('waiting_end_date') &&
        endDate.difference(_utcDate(start)!).inDays != days) {
      throw StateError('Waiting days and end date must agree.');
    }
    final fields = Map<String, dynamic>.from(
      body['fields'] as Map? ?? current?['fields'] as Map? ?? {},
    );
    final version = current == null || body.containsKey('fields')
        ? await _validateRepairFields(merchant, 'WORK_ITEM', fields)
        : current['form_version'];
    final id =
        current?['id']?.toString() ??
        body['id']?.toString() ??
        NativeDatabaseBridge._uuid.v4();
    if (current == null &&
        await _record(merchant, 'REPAIR_WORK_ITEM', id) != null) {
      throw StateError('Work item ID already exists.');
    }
    final deviceId =
        current?['device']?['id']?.toString() ??
        NativeDatabaseBridge._uuid.v4();
    device.addAll({
      'id': deviceId,
      'merchant_id': merchant,
      'customer_id': repair['customer_id'],
      'metadata': device['metadata'] ?? {},
      'created_at': current?['device']?['created_at'] ?? repair['received_at'],
    });
    await _putRecord(merchant, 'REPAIR_DEVICE', device);
    final work = <String, dynamic>{
      ...?current,
      ...body,
      'id': id,
      'repair_order_id': repair['id'],
      'service_order_id': repair['service_order_id'],
      'shop_id': repair['shop_id'],
      'sequence_number': sequence,
      'type': type,
      'status': status,
      'device': device,
      'issues': issues,
      'conditions': conditions,
      'issue_description': issues.first,
      'waiting_start_date': start,
      'waiting_end_date': end,
      'waiting_days': endDate.difference(DateTime.parse(start)).inDays,
      'fields': fields,
      'form_version': version,
      'additional_fee': _moneyText(
        _moneyMinor(
          body['additional_fee']?.toString() ??
              current?['additional_fee']?.toString() ??
              '0',
        ),
      ),
      'fee_line_id': current?['fee_line_id'] ?? NativeDatabaseBridge._uuid.v4(),
    };
    await _putRecord(merchant, 'REPAIR_WORK_ITEM', work);
    final fee = _moneyMinor(work['additional_fee'] as String);
    if (fee > BigInt.zero) {
      await _putRecord(merchant, 'ORDER_LINE', {
        ...?await _record(
          merchant,
          'ORDER_LINE',
          work['fee_line_id'] as String,
        ),
        'id': work['fee_line_id'],
        'order_id': repair['order_id'],
        'work_item_id': id,
        'description': 'Repair fee',
        'name': 'Repair fee',
        'quantity': '1',
        'unit_price': _moneyText(fee),
      });
    } else {
      await _removeRecord(
        merchant,
        'ORDER_LINE',
        work['fee_line_id'] as String,
      );
    }
    for (final entry in {'ISSUE': issues, 'CONDITION': conditions}.entries) {
      for (final value in entry.value) {
        final existing = await _records(merchant, 'REPAIR_PRESET');
        if (!existing.any(
          (r) =>
              r['shop_id'] == repair['shop_id'] &&
              r['preset_type'] == entry.key &&
              r['value'] == value,
        )) {
          await _putRecord(merchant, 'REPAIR_PRESET', {
            'id': NativeDatabaseBridge._uuid.v4(),
            'merchant_id': merchant,
            'shop_id': repair['shop_id'],
            'preset_type': entry.key,
            'value': value,
            'created_at': repair['received_at'],
            'updated_at': repair['received_at'],
          });
        }
      }
    }
    return work;
  }

  Future<String?> _repairWorkId(
    String merchant,
    Map<String, dynamic> repair,
    dynamic requested, {
    bool requireForMultiple = true,
  }) async {
    final works = await _repairChildren(
      merchant,
      'REPAIR_WORK_ITEM',
      repair['id'] as String,
    );
    if (requested == null || requested.toString().isEmpty) {
      if (requireForMultiple && works.length > 1) {
        throw StateError('Select the work item for this line.');
      }
      return works.firstOrNull?['id']?.toString();
    }
    if (!works.any((w) => w['id'] == requested)) {
      throw StateError('Work item belongs to another ticket.');
    }
    return requested.toString();
  }

  Future<Map<String, dynamic>> _repairServiceLine(
    String merchant,
    Map<String, dynamic> repair,
    Map<String, dynamic> body,
  ) async {
    final quantity = _repairQuantity(body['quantity'] ?? '1');
    final work = await _repairWorkId(merchant, repair, body['work_item_id']);
    if ((body['service_id'] == null) == (body['variant_id'] == null)) {
      throw StateError('Choose exactly one service or non-stock product.');
    }
    String price;
    String description;
    if (body['service_id'] != null) {
      final service = await _record(
        merchant,
        'SERVICE_DEFINITION',
        body['service_id'].toString(),
      );
      if (service == null || service['is_active'] != true) {
        throw StateError('Service is unavailable.');
      }
      price = service['labor_fee'].toString();
      description = service['name'].toString();
    } else {
      final variant = (await _localVariants(
        merchant,
      )).where((v) => v['id'] == body['variant_id']).firstOrNull;
      if (variant == null || variant['is_stock_tracked'] == true) {
        throw StateError(
          'Stock-tracked products must be added as replacement parts.',
        );
      }
      if ((await _record(
            merchant,
            'PRODUCT',
            variant['product_id'].toString(),
          ))?['is_active'] !=
          true) {
        throw StateError('Product is inactive.');
      }
      price = variant['price'].toString();
      description = variant['name'].toString();
    }
    final id = NativeDatabaseBridge._uuid.v4();
    final item = {
      'id': id,
      'merchant_id': merchant,
      'repair_order_id': repair['id'],
      'service_order_id': repair['service_order_id'],
      'work_item_id': work,
      if (body['service_id'] != null) 'service_id': body['service_id'],
      if (body['variant_id'] != null) 'variant_id': body['variant_id'],
      'description': description,
      'name': description,
      'quantity': (quantity.toDouble() / 1000000).toStringAsFixed(6),
      'unit_price': price,
      'status': 'OPEN',
    };
    await _putRecord(merchant, 'SERVICE_ITEM', item);
    await _putRecord(merchant, 'ORDER_LINE', {
      ...item,
      'order_id': repair['order_id'],
    });
    return item;
  }

  Future<Map<String, dynamic>> _repairPart(
    String merchant,
    Map<String, dynamic> repair,
    Map<String, dynamic> body,
    Map<String, dynamic> user,
  ) async {
    final orderStatus = (await _sql(
      'SELECT status FROM local_orders WHERE merchant_id=? AND id=?',
      [merchant, repair['order_id']],
    )).single['status'];
    if (['FULFILLED', 'REFUNDED', 'CANCELLED'].contains(orderStatus)) {
      throw StateError('This order cannot consume another repair part.');
    }
    final work = await _repairWorkId(merchant, repair, body['work_item_id']);
    final quantityMicro = _repairQuantity(body['quantity']);
    final quantity = quantityMicro.toDouble() / 1000000;
    final variant = (await _localVariants(
      merchant,
    )).where((v) => v['id'] == body['variant_id']).firstOrNull;
    if (variant == null) {
      throw StateError('Replacement product is unavailable.');
    }
    final assetId = body['asset_id']?.toString().isNotEmpty == true
        ? body['asset_id'].toString()
        : null;
    if (assetId != null && quantity != 1) {
      throw StateError('A serialized replacement part must have quantity one.');
    }
    await _validateSaleAsset(
      merchant,
      repair['shop_id'] as String,
      variant['id'] as String,
      assetId,
      quantity.toInt(),
    );
    final product = await _record(
      merchant,
      'PRODUCT',
      variant['product_id'].toString(),
    );
    if (product?['is_active'] != true) {
      throw StateError('Replacement product is inactive.');
    }
    final price = _moneyMinor(variant['price'].toString());
    if (price <= BigInt.zero) {
      throw StateError('Set a price for this replacement part first.');
    }
    final id = body['id']?.toString() ?? NativeDatabaseBridge._uuid.v4();
    if (await _record(merchant, 'REPAIR_PART', id) != null) {
      throw StateError('Part ID already exists.');
    }
    final status = body['status'] ?? 'REQUESTED';
    if (!['REQUESTED', 'RESERVED', 'USED', 'RETURNED'].contains(status)) {
      throw StateError('Invalid part status.');
    }
    final item = <String, dynamic>{
      'id': id,
      'merchant_id': merchant,
      'shop_id': repair['shop_id'],
      'repair_order_id': repair['id'],
      'work_item_id': work,
      'variant_id': variant['id'],
      'asset_id': ?assetId,
      'quantity': quantity.toStringAsFixed(6),
      'unit_price': _moneyText(price),
      'status': status,
    };
    if (status == 'USED') {
      if (variant['is_stock_tracked'] == true) {
        final shop = repair['shop_id'] as String;
        if (await _shopBalance(merchant, shop, variant['id'] as String) +
                0.0000001 <
            quantity) {
          throw StateError('Insufficient stock for the repair part.');
        }
        final location = (await _sql(
          'SELECT id FROM locations WHERE merchant_id=? AND shop_id=? AND is_active=1 ORDER BY created_at LIMIT 1',
          [merchant, shop],
        )).first;
        final movement = NativeDatabaseBridge._uuid.v4();
        final cost = await _consumeLocalCost(
          merchant,
          shop,
          variant['id'] as String,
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
                shopId: shop,
                variantId: variant['id'] as String,
                movementType: 'SALE',
                sourceLocationId: Value(location['id'] as String),
                orderLineId: Value(id),
                quantity: (-quantity).toStringAsFixed(6),
                totalCost: _moneyText(cost),
                eventKey: 'repair-part:$id',
                occurredAt: now,
                createdAt: now,
              ),
            );
        if (assetId != null) {
          await _recordAssetSale(
            merchant,
            shop,
            repair['order_id'] as String,
            id,
            movement,
            assetId,
          );
        }
        await (_db.update(_db.cachedCatalogVariants)..where(
              (r) =>
                  r.merchantId.equals(merchant) &
                  r.id.equals(variant['id'] as String),
            ))
            .write(
              CachedCatalogVariantsCompanion(
                quantityOnHand: Value(
                  (double.parse(variant['quantity_on_hand'].toString()) -
                          quantity)
                      .toStringAsFixed(6),
                ),
              ),
            );
      }
      final promotionId = body['promotion_id']?.toString();
      final gross = _roundedDivide(price * quantityMicro, BigInt.from(1000000));
      final partDiscount = promotionId == null || promotionId.isEmpty
          ? BigInt.zero
          : await _repairPromotion(
              merchant,
              repair,
              promotionId,
              gross,
              variant: variant,
              minimumBase: _moneyMinor(repair['total_cost'].toString()) + gross,
            );
      final line = {
        ...item,
        'part_discount': _moneyText(partDiscount),
        'service_order_id': repair['service_order_id'],
        'order_id': repair['order_id'],
        'description': variant['name'],
        'name': variant['name'],
        'sku': variant['sku'],
        'part_id': id,
      };
      await _putRecord(merchant, 'ORDER_LINE', line);
      await _putRecord(merchant, 'SERVICE_ITEM', {...line, 'status': 'OPEN'});
      await (_db.update(_db.localOrders)..where(
            (r) =>
                r.merchantId.equals(merchant) &
                r.id.equals(repair['order_id'] as String),
          ))
          .write(const LocalOrdersCompanion(status: Value('CONFIRMED')));
    }
    await _putRecord(merchant, 'REPAIR_PART', item);
    await _priceRepair(merchant, repair);
    await _auditLocal(
      user,
      'ADD_PART',
      'REPAIR_ORDER',
      repair['id'] as String,
      shop: repair['shop_id'] as String,
    );
    return {...item, 'repair_total': repair['total_cost']};
  }

  Future<Map<String, dynamic>> _repairPayment(
    String merchant,
    Map<String, dynamic> repair,
    Map<String, dynamic> body,
  ) async {
    final amount = _moneyMinor(_required(body, 'amount'));
    final outstanding =
        _moneyMinor(repair['total_cost'].toString()) -
        _moneyMinor(repair['deposit_paid'].toString());
    final kind = _required(body, 'kind');
    if (!['DEPOSIT', 'FINAL'].contains(kind) ||
        amount <= BigInt.zero ||
        amount > outstanding ||
        (kind == 'FINAL' && amount != outstanding)) {
      throw StateError(
        'Payment must fit the outstanding repair balance; FINAL must pay it exactly.',
      );
    }
    final paymentType = (await _records(merchant, 'PAYMENT_TYPE'))
        .where(
          (p) =>
              p['is_active'] == true &&
              (body['payment_type_id'] != null
                  ? p['id'] == body['payment_type_id']
                  : p['name'].toString().toLowerCase() ==
                        body['method']?.toString().toLowerCase()),
        )
        .firstOrNull;
    if (paymentType == null || paymentType['category_code'] != 'CASH') {
      throw StateError(
        'Select an active cash payment type for this offline payment.',
      );
    }
    final view = await _repairView(merchant, repair);
    final works = view['work_items'] as List;
    final allocations = <Map<String, dynamic>>[];
    var remaining = amount;
    final requested = body['allocations'] as List? ?? [];
    final seen = <String>{};
    if (requested.isNotEmpty) {
      for (final raw in requested) {
        final allocation = Map<String, dynamic>.from(raw as Map);
        final work = works
            .where((w) => w['id'] == allocation['work_item_id'])
            .firstOrNull;
        final value = _moneyMinor(_required(allocation, 'amount'));
        if (work == null ||
            !seen.add(allocation['work_item_id'].toString()) ||
            value <= BigInt.zero ||
            value >
                _moneyMinor(work['financials']['balance'].toString()) +
                    BigInt.from(2)) {
          throw StateError('Invalid work-item payment allocation.');
        }
        remaining -= value;
        allocations.add({
          'work_item_id': allocation['work_item_id'],
          'amount': _moneyText(value),
        });
      }
    } else {
      for (final work in works) {
        final balance = _moneyMinor(work['financials']['balance'].toString());
        final value = balance < remaining ? balance : remaining;
        if (value > BigInt.zero) {
          allocations.add({
            'work_item_id': work['id'],
            'amount': _moneyText(value),
          });
          remaining -= value;
        }
      }
      if (remaining > BigInt.zero &&
          remaining <= BigInt.from(2) &&
          allocations.isNotEmpty) {
        final last = allocations.last;
        last['amount'] = _moneyText(
          _moneyMinor(last['amount'].toString()) + remaining,
        );
        remaining = BigInt.zero;
      }
    }
    if (remaining != BigInt.zero) {
      throw StateError('Payment allocations must equal the captured amount.');
    }
    final id = NativeDatabaseBridge._uuid.v4();
    final now = DateTime.now().toUtc().toIso8601String();
    final key = _required(body, 'idempotency_key');
    await _db
        .into(_db.localPayments)
        .insert(
          LocalPaymentsCompanion.insert(
            id: id,
            merchantId: merchant,
            orderId: repair['order_id'] as String,
            method: paymentType['name'].toString(),
            status: 'CAPTURED',
            amount: _moneyText(amount),
            idempotencyKey: key,
            capturedAt: Value(now),
            createdAt: now,
          ),
        );
    final payment = {
      'id': id,
      'repair_order_id': repair['id'],
      'kind': kind,
      'method': paymentType['name'],
      'payment_type_id': paymentType['id'],
      'category_code': 'CASH',
      'status': 'CAPTURED',
      'amount': _moneyText(amount),
      'created_at': now,
      'allocations': allocations,
    };
    await _putRecord(merchant, 'REPAIR_PAYMENT', payment);
    await _priceRepair(merchant, repair, reprice: false);
    await (_db.update(_db.localOrders)..where(
          (r) =>
              r.merchantId.equals(merchant) &
              r.id.equals(repair['order_id'] as String),
        ))
        .write(
          LocalOrdersCompanion(
            paymentMethod: Value(paymentType['name'].toString()),
          ),
        );
    if (repair['payment_status'] == 'PAID' &&
        repair['status'] == 'READY_FOR_PICKUP') {
      repair['status'] = 'COMPLETED';
      repair['completed_at'] = now;
      await _putRecord(merchant, 'REPAIR_ORDER', repair);
    }
    await _settleRepair(merchant, repair);
    return payment;
  }

  /// Payment and work are separate, as on the server: paying in advance never
  /// finishes a repair. Only a paid and completed repair fulfills its order.
  Future<void> _settleRepair(
    String merchant,
    Map<String, dynamic> repair,
  ) async {
    final done =
        repair['payment_status'] == 'PAID' && repair['status'] == 'COMPLETED';
    if (!done && repair['payment_status'] == 'UNPAID') return;
    await (_db.update(_db.localOrders)..where(
          (r) =>
              r.merchantId.equals(merchant) &
              r.id.equals(repair['order_id'] as String),
        ))
        .write(
          LocalOrdersCompanion(
            status: Value(done ? 'FULFILLED' : 'PENDING_PAYMENT'),
          ),
        );
    if (!done) return;
    for (final work in await _repairChildren(
      merchant,
      'REPAIR_WORK_ITEM',
      repair['id'] as String,
    )) {
      await _putRecord(merchant, 'REPAIR_WORK_ITEM', {
        ...work,
        'status': 'COMPLETED',
      });
    }
    final service = await _record(
      merchant,
      'SERVICE_ORDER',
      repair['service_order_id'].toString(),
    );
    if (service != null) {
      await _putRecord(merchant, 'SERVICE_ORDER', {
        ...service,
        'status': 'COMPLETED',
        'completed_at': service['completed_at'] ?? repair['completed_at'],
      });
    }
  }

  Future<Map<String, dynamic>?> _repairRequest(
    Uri uri,
    String method,
    Map<String, dynamic> body,
    Map<String, dynamic> user,
    String? shop,
  ) async {
    if (!uri.path.startsWith('/repairs/') &&
        !uri.path.startsWith('/services/orders')) {
      return null;
    }
    final merchant = user['merchant_id'] as String;
    final path = uri.path;
    if (method != 'GET') {
      final settings = shop == null
          ? null
          : await _record(merchant, 'SHOP', shop);
      if (!(settings?['module_codes'] as List? ?? []).contains('repair')) {
        throw StateError('The repair module is disabled for this shop.');
      }
    }
    if (path == '/repairs/tickets' && method == 'POST') {
      if (shop == null) {
        throw StateError('Select a shop before creating a repair ticket.');
      }
      _required(body, 'idempotency_key');
      return _localCommand(merchant, 'repair.ticket', body, () async {
        final settings = await _record(merchant, 'SHOP', shop);
        if (!(settings?['module_codes'] as List? ?? []).contains('repair')) {
          throw StateError('The repair module is disabled for this shop.');
        }
        final now = DateTime.now().toUtc().toIso8601String();
        final id = body['id']?.toString() ?? NativeDatabaseBridge._uuid.v4();
        final number = _required(body, 'order_number');
        if (await _record(merchant, 'REPAIR_ORDER', id) != null ||
            (await _records(
              merchant,
              'REPAIR_ORDER',
            )).any((r) => r['order_number'] == number)) {
          throw StateError('Repair ticket number or ID already exists.');
        }
        final order = NativeDatabaseBridge._uuid.v4();
        final serviceId = NativeDatabaseBridge._uuid.v4();
        final customerId =
            body['customer_id']?.toString() ??
            await _findOrCreateCustomer(
              merchant,
              body['customer_name'],
              body['customer_phone'],
              repair: true,
            );
        if (body['customer_id'] != null &&
            await _record(merchant, 'CUSTOMER', customerId!) == null) {
          throw StateError('Customer not found.');
        }
        final profile = (await _record(merchant, 'MERCHANT', merchant))!;
        await _db
            .into(_db.localOrders)
            .insert(
              LocalOrdersCompanion.insert(
                id: order,
                merchantId: merchant,
                shopId: shop,
                number: number,
                status: 'DRAFT',
                currencyCode: profile['default_currency_code'].toString(),
                subtotal: '0.00',
                discountTotal: '0.00',
                taxTotal: '0.00',
                grandTotal: '0.00',
                paymentMethod: '',
                customerName: Value(body['customer_name']?.toString()),
                customerPhone: Value(body['customer_phone']?.toString()),
                note: Value(body['note']?.toString()),
                idempotencyKey: 'repair:${body['idempotency_key']}',
                createdAt: now,
              ),
            );
        await _putRecord(merchant, 'ORDER', {
          'id': order,
          'channel': 'SERVICE',
          'customer_id': customerId,
          'repair_order_id': id,
        });
        final service = {
          'id': serviceId,
          'merchant_id': merchant,
          'shop_id': shop,
          'order_id': order,
          'customer_id': customerId,
          'order_number': number,
          'service_type': 'REPAIR',
          'status': 'OPEN',
          'priority': body['priority'] ?? 'NORMAL',
          'opened_at': now,
        };
        await _putRecord(merchant, 'SERVICE_ORDER', service);
        final fields = Map<String, dynamic>.from(body['fields'] as Map? ?? {});
        final formVersion = await _validateRepairFields(
          merchant,
          'TICKET',
          fields,
        );
        final repair = <String, dynamic>{
          'id': id,
          'merchant_id': merchant,
          'shop_id': shop,
          'order_id': order,
          'service_order_id': serviceId,
          'order_number': number,
          'customer_id': customerId,
          'customer_name': body['customer_name'],
          'customer_phone': body['customer_phone'],
          'status': 'RECEIVED',
          'received_at': now,
          'created_at': now,
          'promotion_id': body['promotion_id'],
          'note': body['note'],
          'subtotal': '0.00',
          'discount_total': '0.00',
          'labor_fee': '0.00',
          'additional_fee': '0.00',
          'tax_amount': '0.00',
          'total_cost': '0.00',
          'deposit_paid': '0.00',
          'payment_status': 'UNPAID',
          'fields': fields,
          'form_version': formVersion,
        };
        final workRequests = List<Map<String, dynamic>>.from(
          (body['work_items'] as List? ?? []).map(
            (w) => Map<String, dynamic>.from(w as Map),
          ),
        );
        if (workRequests.isEmpty) {
          workRequests.add({
            'device': body['device'],
            'issue_description': body['issue_description'],
            'additional_fee': body['additional_fee'] ?? '0',
          });
        }
        if (workRequests.length > 100) {
          throw StateError('A ticket supports at most 100 work items.');
        }
        final legacyFee = _moneyMinor(
          body['additional_fee']?.toString() ?? '0',
        );
        final childFees = workRequests.fold<BigInt>(
          BigInt.zero,
          (s, w) => s + _moneyMinor(w['additional_fee']?.toString() ?? '0'),
        );
        if (childFees > BigInt.zero &&
            legacyFee > BigInt.zero &&
            body['work_items'] is List &&
            (body['work_items'] as List).isNotEmpty) {
          throw StateError('Set device fees or a ticket fee, not both.');
        }
        if (childFees == BigInt.zero && legacyFee > BigInt.zero) {
          workRequests.first['additional_fee'] = _moneyText(legacyFee);
        }
        final works = <Map<String, dynamic>>[];
        for (var index = 0; index < workRequests.length; index++) {
          works.add(
            await _repairWork(merchant, repair, workRequests[index], index + 1),
          );
        }
        repair['device_id'] = (works.first['device'] as Map)['id'];
        repair['issue_description'] = works.first['issue_description'];
        repair['additional_fee'] = _moneyText(
          works.fold<BigInt>(
            BigInt.zero,
            (s, w) => s + _moneyMinor(w['additional_fee'].toString()),
          ),
        );
        await _putRecord(merchant, 'REPAIR_ORDER', repair);
        final services = List<Map<String, dynamic>>.from(
          (body['service_items'] as List? ?? []).map(
            (s) => Map<String, dynamic>.from(s as Map),
          ),
        );
        if (services.isEmpty && body['service_id'] != null) {
          services.add({'service_id': body['service_id'], 'quantity': '1'});
        }
        var labor = BigInt.zero;
        for (final requested in services) {
          requested['work_item_id'] ??= works.first['id'];
          final item = await _repairServiceLine(merchant, repair, requested);
          repair['service_id'] ??= item['service_id'];
          labor += _roundedDivide(
            _moneyMinor(item['unit_price'].toString()) *
                _repairQuantity(item['quantity']),
            BigInt.from(1000000),
          );
        }
        repair['labor_fee'] = _moneyText(labor);
        await _priceRepair(merchant, repair);
        final partKeys = <String>{};
        final parts = <Map<String, dynamic>>[];
        for (final raw in body['parts'] as List? ?? []) {
          final requested = Map<String, dynamic>.from(raw as Map);
          if (!partKeys.add(
            '${requested['variant_id']}:${requested['work_item_id']}:${requested['asset_id'] ?? ''}',
          )) {
            throw StateError('Duplicate replacement part for this work item.');
          }
          parts.add(
            await _repairPart(merchant, repair, {
              ...requested,
              'status': 'USED',
            }, user),
          );
        }
        final images = <Map<String, dynamic>>[];
        for (final raw in body['images'] as List? ?? []) {
          images.add(
            await _repairImage(
              merchant,
              repair,
              Map<String, dynamic>.from(raw as Map),
            ),
          );
        }
        Map<String, dynamic>? payment;
        final paymentStatus = body['payment_status'] ?? 'UNPAID';
        if (!['UNPAID', 'DEPOSIT_PAID', 'PAID'].contains(paymentStatus)) {
          throw StateError('Invalid initial payment status.');
        }
        if (paymentStatus != 'UNPAID') {
          payment = await _repairPayment(merchant, repair, {
            'kind': paymentStatus == 'PAID' ? 'FINAL' : 'DEPOSIT',
            'amount': paymentStatus == 'PAID'
                ? repair['total_cost']
                : body['deposit_amount'],
            'payment_type_id': body['payment_type_id'],
            'method': body['payment_method'] ?? 'Cash',
            'idempotency_key': '${body['idempotency_key']}:payment',
          });
        }
        await _auditLocal(
          user,
          'CREATE_TICKET',
          'REPAIR_ORDER',
          id,
          shop: shop,
        );
        final view = await _repairView(merchant, repair);
        return _envelope({
          'device': works.first['device'],
          'work_items': view['work_items'],
          'repair_order': view,
          'service_order': service,
          'service_items': await _repairChildren(merchant, 'SERVICE_ITEM', id),
          'parts': parts,
          'images': images,
          'diagnostics': <dynamic>[],
          'approvals': <dynamic>[],
          'warranties': <dynamic>[],
          'payment': ?payment,
          'custom_fields': fields,
          'form_version': formVersion,
        });
      });
    }
    if (path == '/repairs/orders' && method == 'GET') {
      final filters = _filters(uri);
      final rows =
          (await _records(merchant, 'REPAIR_ORDER'))
              .where(
                (r) =>
                    (shop == null || r['shop_id'] == shop) &&
                    filters.entries.every(
                      (f) => r[f.key]?.toString() == f.value,
                    ),
              )
              .toList()
            ..sort(
              (a, b) => b['received_at'].toString().compareTo(
                a['received_at'].toString(),
              ),
            );
      if ((uri.queryParameters['query'] ?? '').isNotEmpty) {
        return _page([
          for (final row in rows) await _repairView(merchant, row),
        ], uri);
      }
      final page = _page(rows, uri);
      page['data'] = [
        for (final row in page['data'] as List<Map<String, dynamic>>)
          await _repairView(merchant, row),
      ];
      return page;
    }
    final workRoute = RegExp(r'^/repairs/work-items/([^/]+)$').firstMatch(path);
    if (workRoute != null && method == 'PATCH') {
      final work = await _record(
        merchant,
        'REPAIR_WORK_ITEM',
        workRoute.group(1)!,
      );
      if (work == null) throw StateError('Work item not found.');
      final repair = await _repairRecord(
        merchant,
        work['repair_order_id'] as String,
        shop,
      );
      return _localCommand(
        merchant,
        'repair.work:${work['id']}',
        body,
        () async {
          final updated = await _repairWork(
            merchant,
            repair,
            _repairDetailsFields(body),
            work['sequence_number'] as int,
            current: work,
          );
          final works = await _repairChildren(
            merchant,
            'REPAIR_WORK_ITEM',
            repair['id'] as String,
          );
          if (!['COMPLETED', 'REFUNDED'].contains(repair['status'])) {
            repair['status'] = works.every((w) => w['status'] == 'COMPLETED')
                ? 'READY_FOR_PICKUP'
                : works.any((w) => w['status'] != 'OPEN')
                ? 'IN_PROGRESS'
                : 'RECEIVED';
          }
          await _putRecord(merchant, 'REPAIR_ORDER', repair);
          await _auditLocal(
            user,
            'UPDATE_WORK_ITEM',
            'REPAIR_ORDER',
            repair['id'] as String,
            shop: repair['shop_id'] as String,
          );
          final view = await _repairView(merchant, repair);
          return _envelope(
            (view['work_items'] as List).firstWhere(
              (w) => w['id'] == updated['id'],
            ),
          );
        },
      );
    }
    final orderRoute = RegExp(
      r'^/repairs/orders/([^/]+)(?:/([^/]+))?$',
    ).firstMatch(path);
    if (orderRoute == null) return null;
    final repair = await _repairRecord(merchant, orderRoute.group(1)!, shop);
    final id = repair['id'] as String;
    final child = orderRoute.group(2);
    if (method != 'GET' && ['refunds', 'billing', 'details'].contains(child)) {
      _permission(user, 'tenant.write', ownerOnly: true);
    }
    if (method == 'GET') {
      if (child == null) return _envelope(await _repairView(merchant, repair));
      if (child == 'work-items') {
        return _page(
          (await _repairView(merchant, repair))['work_items']
              as List<Map<String, dynamic>>,
          uri,
        );
      }
      final types = {
        'parts': 'REPAIR_PART',
        'images': 'REPAIR_IMAGE',
        'diagnostics': 'REPAIR_DIAGNOSTIC',
        'approvals': 'REPAIR_APPROVAL',
        'warranties': 'REPAIR_WARRANTY',
        'payments': 'REPAIR_PAYMENT',
      };
      if (types.containsKey(child)) {
        return _page(await _repairChildren(merchant, types[child]!, id), uri);
      }
      if (child == 'refunds') {
        return _page(
          await _sql(
            'SELECT * FROM local_refunds WHERE merchant_id=? AND order_id=?',
            [merchant, repair['order_id']],
          ),
          uri,
        );
      }
    }
    return _localCommand(merchant, 'repair.$child:$id', body, () async {
      if (child == 'payments' && method == 'POST') {
        final payment = await _repairPayment(merchant, repair, body);
        await _auditLocal(
          user,
          'CAPTURE_PAYMENT',
          'REPAIR_ORDER',
          id,
          shop: repair['shop_id'] as String,
        );
        return _envelope(payment);
      }
      if (child == 'refunds' && method == 'POST') {
        _permission(user, 'tenant.write', ownerOnly: true);
        final result = await _repairRefund(merchant, repair, body);
        await _auditLocal(
          user,
          'REFUND_PAYMENT',
          'REPAIR_ORDER',
          id,
          shop: repair['shop_id'] as String,
        );
        return _envelope(result);
      }
      if (child == 'parts' && method == 'POST') {
        return _envelope(await _repairPart(merchant, repair, body, user));
      }
      if (child == 'images' && method == 'POST') {
        return _envelope(await _repairImage(merchant, repair, body));
      }
      if (['diagnostics', 'approvals', 'warranties'].contains(child) &&
          method == 'POST') {
        final item = <String, dynamic>{
          ...body,
          'id': body['id'] ?? NativeDatabaseBridge._uuid.v4(),
          'merchant_id': merchant,
          'shop_id': repair['shop_id'],
          'repair_order_id': id,
          'created_at': DateTime.now().toUtc().toIso8601String(),
        };
        item['work_item_id'] = await _repairWorkId(
          merchant,
          repair,
          body['work_item_id'],
          requireForMultiple: false,
        );
        final type = child == 'diagnostics'
            ? 'REPAIR_DIAGNOSTIC'
            : child == 'approvals'
            ? 'REPAIR_APPROVAL'
            : 'REPAIR_WARRANTY';
        if (child == 'diagnostics') {
          _required(item, 'diagnosis');
          if (item['estimated_cost'] != null) {
            _moneyMinor(item['estimated_cost'].toString());
          }
          item['performed_by_membership_id'] = user['membership_id'];
        }
        if (child == 'approvals') {
          if (!['PENDING', 'APPROVED', 'REJECTED'].contains(item['status'])) {
            throw StateError('Invalid approval status.');
          }
          if (item['approved_amount'] != null) {
            _moneyMinor(item['approved_amount'].toString());
          }
          item['approval_version'] ??= 1;
        }
        if (child == 'warranties' &&
            !DateTime.parse(
              _required(item, 'ends_at'),
            ).isAfter(DateTime.parse(_required(item, 'starts_at')))) {
          throw StateError('Warranty end must follow its start.');
        }
        await _putRecord(merchant, type, item);
        await _auditLocal(
          user,
          'CREATE',
          type,
          item['id'] as String,
          shop: repair['shop_id'] as String,
        );
        return _envelope(item);
      }
      if (method == 'PATCH' && child == 'billing') {
        _permission(user, 'tenant.write', ownerOnly: true);
        if (['REFUNDED', 'COMPLETED'].contains(repair['status'])) {
          throw StateError('Reopen the repair before changing its billing.');
        }
        for (final item in await _repairChildren(
          merchant,
          'SERVICE_ITEM',
          id,
        )) {
          if (item['part_id'] != null) continue;
          await _removeRecord(merchant, 'SERVICE_ITEM', item['id'] as String);
          await _removeRecord(merchant, 'ORDER_LINE', item['id'] as String);
        }
        var labor = BigInt.zero;
        for (final raw in body['service_items'] as List? ?? []) {
          final item = await _repairServiceLine(
            merchant,
            repair,
            Map<String, dynamic>.from(raw as Map),
          );
          labor += _roundedDivide(
            _moneyMinor(item['unit_price'].toString()) *
                _repairQuantity(item['quantity']),
            BigInt.from(1000000),
          );
        }
        if (body['labor_fee'] != null) {
          final requestedLabor = _moneyMinor(body['labor_fee'].toString());
          final serviceLines = (await _repairChildren(
            merchant,
            'SERVICE_ITEM',
            id,
          )).where((line) => line['part_id'] == null).toList();
          if (serviceLines.isEmpty && requestedLabor > BigInt.zero) {
            final lineId = NativeDatabaseBridge._uuid.v4();
            final line = <String, dynamic>{
              'id': lineId,
              'merchant_id': merchant,
              'repair_order_id': id,
              'service_order_id': repair['service_order_id'],
              'order_id': repair['order_id'],
              'description': 'Repair labor',
              'name': 'Repair labor',
              'quantity': '1',
              'unit_price': _moneyText(requestedLabor),
              'status': 'OPEN',
            };
            await _putRecord(merchant, 'SERVICE_ITEM', line);
            await _putRecord(merchant, 'ORDER_LINE', line);
          } else {
            var allocated = BigInt.zero;
            var cumulative = BigInt.zero;
            for (var index = 0; index < serviceLines.length; index++) {
              final line = serviceLines[index];
              cumulative += _repairLineGross(line);
              final gross = index == serviceLines.length - 1
                  ? requestedLabor - allocated
                  : labor == BigInt.zero
                  ? BigInt.zero
                  : requestedLabor * cumulative ~/ labor - allocated;
              allocated += gross;
              final next = {
                ...line,
                'billing_gross': _moneyText(gross),
                'unit_price': _moneyText(
                  _roundedDivide(
                    gross * BigInt.from(1000000),
                    _repairQuantity(line['quantity']),
                  ),
                ),
              };
              await _putRecord(merchant, 'SERVICE_ITEM', next);
              await _putRecord(merchant, 'ORDER_LINE', {
                ...next,
                'order_id': repair['order_id'],
              });
            }
          }
          labor = requestedLabor;
        }
        final works = await _repairChildren(merchant, 'REPAIR_WORK_ITEM', id);
        final seen = <String>{};
        for (final raw in body['work_items'] as List? ?? []) {
          final fee = Map<String, dynamic>.from(raw as Map);
          final work = works.where((w) => w['id'] == fee['id']).firstOrNull;
          if (work == null || !seen.add(fee['id'].toString())) {
            throw StateError('Invalid billing work item.');
          }
          await _repairWork(
            merchant,
            repair,
            {'additional_fee': fee['additional_fee']},
            work['sequence_number'] as int,
            current: work,
          );
        }
        repair['labor_fee'] = _moneyText(labor);
        repair['promotion_id'] = body['promotion_id'];
        repair['additional_fee'] = _moneyText(
          (await _repairChildren(
            merchant,
            'REPAIR_WORK_ITEM',
            id,
          )).fold<BigInt>(
            BigInt.zero,
            (s, w) => s + _moneyMinor(w['additional_fee'].toString()),
          ),
        );
        await _priceRepair(merchant, repair);
        await _auditLocal(
          user,
          'REPRICE',
          'REPAIR_ORDER',
          id,
          shop: repair['shop_id'] as String,
        );
        return _envelope(await _repairView(merchant, repair));
      }
      if (method == 'PATCH' && child == 'details') {
        _permission(user, 'tenant.write', ownerOnly: true);
        if (body.containsKey('customer_name')) {
          repair['customer_name'] = body['customer_name'];
        }
        if (body.containsKey('customer_phone')) {
          repair['customer_phone'] = body['customer_phone'];
        }
        if (body.containsKey('note')) repair['note'] = body['note'];
        final works = await _repairChildren(merchant, 'REPAIR_WORK_ITEM', id);
        final seen = <String>{};
        for (final raw in body['work_items'] as List? ?? []) {
          final value = Map<String, dynamic>.from(raw as Map);
          final work = works.where((w) => w['id'] == value['id']).firstOrNull;
          if (work == null || !seen.add(value['id'].toString())) {
            throw StateError('Invalid detail work item.');
          }
          await _repairWork(
            merchant,
            repair,
            _repairDetailsFields(value),
            work['sequence_number'] as int,
            current: work,
          );
        }
        repair['issue_description'] = _required(body, 'issue_description');
        await _putRecord(merchant, 'REPAIR_ORDER', repair);
        await (_db.update(_db.localOrders)..where(
              (r) =>
                  r.merchantId.equals(merchant) &
                  r.id.equals(repair['order_id'] as String),
            ))
            .write(
              LocalOrdersCompanion(
                customerName: Value(repair['customer_name']?.toString()),
                customerPhone: Value(repair['customer_phone']?.toString()),
                note: Value(repair['note']?.toString()),
              ),
            );
        await _auditLocal(
          user,
          'UPDATE_DETAILS',
          'REPAIR_ORDER',
          id,
          shop: repair['shop_id'] as String,
        );
        return _envelope(await _repairView(merchant, repair));
      }
      if (method == 'PATCH' && child == null) {
        final status = _required(body, 'status');
        if (![
          'RECEIVED',
          'IN_PROGRESS',
          'READY_FOR_PICKUP',
          'COMPLETED',
        ].contains(status)) {
          throw StateError(
            'Choose a repair lifecycle status. Refund status requires a captured-payment refund.',
          );
        }
        for (final reference in [
          'service_order_id',
          'device_id',
          'order_number',
        ]) {
          if (body.containsKey(reference) &&
              body[reference] != repair[reference]) {
            throw StateError('Repair identity cannot be reassigned.');
          }
        }
        if (repair['status'] == 'REFUNDED') {
          throw StateError(
            'This repair was refunded and is closed. Create a new ticket to continue the work.',
          );
        }
        repair['status'] = status;
        if (status != 'COMPLETED') repair['completed_at'] = null;
        if (_moneyMinor(repair['total_cost']?.toString() ?? '0') ==
            BigInt.zero) {
          repair['payment_status'] = status == 'COMPLETED' ? 'PAID' : 'UNPAID';
        }
        final service = await _record(
          merchant,
          'SERVICE_ORDER',
          repair['service_order_id'].toString(),
        );
        if (service != null) {
          await _putRecord(merchant, 'SERVICE_ORDER', {
            ...service,
            'status': status == 'COMPLETED'
                ? 'COMPLETED'
                : status == 'RECEIVED'
                ? 'OPEN'
                : 'IN_PROGRESS',
            'completed_at': status == 'COMPLETED'
                ? DateTime.now().toUtc().toIso8601String()
                : null,
          });
        }
        if (status == 'COMPLETED') {
          repair['completed_at'] = DateTime.now().toUtc().toIso8601String();
          for (final work in await _repairChildren(
            merchant,
            'REPAIR_WORK_ITEM',
            id,
          )) {
            await _putRecord(merchant, 'REPAIR_WORK_ITEM', {
              ...work,
              'status': 'COMPLETED',
            });
          }
          final order = (await _sql(
            'SELECT status FROM local_orders WHERE merchant_id=? AND id=?',
            [merchant, repair['order_id']],
          )).single;
          if (order['status'] == 'DRAFT') {
            await (_db.update(_db.localOrders)..where(
                  (r) =>
                      r.id.equals(repair['order_id'] as String) &
                      r.merchantId.equals(merchant),
                ))
                .write(
                  const LocalOrdersCompanion(status: Value('PENDING_PAYMENT')),
                );
          }
          if (order['status'] != 'REFUNDED') {
            await _settleRepair(merchant, repair);
          }
        }
        await _putRecord(merchant, 'REPAIR_ORDER', repair);
        await _auditLocal(
          user,
          'UPDATE_STATUS',
          'REPAIR_ORDER',
          id,
          shop: repair['shop_id'] as String,
        );
        return _envelope(await _repairView(merchant, repair));
      }
      throw StateError('Unsupported repair action: $method $path');
    });
  }

  Future<Map<String, dynamic>> _repairImage(
    String merchant,
    Map<String, dynamic> repair,
    Map<String, dynamic> body,
  ) async {
    final work = await _repairWorkId(
      merchant,
      repair,
      body['work_item_id'],
      requireForMultiple: false,
    );
    final mime = body['content_type']?.toString() ?? 'image/jpeg';
    final data = body['data_base64']?.toString();
    final url =
        body['image_url']?.toString() ??
        (data == null ? '' : 'data:$mime;base64,$data');
    if (!RegExp(r'^data:image/(png|jpeg|webp);base64,').hasMatch(url) ||
        url.length > 14000000) {
      throw StateError('Upload a PNG, JPEG or WebP smaller than 10 MB.');
    }
    base64Decode(url.substring(url.indexOf(',') + 1));
    final image = {
      'id': NativeDatabaseBridge._uuid.v4(),
      'repair_order_id': repair['id'],
      'shop_id': repair['shop_id'],
      'work_item_id': work,
      'filename': body['filename'] ?? 'image',
      'content_type': mime,
      'image_url': url,
      'source_type': 'UPLOAD',
      'created_at': DateTime.now().toUtc().toIso8601String(),
    };
    await _putRecord(merchant, 'REPAIR_IMAGE', image);
    return image;
  }

  Future<Map<String, dynamic>> _repairRefund(
    String merchant,
    Map<String, dynamic> repair,
    Map<String, dynamic> body,
  ) async {
    final payment = await _record(
      merchant,
      'REPAIR_PAYMENT',
      _required(body, 'payment_id'),
    );
    if (payment == null || payment['repair_order_id'] != repair['id']) {
      throw StateError('Payment does not belong to this repair ticket.');
    }
    final amount = _moneyMinor(_required(body, 'amount'));
    _required(body, 'idempotency_key');
    final refunds = await _sql(
      'SELECT amount FROM local_refunds WHERE merchant_id=? AND payment_id=? AND status=?',
      [merchant, payment['id'], 'SUCCEEDED'],
    );
    final remaining =
        _moneyMinor(payment['amount'].toString()) -
        refunds.fold<BigInt>(
          BigInt.zero,
          (s, r) => s + _moneyMinor(r['amount'].toString()),
        );
    if (amount <= BigInt.zero || amount > remaining) {
      throw StateError('Refund exceeds the remaining captured payment.');
    }
    final id = body['refund_id']?.toString() ?? NativeDatabaseBridge._uuid.v4();
    final now = DateTime.now().toUtc().toIso8601String();
    await _db
        .into(_db.localRefunds)
        .insert(
          LocalRefundsCompanion.insert(
            id: id,
            merchantId: merchant,
            paymentId: payment['id'] as String,
            orderId: repair['order_id'] as String,
            amount: _moneyText(amount),
            status: 'SUCCEEDED',
            reason: Value(body['reason']?.toString()),
            idempotencyKey: body['idempotency_key'].toString(),
            createdAt: now,
          ),
        );
    await _priceRepair(merchant, repair, reprice: false);
    if (_moneyMinor(repair['deposit_paid'].toString()) == BigInt.zero) {
      repair['status'] = 'REFUNDED';
      repair['completed_at'] ??= now;
      await _putRecord(merchant, 'REPAIR_ORDER', repair);
    }
    final allRefunded = amount == remaining;
    await _putRecord(merchant, 'REPAIR_PAYMENT', {
      ...payment,
      'status': allRefunded ? 'REFUNDED' : 'PARTIALLY_REFUNDED',
    });
    await (_db.update(_db.localPayments)..where(
          (r) =>
              r.merchantId.equals(merchant) &
              r.id.equals(payment['id'] as String),
        ))
        .write(
          LocalPaymentsCompanion(
            status: Value(allRefunded ? 'REFUNDED' : 'PARTIALLY_REFUNDED'),
          ),
        );
    if (_moneyMinor(repair['deposit_paid'].toString()) == BigInt.zero) {
      await (_db.update(_db.localOrders)..where(
            (r) =>
                r.merchantId.equals(merchant) &
                r.id.equals(repair['order_id'] as String),
          ))
          .write(const LocalOrdersCompanion(status: Value('REFUNDED')));
    }
    return {
      'id': id,
      'repair_order_id': repair['id'],
      'payment_id': payment['id'],
      'order_id': repair['order_id'],
      'status': 'SUCCEEDED',
      'amount': _moneyText(amount),
      'reason': body['reason'],
      'created_at': now,
    };
  }
}
