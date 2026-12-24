import 'dart:convert';

import 'package:business_central_mobile/core/database/app_database.dart';
import 'package:business_central_mobile/core/database/local_backup_file_service.dart';
import 'package:business_central_mobile/webview/native_database_bridge.dart';
import 'package:drift/drift.dart' show Value;
import 'package:drift/native.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:share_plus/share_plus.dart';

class MemoryBackupFiles extends LocalBackupFileService {
  String? payload;

  @override
  Future<ShareResult> share({required String payload}) async {
    this.payload = payload;
    return const ShareResult('test', ShareResultStatus.success);
  }

  @override
  Future<String?> open() async => payload;
}

/// One offline device with its own database.
class Device {
  Device(this.files)
    : database = AppDatabase(executor: NativeDatabase.memory()) {
    bridge = NativeDatabaseBridge(database: database, backupFiles: files);
  }

  final MemoryBackupFiles files;
  final AppDatabase database;
  late final NativeDatabaseBridge bridge;
  String token = '';
  String shop = '';

  Future<Map<String, dynamic>> call(
    String path, [
    String method = 'GET',
    Map<String, dynamic> body = const {},
  ]) => bridge.localRequestForTesting({
    'path': path,
    'method': method,
    'body': body,
    'access_token': token,
    if (shop.isNotEmpty) 'shop_id': shop,
  });

  Future<dynamic> data(
    String path, [
    String method = 'GET',
    Map<String, dynamic> body = const {},
  ]) async => (await call(path, method, body))['data'];

  Future<void> open(Map<String, dynamic> session) async {
    token = session['access_token'] as String;
    shop = '';
    shop = ((await data('/shops')) as List).first['id'] as String;
  }

  Future<void> setUpBusiness() async => open(
    await data('/local/setup', 'POST', {
          'merchant_name': 'Offline merchant',
          'shop_name': 'Main',
          'email': 'owner@example.test',
          'password': 'correct-password-123',
          'currency_code': 'USD',
        })
        as Map<String, dynamic>,
  );

  Future<Map<String, dynamic>> product(
    String name, {
    String? price,
    bool tracked = false,
  }) async {
    final created = await data('/catalog/products', 'POST', {
      'name': name,
      'product_type': 'PHYSICAL',
      'is_active': true,
      'sell_price': ?price,
      'category_ids': <String>[],
      'standard_variant': {'is_stock_tracked': tracked},
    });
    return ((await data('/catalog/products/${created['id']}/variants')) as List)
            .single
        as Map<String, dynamic>;
  }

  Future<Map<String, dynamic>> sell(
    String key,
    List<Map<String, dynamic>> items, [
    Map<String, dynamic> more = const {},
  ]) async =>
      await data('/pos/orders', 'POST', {
            'idempotency_key': key,
            'lines': [
              for (final item in items)
                {'variant_id': item['id'], 'quantity': '1'},
            ],
            ...more,
          })
          as Map<String, dynamic>;

  Future<Map<String, dynamic>> correct(
    String id,
    List<Map<String, dynamic>> lines, [
    Map<String, dynamic> more = const {},
  ]) async {
    final detail = await data('/transaction-history/$id');
    return await data('/pos/orders/$id', 'PATCH', {
          'idempotency_key': 'edit-$id',
          'expected_updated_at': detail['order']['updated_at'],
          'delivery_payment_status': 'UN_PAID',
          'payment_method': 'Cash',
          'lines': lines,
          ...more,
        })
        as Map<String, dynamic>;
  }
}

Matcher refuses(String text) => throwsA(
  predicate((error) => error.toString().contains(text), 'mentions "$text"'),
);

