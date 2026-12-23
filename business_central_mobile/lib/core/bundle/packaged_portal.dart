import 'dart:convert';
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:path_provider/path_provider.dart';

import '../../config/app_configuration.dart';
import '../database/app_database.dart';
import 'portal_bundle_manager.dart';

/// Installs only application assets. The business database lives separately and
/// is never replaced when an application bundle changes.
class PackagedPortal {
  static PortalBundleManager? _manager;

  static Future<String> start(AppConfiguration configuration) async {
    const prefix = 'assets/portal/';
    final manifestText = await rootBundle.loadString('${prefix}manifest.json');
    final manifest = jsonDecode(manifestText) as Map<String, dynamic>;
    final support = await getApplicationSupportDirectory();
    final directory = Directory(
      '${support.path}/portal/${manifest['version']}',
    );
    await directory.create(recursive: true);
    for (final name in (manifest['files'] as List).cast<String>()) {
      if (name.startsWith('/') || name.contains('..') || name.contains('\\')) {
        throw const FormatException('Invalid packaged portal asset path.');
      }
      final file = File('${directory.path}/$name');
      if (await file.exists()) continue;
      final data = await rootBundle.load('$prefix$name');
      await file.parent.create(recursive: true);
      await file.writeAsBytes(
        data.buffer.asUint8List(data.offsetInBytes, data.lengthInBytes),
        flush: true,
      );
    }
    _manager ??= PortalBundleManager(
      database: AppDatabase.shared(),
      // Placeholder in FULLY_OFFLINE, which never contacts a backend.
      baseUri: configuration.backendUri ?? Uri.parse('http://127.0.0.1'),
    );
    // A stable origin preserves browser session/preferences across restarts.
    return _manager!.startLocalServer(
      bundleDir: directory,
      port: 18765,
      fullyOffline: configuration.isFullyOffline,
      apiUrl: configuration.backendUri?.toString(),
      fileServerUrl: configuration.fileServerUrl,
    );
  }
}
