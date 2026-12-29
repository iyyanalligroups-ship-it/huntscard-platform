package com.mobileapp.ar

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.bridge.ReadableMap
import java.net.HttpURLConnection
import java.net.URL

/** A round icon button floating over the card (Call, Portfolio, ...). Position in percent of the card, like the AR layout. */
class ArTile(val key: String, val label: String, val color: Int, val iconUrl: String?, val x: Double, val y: Double, val z: Double, val scale: Double,
  /** Magic button style (classic|brand|onyx|glass|ring|diamond|sticker|neon); null = the AR layout's rounded tile. */
  val theme: String?, val faceId: String)

/** A video laid over a rectangle of the target picture (Magic Art / Street Art pieces): position and size in percent of the picture, crop of the video in 0..1. */
class ArOverlay(val url: String, val x: Double, val y: Double, val w: Double, val h: Double, val cropX: Double, val cropY: Double, val cropW: Double, val cropH: Double)

/** One card the camera can recognise, as handed over by React Native (from the same backend data the website uses). */
class ArTarget(
  val id: String,
  val designUrl: String?,
  val qrUrl: String?,
  val qrX: Double,
  val qrY: Double,
  val vertical: Boolean,
  val videoUrl: String?,
  val bannerUrl: String?,
  val bannerIsVideo: Boolean,
  val videoX: Double,
  val videoY: Double,
  val videoZ: Double,
  val videoScaleX: Double,
  val videoScaleY: Double,
  /** Magic Camera: the video covers the whole card (cropped by crop*), instead of the AR layout's small banner. */
  val fullCard: Boolean,
  val cropX: Double,
  val cropY: Double,
  val cropW: Double,
  val cropH: Double,
  val tiles: List<ArTile>,
  val modelUrl: String?,
  val modelIsImage: Boolean,
  val modelX: Double, val modelY: Double, val modelZ: Double, val modelScale: Double,
  val modelRotX: Double, val modelRotY: Double, val modelRotZ: Double,
  /** Magic Camera's extra advertisement video beside the card (x/y = top-left, width/height in percent of the card; height < 0 = from the video's own shape). */
  val adUrl: String?, val adX: Double, val adY: Double, val adW: Double, val adH: Double, val adRot: Double,
  /** The picture is tracked exactly as it is (its own shape, no QR added) -- Magic cards, Magic Art, Street Art. */
  val rawImage: Boolean,
  /** Which of several look-alike pictures wins (lower = preferred): same rule as the website. */
  val rank: Double,
  val overlays: List<ArOverlay>,
) {
  /** Physical card size in metres (ISO ID-1, 85.6 x 54 mm). */
  val widthM: Float get() = if (vertical) 0.054f else 0.0856f
  val aspect: Float get() = if (vertical) 54f / 85.6f else 85.6f / 54f
  val contentUrl: String? get() = bannerUrl ?: videoUrl
  val contentIsVideo: Boolean get() = if (bannerUrl != null) bannerIsVideo else videoUrl != null

  companion object {
    private fun ReadableMap.str(k: String): String? = if (hasKey(k) && !isNull(k)) getString(k)?.takeIf { it.isNotBlank() } else null
    private fun ReadableMap.num(k: String, d: Double): Double = if (hasKey(k) && !isNull(k)) getDouble(k) else d
    private fun ReadableMap.bool(k: String): Boolean = hasKey(k) && !isNull(k) && getBoolean(k)

    private fun parseOverlays(arr: ReadableArray?): List<ArOverlay> {
      val out = ArrayList<ArOverlay>()
      if (arr == null) return out
      for (i in 0 until arr.size()) {
        val m = arr.getMap(i) ?: continue
        val u = m.str("url") ?: continue
        out.add(ArOverlay(u, m.num("x", 0.0), m.num("y", 0.0), m.num("w", 100.0), m.num("h", 100.0), m.num("cropX", 0.0), m.num("cropY", 0.0), m.num("cropW", 1.0), m.num("cropH", 1.0)))
      }
      return out
    }

    private fun parseTiles(arr: ReadableArray?): List<ArTile> {
      val out = ArrayList<ArTile>()
      if (arr == null) return out
      for (i in 0 until arr.size()) {
        val m = arr.getMap(i) ?: continue
        val color = try { Color.parseColor(m.str("color") ?: "#22d3ee") } catch (e: Exception) { Color.parseColor("#22d3ee") }
        out.add(ArTile(m.str("key") ?: "t$i", m.str("label") ?: "", color, m.str("iconUrl"), m.num("x", 50.0), m.num("y", 50.0), m.num("z", 0.0), m.num("scale", 1.0), m.str("theme"), m.str("faceId") ?: "link"))
      }
      return out
    }

    /** The tile's picture: a rounded square in its colour with the icon (or the label as text) on it. */
    @Volatile var appContext: Context? = null

    fun buildTileBitmap(tile: ArTile): Bitmap {
      val ctx = appContext
      if (tile.theme != null && ctx != null) return PillRenderer.render(ctx, tile.theme, tile.faceId, tile.label)
      val hasIcon = tile.iconUrl != null
      val w = if (hasIcon) 256 else 512; val h = if (hasIcon) 256 else 170
      val bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
      val c = Canvas(bmp)
      val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
      paint.color = tile.color
      val r = Math.min(w, h) * 0.24f
      c.drawRoundRect(android.graphics.RectF(0f, 0f, w.toFloat(), h.toFloat()), r, r, paint)
      val icon = downloadBitmap(tile.iconUrl)
      if (icon != null) {
        val box = h * 0.62f; val k = Math.min(box / icon.width, box / icon.height)
        val iw = icon.width * k; val ih = icon.height * k
        c.drawBitmap(icon, null, android.graphics.RectF((w - iw) / 2f, (h - ih) / 2f, (w + iw) / 2f, (h + ih) / 2f), paint)
      } else {
        paint.color = Color.WHITE; paint.textAlign = Paint.Align.CENTER; paint.isFakeBoldText = true; paint.textSize = if (hasIcon) 64f else 56f
        c.drawText(tile.label.uppercase(), w / 2f, h / 2f + paint.textSize / 3f, paint)
      }
      return bmp
    }

    fun parse(arr: ReadableArray?): List<ArTarget> {
      val out = ArrayList<ArTarget>()
      if (arr == null) return out
      for (i in 0 until arr.size()) {
        val m = arr.getMap(i) ?: continue
        out.add(ArTarget(
          id = m.str("id") ?: "t$i", designUrl = m.str("designUrl"), qrUrl = m.str("qrUrl"),
          qrX = m.num("qrX", 50.0), qrY = m.num("qrY", 50.0), vertical = m.bool("vertical"),
          videoUrl = m.str("videoUrl"), bannerUrl = m.str("bannerUrl"), bannerIsVideo = m.bool("bannerIsVideo"),
          videoX = m.num("videoX", 50.0), videoY = m.num("videoY", -42.0), videoZ = m.num("videoZ", 0.0),
          videoScaleX = m.num("videoScaleX", 1.0), videoScaleY = m.num("videoScaleY", 1.0),
          fullCard = m.bool("fullCard"), cropX = m.num("cropX", 0.0), cropY = m.num("cropY", 0.0), cropW = m.num("cropW", 1.0), cropH = m.num("cropH", 1.0),
          tiles = parseTiles(if (m.hasKey("tiles") && !m.isNull("tiles")) m.getArray("tiles") else null),
          modelUrl = m.str("modelUrl"), modelIsImage = m.bool("modelIsImage"),
          modelX = m.num("modelX", 50.0), modelY = m.num("modelY", 50.0), modelZ = m.num("modelZ", 0.0), modelScale = m.num("modelScale", 1.0),
          modelRotX = m.num("modelRotX", 0.0), modelRotY = m.num("modelRotY", 0.0), modelRotZ = m.num("modelRotZ", 0.0),
          adUrl = m.str("adUrl"), adX = m.num("adX", 102.0), adY = m.num("adY", 0.0), adW = m.num("adW", 90.0), adH = m.num("adH", -1.0), adRot = m.num("adRot", 0.0),
          rawImage = m.bool("rawImage"), rank = m.num("rank", 0.0), overlays = parseOverlays(if (m.hasKey("overlays") && !m.isNull("overlays")) m.getArray("overlays") else null),
        ))
      }
      return out
    }

    fun download(url: String): ByteArray? = try {
      val c = URL(url).openConnection() as HttpURLConnection
      c.connectTimeout = 15000; c.readTimeout = 30000
      c.inputStream.use { it.readBytes() }
    } catch (e: Exception) { null }

    fun downloadBitmap(url: String?): Bitmap? {
      if (url == null) return null
      val b = download(url) ?: return null
      return BitmapFactory.decodeByteArray(b, 0, b.size)
    }

    /** The picture ARCore learns to recognise: the card's printed design with its QR code at the layout's QR position (same recipe as the website's tracking target). */
    fun buildTargetBitmap(t: ArTarget): Bitmap? {
      val design = downloadBitmap(t.designUrl)
      if (t.rawImage) return design // tracked exactly as the picture is
      // the picture's own shape wins over the saved card shape: a portrait design must be tracked as portrait
      val vertical = if (design != null) design.height > design.width else t.vertical
      val landscapeH = Math.round(800f / (85.6f / 54f))
      val w = if (vertical) landscapeH else 800
      val h = if (vertical) 800 else landscapeH
      val bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
      val c = Canvas(bmp)
      val paint = Paint(Paint.FILTER_BITMAP_FLAG or Paint.ANTI_ALIAS_FLAG)
      if (design != null) c.drawBitmap(design, null, android.graphics.Rect(0, 0, w, h), paint) else c.drawColor(Color.parseColor("#f2f2f2"))
      val qr = downloadBitmap(t.qrUrl)
      if (qr != null) {
        val qrSize = Math.round(Math.min(w, h) * ((250f / 300f * 25.4f) / 54f))
        val cx = (t.qrX / 100.0 * w).toFloat(); val cy = (t.qrY / 100.0 * h).toFloat()
        c.drawBitmap(qr, null, android.graphics.RectF(cx - qrSize / 2f, cy - qrSize / 2f, cx + qrSize / 2f, cy + qrSize / 2f), paint)
      }
      return bmp
    }
  }
}
