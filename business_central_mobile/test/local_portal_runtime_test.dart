import 'dart:io';
import 'dart:convert';

import 'package:business_central_mobile/core/database/app_database.dart';
import 'package:business_central_mobile/core/database/local_backup_file_service.dart';
import 'package:business_central_mobile/core/database/local_encrypted_backup_service.dart';
import 'package:share_plus/share_plus.dart';
import 'package:business_central_mobile/webview/native_database_bridge.dart';
import 'package:drift/native.dart';
import 'package:flutter_test/flutter_test.dart';

class CapturingBackupFiles extends LocalBackupFileService {
  String? payload;
  ShareResultStatus status = ShareResultStatus.success;

  @override
  Future<ShareResult> share({required String payload}) async {
    this.payload = payload;
    return ShareResult('test', status);
  }
}

void main() {
  late AppDatabase database;
  late NativeDatabaseBridge bridge;
  late Directory directory;
  late String token;
  late String shop;

  Future<dynamic> request(
    String path, {
    String method = 'GET',
    Map<String, dynamic> body = const {},
    String? accessToken,
  }) async {
    final response = await bridge.localRequestForTesting({
      'path': path,
      'method': method,
      'body': body,
      'access_token': accessToken ?? token,
      'shop_id': shop,
    });
    return response['data'];
  }

  setUp(() async {
    directory = await Directory.systemTemp.createTemp('bc-offline-runtime-');
    database = AppDatabase(
      executor: NativeDatabase(File('${directory.path}/app.sqlite')),
    );
    bridge = NativeDatabaseBridge(database: database);
    token = '';
    shop = '';
    final response = await bridge.localRequestForTesting({
      'path': '/local/setup',
      'method': 'POST',
      'body': {
        'merchant_name': 'Offline merchant',
        'shop_name': 'Main',
        'email': 'owner@example.test',
        'password': 'correct-password-123',
        'currency_code': 'USD',
      },
    });
    token = (response['data'] as Map)['access_token'] as String;
    // Setup does not require a previously selected shop.
    final shops = await bridge.localRequestForTesting({
      'path': '/shops',
      'access_token': token,
    });
    shop = ((shops['data'] as List).single as Map)['id'] as String;
  });
  tearDown(() async {
    await database.close();
    await directory.delete(recursive: true);
  });

  Future<Map<String, dynamic>> shopRecord() async =>
      ((await request('/shops')) as List).single as Map<String, dynamic>;

  Future<void> signIn(String zone) async {
    final session = await bridge.localRequestForTesting({
      'path': '/auth/login',
      'method': 'POST',
      'body': {
        'email': 'owner@example.test',
        'password': 'correct-password-123',
        'device_timezone': zone,
      },
    });
    token = (session['data'] as Map)['access_token'] as String;
  }

  test('a UTC shop from an older version takes the device zone once', () async {
    // setUp sends no zone, as older versions did.
    expect((await shopRecord())['timezone'], 'UTC');
    await signIn('Asia/Yangon');
    expect((await shopRecord())['timezone'], 'Asia/Yangon');
    await signIn('Asia/Bangkok');
    expect((await shopRecord())['timezone'], 'Asia/Yangon');
  });

  test('UTC chosen by the owner is kept', () async {
    await request('/shops/$shop', method: 'PATCH', body: {'timezone': 'UTC'});
    await signIn('Asia/Yangon');
    expect((await shopRecord())['timezone'], 'UTC');
  });

  // The portal counts both values from the shop's day, which can be a day
  // before or after the UTC day, whatever zone this device is in.
  for (final ahead in [-1, 0, 1]) {
    test('a repair waits from the shop day, $ahead days from UTC', () async {
      String day(int offset) => DateTime.now()
          .toUtc()
          .add(Duration(days: offset))
          .toIso8601String()
          .substring(0, 10);
      final created =
          await request(
                '/repairs/tickets',
                method: 'POST',
                body: {
                  'idempotency_key': 'waiting-$ahead',
                  'order_number': 'REP-WAIT',
                  'shop_id': shop,
                  'work_items': [
                    {
                      'id': 'waiting-work',
                      'device': {'device_type': 'Phone'},
                      'issues': ['Screen broken'],
                      'waiting_days': 3,
                      'waiting_end_date': day(ahead + 3),
                    },
                  ],
                },
              )
              as Map;
      final work = (created['work_items'] as List).single as Map;
      expect(work['waiting_start_date'], day(ahead));
      expect(work['waiting_end_date'], day(ahead + 3));
    });
  }

  test('waiting days that do not fit the end date are refused', () async {
    final end = DateTime.now()
        .toUtc()
        .add(const Duration(days: 9))
        .toIso8601String()
        .substring(0, 10);
    await expectLater(
      request(
        '/repairs/tickets',
        method: 'POST',
        body: {
          'idempotency_key': 'waiting-wrong',
          'order_number': 'REP-WRONG',
          'shop_id': shop,
          'work_items': [
            {
              'id': 'wrong-work',
              'device': {'device_type': 'Phone'},
              'issues': ['Screen broken'],
              'waiting_days': 3,
              'waiting_end_date': end,
            },
          ],
        },
      ),
      throwsA(
        isA<StateError>().having(
          (e) => e.message,
          'message',
          'Waiting days and end date must agree.',
        ),
      ),
    );
  });

  test('a new shop starts in the time zone of its device', () async {
    final other = AppDatabase(
      executor: NativeDatabase(File('${directory.path}/new.sqlite')),
    );
    addTearDown(other.close);
    final fresh = NativeDatabaseBridge(database: other);
    final session = await fresh.localRequestForTesting({
      'path': '/local/setup',
      'method': 'POST',
      'body': {
        'merchant_name': 'New merchant',
        'shop_name': 'Main',
        'email': 'owner@example.test',
        'password': 'correct-password-123',
        'currency_code': 'MMK',
        'device_timezone': 'Asia/Yangon',
      },
    });
    final shops = await fresh.localRequestForTesting({
      'path': '/shops',
      'access_token': (session['data'] as Map)['access_token'],
    });
    expect(((shops['data'] as List).single as Map)['timezone'], 'Asia/Yangon');
  });

  Future<Map<String, dynamic>> product() async {
    final created =
        await request(
              '/catalog/products',
              method: 'POST',
              body: {
                'name': 'Coffee',
                'product_type': 'PHYSICAL',
                'is_active': true,
                'sell_price': '10.00',
                'category_ids': <String>[],
                'standard_variant': {'is_stock_tracked': true},
              },
            )
            as Map<String, dynamic>;
    return ((await request('/catalog/products/${created['id']}/variants'))
                as List)
            .single
        as Map<String, dynamic>;
  }

  test(
    'owner exports an encrypted snapshot and cancellation is reported',
    () async {
      final files = CapturingBackupFiles();
      bridge = NativeDatabaseBridge(database: database, backupFiles: files);
      await expectLater(
        request(
          '/local/backups/export',
          method: 'POST',
          body: {'password': 'short'},
        ),
        throwsArgumentError,
      );
      expect(files.payload, isNull);
      await product();
      final exported =
          await request(
                '/local/backups/export',
                method: 'POST',
                body: {'password': 'backup-password-123'},
              )
              as Map;
      expect(exported['status'], 'success');
      final envelope = jsonDecode(files.payload!) as Map;
      expect(envelope['cipher'], 'aes-256-gcm');
      expect(files.payload, isNot(contains('Coffee')));
      expect(files.payload, isNot(contains(token)));
      await LocalEncryptedBackupService(database).restoreMerchant(
        merchantId: envelope['merchant_id'] as String,
        password: 'backup-password-123',
        payload: files.payload!,
      );
      files.status = ShareResultStatus.dismissed;
      final cancelled =
          await request(
                '/local/backups/export',
                method: 'POST',
                body: {'password': 'backup-password-123'},
              )
              as Map;
      expect(cancelled['status'], 'dismissed');
    },
  );

  Future<void> receive(
    Map<String, dynamic> variant,
    String quantity,
    String event, {
    String cost = '3.00',
  }) async {
    final location =
        ((await request('/inventory/locations')) as List).single as Map;
    await request(
      '/inventory/stock-in',
      method: 'POST',
      body: {
        'variant_id': variant['id'],
        'destination_location_id': location['id'],
        'unit_id': variant['base_unit_id'],
        'quantity': quantity,
        'unit_cost': cost,
        'event_key': event,
      },
    );
  }

  test(
    'repair intake, parts, allocations, final payment and refunds share canonical ledgers',
    () async {
      final variant = await product();
      await receive(variant, '10', 'repair-opening');
      final service =
          await request(
                '/services/catalog',
                method: 'POST',
                body: {'name': 'Screen repair', 'labor_fee': '15.00'},
              )
              as Map;
      final body = <String, dynamic>{
        'idempotency_key': 'repair-create-1',
        'order_number': 'REP-001',
        'shop_id': shop,
        'work_items': [
          {
            'id': 'work-1',
            'device': {'device_type': 'Phone'},
            'issues': ['Screen broken', 'No sound'],
            'conditions': ['Scratched'],
            'additional_fee': '20.00',
            'waiting_days': 2,
          },
          {
            'id': 'work-2',
            'device': {'device_type': 'Tablet'},
            'issue_description': 'Battery',
            'additional_fee': '5.00',
          },
        ],
        'service_items': [
          {
            'service_id': service['id'],
            'work_item_id': 'work-1',
            'quantity': '2',
          },
        ],
        'parts': [
          {
            'variant_id': variant['id'],
            'work_item_id': 'work-1',
            'quantity': '2',
          },
        ],
        'customer_name': 'Repair customer',
        'payment_status': 'UNPAID',
      };
      final ticket =
          await request('/repairs/tickets', method: 'POST', body: body) as Map;
      expect(
        (await request('/repairs/tickets', method: 'POST', body: body)
            as Map)['repair_order']['id'],
        ticket['repair_order']['id'],
      );
      final id = ticket['repair_order']['id'];
      final repair = await request('/repairs/orders/$id') as Map;
      expect(repair['total_cost'], '75.00');
      expect((repair['work_items'] as List).length, 2);
      expect(
        (await request('/inventory/storage') as List)
            .single['quantity_on_hand'],
        '8.000000',
      );
      expect((await database.select(database.localOrders).get()).length, 1);
      expect(
        (await database.select(database.localInventoryCostAllocations).get())
            .single
            .totalCost,
        '6.00',
      );
      final paymentTypes = await request('/payment-types') as List;
      final depositBody = {
        'kind': 'DEPOSIT',
        'amount': '20.00',
        'payment_type_id': paymentTypes.single['id'],
        'idempotency_key': 'repair-deposit',
      };
      final payment =
          await request(
                '/repairs/orders/$id/payments',
                method: 'POST',
                body: depositBody,
              )
              as Map;
      await request(
        '/repairs/orders/$id/payments',
        method: 'POST',
        body: depositBody,
      );
      expect((await database.select(database.localPayments).get()).length, 1);
      expect(payment['allocations'], [
        {'work_item_id': 'work-1', 'amount': '20.00'},
      ]);
      await expectLater(
        request(
          '/repairs/orders/$id/payments',
          method: 'POST',
          body: {
            ...depositBody,
            'kind': 'FINAL',
            'amount': '54.99',
            'idempotency_key': 'wrong-final',
          },
        ),
        throwsStateError,
      );
      await request(
        '/repairs/orders/$id/payments',
        method: 'POST',
        body: {
          ...depositBody,
          'kind': 'FINAL',
          'amount': '55.00',
          'idempotency_key': 'repair-final',
        },
      );
      // Paying everything first does not finish the work.
      final paidRepair = await request('/repairs/orders/$id') as Map;
      expect(paidRepair['status'], 'RECEIVED');
      expect(paidRepair['payment_status'], 'PAID');
      expect(
        (await database.select(database.localOrders).get()).single.status,
        'PENDING_PAYMENT',
      );
      await request(
        '/repairs/orders/$id',
        method: 'PATCH',
        body: {'status': 'COMPLETED'},
      );
      expect(
        (await database.select(database.localOrders).get()).single.status,
        'FULFILLED',
      );
      final summary = await request('/reports/sales-summary') as Map;
      expect(summary['repair_count'], 1);
      expect(summary['pos_order_count'], 0);
      expect(summary['net_sales'], '75.00');
      expect(summary['cost_of_goods_sold'], '6.00');
      final canonicalOrder =
          (await database.select(database.localOrders).get()).single;
      final detail =
          await request('/transaction-history/${canonicalOrder.id}') as Map;
      expect(detail['order']['channel'], 'SERVICE');
      expect((detail['lines'] as List).length, 4);
      expect(detail['total_cost'], '6.00');
      final invoice = (await request('/invoices') as List).single;
      expect(invoice['kind'], 'repair');
      expect((invoice['work_items'] as List).length, 2);
      expect((invoice['items'] as List).length, 4);
      final history = (await request('/transaction-history') as List)
          .firstWhere((entry) => entry['event_type'] == 'TRANSACTION');
      expect(history['channel'], 'SERVICE');
      final refund = {
        'payment_id': payment['id'],
        'amount': '10.00',
        'idempotency_key': 'repair-refund',
      };
      await request(
        '/repairs/orders/$id/refunds',
        method: 'POST',
        body: refund,
      );
      await request(
        '/repairs/orders/$id/refunds',
        method: 'POST',
        body: refund,
      );
      expect((await database.select(database.localRefunds).get()).length, 1);
      expect(
        (await request('/repairs/orders/$id') as Map)['deposit_paid'],
        '65.00',
      );
      final refundedSummary = await request('/reports/sales-summary') as Map;
      expect(refundedSummary['refunds'], '10.00');
      expect(refundedSummary['gross_profit'], '59.00');
      await expectLater(
        request(
          '/repairs/orders/$id/refunds',
          method: 'POST',
          body: {
            ...refund,
            'amount': '11.00',
            'idempotency_key': 'excess-refund',
          },
        ),
        throwsStateError,
      );
    },
  );

  test(
    'invalid multi-device part scope rolls back ticket, stock and guest customer',
    () async {
      final variant = await product();
      await receive(variant, '2', 'scope-opening');
      await expectLater(
        request(
          '/repairs/tickets',
          method: 'POST',
          body: {
            'idempotency_key': 'bad-scope-ticket',
            'order_number': 'BAD-1',
            'shop_id': shop,
            'work_items': [
              {
                'device': {'device_type': 'Phone'},
                'issue_description': 'Issue 1',
              },
              {
                'device': {'device_type': 'Tablet'},
                'issue_description': 'Issue 2',
              },
            ],
            'parts': [
              {'variant_id': variant['id'], 'quantity': '1'},
            ],
          },
        ),
        throwsStateError,
      );
      expect(await database.select(database.localOrders).get(), isEmpty);
      expect(await request('/repairs/orders'), isEmpty);
      expect(await request('/customers'), isEmpty);
      expect(
        (await request('/inventory/storage') as List)
            .single['quantity_on_hand'],
        '2.000000',
      );
    },
  );

  test('asset-only stock cannot be upgraded to serial tracking', () async {
    final variant = await product();
    final receipt = <String, dynamic>{
      'variant_id': variant['id'],
      'destination_location_id':
          ((await request('/inventory/locations')) as List).single['id'],
      'unit_cost': '3.00',
      'event_key': 'asset-only',
      'track_serials': false,
      'units': [
        {'asset_tag': 'ASSET-1'},
      ],
    };
    await request(
      '/inventory/serialized-receipts',
      method: 'POST',
      body: receipt,
    );
    await expectLater(
      request(
        '/catalog/variants/${variant['id']}/inventory-policy',
        method: 'PUT',
        body: {'track_serials': true},
      ),
      throwsStateError,
    );
    await expectLater(
      request(
        '/inventory/serialized-receipts',
        method: 'POST',
        body: {
          ...receipt,
          'event_key': 'serial-upgrade',
          'track_serials': true,
          'units': [
            {'asset_tag': 'ASSET-2', 'serial_number': 'SERIAL-2'},
          ],
        },
      ),
      throwsStateError,
    );
    final assets = await request('/inventory/assets') as List;
    expect(assets.length, 1);
  });

  test(
    'serialized receipt, barcode lookup, asset checkout, correction and deletion preserve traceability',
    () async {
      final variant = await product();
      final receipt = <String, dynamic>{
        'variant_id': variant['id'],
        'destination_location_id':
            ((await request('/inventory/locations')) as List).single['id'],
        'unit_cost': '3.00',
        'event_key': 'serial-receipt-1',
        'track_serials': true,
        'units': [
          {'asset_tag': 'PHONE-1', 'serial_number': 'SERIAL-1'},
          {'asset_tag': 'PHONE-2', 'serial_number': 'SERIAL-2'},
        ],
      };
      final result =
          await request(
                '/inventory/serialized-receipts',
                method: 'POST',
                body: receipt,
              )
              as Map;
      expect((result['asset_ids'] as List).length, 2);
      expect(
        await request(
          '/inventory/serialized-receipts',
          method: 'POST',
          body: receipt,
        ),
        result,
      );
      expect(
        (await database.select(database.localInventoryMovements).get()).length,
        2,
      );
      await expectLater(
        request(
          '/inventory/serialized-receipts',
          method: 'POST',
          body: {...receipt, 'unit_cost': '4.00'},
        ),
        throwsStateError,
      );
      await expectLater(
        request(
          '/inventory/serialized-receipts',
          method: 'POST',
          body: {
            ...receipt,
            'event_key': 'bad-duplicate',
            'units': [
              {'asset_tag': 'NEW-3', 'serial_number': 'SERIAL-3'},
              {'asset_tag': 'PHONE-1', 'serial_number': 'SERIAL-1'},
            ],
          },
        ),
        throwsStateError,
      );
      final assets = await request('/inventory/assets') as List;
      expect(assets.length, 2);
      expect(
        (await database.select(database.localInventoryMovements).get()).length,
        2,
      );
      final matches =
          await request('/pos/barcode-lookup?barcode=phone-2') as List;
      expect(matches.single['stock_asset_id'], assets[1]['id']);
      expect((await request('/pos/catalog') as List).length, 2);
      await expectLater(receive(variant, '1', 'untraceable'), throwsStateError);
      await expectLater(
        request(
          '/pos/quote',
          method: 'POST',
          body: {
            'lines': [
              {'variant_id': variant['id'], 'quantity': '1'},
            ],
          },
        ),
        throwsStateError,
      );
      await expectLater(
        request(
          '/pos/quote',
          method: 'POST',
          body: {
            'lines': [
              {
                'variant_id': variant['id'],
                'quantity': '2',
                'asset_id': assets[1]['id'],
              },
            ],
          },
        ),
        throwsStateError,
      );
      final checkout =
          await request(
                '/pos/orders',
                method: 'POST',
                body: {
                  'idempotency_key': 'asset-sale',
                  'payment_method': 'Cash',
                  'lines': [
                    {
                      'variant_id': variant['id'],
                      'quantity': '1',
                      'asset_id': assets[1]['id'],
                    },
                  ],
                },
              )
              as Map;
      final order = checkout['id'];
      final detail = await request('/transaction-history/$order') as Map;
      expect((detail['lines'] as List).single['asset_id'], assets[1]['id']);
      expect(detail['total_cost'], '3.00');
      expect(
        (await request('/inventory/assets') as List)
            .where((a) => a['status'] == 'SOLD')
            .length,
        1,
      );
      await request(
        '/pos/orders/$order',
        method: 'PATCH',
        body: {
          'idempotency_key': 'asset-correct',
          'expected_updated_at': detail['order']['updated_at'],
          'payment_method': 'Cash',
          'delivery_fee': '0',
          'lines': [
            {
              'variant_id': variant['id'],
              'asset_id': assets[0]['id'],
              'quantity': '1',
              'unit_price': '10.00',
              'discount_amount': '0',
              'tax_amount': '0',
            },
          ],
        },
      );
      final corrected = await request('/transaction-history/$order') as Map;
      expect((corrected['lines'] as List).single['asset_id'], assets[0]['id']);
      final after = await request('/inventory/assets') as List;
      expect(
        after.firstWhere((a) => a['id'] == assets[1]['id'])['status'],
        'ACTIVE',
      );
      await request(
        '/pos/orders/$order',
        method: 'DELETE',
        body: {
          'idempotency_key': 'asset-delete',
          'expected_updated_at': corrected['order']['updated_at'],
        },
      );
      expect(
        (await request('/inventory/assets') as List).every(
          (a) => a['status'] == 'ACTIVE',
        ),
        true,
      );
      expect(
        (await request('/inventory/storage') as List)
            .single['quantity_on_hand'],
        '2.000000',
      );
      final layers = await database
          .select(database.localInventoryCostLayers)
          .get();
      expect(
        layers.fold<double>(
          0,
          (sum, l) => sum + double.parse(l.quantityRemaining),
        ),
        2,
      );
    },
  );

  test(
    'serialized repair parts consume one identity and roll back duplicates; module disable blocks replay',
    () async {
      final variant = await product();
      final location =
          (await request('/inventory/locations') as List).first['id'];
      await request(
        '/inventory/serialized-receipts',
        method: 'POST',
        body: {
          'variant_id': variant['id'],
          'destination_location_id': location,
          'unit_cost': '3.00',
          'event_key': 'repair-serials',
          'track_serials': true,
          'units': [
            {'asset_tag': 'R-1', 'serial_number': 'RS-1'},
            {'asset_tag': 'R-2', 'serial_number': 'RS-2'},
          ],
        },
      );
      final assets = await request('/inventory/assets') as List;
      final promo =
          await request(
                '/promotions',
                method: 'POST',
                body: {
                  'name': 'Part discount',
                  'code': 'PART',
                  'promotion_type': 'FIXED_AMOUNT',
                  'value': '2.00',
                  'minimum_subtotal': '0.00',
                  'usage_limit': 1,
                  'is_active': true,
                },
              )
              as Map;
      final body = <String, dynamic>{
        'idempotency_key': 'serial-repair',
        'order_number': 'SER-REP',
        'shop_id': shop,
        'device': {'device_type': 'Phone'},
        'issue_description': 'Replacement',
        'additional_fee': '5.00',
        'parts': [
          {
            'variant_id': variant['id'],
            'asset_id': assets[0]['id'],
            'quantity': '1',
            'promotion_id': promo['id'],
          },
        ],
      };
      final result =
          await request('/repairs/tickets', method: 'POST', body: body) as Map;
      final repair = result['repair_order'] as Map;
      expect(repair['total_cost'], '13.00');
      expect(
        (await request('/inventory/assets') as List).firstWhere(
          (a) => a['id'] == assets[0]['id'],
        )['status'],
        'SOLD',
      );
      final invoice =
          await request('/transaction-history/${repair['order_id']}') as Map;
      expect(
        (invoice['lines'] as List)
            .where((l) => l['asset_id'] == assets[0]['id'])
            .length,
        1,
      );
      await expectLater(
        request(
          '/repairs/orders/${repair['id']}/parts',
          method: 'POST',
          body: {
            'variant_id': variant['id'],
            'asset_id': assets[0]['id'],
            'quantity': '1',
            'status': 'USED',
          },
        ),
        throwsStateError,
      );
      await expectLater(
        request(
          '/repairs/orders/${repair['id']}/parts',
          method: 'POST',
          body: {
            'variant_id': variant['id'],
            'asset_id': assets[1]['id'],
            'quantity': '1',
            'status': 'USED',
            'promotion_id': promo['id'],
          },
        ),
        throwsStateError,
      );
      expect(
        (await request('/inventory/storage') as List)
            .single['quantity_on_hand'],
        '1.000000',
      );
      await request(
        '/shops/$shop',
        method: 'PATCH',
        body: {'module_codes': <String>[]},
      );
      await expectLater(
        request('/repairs/tickets', method: 'POST', body: body),
        throwsStateError,
      );
      expect((await request('/repairs/orders') as List).length, 1);
    },
  );

  test(
    'repair custom field validation, billing overrides, details and child records persist',
    () async {
      final definition =
          await request(
                '/services/forms/definitions',
                method: 'POST',
                body: {
                  'entity_type': 'REPAIR_TICKET',
                  'field_scope': 'TICKET',
                  'field_code': 'priority',
                  'label': 'Priority',
                  'value_type': 'SELECT',
                  'options': ['NORMAL', 'URGENT'],
                  'is_required': true,
                },
              )
              as Map;
      final body = <String, dynamic>{
        'order_number': 'FORM-1',
        'shop_id': shop,
        'idempotency_key': 'form-ticket',
        'device': {'device_type': 'Phone'},
        'issue_description': 'Initial issue',
        'additional_fee': '5.00',
      };
      await expectLater(
        request('/repairs/tickets', method: 'POST', body: body),
        throwsStateError,
      );
      await expectLater(
        request(
          '/repairs/tickets',
          method: 'POST',
          body: {
            ...body,
            'fields': {'priority': 'INVALID'},
          },
        ),
        throwsStateError,
      );
      expect(await request('/repairs/orders'), isEmpty);
      final ticket =
          await request(
                '/repairs/tickets',
                method: 'POST',
                body: {
                  ...body,
                  'fields': {'priority': 'URGENT'},
                },
              )
              as Map;
      final repair = ticket['repair_order'] as Map;
      final id = repair['id'];
      final work = (repair['work_items'] as List).single as Map;
      final billing =
          await request(
                '/repairs/orders/$id/billing',
                method: 'PATCH',
                body: {
                  'labor_fee': '12.00',
                  'service_items': [],
                  'work_items': [
                    {'id': work['id'], 'additional_fee': '8.00'},
                  ],
                },
              )
              as Map;
      expect(billing['labor_fee'], '12.00');
      expect(billing['total_cost'], '20.00');
      await request(
        '/services/forms/definitions/${definition['id']}',
        method: 'DELETE',
      );
      await request(
        '/repairs/orders/$id/details',
        method: 'PATCH',
        body: {
          'customer_name': 'Updated customer',
          'issue_description': 'Updated issue',
          'work_items': [
            {
              'id': work['id'],
              'issue_description': 'Updated issue',
              'waiting_days': 3,
            },
          ],
        },
      );
      await request(
        '/repairs/orders/$id/diagnostics',
        method: 'POST',
        body: {'diagnosis': 'New screen', 'estimated_cost': '20.00'},
      );
      await request(
        '/repairs/orders/$id/approvals',
        method: 'POST',
        body: {'status': 'APPROVED', 'approved_amount': '20.00'},
      );
      await request(
        '/repairs/orders/$id/warranties',
        method: 'POST',
        body: {
          'starts_at': '2026-10-23',
          'ends_at': '2026-11-23',
          'terms': 'Parts',
        },
      );
      expect(
        (await request('/repairs/orders/$id/diagnostics') as List)
            .single['diagnosis'],
        'New screen',
      );
      expect(
        (await request('/repairs/orders/$id/approvals') as List)
            .single['status'],
        'APPROVED',
      );
      expect(
        (await request('/repairs/orders/$id/warranties') as List).length,
        1,
      );
      final updated = await request('/repairs/orders/$id') as Map;
      expect(updated['customer_name'], 'Updated customer');
      expect(updated['fields'], {'priority': 'URGENT'});
      expect(updated['form_version'], 1);
    },
  );

  test(
    'fresh setup is single-use; credentials are hashed and sessions survive restart and revoke on logout',
    () async {
      await expectLater(
        request(
          '/local/setup',
          method: 'POST',
          body: {
            'merchant_name': 'Other',
            'shop_name': 'Other',
            'email': 'other@example.test',
            'password': 'other-password-123',
          },
        ),
        throwsStateError,
      );
      final identity = await database
          .select(database.userIdentities)
          .getSingle();
      expect(identity.passwordHash, isNot('correct-password-123'));
      await expectLater(
        request(
          '/auth/login',
          method: 'POST',
          body: {'email': 'owner@example.test', 'password': 'wrong'},
        ),
        throwsStateError,
      );
      await database.close();
      database = AppDatabase(
        executor: NativeDatabase(File('${directory.path}/app.sqlite')),
      );
      bridge = NativeDatabaseBridge(database: database);
      expect((await request('/auth/me') as Map)['email'], 'owner@example.test');
      await request('/auth/logout', method: 'POST');
      await expectLater(request('/auth/me'), throwsStateError);
      final session =
          await request(
                '/auth/login',
                method: 'POST',
                body: {
                  'email': 'owner@example.test',
                  'password': 'correct-password-123',
                },
              )
              as Map;
      expect(session['access_token'], isNotEmpty);
    },
  );

  test(
    'catalog, stock, atomic checkout, invoices and fresh FIFO reports share SQLite',
    () async {
      final variant = await product();
      await receive(variant, '5', 'receipt-one');
      await receive(variant, '5', 'receipt-one'); // retries never double stock
      await receive(variant, '5', 'receipt-two', cost: '4.00');
      final body = {
        'shop_id': shop,
        'lines': [
          {'variant_id': variant['id'], 'quantity': '6'},
        ],
        'idempotency_key': 'sale-one',
        'customer_name': null,
        'delivery_fee': '2.00',
        'delivery_payment_status': 'UN_PAID',
      };
      final first =
          await request('/pos/orders', method: 'POST', body: body) as Map;
      expect(first['grand_total'], '62.00');
      expect(await request('/pos/orders', method: 'POST', body: body), first);
      final catalog = await request('/pos/catalog') as List;
      expect(
        double.parse((catalog.single as Map)['quantity_on_hand'].toString()),
        4,
      );
      final invoices = await request('/invoices') as List;
      expect(invoices, hasLength(1));
      final invoice = invoices.single as Map;
      expect(invoice['customer'], isNull);
      // The delivery of 2.00 is still owed, so the invoice is not "Paid".
      expect(invoice['amount_due'], '2.00');
      expect(invoice['status'], 'Partially paid');
      expect(await request('/invoices/${invoice['id']}'), invoice);
      await expectLater(request('/invoices/unknown'), throwsStateError);
      expect(await request('/customers'), isEmpty);
      final summary = await request('/reports/sales-summary') as Map;
      expect(summary['order_count'], 1);
      expect(summary['net_sales'], '60.00');
      expect(summary['cost_of_goods_sold'], '19.00');
      expect(summary['gross_profit'], '41.00');
      final historyDetail =
          await request('/transaction-history/sale-one') as Map;
      expect(historyDetail['total_cost'], '19.00');
      expect(historyDetail['gross_profit'], '41.00');
      expect(await database.select(database.operationQueue).get(), isEmpty);
      await expectLater(
        request(
          '/pos/orders',
          method: 'POST',
          body: {
            ...body,
            'lines': [
              {'variant_id': variant['id'], 'quantity': '1'},
            ],
          },
        ),
        throwsStateError,
      );
      await expectLater(
        request(
          '/pos/orders',
          method: 'POST',
          body: {
            ...body,
            'idempotency_key': 'oversell',
            'lines': [
              {'variant_id': variant['id'], 'quantity': '5'},
            ],
          },
        ),
        throwsStateError,
      );
      expect(await database.select(database.localOrders).get(), hasLength(1));
    },
  );

  test(
    'queued portal mutations commit locally with stable IDs and never require replay',
    () async {
      await request(
        '/local/operations',
        method: 'POST',
        body: {
          'entityType': 'CATALOG_CATEGORY',
          'entityId': 'category-local',
          'operationType': 'CREATE',
          'payload': {'name': 'Drinks', 'sort_order': 0},
        },
      );
      final categories = await request('/catalog/categories') as List;
      expect((categories.single as Map)['id'], 'category-local');
      expect(await database.select(database.operationQueue).get(), isEmpty);
    },
  );

  test(
    'staff uses the same login and is scoped and revoked by local membership',
    () async {
      final member =
          await request(
                '/users',
                method: 'POST',
                body: {
                  'email': 'staff@example.test',
                  'password': 'staff-password-123',
                  'display_name': 'Cashier',
                  'shop_id': shop,
                  'role_code': 'STAFF',
                },
              )
              as Map;
      final session =
          await request(
                '/auth/login',
                method: 'POST',
                body: {
                  'email': 'staff@example.test',
                  'password': 'staff-password-123',
                },
              )
              as Map;
      final staffToken = session['access_token'] as String;
      await expectLater(
        request(
          '/local/backups/export',
          method: 'POST',
          body: {'password': 'backup-password-123'},
          accessToken: staffToken,
        ),
        throwsStateError,
      );
      expect(
        (await request('/auth/me', accessToken: staffToken) as Map)['shop_id'],
        shop,
      );
      // Staff see sales, never what the goods cost or earned.
      final summary =
          await request('/reports/sales-summary', accessToken: staffToken)
              as Map;
      expect(summary.keys, contains('net_sales'));
      expect(
        summary.keys.where((key) => RegExp('cost|profit|margin').hasMatch(key)),
        isEmpty,
      );
      await expectLater(
        request('/pos/catalog?shop_id=foreign', accessToken: staffToken),
        throwsStateError,
      );
      await expectLater(
        request(
          '/catalog/products',
          method: 'POST',
          body: {'name': 'Forbidden'},
          accessToken: staffToken,
        ),
        throwsStateError,
      );
      // Staff may add stock at the latest cost, but not name one or remove stock.
      final item = await product();
      await receive(item, '1', 'owner-receipt', cost: '2.00');
      final location = (await request('/inventory/locations') as List)
          .cast<Map>()
          .firstWhere((row) => row['shop_id'] == shop);
      Map<String, dynamic> stock(String key) => {
        'variant_id': item['id'],
        'destination_location_id': location['id'],
        'source_location_id': location['id'],
        'quantity': '1',
        'unit_cost': '999.00',
        'reason': 'Count',
        'event_key': key,
      };
      await request(
        '/inventory/stock-in',
        method: 'POST',
        body: stock('staff-receipt'),
        accessToken: staffToken,
      );
      await expectLater(
        request(
          '/inventory/stock-reductions',
          method: 'POST',
          body: stock('staff-reduction'),
          accessToken: staffToken,
        ),
        throwsStateError,
      );
      await request(
        '/users/${member['id']}',
        method: 'PATCH',
        body: {'is_active': false},
      );
      await expectLater(
        request('/auth/me', accessToken: staffToken),
        throwsStateError,
      );
    },
  );

  test(
    'pack conversion conserves FIFO value including fractional unit-cost rounding',
    () async {
      final source = await product();
      await receive(source, '1', 'one-pack', cost: '1.00');
      final destination =
          await request(
                '/catalog/products/${source['product_id']}/variants',
                method: 'POST',
                body: {
                  'name': 'Single',
                  'is_stock_tracked': true,
                  'base_unit_id': source['base_unit_id'],
                  'price': '1.00',
                },
              )
              as Map;
      final rule =
          await request(
                '/inventory/stock-conversion-rules',
                method: 'POST',
                body: {
                  'source_variant_id': source['id'],
                  'destination_variant_id': destination['id'],
                  'destination_quantity': 3,
                },
              )
              as Map;
      final location =
          ((await request('/inventory/locations')) as List).single as Map;
      final conversion = {
        'rule_id': rule['id'],
        'location_id': location['id'],
        'quantity': 1,
        'idempotency_key': 'break-pack',
      };
      final first = await request(
        '/inventory/stock-conversions',
        method: 'POST',
        body: conversion,
      );
      expect(
        await request(
          '/inventory/stock-conversions',
          method: 'POST',
          body: conversion,
        ),
        first,
      );
      for (var index = 0; index < 3; index++) {
        await request(
          '/pos/orders',
          method: 'POST',
          body: {
            'lines': [
              {'variant_id': destination['id'], 'quantity': '1'},
            ],
            'idempotency_key': 'piece-$index',
          },
        );
      }
      final summary = await request('/reports/sales-summary') as Map;
      expect(summary['net_sales'], '3.00');
      expect(summary['cost_of_goods_sold'], '1.00');
      expect(summary['gross_profit'], '2.00');
    },
  );

  test(
    'one person stays one customer, tax is not profit, free sales and refunds count correctly',
    () async {
      final variant = await product();
      await receive(variant, '10', 'stock');
      await request(
        '/shops/$shop/payment-settings',
        method: 'PATCH',
        body: {'include_tax': true, 'tax_rate': '10'},
      );
      Future<Map> sell(
        String key,
        String name,
        String phone, {
        String discount = '0',
      }) async =>
          await request(
                '/pos/orders',
                method: 'POST',
                body: {
                  'shop_id': shop,
                  'idempotency_key': key,
                  'customer_name': name,
                  'customer_phone': phone,
                  'manual_promotion': discount,
                  'lines': [
                    {'variant_id': variant['id'], 'quantity': '1'},
                  ],
                },
              )
              as Map;
      expect((await sell('one', 'Aye', '09 123-456'))['grand_total'], '11.00');
      await sell('two', 'Aye Aye', '09123456');
      final customers = await request('/customers') as List;
      expect(customers, hasLength(1));
      expect(customers.single['order_count'], 2);
      expect(
        (await sell('free', '', '', discount: '10'))['grand_total'],
        '0.00',
      );
      expect(await request('/customers'), hasLength(1));
      expect(await database.select(database.localPayments).get(), hasLength(2));
      final payment = (await database.select(database.localPayments).get())
          .firstWhere((row) => row.orderId == 'one');
      await database
          .into(database.localRefunds)
          .insert(
            LocalRefundsCompanion.insert(
              id: 'refund',
              merchantId: payment.merchantId,
              paymentId: payment.id,
              orderId: 'one',
              amount: '5.50',
              status: 'SUCCEEDED',
              idempotencyKey: 'refund',
              createdAt: DateTime.now().toUtc().toIso8601String(),
            ),
          );
      final summary = await request('/reports/sales-summary') as Map;
      expect(summary['net_sales'], '20.00');
      expect(summary['tax'], '2.00');
      expect(summary['refunds'], '5.00');
      expect(summary['cost_of_goods_sold'], '9.00');
      expect(summary['gross_profit'], '6.00');
      final day = (await request('/reports/sales-by-day') as List).single;
      expect(day['day'], DateTime.now().toIso8601String().substring(0, 10));
      expect(day['gross_profit'], '6.00');
      // Money went back to the customer, so this sale can no longer change.
      final detail = await request('/transaction-history/one') as Map;
      await expectLater(
        request(
          '/pos/orders/one',
          method: 'DELETE',
          body: {
            'expected_updated_at': (detail['order'] as Map)['updated_at'],
            'idempotency_key': 'delete-refunded',
          },
        ),
        throwsStateError,
      );
      expect(await database.select(database.localRefunds).get(), hasLength(1));
    },
  );

  test(
    'retail price edits are immediately used by checkout; inactive products are unavailable',
    () async {
      final variant = await product();
      final list =
          ((await request('/pricing/price-lists')) as List).single as Map;
      final initialPrices =
          await request('/pricing/price-lists/${list['id']}/prices') as List;
      expect((initialPrices.single as Map)['amount'], '10.00');
      await request(
        '/pricing/prices',
        method: 'POST',
        body: {
          'price_list_id': list['id'],
          'variant_id': variant['id'],
          'amount': '12.00',
          'valid_from': DateTime.now().toUtc().toIso8601String(),
        },
      );
      expect(
        ((await request('/pos/catalog')) as List).single['price'],
        '12.00',
      );
      await request(
        '/catalog/products/${variant['product_id']}',
        method: 'PATCH',
        body: {'is_active': false},
      );
      expect(await request('/pos/catalog'), isEmpty);
      expect(
        ((await request('/catalog/products')) as List).single['is_active'],
        false,
      );
    },
  );

  test(
    'correction and deletion preserve audit history, FIFO costs and deleted-checkout protection',
    () async {
      final variant = await product();
      await receive(variant, '5', 'stock');
      final sale = {
        'lines': [
          {'variant_id': variant['id'], 'quantity': '1'},
        ],
        'idempotency_key': 'editable',
      };
      await request('/pos/orders', method: 'POST', body: sale);
      final detail = await request('/transaction-history/editable') as Map;
      await request(
        '/pos/orders/editable',
        method: 'PATCH',
        body: {
          'expected_updated_at': (detail['order'] as Map)['updated_at'],
          'idempotency_key': 'edit',
          'delivery_fee': '0.00',
          'delivery_payment_status': 'COMPLETE',
          'payment_method': 'Cash',
          'lines': [
            {
              'variant_id': variant['id'],
              'quantity': '2',
              'unit_price': '12.00',
              'discount_amount': '0',
              'tax_amount': '0',
            },
          ],
        },
      );
      final summary = await request('/reports/sales-summary') as Map;
      expect(summary['net_sales'], '24.00');
      expect(summary['cost_of_goods_sold'], '6.00');
      final edited = await request('/transaction-history/editable') as Map;
      await request(
        '/pos/orders/editable',
        method: 'DELETE',
        body: {
          'expected_updated_at': (edited['order'] as Map)['updated_at'],
          'idempotency_key': 'delete',
        },
      );
      expect(
        (await request('/reports/sales-summary') as Map)['order_count'],
        0,
      );
      expect(
        double.parse(
          ((await request('/pos/catalog')) as List).single['quantity_on_hand']
              .toString(),
        ),
        5,
      );
      final audit = await database.select(database.localAuditEvents).get();
      expect(
        audit.where((a) => a.entityId == 'editable').map((a) => a.action),
        containsAll(['CHECKOUT', 'CORRECT', 'DELETE']),
      );
      await expectLater(
        request('/pos/orders', method: 'POST', body: sale),
        throwsStateError,
      );
    },
  );

  test(
    'invalid sessions and foreign shops cannot read or mutate local business data',
    () async {
      await database
          .into(database.cachedCatalogProducts)
          .insert(
            CachedCatalogProductsCompanion.insert(
              id: 'foreign-product',
              merchantId: 'foreign',
              name: 'Foreign product',
              productType: 'PHYSICAL',
              updatedAt: '2026-10-22',
            ),
          );
      await expectLater(
        request(
          '/catalog/products',
          method: 'POST',
          body: {
            'id': 'foreign-product',
            'name': 'Overwrite',
            'product_type': 'PHYSICAL',
          },
        ),
        throwsStateError,
      );
      expect(
        (await database.select(database.cachedCatalogProducts).get())
            .single
            .name,
        'Foreign product',
      );
      await expectLater(
        request('/catalog/products', accessToken: 'forged'),
        throwsStateError,
      );
      await expectLater(
        request('/pos/catalog?shop_id=foreign-shop'),
        throwsStateError,
      );
      await expectLater(
        request('https://backend.example/shops'),
        throwsStateError,
      );
    },
  );

  test(
    'failed FIFO checkout rolls back all order, payment and stock changes',
    () async {
      final variant = await product();
      await receive(variant, '2', 'receipt');
      await database.delete(database.localInventoryCostLayers).go();
      await expectLater(
        request(
          '/pos/orders',
          method: 'POST',
          body: {
            'shop_id': shop,
            'lines': [
              {'variant_id': variant['id'], 'quantity': '1'},
            ],
            'idempotency_key': 'failed',
          },
        ),
        throwsStateError,
      );
      expect(await database.select(database.localOrders).get(), isEmpty);
      expect(await database.select(database.localPayments).get(), isEmpty);
      final catalog = await request('/pos/catalog') as List;
      expect(
        double.parse((catalog.single as Map)['quantity_on_hand'].toString()),
        2,
      );
    },
  );
}
