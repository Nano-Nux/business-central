import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:dio/dio.dart';

import '../database/app_database.dart';

class PortalBundleManager {
  PortalBundleManager({required this.database, required this.baseUri, Dio? dio})
    : _dio = dio ?? Dio();

  final AppDatabase database;
  final Uri baseUri;
  final Dio _dio;

  HttpServer? _localServer;
  Directory? _bundleDir;
  int? get localServerPort => _localServer?.port;
  String? get localServerUrl =>
      _localServer != null ? 'http://127.0.0.1:${_localServer!.port}' : null;

  static const keyBundleVersion = 'bc.portal_bundle_version';

  String get _normalizedBaseUrl =>
      baseUri.toString().replaceFirst(RegExp(r'/$'), '');

  String get downloadUrl => '$_normalizedBaseUrl/portal-bundle/download';

  /// Switches the running server to another bundle. The origin stays the same,
  /// so sessions, preferences and queued work in the WebView are kept.
  void serveFrom(Directory bundleDir) => _bundleDir = bundleDir;

  Future<String?> getInstalledVersion() async {
    final row = await (database.select(
      database.appMetadata,
    )..where((t) => t.key.equals(keyBundleVersion))).getSingleOrNull();
    return row?.value;
  }

  Future<void> setInstalledVersion(String version) async {
    final now = DateTime.now().toUtc().toIso8601String();
    await database
        .into(database.appMetadata)
        .insertOnConflictUpdate(
          AppMetadataCompanion.insert(
            key: keyBundleVersion,
            value: version,
            updatedAt: now,
          ),
        );
  }

  Future<Map<String, dynamic>?> checkVersion() async {
    try {
      final response = await _dio.get<Map<String, dynamic>>(
        '$_normalizedBaseUrl/portal-bundle/version',
      );
      final data = response.data?['data'];
      return data is Map ? Map<String, dynamic>.from(data) : null;
    } catch (_) {
      return null;
    }
  }

  Future<bool> isUpdateAvailable() async {
    final remote = await checkVersion();
    if (remote == null ||
        remote['available'] != true ||
        remote['version'] == null) {
      return false;
    }
    final remoteVersion = remote['version'].toString();
    final localVersion = await getInstalledVersion();
    if (localVersion == null) return true;
    return remoteVersion != localVersion;
  }

  Future<String> startLocalServer({
    required Directory bundleDir,
    int port = 0,
    bool fullyOffline = false,
    String? apiUrl,
    String? fileServerUrl,
  }) async {
    if (_localServer != null) {
      return localServerUrl!;
    }

    final server = await _bind(port);
    String configured(String? url) => jsonEncode(
      fullyOffline ? '' : (url ?? '').replaceFirst(RegExp(r'/+$'), ''),
    );
    final runtimeConfig =
        'globalThis.BusinessCentralApiUrl = ${configured(apiUrl)};\n'
        'globalThis.BusinessCentralFileServerUrl = ${configured(fileServerUrl)};\n';
    _localServer = server;
    _bundleDir = bundleDir;

    server.listen((HttpRequest request) async {
      try {
        var path = Uri.decodeComponent(request.uri.path);
        if (path.split('/').contains('..') ||
            path.contains('\\') ||
            path.contains('\u0000')) {
          request.response.statusCode = HttpStatus.forbidden;
          await request.response.close();
          return;
        }
        if (fullyOffline) {
          request.response.headers.set(
            'Content-Security-Policy',
            "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; object-src 'none'; frame-src 'none'; base-uri 'self'",
          );
        }
        request.response.headers.set('X-Content-Type-Options', 'nosniff');
        request.response.headers.set('Cache-Control', 'no-cache');
        if (path == '/runtime-config.js') {
          request.response.headers.contentType = ContentType(
            'application',
            'javascript',
            charset: 'utf-8',
          );
          request.response.write(runtimeConfig);
          return;
        }
        if (path.isEmpty || path == '/') {
          path = '/index.html';
        }

        final safePath = path;
        final bundlePath = _bundleDir!.path;
        var targetFile = File('$bundlePath$safePath');

        if (!await targetFile.exists()) {
          final htmlFallback = File('$bundlePath$safePath.html');
          if (await htmlFallback.exists()) {
            targetFile = htmlFallback;
          } else if (!safePath.split('/').last.contains('.')) {
            targetFile = File('$bundlePath/index.html');
          }
        }

        if (await targetFile.exists()) {
          final ext = targetFile.path.split('.').last.toLowerCase();
          final contentType = switch (ext) {
            'html' => ContentType.html,
            'js' ||
            'mjs' => ContentType('application', 'javascript', charset: 'utf-8'),
            'css' => ContentType('text', 'css', charset: 'utf-8'),
            'json' => ContentType.json,
            'png' => ContentType('image', 'png'),
            'jpg' || 'jpeg' => ContentType('image', 'jpeg'),
            'webp' => ContentType('image', 'webp'),
            'svg' => ContentType('image', 'svg+xml'),
            'ico' => ContentType('image', 'x-icon'),
            'woff2' => ContentType('font', 'woff2'),
            'woff' => ContentType('font', 'woff'),
            'ttf' => ContentType('font', 'ttf'),
            'wasm' => ContentType('application', 'wasm'),
            _ => ContentType.binary,
          };
          request.response.headers.contentType = contentType;
          // The build puts a content hash into these names, so the WebView may
          // keep them, and its compiled code, across launches and updates.
          if (safePath.startsWith('/assets/')) {
            request.response.headers.set(
              'Cache-Control',
              'public, max-age=31536000, immutable',
            );
          }
          await request.response.addStream(targetFile.openRead());
        } else {
          request.response.statusCode = HttpStatus.notFound;
          request.response.write('Not found');
        }
      } catch (e) {
        request.response.statusCode = HttpStatus.internalServerError;
        request.response.write('Server error: $e');
      } finally {
        await request.response.close();
      }
    });

    return 'http://127.0.0.1:${server.port}';
  }

  /// Reopening right after closing can briefly find the fixed port still held by
  /// the previous Flutter engine.
  Future<HttpServer> _bind(int port) async {
    for (var attempt = 0; ; attempt++) {
      try {
        return await HttpServer.bind(InternetAddress.loopbackIPv4, port);
      } on SocketException {
        if (port == 0 || attempt >= 9) rethrow;
        await Future<void>.delayed(const Duration(milliseconds: 200));
      }
    }
  }

  Future<void> stopLocalServer() async {
    await _localServer?.close(force: true);
    _localServer = null;
  }
}
