import 'dart:convert';

import 'package:business_central_mobile/core/backup/cloud_backup_service.dart';
import 'package:business_central_mobile/core/database/app_database.dart';
import 'package:business_central_mobile/core/database/local_encrypted_backup_service.dart';
import 'package:crypto/crypto.dart';
import 'package:dio/dio.dart';
import 'package:drift/native.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  late AppDatabase database;
  late Dio dio;

  setUp(() async {
    database = AppDatabase(executor: NativeDatabase.memory());
    dio = Dio();

    // Populate a test merchant and shop
    await database
        .into(database.merchants)
        .insert(
          MerchantsCompanion.insert(
            id: 'm1',
            name: 'Test Merchant',
            slug: 'test-merchant',
            currencyCode: 'USD',
            createdAt: '2026-09-17T00:00:00Z',
          ),
        );
    await database
        .into(database.shops)
        .insert(
          ShopsCompanion.insert(
            id: 's1',
            merchantId: 'm1',
            name: 'Main Shop',
            code: 'MAIN',
            createdAt: '2026-09-17T00:00:00Z',
          ),
        );
  });

  tearDown(() async {
    await database.close();
  });

  test(
    'uploadBackup sends exported merchant data with checksum and device id',
    () async {
      RequestOptions? capturedOptions;

      dio.interceptors.add(
        InterceptorsWrapper(
          onRequest: (options, handler) {
            capturedOptions = options;
            return handler.resolve(
              Response(
                requestOptions: options,
                statusCode: 201,
                data: {
                  'data': {'id': 'bk-123', 'merchant_id': 'm1'},
                },
              ),
            );
          },
        ),
      );

      final service = CloudBackupService(
        database: database,
        baseUri: Uri.parse('https://api.example.com/api/v1'),
        dio: dio,
      );

      final res = await service.uploadBackup(
        merchantId: 'm1',
        deviceId: 'device-abc',
        authToken: 'token-xyz',
        password: 'a long backup password',
      );

      expect(res['id'], 'bk-123');
      expect(capturedOptions, isNotNull);
      expect(
        capturedOptions!.path,
        'https://api.example.com/api/v1/merchants/m1/backups',
      );
      expect(capturedOptions!.headers['Authorization'], 'Bearer token-xyz');
      expect(capturedOptions!.headers['X-Device-ID'], 'device-abc');
      expect(capturedOptions!.headers['X-Backup-Checksum'], isNotNull);
      final form = capturedOptions!.data as FormData;
      final uploaded = utf8.decode(
        await form.files.single.value.finalize().expand((c) => c).toList(),
      );
      expect(uploaded, contains('"cipher":"aes-256-gcm"'));
      expect(uploaded, isNot(contains('Test Merchant')));
    },
  );

  test(
    'restoreLatestBackup downloads and restores into local database',
    () async {
      final validPayload = await LocalEncryptedBackupService(
        database,
      ).exportMerchant(merchantId: 'm1', password: 'a long backup password');
      final payloadBytes = utf8.encode(validPayload);
      final checksum = sha256.convert(payloadBytes).toString();

      // Now delete shops to test restoration
      await database.delete(database.shops).go();
      expect(await database.select(database.shops).get(), isEmpty);

      dio.interceptors.add(
        InterceptorsWrapper(
          onRequest: (options, handler) {
            if (options.path.endsWith('/backups')) {
              return handler.resolve(
                Response(
                  requestOptions: options,
                  statusCode: 200,
                  data: {
                    'data': [
                      {
                        'id': 'bk-latest-99',
                        'merchant_id': 'm1',
                        'sha256_checksum': checksum,
                        'file_size_bytes': payloadBytes.length,
                      },
                      {'id': 'bk-older', 'merchant_id': 'm1'},
                    ],
                  },
                ),
              );
            } else if (options.path.endsWith('/bk-latest-99/download')) {
              return handler.resolve(
                Response<List<int>>(
                  requestOptions: options,
                  statusCode: 200,
                  data: payloadBytes,
                ),
              );
            }
            return handler.next(options);
          },
        ),
      );

      final service = CloudBackupService(
        database: database,
        baseUri: Uri.parse('https://api.example.com/api/v1'),
        dio: dio,
      );

      final restored = await service.restoreLatestBackup(
        merchantId: 'm1',
        authToken: 'token-xyz',
        password: 'a long backup password',
      );

      expect(restored, isTrue);

      // Verify merchant and shop were restored
      final merchant = await (database.select(
        database.merchants,
      )..where((t) => t.id.equals('m1'))).getSingle();
      expect(merchant.name, 'Test Merchant');
      expect(merchant.currencyCode, 'USD');

      final shops = await (database.select(
        database.shops,
      )..where((t) => t.merchantId.equals('m1'))).get();
      expect(shops.any((s) => s.code == 'MAIN'), isTrue);
    },
  );
}
