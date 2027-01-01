import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:webview_flutter/webview_flutter.dart';
import 'package:webview_flutter_android/webview_flutter_android.dart';
import 'package:webview_flutter_wkwebview/webview_flutter_wkwebview.dart';

/// Opens the system print screen for the portal page. A web view does nothing
/// for `window.print()` itself.
class NativePrintBridge {
  NativePrintBridge({
    this.channel = const MethodChannel('com.nanonux.business_central/print'),
  });

  static const channelName = 'BusinessCentralPrintChannel';

  final MethodChannel channel;
  int? _webViewId;
  Future<void> Function(String script)? _runJavaScript;

  void attach(WebViewController controller) {
    final platform = controller.platform;
    attachWebView(switch (platform) {
      AndroidWebViewController() => platform.webViewIdentifier,
      WebKitWebViewController() => platform.webViewIdentifier,
      _ => null,
    }, controller.runJavaScript);
  }

  void attachWebView(
    int? webViewId,
    Future<void> Function(String script) evaluate,
  ) {
    _webViewId = webViewId;
    _runJavaScript = evaluate;
  }

  Future<void> handleMessage(JavaScriptMessage message) async {
    var id = '';
    try {
      final request = jsonDecode(message.message) as Map<String, dynamic>;
      id = request['id']?.toString() ?? '';
      final name = request['name']?.toString().trim() ?? '';
      await channel.invokeMethod<void>('print', {
        'webViewId': _webViewId,
        'name': name.isEmpty ? 'Business Central' : name,
      });
      await _resolve(id, null);
    } on Object {
      await _resolve(id, 'The print screen could not be opened.');
    }
  }

  Future<void> _resolve(String id, String? error) async {
    const name = 'window.__businessCentralNativePrintResolve';
    try {
      await _runJavaScript?.call(
        'if ($name) { $name(${[id, error].map(jsonEncode).join(', ')}); }',
      );
    } on Object {
      // The page may have been closed; there is nobody left to tell.
    }
  }
}
