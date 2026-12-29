package com.mobileapp.callerid

import android.content.Context

/**
 * What the call-screening service needs while the app is closed: where to ask, the lookup-only token, and the website address for the
 * profile link. Kept in the app's private storage; the JS side hands it over after login and clears it on logout.
 */
object CallerIdConfig {
  private const val FILE = "caller_id"

  data class Config(val apiUrl: String, val webUrl: String, val token: String)

  fun save(context: Context, apiUrl: String, webUrl: String, token: String) {
    context.getSharedPreferences(FILE, Context.MODE_PRIVATE).edit()
      .putString("apiUrl", apiUrl.trimEnd('/')).putString("webUrl", webUrl.trimEnd('/')).putString("token", token)
      .putBoolean("tokenInvalid", false).apply()
  }

  // The look of the popup is a setting of this phone, not of the account, so it survives logging out.
  fun popupStyle(context: Context): String =
    context.getSharedPreferences("caller_id_prefs", Context.MODE_PRIVATE).getString("popupStyle", CallerIdOverlay.STYLE_CLASSIC) ?: CallerIdOverlay.STYLE_CLASSIC

  fun setPopupStyle(context: Context, style: String) {
    val value = if (style == CallerIdOverlay.STYLE_FULL) CallerIdOverlay.STYLE_FULL else CallerIdOverlay.STYLE_CLASSIC
    context.getSharedPreferences("caller_id_prefs", Context.MODE_PRIVATE).edit().putString("popupStyle", value).apply()
  }

  fun clear(context: Context) {
    context.getSharedPreferences(FILE, Context.MODE_PRIVATE).edit().clear().apply()
  }

  fun read(context: Context): Config? {
    val p = context.getSharedPreferences(FILE, Context.MODE_PRIVATE)
    val api = p.getString("apiUrl", null)
    val web = p.getString("webUrl", null)
    val token = p.getString("token", null)
    if (api.isNullOrBlank() || web.isNullOrBlank() || token.isNullOrBlank()) return null
    return Config(api, web, token)
  }

  /** The server turned the token down (logged out elsewhere, 60 days passed): the app asks for a new one next time it opens. */
  fun markTokenInvalid(context: Context) {
    context.getSharedPreferences(FILE, Context.MODE_PRIVATE).edit().putBoolean("tokenInvalid", true).apply()
  }

  fun tokenInvalid(context: Context): Boolean =
    context.getSharedPreferences(FILE, Context.MODE_PRIVATE).getBoolean("tokenInvalid", false)
}
