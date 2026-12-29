package com.mobileapp.ar

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BlurMaskFilter
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RadialGradient
import android.graphics.RectF
import android.graphics.Shader
import androidx.core.graphics.PathParser
import org.json.JSONObject
import kotlin.math.max

/**
 * Draws the Magic buttons in the look the client picked (the website's eight button styles): Classic text pill, Brand Colour, Black Gloss,
 * Glass Tile, Soft Ring, Diamond, Sticker and Neon Ring. Icons come from the same logo set as the website (assets/pill_icons.json).
 */
object PillRenderer {
  private var icons: JSONObject? = null

  private fun iconData(ctx: Context, id: String): JSONObject? {
    if (icons == null) icons = try { JSONObject(ctx.assets.open("pill_icons.json").bufferedReader().use { it.readText() }) } catch (e: Exception) { JSONObject() }
    val all = icons!!
    return all.optJSONObject(id) ?: all.optJSONObject("link")
  }

  private fun mix(c: Int, other: Int, t: Float): Int {
    fun ch(a: Int, b: Int) = Math.round(a * (1 - t) + b * t)
    return Color.rgb(ch(Color.red(c), Color.red(other)), ch(Color.green(c), Color.green(other)), ch(Color.blue(c), Color.blue(other)))
  }
  private fun lum(c: Int) = 0.2126f * Color.red(c) / 255f + 0.7152f * Color.green(c) / 255f + 0.0722f * Color.blue(c) / 255f

  /** Draws one logo/line icon (24x24 design grid) centred in a square of `size` at (cx, cy). */
  private fun drawIcon(c: Canvas, ctx: Context, faceId: String, cx: Float, cy: Float, size: Float, color: Int) {
    val d = iconData(ctx, faceId) ?: return
    val fill = d.optBoolean("fill", false)
    val paths = d.optJSONArray("paths") ?: return
    val k = size / 24f
    c.save()
    c.translate(cx - size / 2f, cy - size / 2f); c.scale(k, k)
    val p = Paint(Paint.ANTI_ALIAS_FLAG)
    p.color = color
    if (fill) p.style = Paint.Style.FILL else { p.style = Paint.Style.STROKE; p.strokeWidth = 2.2f; p.strokeCap = Paint.Cap.ROUND; p.strokeJoin = Paint.Join.ROUND }
    for (i in 0 until paths.length()) { val path = try { PathParser.createPathFromPathData(paths.getString(i)) } catch (e: Exception) { null } ?: continue; c.drawPath(path, p) }
    c.restore()
  }

  private val STICKER = floatArrayOf(50f, 0f, 58.4f, 7.8f, 69.1f, 3.8f, 73.9f, 14.2f, 85.4f, 14.6f, 85.8f, 26.1f, 96.2f, 30.9f, 92.2f, 41.6f, 100f, 50f, 92.2f, 58.4f, 96.2f, 69.1f, 85.8f, 73.9f, 85.4f, 85.4f, 73.9f, 85.8f, 69.1f, 96.2f, 58.4f, 92.2f, 50f, 100f, 41.6f, 92.2f, 30.9f, 96.2f, 26.1f, 85.8f, 14.6f, 85.4f, 14.2f, 73.9f, 3.8f, 69.1f, 7.8f, 58.4f, 0f, 50f, 7.8f, 41.6f, 3.8f, 30.9f, 14.2f, 26.1f, 14.6f, 14.6f, 26.1f, 14.2f, 30.9f, 3.8f, 41.6f, 7.8f)

  fun brandColor(ctx: Context, faceId: String): Int = try { Color.parseColor(iconData(ctx, faceId)?.optString("hex") ?: "#2563eb") } catch (e: Exception) { Color.parseColor("#2563eb") }

