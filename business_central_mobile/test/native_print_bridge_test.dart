import 'dart:convert';

import 'package:business_central_mobile/webview/native_print_bridge.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:webview_flutter/webview_flutter.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  const channel = MethodChannel('test/print');
  final messenger =
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
  late List<String> scripts;

  NativePrintBridge bridge() =>
      NativePrintBridge(channel: channel)
        ..attachWebView(42, (script) async => scripts.add(script));

  JavaScriptMessage message({String name = 'Business Central'}) =>
      JavaScriptMessage(message: jsonEncode({'id': '3', 'name': name}));

  setUp(() => scripts = []);
  tearDown(() => messenger.setMockMethodCallHandler(channel, null));

  test('asks the phone to print the web view', () async {
    final calls = <MethodCall>[];
    messenger.setMockMethodCallHandler(channel, (call) async {
      calls.add(call);
      return null;
    });
    await bridge().handleMessage(message(name: ' '));
    expect(calls.single.method, 'print');
    expect(calls.single.arguments, {
      'webViewId': 42,
      'name': 'Business Central',
    });
    expect(scripts.single, contains('("3", null)'));
  });

  test('tells the page when the print screen cannot open', () async {
    messenger.setMockMethodCallHandler(
      channel,
      (_) async => throw PlatformException(code: 'print_failed'),
    );
    await bridge().handleMessage(message());
    expect(
      scripts.single,
      contains('("3", "The print screen could not be opened.")'),
    );
  });
}
