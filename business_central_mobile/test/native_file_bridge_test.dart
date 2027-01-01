import 'dart:convert';

import 'package:business_central_mobile/webview/native_file_bridge.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:share_plus/share_plus.dart';
import 'package:webview_flutter/webview_flutter.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  const channel = MethodChannel('test/files');
  final messenger =
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
  late List<String> scripts;
  late List<ShareParams> shared;

  NativeFileBridge bridge({required bool hasDownloads}) => NativeFileBridge(
    channel: channel,
    hasDownloads: hasDownloads,
    share: (params) async {
      shared.add(params);
      return const ShareResult('', ShareResultStatus.dismissed);
    },
  )..attachJavaScriptEvaluator((script) async => scripts.add(script));

  JavaScriptMessage message({String name = 'INV-1.pdf'}) => JavaScriptMessage(
    message: jsonEncode({
      'id': '7',
      'name': name,
      'type': 'application/pdf',
      'data': base64Encode([1, 2, 3]),
    }),
  );

  setUp(() {
    scripts = [];
    shared = [];
  });
  tearDown(() => messenger.setMockMethodCallHandler(channel, null));

  test('saves the file in Downloads', () async {
    final calls = <MethodCall>[];
    messenger.setMockMethodCallHandler(channel, (call) async {
      calls.add(call);
      return true;
    });
    await bridge(
      hasDownloads: true,
    ).handleMessage(message(name: '../INV/1.pdf'));
    final arguments = calls.single.arguments as Map;
    expect(arguments['name'], 'file..-INV-1.pdf');
    expect(arguments['type'], 'application/pdf');
    expect(arguments['bytes'], [1, 2, 3]);
    expect(scripts.single, contains('("7", "downloads", null)'));
    expect(shared, isEmpty);
  });

  test('opens the share sheet where Downloads cannot be used', () async {
    messenger.setMockMethodCallHandler(channel, (_) async => false);
    await bridge(hasDownloads: true).handleMessage(message());
    await bridge(hasDownloads: false).handleMessage(message());
    expect(shared, hasLength(2));
    expect(shared.last.fileNameOverrides, ['INV-1.pdf']);
    expect(scripts.last, contains('("7", "cancelled", null)'));
  });

  test('tells the page when saving fails', () async {
    messenger.setMockMethodCallHandler(
      channel,
      (_) async => throw PlatformException(code: 'save_failed'),
    );
    await bridge(hasDownloads: true).handleMessage(message());
    expect(
      scripts.single,
      contains('("7", null, "The file could not be saved.")'),
    );
  });
}
