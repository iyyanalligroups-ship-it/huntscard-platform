package com.mobileapp.callerid

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.ContactsContract
import android.telecom.Call
import android.telecom.CallScreeningService
import androidx.core.app.NotificationCompat
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/**
 * Tells you who an unknown caller is, when that caller is a HuntsTAG member who chose to show their name.
 *
 * The call is allowed through at once (respondToCall with a plain response) -- nothing here can delay, silence or block a ring. After
 * that, in the background and with a short timeout, the number is sent to the server's /api/caller-id/lookup and, if it is a member,
 * a notification shows the name; tapping it opens their public profile. Saved contacts are skipped. Any failure is silent.
 */
class CallerIdScreeningService : CallScreeningService() {

  override fun onScreenCall(callDetails: Call.Details) {
    // Always let the call through, first thing.
    respondToCall(callDetails, CallResponse.Builder().build())

    if (Build.VERSION.SDK_INT >= 29 && callDetails.callDirection != Call.Details.DIRECTION_INCOMING) return
    val number = callDetails.handle?.schemeSpecificPart?.takeIf { it.isNotBlank() } ?: return
    val config = CallerIdConfig.read(applicationContext) ?: return
    val context = applicationContext
    Thread {
      try {
        if (isSavedContact(context, number)) return@Thread
        val found = lookup(context, config, number) ?: return@Thread
        CallerIdOverlay.show(context, found.first, "${config.webUrl}/c/${Uri.encode(found.second)}")
        notifyCaller(context, config, found.first, found.second)
      } catch (_: Exception) {
        // never disturb the call
      }
    }.start()
  }

  private fun isSavedContact(context: Context, number: String): Boolean {
    if (context.checkSelfPermission(Manifest.permission.READ_CONTACTS) != PackageManager.PERMISSION_GRANTED) return false
    val uri = Uri.withAppendedPath(ContactsContract.PhoneLookup.CONTENT_FILTER_URI, Uri.encode(number))
    context.contentResolver.query(uri, arrayOf(ContactsContract.PhoneLookup._ID), null, null, null)?.use { return it.count > 0 }
    return false
  }

  /** (name, clientId) or null. */
  private fun lookup(context: Context, config: CallerIdConfig.Config, number: String): Pair<String, String>? {
    val conn = URL("${config.apiUrl}/api/caller-id/lookup").openConnection() as HttpURLConnection
    try {
      conn.requestMethod = "POST"
      conn.connectTimeout = 3000
      conn.readTimeout = 4000
      conn.doOutput = true
      conn.setRequestProperty("Content-Type", "application/json")
      conn.setRequestProperty("Authorization", "Bearer ${config.token}")
      conn.outputStream.use { it.write(JSONObject().put("number", number).toString().toByteArray()) }
      val code = conn.responseCode
      if (code == 401 || code == 403) {
        CallerIdConfig.markTokenInvalid(context)
        return null
      }
      if (code != 200) return null
      val body = JSONObject(conn.inputStream.bufferedReader().readText())
      if (!body.optBoolean("found")) return null
      val name = body.optString("name")
      val id = body.optString("clientId")
      return if (name.isNotBlank() && id.isNotBlank()) Pair(name, id) else null
    } finally {
      conn.disconnect()
    }
  }

  private fun notifyCaller(context: Context, config: CallerIdConfig.Config, name: String, clientId: String) {
    val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    if (!manager.areNotificationsEnabled()) return
    if (Build.VERSION.SDK_INT >= 26) {
      manager.createNotificationChannel(
        NotificationChannel(CHANNEL, "Caller ID", NotificationManager.IMPORTANCE_HIGH).apply {
          description = "Shows the name of a HuntsTAG member who is calling you"
        }
      )
    }
    // Opens the public profile straight away (not through a service), so it works even when the app is closed.
    val open = Intent(Intent.ACTION_VIEW, Uri.parse("${config.webUrl}/c/${Uri.encode(clientId)}")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    val pending = PendingIntent.getActivity(context, clientId.hashCode(), open, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    val notification = NotificationCompat.Builder(context, CHANNEL)
      .setSmallIcon(context.applicationInfo.icon)
      .setContentTitle(name)
      .setContentText("HuntsTAG member is calling · tap to view profile")
      .setCategory(NotificationCompat.CATEGORY_CALL)
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
      .setAutoCancel(true)
      .setTimeoutAfter(60_000)
      .setContentIntent(pending)
      .build()
    manager.notify(NOTIFICATION_ID, notification)
  }

  companion object {
    private const val CHANNEL = "caller_id"
    private const val NOTIFICATION_ID = 7301
  }
}
