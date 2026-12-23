import 'dart:convert';
import 'dart:io';

import 'package:archive/archive.dart';
import 'package:business_central_mobile/core/bundle/portal_bundle_manager.dart';
import 'package:business_central_mobile/core/bundle/portal_update_service.dart';
import 'package:business_central_mobile/core/database/app_database.dart';
import 'package:business_central_mobile/webview/native_update_bridge.dart';
import 'package:business_central_mobile/webview/update_notification.dart';
import 'package:crypto/crypto.dart';
import 'package:drift/native.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:webview_flutter/webview_flutter.dart';

class _RecordedNotification extends UpdateNotification {
  _RecordedNotification() : super(supported: false);
  final events = <String>[];
  @override
  Future<void> start(Map<String, dynamic> labels) async =>
      events.add('start ${labels['installing']}');
  @override
  Future<void> progress(double value) async => events.add('progress $value');
  @override
  Future<void> finish({required bool succeeded}) async =>
      events.add(succeeded ? 'done' : 'failed');
}

typedef _Release = ({PortalBundle bundle, List<int> zip});

_Release _release(
  String page,
  int builtAt, {
  String extra = 'assets/a.js',
  String? version,
}) {
  final files = {'index.html': page, extra: 'script'};
  final digest = sha256.convert([
    for (final file in files.entries) ...[
      ...utf8.encode(file.key),
      ...utf8.encode(file.value),
    ],
  ]).toString();
  final bundle = PortalBundle(
    version: version ?? digest,
    release: '1.0.0',
    builtAt: builtAt,
  );
  final archive = Archive();
  void add(String name, String text) {
    final bytes = utf8.encode(text);
    archive.addFile(ArchiveFile(name, bytes.length, bytes));
  }

  files.forEach(add);
  add(
    'manifest.json',
    jsonEncode({...bundle.toJson(), 'files': files.keys.toList()}),
  );
  return (bundle: bundle, zip: ZipEncoder().encode(archive));
}

