package com.mobileapp.zing

import android.app.Activity
import android.content.ComponentName
import android.content.Intent
import android.content.pm.PackageManager
import android.nfc.NfcAdapter
import android.nfc.cardemulation.CardEmulation
import android.provider.Settings
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.LifecycleEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

/**
 * Bridge for the "Zing Configure" screen. start(url) makes ZingHceService the preferred NFC service for this app
 * while the screen is open (setPreferredService), stop() gives it back (unsetPreferredService). When the app goes
 * to the background the preference is dropped, and it comes back when the app returns while the screen is still open.
 * Nothing here touches the user's default payment app, and no payment AID is declared.
 */
class ZingModule(private val reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext), LifecycleEventListener {

  private var running = false // start() was called and stop() has not been

  init { reactContext.addLifecycleEventListener(this) }

  override fun getName() = "Zing"

  private fun adapter(): NfcAdapter? = NfcAdapter.getDefaultAdapter(reactContext)

  private fun component() = ComponentName(reactContext, ZingHceService::class.java)

  /** { hasNfc, hasHce, enabled } -- what the screen needs to explain a missing / switched-off NFC. */
  @ReactMethod
  fun getStatus(promise: Promise) {
    val nfc = adapter()
    val map = Arguments.createMap()
    map.putBoolean("hasNfc", nfc != null)
    map.putBoolean("hasHce", reactContext.packageManager.hasSystemFeature(PackageManager.FEATURE_NFC_HOST_CARD_EMULATION))
    map.putBoolean("enabled", nfc?.isEnabled == true)
    promise.resolve(map)
  }

  @ReactMethod
  fun start(url: String, promise: Promise) {
    val nfc = adapter()
    when {
      nfc == null -> return promise.reject("NO_NFC", "This phone has no NFC.")
      !nfc.isEnabled -> return promise.reject("NFC_OFF", "NFC is turned off.")
      !reactContext.packageManager.hasSystemFeature(PackageManager.FEATURE_NFC_HOST_CARD_EMULATION) ->
        return promise.reject("NO_HCE", "This phone cannot share by tapping (no card emulation).")
    }
    try { NdefTag.uriRecord(url) } catch (e: Exception) { return promise.reject("BAD_URL", "The link is too long to share by tap.") }
    if (url.toByteArray(Charsets.UTF_8).size > NdefTag.MAX_URL_BYTES) return promise.reject("BAD_URL", "The link is too long to share by tap.")
    val activity = reactContext.currentActivity ?: return promise.reject("NO_ACTIVITY", "The screen is not ready yet.")
    ZingState.url = url
    running = true
    reactContext.runOnUiQueueThread {
      try {
        ZingState.active = setPreferred(activity)
        promise.resolve(ZingState.active)
      } catch (e: Exception) {
        ZingState.active = false
        promise.reject("START_FAILED", e.message ?: "Could not start sharing.")
      }
    }
  }

  @ReactMethod
  fun stop(promise: Promise) {
    running = false
    ZingState.active = false
    ZingState.url = null
    val activity = reactContext.currentActivity
    if (activity == null) return promise.resolve(true)
    reactContext.runOnUiQueueThread {
      unsetPreferred(activity)
      promise.resolve(true)
    }
  }

  @ReactMethod
  fun openNfcSettings() {
    val intent = Intent(Settings.ACTION_NFC_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    try { reactContext.startActivity(intent) } catch (_: Exception) {
      reactContext.startActivity(Intent(Settings.ACTION_WIRELESS_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }
  }

  private fun setPreferred(activity: Activity): Boolean {
    val nfc = adapter() ?: return false
    return CardEmulation.getInstance(nfc).setPreferredService(activity, component())
  }

  private fun unsetPreferred(activity: Activity) {
    val nfc = adapter() ?: return
    try { CardEmulation.getInstance(nfc).unsetPreferredService(activity) } catch (_: Exception) { /* already gone */ }
  }

  // The app left the screen (home button, another app): stop answering. It resumes only if the screen is still open.
  override fun onHostPause() {
    if (!running) return
    ZingState.active = false
    reactContext.currentActivity?.let { unsetPreferred(it) }
  }

  override fun onHostResume() {
    if (!running) return
    val activity = reactContext.currentActivity ?: return
    try { ZingState.active = setPreferred(activity) } catch (_: Exception) { ZingState.active = false }
  }

  override fun onHostDestroy() {
    running = false
    ZingState.active = false
    ZingState.url = null
  }

  override fun invalidate() {
    reactContext.removeLifecycleEventListener(this)
    super.invalidate()
  }
}
