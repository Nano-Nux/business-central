package com.nanonux.business_central_mobile

import android.app.Activity
import android.content.Context
import android.print.PrintManager
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel
import io.flutter.plugins.webviewflutter.WebViewFlutterAndroidExternalApi

/** Opens Android's print screen for the web view, which also offers "Save as PDF". */
class PagePrinter(
    private val activity: Activity,
    private val engine: FlutterEngine,
) : MethodChannel.MethodCallHandler {
    override fun onMethodCall(call: MethodCall, result: MethodChannel.Result) {
        if (call.method != "print") return result.notImplemented()
        val name = call.argument<String>("name").orEmpty()
        val webView = call.argument<Number>("webViewId")?.let {
            WebViewFlutterAndroidExternalApi.getWebView(engine, it.toLong())
        } ?: return result.error("no_page", "The page is not available.", null)
        try {
            val manager = activity.getSystemService(Context.PRINT_SERVICE) as PrintManager
            manager.print(name, webView.createPrintDocumentAdapter(name), null)
            result.success(null)
        } catch (error: Exception) {
            result.error("print_failed", error.message, null)
        }
    }

    companion object {
        const val CHANNEL_NAME = "com.nanonux.business_central/print"
    }
}
