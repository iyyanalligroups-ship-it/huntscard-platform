package com.mobileapp.callerid

import android.app.Activity
import android.app.NotificationManager
import android.app.role.RoleManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import com.facebook.react.bridge.ActivityEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

/**
 * Bridge for the Caller ID switch on the Settings screen: asks Android for the call-screening role, and hands the lookup token to the
 * service (which runs without the app). Android allows ONE call-screening app, so turning this on replaces e.g. Truecaller in that role.
 */
class CallerIdModule(private val reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext), ActivityEventListener {

  private var rolePromise: Promise? = null

  init { reactContext.addActivityEventListener(this) }

  override fun getName() = "CallerId"

  private val supported get() = Build.VERSION.SDK_INT >= 29

  /** { supported, roleHeld, notifications, contacts, overlay, configured, tokenInvalid } */
  @ReactMethod
  fun getStatus(promise: Promise) {
    val map = Arguments.createMap()
    map.putBoolean("supported", supported)
    var held = false
    if (supported) {
      val roles = reactContext.getSystemService(Context.ROLE_SERVICE) as RoleManager
      held = roles.isRoleAvailable(RoleManager.ROLE_CALL_SCREENING) && roles.isRoleHeld(RoleManager.ROLE_CALL_SCREENING)
    }
    map.putBoolean("roleHeld", held)
    val nm = reactContext.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    map.putBoolean("notifications", nm.areNotificationsEnabled())
    map.putBoolean("contacts", reactContext.checkSelfPermission(android.Manifest.permission.READ_CONTACTS) == PackageManager.PERMISSION_GRANTED)
    map.putBoolean("overlay", CallerIdOverlay.canDraw(reactContext))
    val pm = reactContext.getSystemService(Context.POWER_SERVICE) as PowerManager
    map.putBoolean("battery", pm.isIgnoringBatteryOptimizations(reactContext.packageName))
    // "Manage app if unused" (permission auto-revoke): true = the app is exempt, i.e. the switch is OFF. null = this Android has none.
    if (Build.VERSION.SDK_INT >= 30) map.putBoolean("autoRevokeExempt", reactContext.packageManager.isAutoRevokeWhitelisted(reactContext.packageName)) else map.putNull("autoRevokeExempt")
    map.putString("manufacturer", Build.MANUFACTURER.lowercase())
    map.putBoolean("configured", CallerIdConfig.read(reactContext) != null)
    map.putBoolean("tokenInvalid", CallerIdConfig.tokenInvalid(reactContext))
    map.putString("popupStyle", CallerIdConfig.popupStyle(reactContext))
    promise.resolve(map)
  }

  /** "classic" (compact card) or "full" (tall panel). */
  @ReactMethod
  fun setPopupStyle(style: String, promise: Promise) {
    CallerIdConfig.setPopupStyle(reactContext, style)
    promise.resolve(CallerIdConfig.popupStyle(reactContext))
  }

  /** Shows the popup the way it will look on a call, with a sample caller, so the style can be judged without a real call. */
  @ReactMethod
  fun previewPopup(promise: Promise) {
    val web = CallerIdConfig.read(reactContext)?.webUrl ?: "https://huntstag.com"
    if (!CallerIdOverlay.canDraw(reactContext)) { promise.resolve(false); return }
    CallerIdOverlay.show(reactContext, "Priya Sharma", "+91 98765 43210", web, CallerIdConfig.popupStyle(reactContext))
    promise.resolve(true)
  }

  /** Shows Android's own "use HuntsTAG as your caller ID app" dialog; resolves true when the person agreed. */
  @ReactMethod
  fun requestRole(promise: Promise) {
    val activity = reactContext.currentActivity
    if (!supported || activity == null) { promise.resolve(false); return }
    val roles = reactContext.getSystemService(Context.ROLE_SERVICE) as RoleManager
    if (!roles.isRoleAvailable(RoleManager.ROLE_CALL_SCREENING)) { promise.resolve(false); return }
    if (roles.isRoleHeld(RoleManager.ROLE_CALL_SCREENING)) { promise.resolve(true); return }
    rolePromise?.resolve(false)
    rolePromise = promise
    try {
      activity.startActivityForResult(roles.createRequestRoleIntent(RoleManager.ROLE_CALL_SCREENING), REQUEST_ROLE)
    } catch (e: Exception) {
      rolePromise = null
      promise.reject("E_ROLE", e.message, e)
    }
  }

  @ReactMethod
  fun saveConfig(apiUrl: String, webUrl: String, token: String, promise: Promise) {
    CallerIdConfig.save(reactContext, apiUrl, webUrl, token)
    promise.resolve(true)
  }

  @ReactMethod
  fun clearConfig(promise: Promise) {
    CallerIdConfig.clear(reactContext)
    promise.resolve(true)
  }

  private fun launch(vararg intents: Intent) {
    for (intent in intents) {
      try { reactContext.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); return } catch (_: Exception) {}
    }
  }

  private fun appInfoIntent() = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", reactContext.packageName, null))

  /** HuntsTAG's own App info page -- the fallback for everything below. */
  @ReactMethod
  fun openAppInfo() { launch(appInfoIntent()) }

  @ReactMethod
  fun openNotificationSettings() {
    launch(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, reactContext.packageName), appInfoIntent())
  }

  /** Android's one-tap "Allow HuntsTAG to always run in the background?" dialog; the battery-optimisation page if that is refused. */
  @ReactMethod
  fun requestBatteryUnrestricted() {
    launch(
      Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:${reactContext.packageName}")),
      Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS), appInfoIntent()
    )
  }

  /** The "Manage app if unused" page for this app (Android 11+). */
  @ReactMethod
  fun openAutoRevokeSettings() {
    if (Build.VERSION.SDK_INT >= 30) launch(Intent(Intent.ACTION_AUTO_REVOKE_PERMISSIONS, Uri.fromParts("package", reactContext.packageName, null)), appInfoIntent()) else launch(appInfoIntent())
  }

  /** Xiaomi / Redmi / Poco: the phone maker's own permission page (autostart, pop-ups); App info if it is not there. */
  @ReactMethod
  fun openMiuiPermissions() {
    fun miui(cls: String) = Intent("miui.intent.action.APP_PERM_EDITOR").setClassName("com.miui.securitycenter", cls).putExtra("extra_pkgname", reactContext.packageName)
    launch(miui("com.miui.permcenter.permissions.PermissionsEditorActivity"), miui("com.miui.permcenter.permissions.AppPermissionsEditorActivity"), appInfoIntent())
  }

  /** Opens the "Display over other apps" page for this app, so the name can be shown over the call screen. */
  @ReactMethod
  fun openOverlaySettings() {
    val intent = Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, android.net.Uri.parse("package:${reactContext.packageName}")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    try { reactContext.startActivity(intent) } catch (_: Exception) {}
  }

  /** Opens Android's "Default apps" page, where the caller ID app can be changed back. */
  @ReactMethod
  fun openDefaultAppsSettings() {
    val intent = Intent(Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    try { reactContext.startActivity(intent) } catch (_: Exception) {}
  }

  override fun onActivityResult(activity: Activity, requestCode: Int, resultCode: Int, data: Intent?) {
    if (requestCode != REQUEST_ROLE) return
    rolePromise?.resolve(resultCode == Activity.RESULT_OK)
    rolePromise = null
  }

  override fun onNewIntent(intent: Intent) {}

  companion object { private const val REQUEST_ROLE = 7302 }
}
