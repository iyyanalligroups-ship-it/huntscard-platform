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
 * The caller's name drawn over the phone's own incoming-call screen (needs "Display over other apps"). Two looks, chosen in Settings:
 *  - classic: a compact card at the top with the name and three quick actions (Call, Message, WhatsApp).
 *  - full: a tall panel with a big avatar, name, number and the same actions. It leaves the bottom part of the screen free, so the
 *    phone's own Answer / Decline buttons are never covered.
 * Tap the name area to open the profile, tap the x to dismiss; it also goes away by itself. Without the permission nothing is drawn and
 * the notification is what the person sees. Call opens the dialer with the number filled in (nothing is dialled until you press call).
 */
object CallerIdOverlay {
  const val STYLE_CLASSIC = "classic"
  const val STYLE_FULL = "full"
  private const val SHOW_MS = 30_000L
  private val main = Handler(Looper.getMainLooper())
  private var current: View? = null

  fun canDraw(context: Context): Boolean = Build.VERSION.SDK_INT < 23 || Settings.canDrawOverlays(context)

  /** 10-digit Indian numbers become 91XXXXXXXXXX for wa.me; anything else keeps just its digits. */
  fun whatsappDigits(number: String): String {
    val d = number.filter { it.isDigit() }
    return when {
      d.length == 10 -> "91$d"
      d.length == 11 && d.startsWith("0") -> "91" + d.substring(1)
      else -> d
    }
  }

  fun show(context: Context, name: String, number: String, profileUrl: String, style: String) {
    if (!canDraw(context)) return
    main.post {
      try {
        dismiss(context)
        val wm = context.getSystemService(Context.WINDOW_SERVICE) as WindowManager
        val dp = context.resources.displayMetrics.density
        fun px(v: Int) = (v * dp).toInt()
        fun launch(intent: Intent) {
          dismiss(context)
          try { context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } catch (_: Exception) {}
        }
        fun pill(label: String, fill: String, textColor: String, onTap: () -> Unit) = TextView(context).apply {
          text = label; setTextColor(Color.parseColor(textColor)); textSize = 14f; typeface = Typeface.DEFAULT_BOLD; gravity = Gravity.CENTER
          setPadding(px(8), px(11), px(8), px(11))
          background = GradientDrawable().apply { setColor(Color.parseColor(fill)); cornerRadius = px(24).toFloat() }
          setOnClickListener { onTap() }
        }
        fun actions(onDark: Boolean) = LinearLayout(context).apply {
          orientation = LinearLayout.HORIZONTAL
          val fill = if (onDark) "#22FFFFFF" else "#22FFFFFF"
          fun add(v: View) { addView(v, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply { marginEnd = px(8) }) }
          add(pill("Call", "#16A34A", "#FFFFFF") { launch(Intent(Intent.ACTION_DIAL, Uri.parse("tel:" + Uri.encode(number)))) })
          add(pill("Message", fill, "#FFFFFF") { launch(Intent(Intent.ACTION_SENDTO, Uri.parse("smsto:" + Uri.encode(number)))) })
          add(pill("WhatsApp", "#25D366", "#FFFFFF") { launch(Intent(Intent.ACTION_VIEW, Uri.parse("https://wa.me/" + whatsappDigits(number)))) })
        }
        val openProfile = { launch(Intent(Intent.ACTION_VIEW, Uri.parse(profileUrl))) }
        val close = TextView(context).apply {
          text = "✕"; setTextColor(Color.WHITE); textSize = 20f; gravity = Gravity.CENTER; setPadding(px(14), px(6), px(14), px(6))
          setOnClickListener { dismiss(context) }
        }

        val type = if (Build.VERSION.SDK_INT >= 26) WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY else @Suppress("DEPRECATION") WindowManager.LayoutParams.TYPE_PHONE
        val full = style == STYLE_FULL
        val root: View
        val height: Int
        if (!full) {
          val card = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(px(18), px(14), px(10), px(14))
            background = GradientDrawable().apply { setColor(Color.parseColor("#F2101820")); cornerRadius = px(18).toFloat() }
            elevation = px(8).toFloat()
          }
          val head = LinearLayout(context).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
          val texts = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL; setOnClickListener { openProfile() } }
          texts.addView(TextView(context).apply { text = name; setTextColor(Color.WHITE); textSize = 20f; typeface = Typeface.DEFAULT_BOLD; maxLines = 1 })
          texts.addView(TextView(context).apply { text = "HuntsTAG member · tap to view profile"; setTextColor(Color.parseColor("#9FE8E0")); textSize = 13f })
          head.addView(texts, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
          head.addView(close)
          card.addView(head)
          card.addView(actions(true), LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { topMargin = px(12); marginEnd = px(8) })
          root = LinearLayout(context).apply { setPadding(px(12), 0, px(12), 0); addView(card) }
          height = WindowManager.LayoutParams.WRAP_CONTENT
        } else {
          val panel = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            setPadding(px(22), px(40), px(22), px(24))
            background = GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM, intArrayOf(Color.parseColor("#12306B"), Color.parseColor("#08142F"))).apply {
              cornerRadii = floatArrayOf(0f, 0f, 0f, 0f, px(28).toFloat(), px(28).toFloat(), px(28).toFloat(), px(28).toFloat())
            }
          }
          val top = LinearLayout(context).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
          top.addView(TextView(context).apply { text = "Incoming call · HuntsTAG ID"; setTextColor(Color.parseColor("#A9BBE0")); textSize = 13f }, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
          top.addView(close)
          panel.addView(top, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))
          val initials = name.trim().split(Regex("\\s+")).filter { it.isNotEmpty() }.take(2).joinToString("") { it.first().uppercase() }.ifEmpty { "H" }
          panel.addView(TextView(context).apply {
            text = initials; setTextColor(Color.WHITE); textSize = 30f; typeface = Typeface.DEFAULT_BOLD; gravity = Gravity.CENTER
            background = GradientDrawable().apply { shape = GradientDrawable.OVAL; setColor(Color.parseColor("#1565FF")) }
          }, LinearLayout.LayoutParams(px(96), px(96)).apply { topMargin = px(22) })
          panel.addView(TextView(context).apply { text = name; setTextColor(Color.WHITE); textSize = 26f; typeface = Typeface.DEFAULT_BOLD; gravity = Gravity.CENTER; maxLines = 2 },
            LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { topMargin = px(16) })
          panel.addView(TextView(context).apply { text = number; setTextColor(Color.parseColor("#A9BBE0")); textSize = 14f; gravity = Gravity.CENTER })
          panel.addView(TextView(context).apply { text = "HuntsTAG member"; setTextColor(Color.parseColor("#9FE8E0")); textSize = 13f; gravity = Gravity.CENTER },
            LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { topMargin = px(4) })
          panel.addView(pill("View Profile", "#EEF4FF", "#1565FF") { openProfile() },
            LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { topMargin = px(22) })
          panel.addView(actions(true), LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { topMargin = px(14); marginEnd = px(-8) })
          root = panel
          // about two thirds of the screen, from the top: the phone's Answer / Decline buttons below stay usable
          height = (context.resources.displayMetrics.heightPixels * 0.66f).toInt()
        }
        @Suppress("DEPRECATION")
        val params = WindowManager.LayoutParams(
          WindowManager.LayoutParams.MATCH_PARENT, height, type,
          WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED,
          PixelFormat.TRANSLUCENT
        ).apply {
          gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL
          x = 0; y = if (full) 0 else px(90)
        }
        wm.addView(root, params)
        current = root
        main.postDelayed({ if (current === root) dismiss(context) }, SHOW_MS)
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
