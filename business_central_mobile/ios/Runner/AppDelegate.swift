import Flutter
import UIKit
import webview_flutter_wkwebview

@main
@objc class AppDelegate: FlutterAppDelegate, FlutterImplicitEngineDelegate {
  override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }

  func didInitializeImplicitFlutterEngine(_ engineBridge: FlutterImplicitEngineBridge) {
    GeneratedPluginRegistrant.register(with: engineBridge.pluginRegistry)
    if let registrar = engineBridge.pluginRegistry.registrar(forPlugin: "PagePrinter") {
      registerPagePrinter(registrar)
    }
  }

  /// Opens the print screen for the web view, which does nothing for `window.print()`.
  private func registerPagePrinter(_ registrar: FlutterPluginRegistrar) {
    let channel = FlutterMethodChannel(
      name: "com.nanonux.business_central/print",
      binaryMessenger: registrar.messenger())
    channel.setMethodCallHandler { call, result in
      guard call.method == "print" else { return result(FlutterMethodNotImplemented) }
      let arguments = call.arguments as? [String: Any]
      guard let identifier = (arguments?["webViewId"] as? NSNumber)?.int64Value,
        let webView = FWFWebViewFlutterWKWebViewExternalAPI.webView(
          forIdentifier: identifier, withPluginRegistrar: registrar)
      else {
        return result(
          FlutterError(code: "no_page", message: "The page is not available.", details: nil))
      }
      let information = UIPrintInfo(dictionary: nil)
      information.jobName = arguments?["name"] as? String ?? "Business Central"
      let controller = UIPrintInteractionController.shared
      controller.printInfo = information
      controller.printFormatter = webView.viewPrintFormatter()
      // An iPad needs a place to show it from; a phone does not.
      let shown =
        UIDevice.current.userInterfaceIdiom == .pad
        ? controller.present(
          from: CGRect(x: webView.bounds.midX, y: webView.bounds.midY, width: 1, height: 1),
          in: webView, animated: true, completionHandler: nil)
        : controller.present(animated: true, completionHandler: nil)
      if shown {
        result(nil)
      } else {
        result(
          FlutterError(code: "print_failed", message: "Printing is not available.", details: nil))
      }
    }
  }
}
