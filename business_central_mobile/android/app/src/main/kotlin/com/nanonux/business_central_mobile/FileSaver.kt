package com.nanonux.business_central_mobile

import android.app.Activity
import android.content.ContentValues
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel
import kotlin.concurrent.thread

/** Saves files in the phone's Downloads folder, which needs no permission from Android 10. */
class FileSaver(private val activity: Activity) : MethodChannel.MethodCallHandler {
    override fun onMethodCall(call: MethodCall, result: MethodChannel.Result) {
        if (call.method != "saveToDownloads") return result.notImplemented()
        // Older versions need a storage permission; the app shares the file instead.
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return result.success(false)
        val name = call.argument<String>("name").orEmpty()
        val type = call.argument<String>("type").orEmpty()
        val bytes = call.argument<ByteArray>("bytes") ?: ByteArray(0)
        val main = Handler(Looper.getMainLooper())
        thread {
            try {
                save(name, type, bytes)
                main.post { result.success(true) }
            } catch (error: Exception) {
                main.post { result.error("save_failed", error.message, null) }
            }
        }
    }

    @androidx.annotation.RequiresApi(Build.VERSION_CODES.Q)
    private fun save(name: String, type: String, bytes: ByteArray) {
        val resolver = activity.contentResolver
        val values = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, name)
            put(MediaStore.MediaColumns.MIME_TYPE, type)
            // Hidden from other apps until it is complete.
            put(MediaStore.MediaColumns.IS_PENDING, 1)
        }
        val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
            ?: throw IllegalStateException("Downloads is not available.")
        try {
            val output = resolver.openOutputStream(uri)
                ?: throw IllegalStateException("The file could not be opened.")
            output.use { it.write(bytes) }
            values.clear()
            values.put(MediaStore.MediaColumns.IS_PENDING, 0)
            resolver.update(uri, values, null, null)
        } catch (error: Exception) {
            resolver.delete(uri, null, null)
            throw error
        }
    }

    companion object {
        const val CHANNEL_NAME = "com.nanonux.business_central/files"
    }
}
