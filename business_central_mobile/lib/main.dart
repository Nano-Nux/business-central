import 'dart:io' show Platform;

import 'package:material_ui/material_ui.dart';
import 'package:flutter_dotenv/flutter_dotenv.dart';

import 'webview/webview_application.dart';
import 'config/app_configuration.dart';
import 'core/bundle/packaged_portal.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  try {
    try {
      await dotenv.load(fileName: '.env');
    } catch (_) {
      await dotenv.load(fileName: '.env.example');
    }
    final configuration = AppConfiguration.fromEnvironment(dotenv.env);
    // Android always opens the packaged portal, so the app starts without a
    // connection. iOS ONLINE keeps using the hosted portal.
    final portalUrl = configuration.isFullyOffline || Platform.isAndroid
        ? await PackagedPortal.start(configuration)
        : dotenv.env['APPLICATION_WEBVIEW_URL']?.trim() ?? '';
    runApp(
      WebViewApplication(
        portalUrl: portalUrl,
        backendUrl: configuration.backendUri?.toString(),
        fullyOffline: configuration.isFullyOffline,
        updates: PackagedPortal.updates,
      ),
    );
  } on Object catch (error) {
    runApp(
      MaterialApp(
        debugShowCheckedModeBanner: false,
        title: 'Business Central',
        home: Scaffold(
          body: Center(
            child: Padding(
              padding: const EdgeInsets.all(24),
              child: Text(
                'Configuration error: $error',
                textAlign: TextAlign.center,
              ),
            ),
          ),
        ),
      ),
    );
  }
}
