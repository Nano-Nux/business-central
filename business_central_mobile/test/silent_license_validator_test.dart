import 'package:business_central_mobile/core/database/app_database.dart';
import 'package:business_central_mobile/core/network/network_boundary.dart';
import 'package:business_central_mobile/core/security/silent_license_validator.dart';
import 'package:drift/native.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:dio/dio.dart';
import 'dart:async';

class MockNetworkClient implements NetworkClient {
  MockNetworkClient({this.statusCode = 200, this.responseBody});
  int statusCode;
  Object? responseBody;
  String? lastPath;
  Map<String, String>? lastHeaders;

  @override
  Future<NetworkResponse> request({
    String method = 'GET',
    String path = '/',
    Object? body,
    Map<String, String> headers = const {},
  }) async {
    lastPath = path;
    lastHeaders = headers;
    return NetworkResponse(statusCode: statusCode, data: responseBody);
  }
}

class PendingNetworkClient implements NetworkClient {
  final response = Completer<NetworkResponse>();
  @override
  Future<NetworkResponse> request({
    String method = 'GET',
    String path = '/',
    Object? body,
    Map<String, String> headers = const {},
  }) => response.future;
}

void main() {
  late AppDatabase database;
  late MockNetworkClient networkClient;

  setUp(() {
    database = AppDatabase(executor: NativeDatabase.memory());
    networkClient = MockNetworkClient();
  });

  tearDown(() async {
    await database.close();
  });

  test('locks down when merchant status returns SUSPENDED', () async {
    networkClient.statusCode = 200;
    networkClient.responseBody = {
      'data': {'status': 'SUSPENDED', 'is_active': false},
    };

    String? lockdownReason;
    final validator = SilentLicenseValidator(
      networkClient: networkClient,
      database: database,
      onLockdown: (reason) => lockdownReason = reason,
    );

    await validator.checkLicense(overrideToken: 'dummy_token');

    expect(lockdownReason, contains('suspended'));
    expect(await validator.isLocked(), isTrue);
    expect(await validator.getLockReason(), contains('suspended'));
  });

  test(
    'startup online client sends the heartbeat and applies suspension',
    () async {
      final dio = Dio()
        ..interceptors.add(
          InterceptorsWrapper(
            onRequest: (options, handler) {
              expect(
                options.path,
                'https://example.test/api/v1/merchants/me/status',
              );
              expect(options.headers['Authorization'], 'Bearer token');
              handler.resolve(
                Response(
                  requestOptions: options,
                  statusCode: 200,
                  data: {
                    'data': {'status': 'SUSPENDED', 'is_active': false},
                  },
                ),
              );
            },
          ),
        );
      final validator = SilentLicenseValidator(
        networkClient: OnlineNetworkClient(
          Uri.parse('https://example.test/api/v1'),
          dio: dio,
        ),
        database: database,
      );
      await validator.checkLicense(overrideToken: 'token');
      expect(await validator.isLocked(), isTrue);
    },
  );

  test('expired token does not misreport suspension', () async {
    networkClient.statusCode = 401;
    networkClient.responseBody = {'error': 'merchant account is disabled'};

    String? lockdownReason;
    final validator = SilentLicenseValidator(
      networkClient: networkClient,
      database: database,
      onLockdown: (reason) => lockdownReason = reason,
    );

    await validator.checkLicense(overrideToken: 'dummy_token');

    expect(lockdownReason, isNull);
    expect(await validator.isLocked(), isFalse);
  });

  test('unlocks when merchant status returns ACTIVE', () async {
    networkClient.statusCode = 200;
    networkClient.responseBody = {
      'data': {'status': 'ACTIVE', 'is_active': true},
    };

    var unlocks = 0;
    final validator = SilentLicenseValidator(
      networkClient: networkClient,
      database: database,
      onUnlocked: () => unlocks++,
    );

    // Pre-lock
    await validator.lock('Temporary lock');
    expect(await validator.isLocked(), isTrue);

    // Check license when active
    await validator.checkLicense(overrideToken: 'dummy_token');
    expect(await validator.isLocked(), isFalse);
    expect(unlocks, 1);
  });

  test('malformed success does not clear an existing lock', () async {
    networkClient.responseBody = {'data': {}};
    final validator = SilentLicenseValidator(
      networkClient: networkClient,
      database: database,
    );
    await validator.lock('Existing lock');
    await validator.checkLicense(overrideToken: 'token');
    expect(await validator.isLocked(), isTrue);
  });

  test('discard a pending response after token removal', () async {
    final pending = PendingNetworkClient();
    final validator = SilentLicenseValidator(
      networkClient: pending,
      database: database,
    );
    final check = validator.checkLicense(overrideToken: 'old-token');
    validator.invalidatePendingChecks();
    pending.response.complete(
      const NetworkResponse(
        statusCode: 200,
        data: {
          'data': {'status': 'SUSPENDED', 'is_active': false},
        },
      ),
    );
    await check;
    expect(await validator.isLocked(), isFalse);
  });

  test('current stored token takes precedence over legacy token', () async {
    for (final entry in {
      'access_token': 'legacy',
      'bc.access_token': 'current',
    }.entries) {
      await database
          .into(database.appMetadata)
          .insert(
            AppMetadataCompanion.insert(
              key: entry.key,
              value: entry.value,
              updatedAt: '2026-01-01T00:00:00Z',
            ),
          );
    }
    networkClient.responseBody = {
      'data': {'status': 'ACTIVE', 'is_active': true},
    };
    final validator = SilentLicenseValidator(
      networkClient: networkClient,
      database: database,
    );
    await validator.checkLicense();
    expect(networkClient.lastHeaders?['Authorization'], 'Bearer current');
  });
}
