import 'dart:io';

import 'package:flutter/services.dart';

/// Shows update progress in the Android notification shade. Notifications are a
/// courtesy: a refused permission or a failure never affects the update.
class UpdateNotification {
  UpdateNotification({
    this.channel = const MethodChannel(
      'com.nanonux.business_central/update_notification',
    ),
    bool? supported,
  }) : _supported = supported ?? Platform.isAndroid;

  /// Android drops notification updates that arrive too quickly.
  static const _interval = Duration(milliseconds: 300);

  final MethodChannel channel;
  final bool _supported;
  final Stopwatch _sinceShown = Stopwatch();
  Map<String, dynamic>? _labels;

  /// The portal supplies texts in the person's language.
  Future<void> start(Map<String, dynamic> labels) async {
    _labels = labels;
    await _invoke('requestPermission');
    await _show('installing', progress: 0);
  }

  Future<void> progress(double value) async {
    final percent = (value * 100).floor().clamp(0, 100);
    if (percent < 100 &&
        _sinceShown.isRunning &&
        _sinceShown.elapsed < _interval) {
      return;
    }
    await _show('installing', progress: percent);
  }

  Future<void> finish({required bool succeeded}) async {
    await _show(succeeded ? 'done' : 'failed', failed: !succeeded);
    _labels = null;
  }

  Future<void> _show(String label, {int? progress, bool failed = false}) async {
    final title = _labels?[label]?.toString() ?? '';
    if (title.isEmpty) return;
    _sinceShown
      ..reset()
      ..start();
    await _invoke('show', {
      'title': title,
      'progress': progress,
      'failed': failed,
    });
  }

  Future<void> _invoke(String method, [Object? arguments]) async {
    if (!_supported) return;
    try {
      await channel.invokeMethod<void>(method, arguments);
    } on Object {
      // See the class comment.
    }
  }
}
