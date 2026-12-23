import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:webview_flutter/webview_flutter.dart';

import '../core/bundle/portal_update_service.dart';
import 'update_notification.dart';

/// Lets the portal offer and apply updates of its own packaged files.
class NativeUpdateBridge {
  NativeUpdateBridge(
    this._updates, {
    this.startupLimit = const Duration(seconds: 60),
    UpdateNotification? notification,
    this.isForeground = _always,
  }) : _notification = notification ?? UpdateNotification();

  static bool _always() => true;

  static const channelName = 'BusinessCentralUpdateChannel';

  final PortalUpdateService _updates;

  /// How long new screens may take to start before the old ones come back.
  final Duration startupLimit;

  /// Android may pause the page in the background, so only time in the
  /// foreground counts against new screens.
  final bool Function() isForeground;
  final UpdateNotification _notification;
  Future<void> Function(String script)? _runJavaScript;
  Future<void> Function()? _reload;
  Timer? _startupTimer;

  void attach(WebViewController controller) =>
      attachHandlers(controller.runJavaScript, controller.reload);

  @visibleForTesting
  void attachHandlers(
    Future<void> Function(String script) evaluate,
    Future<void> Function() reload,
  ) {
    _runJavaScript = evaluate;
    _reload = reload;
    _watchStartup();
  }

  Future<void> handleMessage(JavaScriptMessage message) async {
    var requestId = '';
    try {
      final request = jsonDecode(message.message) as Map<String, dynamic>;
      requestId = request['id']?.toString() ?? '';
      final result = switch (request['method']) {
        'current' => _updates.current.toJson(),
        'check' => await _updates.check(),
        'install' => await _install(request['payload']),
        'ready' => await _confirm(),
        _ => throw const PortalUpdateException('failed'),
      };
      await _send('Resolve', [requestId, result, null]);
    } on PortalUpdateException catch (error) {
      await _send('Resolve', [requestId, null, error.code]);
    } on Object {
      await _send('Resolve', [requestId, null, 'failed']);
    }
  }

  Future<bool> _install(Object? labels) async {
    await _notification.start(labels is Map<String, dynamic> ? labels : {});
    try {
      await _updates.install(
        onProgress: (progress) {
          unawaited(_send('Progress', [progress]));
          unawaited(_notification.progress(progress));
        },
      );
    } on Object {
      await _notification.finish(succeeded: false);
      rethrow;
    }
    // Reloading ends the page that asked, so nothing waits for the answer.
    _watchStartup();
    await _reload?.call();
    return true;
  }

  Future<bool> _confirm() async {
    _startupTimer?.cancel();
    await _updates.confirm();
    await _notification.finish(succeeded: true);
    return true;
  }

  void _watchStartup() {
    _startupTimer?.cancel();
    if (!_updates.onTrial) return;
    _startupTimer = Timer(startupLimit, () async {
      if (!isForeground()) return _watchStartup();
      if (!await _updates.rollBack()) return;
      await _notification.finish(succeeded: false);
      await _reload?.call();
    });
  }

  Future<void> _send(String event, List<Object?> arguments) async {
    final name = 'window.__businessCentralNativeUpdate$event';
    try {
      await _runJavaScript?.call(
        'if ($name) { $name(${arguments.map(jsonEncode).join(', ')}); }',
      );
    } on Object {
      // The page may be reloading; it asks again when it needs an answer.
    }
  }

  void dispose() => _startupTimer?.cancel();
}
