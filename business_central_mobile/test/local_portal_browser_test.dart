import 'dart:convert';
import 'dart:io';

import 'package:business_central_mobile/core/bundle/portal_bundle_manager.dart';
import 'package:business_central_mobile/core/database/app_database.dart';
import 'package:business_central_mobile/webview/native_database_bridge.dart';
import 'package:drift/native.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test(
    'packaged ONLINE portal reopens locked and signs in without internet',
    () async {
      final database = AppDatabase(executor: NativeDatabase.memory());
      const backend = 'https://backend.example.test/api/v1';
      final manager = PortalBundleManager(
        database: database,
        baseUri: Uri.parse(backend),
      );
      try {
        final portal = await manager.startLocalServer(
          bundleDir: Directory('assets/portal'),
          apiUrl: backend,
          fileServerUrl: 'https://files.example.test',
        );
        final process = await Process.run('node', [
          'e2e/mobile-online.mjs',
          portal,
          backend,
        ], workingDirectory: '../business-central-portal');
        expect(
          process.exitCode,
          0,
          reason: '${process.stdout}\n${process.stderr}',
        );
      } finally {
        await manager.stopLocalServer();
        await database.close();
      }
    },
    timeout: const Timeout(Duration(minutes: 4)),
    skip: Platform.environment['RUN_MOBILE_BROWSER_TESTS'] != '1',
  );

  test(
    'bundled portal operates against native SQLite with no backend',
    () async {
      final database = AppDatabase(executor: NativeDatabase.memory());
      final bridge = NativeDatabaseBridge(database: database);
      final manager = PortalBundleManager(
        database: database,
        baseUri: Uri.parse('http://127.0.0.1'),
      );
      final native = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      native.listen((request) async {
        try {
          final body =
              jsonDecode(await utf8.decoder.bind(request).join())
                  as Map<String, dynamic>;
          final result = await bridge.localRequestForTesting(body);
          request.response.write(jsonEncode({'result': result}));
        } catch (error) {
          request.response.write(jsonEncode({'error': error.toString()}));
        } finally {
          await request.response.close();
        }
      });
      try {
        final portal = await manager.startLocalServer(
          bundleDir: Directory('assets/portal'),
          fullyOffline: true,
        );
        final process = await Process.run('node', [
          'e2e/mobile-bundle.mjs',
          portal,
          'http://127.0.0.1:${native.port}',
        ], workingDirectory: '../business-central-portal');
        // Browser diagnostics are retained for failing acceptance tests.
        expect(
          process.exitCode,
          0,
          reason: '${process.stdout}\n${process.stderr}',
        );
      } finally {
        await manager.stopLocalServer();
        await native.close(force: true);
        await database.close();
      }
    },
    timeout: const Timeout(Duration(minutes: 4)),
    skip: Platform.environment['RUN_MOBILE_BROWSER_TESTS'] != '1',
  );
}
