import 'dart:io';

import 'package:business_central_mobile/core/bundle/portal_bundle_manager.dart';
import 'package:business_central_mobile/core/database/app_database.dart';
import 'package:dio/dio.dart';
import 'package:drift/native.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  late AppDatabase database;
  late Dio dio;

  setUp(() {
    database = AppDatabase(executor: NativeDatabase.memory());
    dio = Dio();
  });

  tearDown(() async {
    await database.close();
  });

  test('persists and retrieves installed bundle version', () async {
    final manager = PortalBundleManager(
      database: database,
      baseUri: Uri.parse('https://api.example.com'),
      dio: dio,
    );

    expect(await manager.getInstalledVersion(), isNull);

    await manager.setInstalledVersion('1.2.3');
    expect(await manager.getInstalledVersion(), '1.2.3');
  });

  test('checks version and detects available updates', () async {
    dio.interceptors.add(
      InterceptorsWrapper(
        onRequest: (options, handler) {
          if (options.path.endsWith('/portal-bundle/version')) {
            return handler.resolve(
              Response(
                requestOptions: options,
                statusCode: 200,
                data: {
                  'data': {
                    'version': '2.0.0',
                    'available': true,
                    'download_url': '/api/v1/portal-bundle/download',
                    'sha256': 'abc123hash',
                  },
                },
              ),
            );
          }
          return handler.next(options);
        },
      ),
    );

    final manager = PortalBundleManager(
      database: database,
      baseUri: Uri.parse('https://api.example.com'),
      dio: dio,
    );

    await manager.setInstalledVersion('1.0.0');
    expect(await manager.isUpdateAvailable(), isTrue);

    await manager.setInstalledVersion('2.0.0');
    expect(await manager.isUpdateAvailable(), isFalse);
  });

  test('unavailable bundle does not count as an update', () async {
    dio.interceptors.add(
      InterceptorsWrapper(
        onRequest: (options, handler) {
          handler.resolve(
            Response(
              requestOptions: options,
              statusCode: 200,
              data: {
                'data': {'version': '1.0.0', 'available': false},
              },
            ),
          );
        },
      ),
    );
    final manager = PortalBundleManager(
      database: database,
      baseUri: Uri.parse('https://api.example.com'),
      dio: dio,
    );
    expect(await manager.isUpdateAvailable(), isFalse);
  });

  test('runtime config exposes backend addresses only in ONLINE', () async {
    for (final fullyOffline in [false, true]) {
      final manager = PortalBundleManager(
        database: database,
        baseUri: Uri.parse('https://api.example.com'),
        dio: dio,
      );
      try {
        final url = await manager.startLocalServer(
          bundleDir: Directory.systemTemp,
          fullyOffline: fullyOffline,
          apiUrl: 'https://api.example.com/api/v1/',
          fileServerUrl: 'https://files.example.com',
        );
        final client = HttpClient();
        final response = await (await client.getUrl(
          Uri.parse('$url/runtime-config.js'),
        )).close();
        final body = await response.transform(SystemEncoding().decoder).join();
        client.close();
        expect(response.headers.contentType?.mimeType, contains('javascript'));
        expect(
          body,
          contains(
            fullyOffline
                ? 'BusinessCentralApiUrl = "";'
                : 'BusinessCentralApiUrl = "https://api.example.com/api/v1";',
          ),
        );
        expect(body.contains('example.com'), !fullyOffline);
      } finally {
        await manager.stopLocalServer();
      }
    }
  });

  test('waits for a fixed port still held by a closing app', () async {
    final previous = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    final port = previous.port;
    Future<void>.delayed(
      const Duration(milliseconds: 500),
      () => previous.close(force: true),
    );
    final manager = PortalBundleManager(
      database: database,
      baseUri: Uri.parse('https://api.example.com'),
      dio: dio,
    );
    try {
      expect(
        await manager.startLocalServer(
          bundleDir: Directory.systemTemp,
          port: port,
        ),
        'http://127.0.0.1:$port',
      );
    } finally {
      await manager.stopLocalServer();
    }
  });

  test('embedded HTTP server serves static assets and HTML fallback', () async {
    final tempDir = await Directory.systemTemp.createTemp(
      'portal_bundle_test_',
    );
    final indexFile = File('${tempDir.path}/index.html');
    await indexFile.writeAsString(
      '<!DOCTYPE html><html><body><h1>Offline Portal</h1></body></html>',
    );

    final manager = PortalBundleManager(
      database: database,
      baseUri: Uri.parse('https://api.example.com'),
      dio: dio,
    );

    try {
      final serverUrl = await manager.startLocalServer(bundleDir: tempDir);
      expect(serverUrl, startsWith('http://127.0.0.1:'));

      final httpClient = HttpClient();
      final request = await httpClient.getUrl(Uri.parse('$serverUrl/'));
      final response = await request.close();

      expect(response.statusCode, HttpStatus.ok);
      expect(response.headers.contentType?.mimeType, 'text/html');

      final body = await response.transform(SystemEncoding().decoder).join();
      expect(body, contains('Offline Portal'));
      // Pages are always checked again; hashed build files may be kept.
      expect(response.headers.value('cache-control'), 'no-cache');
      final script = await File(
        '${tempDir.path}/assets/index-abc.js',
      ).create(recursive: true);
      await script.writeAsString('1');
      final asset = await (await httpClient.getUrl(
        Uri.parse('$serverUrl/assets/index-abc.js'),
      )).close();
      expect(asset.headers.value('cache-control'), contains('immutable'));
      await asset.drain<void>();
      httpClient.close();
    } finally {
      await manager.stopLocalServer();
      await tempDir.delete(recursive: true);
    }
  });
}