void main() {
  late Directory root;
  late AppDatabase database;
  late HttpServer backend;
  late PortalBundleManager manager;
  final packaged = PortalBundle(
    version: 'a' * 64,
    release: '1.0.0',
    builtAt: 100,
  );
  late _Release offered;
  var available = true;
  var nativeApi = 1;
  String? announcedHash;

  setUp(() async {
    available = true;
    nativeApi = 1;
    announcedHash = null;
    offered = _release('new screens', 200);
    root = await Directory.systemTemp.createTemp('portal_update_test_');
    await File(
      '${root.path}/${packaged.version}/index.html',
    ).create(recursive: true).then((file) => file.writeAsString('packaged'));
    database = AppDatabase(executor: NativeDatabase.memory());
    backend = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    backend.listen((request) async {
      if (request.uri.path.endsWith('/portal-bundle/version')) {
        request.response.headers.contentType = ContentType.json;
        request.response.write(
          jsonEncode({
            'data': {
              ...offered.bundle.toJson(),
              'available': available,
              'native_api': nativeApi,
              'notes': 'Faster checkout',
              'sha256': announcedHash ?? sha256.convert(offered.zip).toString(),
              'size_bytes': offered.zip.length,
              'download_url': 'https://attacker.example/evil.zip',
            },
          }),
        );
      } else {
        request.response.add(offered.zip);
      }
      await request.response.close();
    });
    manager = PortalBundleManager(
      database: database,
      baseUri: Uri.parse('http://127.0.0.1:${backend.port}/api/v1'),
    );
  });

  tearDown(() async {
    await manager.stopLocalServer();
    await backend.close(force: true);
    await database.close();
    await root.delete(recursive: true);
  });

  /// A new instance reads the state from disk, like restarting the app.
  Future<PortalUpdateService> launch([PortalBundle? shipped]) async {
    await manager.stopLocalServer();
    final service = PortalUpdateService(
      root: root,
      packaged: shipped ?? packaged,
      manager: manager,
    );
    await manager.startLocalServer(bundleDir: await service.selectForLaunch());
    return service;
  }

  Future<String> openPage() async {
    final client = HttpClient();
    try {
      final request = await client.getUrl(Uri.parse(manager.localServerUrl!));
      return await (await request.close()).transform(utf8.decoder).join();
    } finally {
      client.close();
    }
  }

  Matcher fails(String code) => throwsA(
    isA<PortalUpdateException>().having((error) => error.code, 'code', code),
  );

  test('installs without restarting and survives a restart', () async {
    var updates = await launch();
    expect(await openPage(), 'packaged');
    final check = await updates.check();
    expect(check['status'], 'available');
    expect((check['latest']! as Map)['notes'], 'Faster checkout');

    final progress = <double>[];
    await updates.install(onProgress: progress.add);
    expect(progress.last, 1);
    expect(await openPage(), 'new screens');
    await updates.confirm();
    expect((await updates.check())['status'], 'current');

    updates = await launch();
    expect(await openPage(), 'new screens');
    expect(updates.onTrial, isFalse);
    expect(
      root.listSync().map((entry) => entry.path.split('/').last),
      unorderedEquals([
        packaged.version,
        offered.bundle.version,
        'update.json',
      ]),
    );
  });

  test('ignores older, missing and unidentified bundles', () async {
    final updates = await launch();
    offered = _release('old screens', 50);
    expect((await updates.check())['status'], 'current');
    await expectLater(updates.install(), fails('unavailable'));
    offered = _release('new screens', 200);
    available = false;
    expect((await updates.check())['status'], 'current');
    available = true;
    nativeApi = 0;
    expect((await updates.check())['status'], 'current');
  });

  test('does not install screens that need a newer app', () async {
    nativeApi = portalNativeApi + 1;
    final updates = await launch();
    expect((await updates.check())['status'], 'app_required');
    await expectLater(updates.install(), fails('unavailable'));
    expect(await openPage(), 'packaged');
  });

  test('rejects damaged, mislabelled and escaping archives', () async {
    final updates = await launch();
    announcedHash = 'b' * 64;
    await expectLater(updates.install(), fails('invalid'));
    announcedHash = null;
    offered = _release('new screens', 200, version: 'c' * 64);
    await expectLater(updates.install(), fails('invalid'));
    offered = _release('new screens', 200, extra: '../escaped.js');
    await expectLater(updates.install(), fails('invalid'));
    expect(await openPage(), 'packaged');
    expect(File('${root.path}/escaped.js').existsSync(), isFalse);
    expect(
      root.listSync().where((entry) => entry.path.contains('.update-')),
      isEmpty,
    );
  });

  test('reports a lost connection and keeps the current screens', () async {
    final updates = await launch();
    await backend.close(force: true);
    await expectLater(updates.check(), fails('offline'));
    await expectLater(updates.install(), fails('offline'));
    expect(await openPage(), 'packaged');
  });

  test(
    'abandons an update that never starts after repeated launches',
    () async {
      await (await launch()).install();
      for (var attempt = 0; attempt < 2; attempt++) {
        await launch();
        expect(await openPage(), 'new screens');
      }
      final updates = await launch();
      expect(await openPage(), 'packaged');
      final check = await updates.check();
      expect((check['latest']! as Map)['failed_before'], isTrue);
    },
  );

  test('a failed second update returns to the first update', () async {
    final updates = await launch();
    await updates.install();
    await updates.confirm();
    offered = _release('broken screens', 300);
    await updates.install();
    expect(await openPage(), 'broken screens');
    expect(await updates.rollBack(), isTrue);
    expect(await openPage(), 'new screens');
    expect(await updates.rollBack(), isFalse);
  });

  test('a newer installed app replaces an older downloaded update', () async {
    final updates = await launch();
    await updates.install();
    await updates.confirm();
    final shipped = PortalBundle(
      version: 'd' * 64,
      release: '2.0.0',
      builtAt: 300,
    );
    await File(
      '${root.path}/${shipped.version}/index.html',
    ).create(recursive: true).then((file) => file.writeAsString('app 2'));
    await launch(shipped);
    expect(await openPage(), 'app 2');
  });

  test('damaged state falls back to the packaged portal', () async {
    await (await launch()).install();
    await File('${root.path}/update.json').writeAsString('{broken');
    await launch();
    expect(await openPage(), 'packaged');
  });

  group('bridge', () {
    late List<String> scripts;
    late int reloads;
    late _RecordedNotification notification;
    var foreground = true;

    Future<NativeUpdateBridge> connect(PortalUpdateService updates) async {
      scripts = [];
      reloads = 0;
      foreground = true;
      notification = _RecordedNotification();
      final bridge = NativeUpdateBridge(
        updates,
        startupLimit: const Duration(milliseconds: 300),
        notification: notification,
        isForeground: () => foreground,
      );
      addTearDown(bridge.dispose);
      bridge.attachHandlers(
        (script) async => scripts.add(script),
        () async => reloads++,
      );
      return bridge;
    }

    Future<void> send(NativeUpdateBridge bridge, String method) =>
        bridge.handleMessage(
          JavaScriptMessage(
            message: jsonEncode({
              'id': '7',
              'method': method,
              'payload': {'installing': 'Updating'},
            }),
          ),
        );

    test('keeps an update whose screens report ready', () async {
      final bridge = await connect(await launch());
      await send(bridge, 'install');
      expect(reloads, 1);
      await send(bridge, 'ready');
      await Future<void>.delayed(const Duration(milliseconds: 500));
      expect(reloads, 1);
      expect(await openPage(), 'new screens');
      expect(notification.events.first, 'start Updating');
      expect(notification.events, contains('progress 1.0'));
      expect(notification.events.last, 'done');
    });

    test('restores the old screens when the new ones do not start', () async {
      final bridge = await connect(await launch());
      await send(bridge, 'install');
      await Future<void>.delayed(const Duration(milliseconds: 500));
      expect(reloads, 2);
      expect(await openPage(), 'packaged');
      expect(notification.events.last, 'failed');
    });

    test('waits for new screens while the app is in the background', () async {
      final bridge = await connect(await launch());
      foreground = false;
      await send(bridge, 'install');
      await Future<void>.delayed(const Duration(milliseconds: 700));
      expect(reloads, 1);
      expect(await openPage(), 'new screens');
      foreground = true;
      await Future<void>.delayed(const Duration(milliseconds: 500));
      expect(await openPage(), 'packaged');
    });

    test('a failed download ends the notification', () async {
      final bridge = await connect(await launch());
      announcedHash = 'b' * 64;
      await send(bridge, 'install');
      expect(notification.events.last, 'failed');
      expect(reloads, 0);
    });

    test('answers with a stable error code', () async {
      final bridge = await connect(await launch());
      await backend.close(force: true);
      await send(bridge, 'check');
      expect(scripts.single, contains('("7", null, "offline")'));
    });
  });
}
