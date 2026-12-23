import 'package:business_central_mobile/webview/update_notification.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  const channel = MethodChannel('test/update_notification');
  final messenger =
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
  const labels = {
    'installing': 'Updating',
    'done': 'Updated',
    'failed': 'Not updated',
  };
  late List<MethodCall> calls;

  setUp(() {
    calls = [];
    messenger.setMockMethodCallHandler(channel, (call) async {
      calls.add(call);
      return null;
    });
  });

  test('limits rapid updates but always shows the end', () async {
    final notification = UpdateNotification(channel: channel, supported: true);
    await notification.start(labels);
    for (var percent = 1; percent <= 100; percent++) {
      await notification.progress(percent / 100);
    }
    await notification.finish(succeeded: true);
    expect(calls.first.method, 'requestPermission');
    final shown = calls.skip(1).map((call) => call.arguments as Map).toList();
    expect(shown.first, {'title': 'Updating', 'progress': 0, 'failed': false});
    expect(shown[shown.length - 2]['progress'], 100);
    expect(shown.last, {'title': 'Updated', 'progress': null, 'failed': false});
    expect(shown.length, lessThan(20));
  });

  test('stays silent when no update was started here', () async {
    final notification = UpdateNotification(channel: channel, supported: true);
    await notification.finish(succeeded: true);
    expect(calls, isEmpty);
  });

  test('a platform failure does not reach the update', () async {
    messenger.setMockMethodCallHandler(
      channel,
      (call) async => throw PlatformException(code: 'denied'),
    );
    final notification = UpdateNotification(channel: channel, supported: true);
    await notification.start(labels);
    await notification.finish(succeeded: false);
  });
}
