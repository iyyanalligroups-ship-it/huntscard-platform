package com.mobileapp.callerid

import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.LinearLayout
import android.widget.TextView

/**
 * A small card with the caller's name, drawn over the phone's own incoming-call screen (needs "Display over other apps").
 * Tap it to open the profile, tap the x to dismiss; it also goes away by itself. Without the permission nothing is drawn and the
 * notification is what the person sees.
 */
object CallerIdOverlay {
  private const val SHOW_MS = 25_000L
  private val main = Handler(Looper.getMainLooper())
  private var current: View? = null

  fun canDraw(context: Context): Boolean = Build.VERSION.SDK_INT < 23 || Settings.canDrawOverlays(context)

  fun show(context: Context, name: String, profileUrl: String) {
    if (!canDraw(context)) return
    main.post {
      try {
        dismiss(context)
        val wm = context.getSystemService(Context.WINDOW_SERVICE) as WindowManager
        val dp = context.resources.displayMetrics.density
        fun px(v: Int) = (v * dp).toInt()

        val card = LinearLayout(context).apply {
          orientation = LinearLayout.HORIZONTAL
          gravity = Gravity.CENTER_VERTICAL
          setPadding(px(18), px(14), px(10), px(14))
          background = GradientDrawable().apply { setColor(Color.parseColor("#F2101820")); cornerRadius = px(18).toFloat() }
          elevation = px(8).toFloat()
        }
        val texts = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
        texts.addView(TextView(context).apply { text = name; setTextColor(Color.WHITE); textSize = 20f; typeface = Typeface.DEFAULT_BOLD; maxLines = 1 })
        texts.addView(TextView(context).apply { text = "HuntsTAG member · tap to view profile"; setTextColor(Color.parseColor("#9FE8E0")); textSize = 13f })
        card.addView(texts, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
        val close = TextView(context).apply {
          text = "✕"; setTextColor(Color.WHITE); textSize = 20f; gravity = Gravity.CENTER; setPadding(px(14), px(6), px(14), px(6))
          setOnClickListener { dismiss(context) }
        }
        card.addView(close)
        card.setOnClickListener {
          dismiss(context)
          try { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(profileUrl)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } catch (_: Exception) {}
        }

        val type = if (Build.VERSION.SDK_INT >= 26) WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY else @Suppress("DEPRECATION") WindowManager.LayoutParams.TYPE_PHONE
        @Suppress("DEPRECATION")
        val params = WindowManager.LayoutParams(
          WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.WRAP_CONTENT, type,
          WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED,
          PixelFormat.TRANSLUCENT
        ).apply {
          gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL
          x = 0; y = px(90)
        }
        val holder = LinearLayout(context).apply { setPadding(px(12), 0, px(12), 0); addView(card) }
        wm.addView(holder, params)
        current = holder
        main.postDelayed({ if (current === holder) dismiss(context) }, SHOW_MS)
      } catch (_: Exception) {
        // permission revoked, or the window cannot be added: the notification still shows the name
      }
    }
  }

  fun dismiss(context: Context) {
    val view = current ?: return
    current = null
    try { (context.getSystemService(Context.WINDOW_SERVICE) as WindowManager).removeView(view) } catch (_: Exception) {}
  }
}
