import 'dart:convert';
import 'dart:io';

import 'package:dio/dio.dart';
import 'package:flutter/services.dart';
import 'package:path_provider/path_provider.dart';

import '../../config/app_configuration.dart';
import '../database/app_database.dart';
import 'portal_bundle_manager.dart';
import 'portal_update_service.dart';

/// Installs only application assets. The business database lives separately and
/// is never replaced when an application bundle changes.
class PackagedPortal {
  static PortalBundleManager? _manager;
  static PortalUpdateService? _updates;

  /// In-app updates. Null in FULLY_OFFLINE, which never contacts a backend.
  static PortalUpdateService? get updates => _updates;

  static const _parallelWrites = 8;

  static Future<void> _installAsset(
    String prefix,
    String name,
    Directory directory,
  ) async {
    if (name.startsWith('/') || name.contains('..') || name.contains('\\')) {
      throw const FormatException('Invalid packaged portal asset path.');
    }
    final data = await rootBundle.load('$prefix$name');
    final file = File('${directory.path}/$name');
    // A file that was cut short when the app closed has to be written again.
    if (await file.exists() && await file.length() == data.lengthInBytes) {
      return;
    }
    await file.parent.create(recursive: true);
    await file.writeAsBytes(
      data.buffer.asUint8List(data.offsetInBytes, data.lengthInBytes),
      flush: true,
    );
  }

  static Future<String> start(AppConfiguration configuration) async {
    const prefix = 'assets/portal/';
    final manifestText = await rootBundle.loadString('${prefix}manifest.json');
    final manifest = jsonDecode(manifestText) as Map<String, dynamic>;
    final support = await getApplicationSupportDirectory();
    final root = Directory('${support.path}/portal');
    final directory = Directory('${root.path}/${manifest['version']}');
    // Written last, so later launches need not look at every file again.
    final installed = File('${directory.path}/.installed');
    if (!await installed.exists()) {
      await directory.create(recursive: true);
      final names = (manifest['files'] as List).cast<String>();
      for (var start = 0; start < names.length; start += _parallelWrites) {
        await Future.wait([
          for (final name in names.skip(start).take(_parallelWrites))
            _installAsset(prefix, name, directory),
        ]);
      }
      await installed.writeAsString('', flush: true);
    }
    final dio = Dio(
      BaseOptions(
        connectTimeout: const Duration(seconds: 15),
        receiveTimeout: const Duration(seconds: 30),
      ),
    );
    final manager = _manager ??= PortalBundleManager(
      database: AppDatabase.shared(),
      // Placeholder in FULLY_OFFLINE, which never contacts a backend.
      baseUri: configuration.backendUri ?? Uri.parse('http://127.0.0.1'),
      dio: dio,
    );
    if (!configuration.isFullyOffline) {
      _updates ??= PortalUpdateService(
        root: root,
        packaged: PortalBundle.fromJson(manifest),
        manager: manager,
        dio: dio,
      );
    }
    // A stable origin preserves browser session/preferences across restarts.
    return manager.startLocalServer(
      bundleDir: await _updates?.selectForLaunch() ?? directory,
      port: 18765,
      fullyOffline: configuration.isFullyOffline,
      apiUrl: configuration.backendUri?.toString(),
      fileServerUrl: configuration.fileServerUrl,
    );
  }
}
