package com.nanonux.business_central_mobile

import android.Manifest
import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel

/** Shows in-app update progress in the notification shade. */
class UpdateNotification(private val activity: Activity) : MethodChannel.MethodCallHandler {
    private val manager =
        activity.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

    init {
        // Removes progress left behind when the app was closed during a download.
        manager.cancel(NOTIFICATION_ID)
    }

    override fun onMethodCall(call: MethodCall, result: MethodChannel.Result) {
        when (call.method) {
            "requestPermission" -> requestPermission()
            "show" -> show(
                title = call.argument<String>("title").orEmpty(),
                progress = call.argument<Int>("progress"),
                failed = call.argument<Boolean>("failed") == true,
            )
            else -> return result.notImplemented()
        }
        result.success(null)
    }

    /** The update continues either way; refusing only hides the notification. */
    private fun requestPermission() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
        val permission = Manifest.permission.POST_NOTIFICATIONS
        if (activity.checkSelfPermission(permission) != PackageManager.PERMISSION_GRANTED) {
            activity.requestPermissions(arrayOf(permission), PERMISSION_REQUEST)
        }
    }

    private fun show(title: String, progress: Int?, failed: Boolean) {
        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            // Low importance: visible in the shade without sound or interruption.
            manager.createNotificationChannel(
                NotificationChannel(CHANNEL_ID, "App updates", NotificationManager.IMPORTANCE_LOW),
            )
            Notification.Builder(activity, CHANNEL_ID)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(activity)
        }
        builder.setContentTitle(title).setOnlyAlertOnce(true)
        activity.packageManager.getLaunchIntentForPackage(activity.packageName)?.let { intent ->
            builder.setContentIntent(
                PendingIntent.getActivity(
                    activity,
                    0,
                    intent,
                    PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
                ),
            )
        }
        if (progress != null) {
            builder
                .setSmallIcon(android.R.drawable.stat_sys_download)
                .setContentText("$progress%")
                // Animated at 100%, while the download is verified and unpacked.
                .setProgress(100, progress, progress >= 100)
                .setOngoing(true)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                builder.setTimeoutAfter(STALE_AFTER_MS)
            }
        } else {
            builder
                .setSmallIcon(
                    if (failed) android.R.drawable.stat_notify_error
                    else android.R.drawable.stat_sys_download_done,
                )
                .setAutoCancel(true)
        }
        manager.notify(NOTIFICATION_ID, builder.build())
    }

    companion object {
        const val CHANNEL_NAME = "com.nanonux.business_central/update_notification"
        private const val CHANNEL_ID = "app_updates"
        private const val NOTIFICATION_ID = 4101
        private const val PERMISSION_REQUEST = 4102
        private const val STALE_AFTER_MS = 90_000L
    }
}