  /** The button picture for `theme` (classic | brand | onyx | glass | ring | diamond | sticker | neon). */
  fun render(ctx: Context, theme: String, faceId: String, label: String): Bitmap {
    if (theme == "classic") return classic(ctx, faceId, label)
    val s = 192
    val bmp = Bitmap.createBitmap(s, s, Bitmap.Config.ARGB_8888)
    val c = Canvas(bmp)
    val u = s / 48f // one "css pixel" of the 48px button
    val m = s * 0.08f
    val box = RectF(m, m, s - m, s - m)
    val cx = s / 2f; val cy = s / 2f; val r = (s - 2 * m) / 2f
    val brand = brandColor(ctx, faceId)
    val light = mix(brand, Color.WHITE, 0.28f); val dark = mix(brand, Color.BLACK, 0.25f)
    val ink = if (lum(brand) > 0.7f) Color.parseColor("#1b1b1b") else Color.WHITE
    val bright = if (lum(brand) < 0.2f) Color.parseColor("#e5e7eb") else brand
    val fill = Paint(Paint.ANTI_ALIAS_FLAG); val line = Paint(Paint.ANTI_ALIAS_FLAG); line.style = Paint.Style.STROKE
    fun shadow(draw: (Paint) -> Unit) { val sp = Paint(Paint.ANTI_ALIAS_FLAG); sp.color = Color.argb(115, 0, 0, 0); sp.maskFilter = BlurMaskFilter(u * 4f, BlurMaskFilter.Blur.NORMAL); c.save(); c.translate(0f, u * 2f); draw(sp); c.restore() }
    val iconSize = u * 22f
    when (theme) {
      "brand" -> {
        shadow { c.drawCircle(cx, cy, r, it) }
        fill.shader = LinearGradient(box.left, box.top, box.right, box.bottom, light, dark, Shader.TileMode.CLAMP); c.drawCircle(cx, cy, r, fill)
        line.color = Color.argb(140, 255, 255, 255); line.strokeWidth = 3f * u; c.drawCircle(cx, cy, r - 1.5f * u, line)
        drawIcon(c, ctx, faceId, cx, cy, iconSize, ink)
      }
      "onyx" -> {
        shadow { c.drawCircle(cx, cy, r, it) }
        fill.shader = RadialGradient(box.left + r * 2 * 0.32f, box.top + r * 2 * 0.24f, r * 2f * 0.9f, intArrayOf(Color.parseColor("#646a7a"), Color.parseColor("#171a22"), Color.parseColor("#05060a")), floatArrayOf(0f, 0.58f, 1f), Shader.TileMode.CLAMP)
        c.drawCircle(cx, cy, r, fill)
        line.color = Color.argb(51, 255, 255, 255); line.strokeWidth = 1f * u; c.drawCircle(cx, cy, r - 0.5f * u, line)
        drawIcon(c, ctx, faceId, cx, cy, iconSize, Color.WHITE)
      }
      "glass" -> {
        val rad = 12f * u
        shadow { c.drawRoundRect(box, rad, rad, it) }
        fill.color = Color.argb(140, 30, 34, 50); c.drawRoundRect(box, rad, rad, fill)
        fill.shader = LinearGradient(box.left, box.top, box.right, box.bottom, Color.argb(71, 255, 255, 255), Color.argb(15, 255, 255, 255), Shader.TileMode.CLAMP); c.drawRoundRect(box, rad, rad, fill)
        fill.shader = null; fill.color = Color.argb(204, 255, 255, 255)
        val o = 7f * u * (box.width() / s * 1.19f); val dr = 1.6f * u
        for (px in floatArrayOf(box.left + o, box.right - o)) for (py in floatArrayOf(box.top + o, box.bottom - o)) c.drawCircle(px, py, dr, fill)
        line.color = Color.argb(102, 255, 255, 255); line.strokeWidth = 1f * u; c.drawRoundRect(box, rad, rad, line)
        drawIcon(c, ctx, faceId, cx, cy, iconSize, Color.WHITE)
      }
      "ring" -> {
        shadow { c.drawCircle(cx, cy, r, it) }
        fill.color = Color.WHITE; c.drawCircle(cx, cy, r, fill)
        fill.shader = RadialGradient(cx, box.top + r * 2 * 0.35f, r * 1.3f, Color.WHITE, Color.parseColor("#eef2fb"), Shader.TileMode.CLAMP); c.drawCircle(cx, cy, r - 2f * u, fill)
        line.color = brand; line.strokeWidth = 3f * u; c.drawCircle(cx, cy, r - 3.5f * u, line)
        drawIcon(c, ctx, faceId, cx, cy, iconSize, brand)
      }
      "diamond" -> {
        val side = r * 2f * 0.62f
        val sq = RectF(cx - side / 2f, cy - side / 2f, cx + side / 2f, cy + side / 2f)
        c.save(); c.rotate(45f, cx, cy)
        shadow { c.drawRoundRect(sq, 7f * u, 7f * u, it) }
        fill.shader = LinearGradient(sq.left, sq.top, sq.right, sq.bottom, light, dark, Shader.TileMode.CLAMP); c.drawRoundRect(sq, 7f * u, 7f * u, fill)
        line.color = Color.argb(166, 255, 255, 255); line.strokeWidth = 1f * u; c.drawRoundRect(sq, 7f * u, 7f * u, line)
        c.restore()
        drawIcon(c, ctx, faceId, cx, cy, iconSize * 0.95f, ink)
      }
      "sticker" -> {
        val path = Path()
        for (i in 0 until STICKER.size / 2) { val px = box.left + STICKER[i * 2] / 100f * box.width(); val py = box.top + STICKER[i * 2 + 1] / 100f * box.height(); if (i == 0) path.moveTo(px, py) else path.lineTo(px, py) }
        path.close()
        shadow { c.drawPath(path, it) }
        fill.shader = LinearGradient(box.left, box.top, box.right, box.bottom, light, dark, Shader.TileMode.CLAMP); c.drawPath(path, fill)
        drawIcon(c, ctx, faceId, cx, cy, iconSize, ink)
      }
      "neon" -> {
        val glow = Paint(Paint.ANTI_ALIAS_FLAG); glow.style = Paint.Style.STROKE; glow.color = bright; glow.strokeWidth = 5f * u; glow.maskFilter = BlurMaskFilter(u * 7f, BlurMaskFilter.Blur.NORMAL)
        c.drawCircle(cx, cy, r - 2f * u, glow)
        fill.color = Color.parseColor("#05060f"); c.drawCircle(cx, cy, r, fill)
        line.color = bright; line.strokeWidth = 2.5f * u; c.drawCircle(cx, cy, r - 1.25f * u, line)
        drawIcon(c, ctx, faceId, cx, cy, iconSize, bright)
      }
      else -> return classic(ctx, faceId, label)
    }
    return bmp
  }