void main() {
  late Device device;

  setUp(() async {
    device = Device(MemoryBackupFiles());
    await device.setUpBusiness();
  });
  tearDown(() => device.database.close());

  test('items without a price are marked and cannot be sold', () async {
    final unpriced = await device.product('Unpriced');
    final gift = await device.product('Gift', price: '0');
    final tea = await device.product('Tea', price: '4');
    expect(unpriced['has_price'], isFalse);
    expect(gift['has_price'], isTrue);
    final catalog = (await device.data('/pos/catalog')) as List;
    expect(
      {for (final item in catalog) item['name']: item['has_price']},
      {'Unpriced': false, 'Gift': true, 'Tea': true},
    );
    await expectLater(
      device.sell('unpriced', [tea, unpriced]),
      refuses('has no selling price'),
    );
    final sale = await device.sell('gift', [tea, gift]);
    expect(sale['grand_total'], '4.00');
  });

  test('promotions list the products they apply to', () async {
    final tea = await device.product('Tea', price: '4');
    final promotion = await device.data('/promotions', 'POST', {
      'name': 'Tea week',
      'promotion_type': 'FIXED_AMOUNT',
      'value': '1',
      'is_active': true,
    });
    await device.data('/promotions/products', 'POST', {
      'promotion_id': promotion['id'],
      'product_id': tea['product_id'],
    });
    expect(((await device.data('/promotions')) as List).single['products'], [
      {'product_id': tea['product_id']},
    ]);
  });

  test('a deleted sale gives its promotion back', () async {
    final tea = await device.product('Tea', price: '4');
    final promotion = await device.data('/promotions', 'POST', {
      'name': 'Once',
      'promotion_type': 'FIXED_AMOUNT',
      'value': '1',
      'usage_limit': 1,
      'is_active': true,
    });
    final use = {'promotion_id': promotion['id']};
    final sale = await device.sell('first', [tea], use);
    await expectLater(
      device.sell('second', [tea], use),
      refuses('Promotion is unavailable'),
    );
    final detail = await device.data('/transaction-history/${sale['id']}');
    await device.data('/pos/orders/${sale['id']}', 'DELETE', {
      'idempotency_key': 'remove',
      'expected_updated_at': detail['order']['updated_at'],
    });
    expect((await device.sell('third', [tea], use))['grand_total'], '3.00');
  });

  test('a phone number alone identifies one customer', () async {
    final tea = await device.product('Tea', price: '4');
    await device.sell('a', [tea], {'customer_phone': '09-123 456'});
    await device.sell('b', [tea], {'customer_phone': '09123456'});
    final customer = ((await device.data('/customers')) as List).single as Map;
    expect(customer['order_count'], 2);
    expect(customer['display_name'], '09-123 456');
  });

  test(
    'corrections keep the day of the sale and items withdrawn since',
    () async {
      final tea = await device.product('Tea', price: '4', tracked: true);
      final cake = await device.product('Cake', price: '5');
      final location =
          ((await device.data('/inventory/locations')) as List).single['id'];
      await device.data('/inventory/stock-in', 'POST', {
        'variant_id': tea['id'],
        'destination_location_id': location,
        'quantity': '5',
        'unit_cost': '1',
        'event_key': 'opening',
      });
      final sale = await device.sell('old', [tea]);
      const day = '2026-01-05T08:00:00.000Z';
      await device.database
          .update(device.database.localOrders)
          .write(const LocalOrdersCompanion(createdAt: Value(day)));
      for (final item in [tea, cake]) {
        await device.data('/catalog/products/${item['product_id']}', 'PATCH', {
          'is_active': false,
        });
      }
      Map<String, dynamic> line(Map<String, dynamic> item, String quantity) => {
        'variant_id': item['id'],
        'quantity': quantity,
        'unit_price': '4.00',
        'discount_amount': '0',
        'tax_amount': '0',
      };
      await expectLater(
        device.correct(sale['id'] as String, [line(cake, '1')]),
        refuses('Item is not active'),
      );
      await device.correct(sale['id'] as String, [line(tea, '2')]);
      final database = device.database;
      final order = await database.select(database.localOrders).getSingle();
      expect(order.createdAt, day);
      expect(order.grandTotal, '8.00');
      expect(
        (await database.select(database.localPayments).getSingle()).createdAt,
        day,
      );
      final sold =
          (await database.select(database.localInventoryMovements).get())
              .singleWhere((movement) => movement.movementType == 'SALE');
      expect(sold.occurredAt, day);
      expect(sold.totalCost, '2.00');
    },
  );

  group('repairs', () {
    Future<String> ticket(String number, String labor) async {
      final created = await device.data('/repairs/tickets', 'POST', {
        'idempotency_key': 'ticket-$number',
        'order_number': number,
        'shop_id': device.shop,
        'customer_name': 'Repair customer',
        'work_items': [
          {
            'device': {'device_type': 'Phone'},
            'issue_description': 'Screen',
            'additional_fee': labor,
          },
        ],
      });
      return created['repair_order']['id'] as String;
    }

    Future<Map<String, dynamic>> move(String id, String status) async =>
        await device.data('/repairs/orders/$id', 'PATCH', {'status': status})
            as Map<String, dynamic>;

    test('free work is settled when it is completed', () async {
      final id = await ticket('R-FREE', '0');
      expect((await move(id, 'READY_FOR_PICKUP'))['payment_status'], 'UNPAID');
      expect((await move(id, 'COMPLETED'))['payment_status'], 'PAID');
      final order = await device.database
          .select(device.database.localOrders)
          .getSingle();
      expect(order.status, 'FULFILLED');
      expect((await move(id, 'IN_PROGRESS'))['payment_status'], 'UNPAID');
    });

    test('a returned deposit closes the ticket and was never a sale', () async {
      final id = await ticket('R-BACK', '50');
      final payment = await device
          .data('/repairs/orders/$id/payments', 'POST', {
            'idempotency_key': 'deposit',
            'kind': 'DEPOSIT',
            'method': 'Cash',
            'amount': '20',
          });
      await device.data('/repairs/orders/$id/refunds', 'POST', {
        'idempotency_key': 'back',
        'payment_id': payment['id'],
        'amount': '20',
      });
      await expectLater(
        move(id, 'IN_PROGRESS'),
        refuses('refunded and is closed'),
      );
      final order = await device.database
          .select(device.database.localOrders)
          .getSingle();
      expect(order.status, 'REFUNDED');
      final summary = await device.data('/reports/sales-summary') as Map;
      expect(summary['order_count'], 0);
      expect(summary['net_sales'], '0.00');
      expect(summary['refunds'], '0.00');
      final invoice = ((await device.data('/invoices')) as List).single as Map;
      expect(invoice['status'], 'Refunded');
      expect(invoice['amount_due'], '0.00');
      expect((invoice['work_items'] as List).length, 1);
    });
  });

  test('top products and history take refunds into account', () async {
    final tea = await device.product('Tea', price: '4');
    final cake = await device.product('Cake', price: '6');
    final sale = await device.sell('mixed', [tea, cake]);
    final database = device.database;
    final payment = await database.select(database.localPayments).getSingle();
    await database
        .into(database.localRefunds)
        .insert(
          LocalRefundsCompanion.insert(
            id: 'refund',
            merchantId: payment.merchantId,
            paymentId: payment.id,
            orderId: sale['id'] as String,
            amount: '5.00',
            status: 'SUCCEEDED',
            idempotencyKey: 'refund',
            createdAt: DateTime.now().toUtc().toIso8601String(),
          ),
        );
    final top = (await device.data('/reports/top-products')) as List;
    expect(
      [
        for (final row in top)
          [
            row['product_name'],
            row['net_sales'],
            row['refunds'],
            row['gross_profit'],
          ],
      ],
      [
        ['Cake', '6.00', '3.00', '3.00'],
        ['Tea', '4.00', '2.00', '2.00'],
      ],
    );
    await database
        .update(database.localOrders)
        .write(const LocalOrdersCompanion(status: Value('REFUNDED')));
    final entry =
        ((await device.data(
                      '/transaction-history?filter=event_type:TRANSACTION',
                    ))
                    as List)
                .single
            as Map;
    expect(entry['payment_status'], 'REFUNDED');
    expect(entry['outstanding_total'], '0.00');
  });

  group('replacement device', () {
    late Device replacement;

    setUp(() => replacement = Device(device.files));
    tearDown(() => replacement.database.close());

    Future<dynamic> restore(String backupPassword) =>
        replacement.data('/local/restore', 'POST', {
          'email': 'new-owner@example.test',
          'password': 'another-password-1',
          'backup_password': backupPassword,
        });

    test('restores the business with a new sign-in', () async {
      final tea = await device.product('Tea', price: '4');
      await device.sell('before', [tea]);
      await device.data('/users', 'POST', {
        'display_name': 'Mya',
        'email': 'mya@example.test',
        'password': 'staff-password-1',
        'shop_id': device.shop,
      });
      await device.data('/local/backups/export', 'POST', {
        'password': 'backup-password-123',
      });
      final session = await restore('backup-password-123') as Map;
      expect(session['status'], 'restored');
      await replacement.open(Map<String, dynamic>.from(session));

      final database = replacement.database;
      expect(replacement.shop, device.shop);
      expect(
        ((await replacement.data('/transaction-history')) as List).length,
        1,
      );
      // The owner keeps the membership that earlier history refers to.
      final before = await device.data('/auth/me') as Map;
      final after = await replacement.data('/auth/me') as Map;
      expect(after['membership_id'], before['membership_id']);
      expect(after['email'], 'new-owner@example.test');
      final sold = await replacement.sell('after', [tea]);
      expect(sold['grand_total'], '4.00');
      // A repeated checkout is still recognized on the new device.
      expect((await replacement.sell('before', [tea]))['grand_total'], '4.00');
      expect((await database.select(database.localOrders).get()).length, 2);

      Future<dynamic> staff(String password) => replacement.data(
        '/auth/login',
        'POST',
        {'email': 'mya@example.test', 'password': password},
      );
      await expectLater(staff('staff-password-1'), throwsStateError);
      final member =
          ((await replacement.data('/users')) as List).singleWhere(
                (user) => user['display_name'] == 'Mya',
              )
              as Map;
      expect(member['is_active'], isFalse);
      await replacement.data('/users/${member['membership_id']}', 'PATCH', {
        'is_active': true,
        'password': 'staff-password-2',
      });
      expect((await staff('staff-password-2'))['user']['display_name'], 'Mya');
    });

    test('explains every refusal and leaves the device empty', () async {
      await device.data('/local/backups/export', 'POST', {
        'password': 'backup-password-123',
      });
      final valid = device.files.payload!;
      Map<String, dynamic> envelope() =>
          jsonDecode(valid) as Map<String, dynamic>;
      await expectLater(
        restore('wrong-password-123'),
        refuses('backup password is not correct'),
      );
      for (final (payload, message) in [
        ('not a backup', 'not a Business Central backup'),
        (jsonEncode(envelope()..['schema_version'] = 99), 'newer app version'),
        (jsonEncode(envelope()..['schema_version'] = 20), 'too old'),
        (jsonEncode(envelope()..['mac'] = 'AAAA'), 'damaged'),
      ]) {
        device.files.payload = payload;
        await expectLater(restore('backup-password-123'), refuses(message));
      }
      device.files.payload = null;
      expect((await restore('backup-password-123'))['status'], 'dismissed');
      final database = replacement.database;
      expect(await database.select(database.merchants).get(), isEmpty);
      expect(await database.select(database.shops).get(), isEmpty);

      device.files.payload = valid;
      await expectLater(
        device.data('/local/restore', 'POST', {
          'email': 'new-owner@example.test',
          'password': 'another-password-1',
          'backup_password': 'backup-password-123',
        }),
        refuses('already has a workspace'),
      );
    });
  });

  test('sales history, stock and reports are indexed', () async {
    final names =
        (await device.database
                .customSelect(
                  "SELECT name FROM sqlite_master WHERE type='index' AND name LIKE 'local_%'",
                )
                .get())
            .map((row) => row.data['name'])
            .toList();
    expect(
      names,
      containsAll([
        'local_orders_shop_time',
        'local_order_lines_order',
        'local_payments_order',
        'local_refunds_order',
        'local_movements_line',
      ]),
    );
  });
}
