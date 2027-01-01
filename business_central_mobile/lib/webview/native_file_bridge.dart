import 'dart:convert';
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:share_plus/share_plus.dart';
import 'package:webview_flutter/webview_flutter.dart';

/// Saves files the portal makes, such as invoice PDFs. A web view cannot
/// download them itself.
class NativeFileBridge {
  NativeFileBridge({
    this.channel = const MethodChannel('com.nanonux.business_central/files'),
    bool? hasDownloads,
    Future<ShareResult> Function(ShareParams params)? share,
  }) : _hasDownloads = hasDownloads ?? Platform.isAndroid,
       _share = share ?? SharePlus.instance.share;

  static const channelName = 'BusinessCentralFileChannel';

  final MethodChannel channel;
  final bool _hasDownloads;
  final Future<ShareResult> Function(ShareParams params) _share;
  Future<void> Function(String script)? _runJavaScript;

  void attach(WebViewController controller) =>
      attachJavaScriptEvaluator(controller.runJavaScript);

  void attachJavaScriptEvaluator(
    Future<void> Function(String script) evaluate,
  ) {
    _runJavaScript = evaluate;
  }

  Future<void> handleMessage(JavaScriptMessage message) async {
    var id = '';
    try {
      final request = jsonDecode(message.message) as Map<String, dynamic>;
      id = request['id']?.toString() ?? '';
      final result = await _save(
        _safeName(request['name']?.toString() ?? ''),
        request['type']?.toString() ?? 'application/octet-stream',
        base64Decode(request['data'] as String),
      );
      await _resolve(id, result, null);
    } on Object {
      await _resolve(id, null, 'The file could not be saved.');
    }
  }

  Future<String> _save(String name, String type, Uint8List bytes) async {
    if (_hasDownloads) {
      final saved = await channel.invokeMethod<bool>('saveToDownloads', {
        'name': name,
        'type': type,
        'bytes': bytes,
      });
      if (saved == true) return 'downloads';
    }
    // iPhones and Android 9 or older: the person chooses where it goes.
    final result = await _share(
      ShareParams(
        files: [XFile.fromData(bytes, mimeType: type, name: name)],
        fileNameOverrides: [name],
        sharePositionOrigin: const Rect.fromLTWH(0, 0, 1, 1),
      ),
    );
    return result.status == ShareResultStatus.dismissed
        ? 'cancelled'
        : 'shared';
  }

  /// Keeps a name from the page from choosing another folder.
  static String _safeName(String name) {
    final safe = name.replaceAll(RegExp(r'[\\/:*?"<>|\x00-\x1f]'), '-').trim();
    return safe.isEmpty || safe.startsWith('.') ? 'file$safe' : safe;
  }

  Future<void> _resolve(String id, String? result, String? error) async {
    const name = 'window.__businessCentralNativeFileResolve';
    try {
      await _runJavaScript?.call(
        'if ($name) { $name(${[id, result, error].map(jsonEncode).join(', ')}); }',
      );
    } on Object {
      // The page may have been closed; the file is saved either way.
    }
  }
}