  /** The original blue text pill: line icon + LABEL. */
  private fun classic(ctx: Context, faceId: String, label: String): Bitmap {
    val h = 120; val pad = 52f; val icon = 40f; val gap = 18f
    val text = Paint(Paint.ANTI_ALIAS_FLAG); text.color = Color.WHITE; text.isFakeBoldText = true; text.textSize = 40f; text.letterSpacing = 0.05f
    val t = label.uppercase()
    val tw = text.measureText(t)
    val lineFace = when (faceId) { "contact", "portfolio", "huntsworld", "social", "maps" -> faceId; else -> "link" }
    val w = (pad * 2 + icon + gap + tw + 24f).toInt()
    val bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
    val c = Canvas(bmp)
    val box = RectF(12f, 8f, w - 12f, h - 20f)
    val sp = Paint(Paint.ANTI_ALIAS_FLAG); sp.color = Color.argb(115, 0, 0, 0); sp.maskFilter = BlurMaskFilter(10f, BlurMaskFilter.Blur.NORMAL)
    c.save(); c.translate(0f, 8f); c.drawRoundRect(box, box.height() / 2f, box.height() / 2f, sp); c.restore()
    val fill = Paint(Paint.ANTI_ALIAS_FLAG); fill.shader = LinearGradient(box.left, box.top, box.right, box.bottom, Color.parseColor("#2563eb"), Color.parseColor("#1d4ed8"), Shader.TileMode.CLAMP)
    c.drawRoundRect(box, box.height() / 2f, box.height() / 2f, fill)
    val cy = box.centerY()
    drawIcon(c, ctx, lineFace, box.left + pad - 12f + icon / 2f, cy, icon, Color.WHITE)
    c.drawText(t, box.left + pad - 12f + icon + gap, cy + 14f, text)
    return bmp
  }
}
