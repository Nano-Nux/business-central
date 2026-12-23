import 'dart:convert';
import 'dart:io';

import 'package:business_central_mobile/core/bundle/portal_bundle_manager.dart';
import 'package:business_central_mobile/core/bundle/portal_update_service.dart';
import 'package:business_central_mobile/core/database/app_database.dart';
import 'package:business_central_mobile/webview/native_database_bridge.dart';
import 'package:business_central_mobile/webview/native_update_bridge.dart';
import 'package:crypto/crypto.dart';
import 'package:drift/native.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:webview_flutter/webview_flutter.dart';

void main() {
  // The packaged screens act as the installed version with an old build time, and
  // the real build:mobile archive is offered as the update.
  test(
    'packaged portal offers, cancels and later installs an update',
    () async {
      final database = AppDatabase(executor: NativeDatabase.memory());
      final root = await Directory.systemTemp.createTemp('portal_update_e2e_');
      final patch = await File(
        '../business-central-portal/mobile-dist/portal_bundle.zip',
      ).readAsBytes();
      final manifest =
          jsonDecode(await File('assets/portal/manifest.json').readAsString())
              as Map<String, dynamic>;
      final packaged = PortalBundle(
        version: '0' * 64,
        release: 'Installed',
        builtAt: 1,
      );
      for (final name in (manifest['files'] as List).cast<String>()) {
        final target = File('${root.path}/${packaged.version}/$name');
        await target.parent.create(recursive: true);
        await File('assets/portal/$name').copy(target.path);
      }
      final backend = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      backend.listen((request) async {
        if (request.uri.path.endsWith('/version')) {
          request.response.headers.contentType = ContentType.json;
          request.response.write(
            jsonEncode({
              'data': {
                ...manifest,
                'available': true,
                'notes': 'Faster checkout',
                'sha256': sha256.convert(patch).toString(),
                'size_bytes': patch.length,
              },
            }),
          );
        } else {
          request.response.add(patch);
        }
        await request.response.close();
      });
      final manager = PortalBundleManager(
        database: database,
        baseUri: Uri.parse('http://127.0.0.1:${backend.port}/api/v1'),
      );
      final updates = PortalUpdateService(
        root: root,
        packaged: packaged,
        manager: manager,
      );
      final bridge = NativeUpdateBridge(updates);
      // Stands in for the WebView: returns the scripts and reloads it would run.
      var scripts = <String>[];
      bridge.attachHandlers(
        (script) async => scripts.add(script),
        () async => scripts.add('location.reload()'),
      );
      final native = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      native.listen((request) async {
        final message = await utf8.decoder.bind(request).join();
        if (request.uri.path == '/state') {
          request.response.write(
            jsonEncode({
              'version': updates.current.version,
              'on_trial': updates.onTrial,
            }),
          );
        } else {
          scripts = [];
          await bridge.handleMessage(JavaScriptMessage(message: message));
          request.response.write(jsonEncode(scripts));
        }
        await request.response.close();
      });
      try {
        final portal = await manager.startLocalServer(
          bundleDir: await updates.selectForLaunch(),
          apiUrl: 'https://backend.example.test/api/v1',
        );
        final process = await Process.run('node', [
          'e2e/mobile-update.mjs',
          portal,
          'http://127.0.0.1:${native.port}',
          manifest['version'] as String,
        ], workingDirectory: '../business-central-portal');
        expect(
          process.exitCode,
          0,
          reason: '${process.stdout}\n${process.stderr}',
        );
      } finally {
        bridge.dispose();
        await manager.stopLocalServer();
        await native.close(force: true);
        await backend.close(force: true);
        await database.close();
        await root.delete(recursive: true);
      }
    },
    timeout: const Timeout(Duration(minutes: 4)),
    skip: Platform.environment['RUN_MOBILE_BROWSER_TESTS'] != '1',
  );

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
