package com.nanonux.business_central_mobile

import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

class MainActivity : FlutterActivity() {
    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        MethodChannel(
            flutterEngine.dartExecutor.binaryMessenger,
            UpdateNotification.CHANNEL_NAME,
        ).setMethodCallHandler(UpdateNotification(this))
        MethodChannel(
            flutterEngine.dartExecutor.binaryMessenger,
            FileSaver.CHANNEL_NAME,
        ).setMethodCallHandler(FileSaver(this))
        MethodChannel(
            flutterEngine.dartExecutor.binaryMessenger,
            PagePrinter.CHANNEL_NAME,
        ).setMethodCallHandler(PagePrinter(this, flutterEngine))
    }
}
