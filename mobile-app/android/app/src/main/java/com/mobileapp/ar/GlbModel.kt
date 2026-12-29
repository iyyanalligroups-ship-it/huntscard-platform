package com.mobileapp.ar

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.opengl.GLES20
import android.opengl.GLUtils
import android.opengl.Matrix
import org.json.JSONObject
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.FloatBuffer
import kotlin.math.acos
import kotlin.math.max
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * A 3D model (.glb) read natively: node tree, meshes, base colour + texture, skins and the baked-in animation (the first clip is looped, like
 * the website). Skinning is done on the CPU each frame; plain meshes ride on their node's animated transform.
 */
class GlbModel private constructor(
  private val nodes: Array<Node>,
  private val order: IntArray,
  val prims: List<Prim>,
  private val skins: List<Skin>,
  private val anim: Anim?,
  val maxDim: Float,
) {
  class Node(val parent: Int) {
    var matrix: FloatArray? = null
    var t = floatArrayOf(0f, 0f, 0f); var r = floatArrayOf(0f, 0f, 0f, 1f); var s = floatArrayOf(1f, 1f, 1f)
    val world = FloatArray(16)
  }
  class Skin(val joints: IntArray, val inverseBind: FloatArray)
  class Prim(val node: Int, val skin: Int, val count: Int, val color: FloatArray, var bitmap: Bitmap?, val buf: FloatBuffer, val data: FloatArray, val joints: IntArray?, val weights: FloatArray?) {
    var tex = 0
    fun ensureTexture() {
      if (tex != 0 || bitmap == null) return
      val t = IntArray(1); GLES20.glGenTextures(1, t, 0); tex = t[0]
      GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, tex)
      GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_MIN_FILTER, GLES20.GL_LINEAR)
      GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_MAG_FILTER, GLES20.GL_LINEAR)
      GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_WRAP_S, GLES20.GL_REPEAT)
      GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_WRAP_T, GLES20.GL_REPEAT)
      GLUtils.texImage2D(GLES20.GL_TEXTURE_2D, 0, bitmap, 0)
      bitmap = null
    }
  }
  class Channel(val node: Int, val path: Int, val times: FloatArray, val values: FloatArray, val interp: Int)
  class Anim(val channels: List<Channel>, val duration: Float)

  val animated: Boolean get() = anim != null && anim.duration > 0f
  val hasSkin: Boolean get() = skins.isNotEmpty()
  private val jm = FloatArray(16)
  private val tmp = FloatArray(16)

  /** World matrix of the node a plain (unskinned) mesh hangs on. */
  fun nodeWorld(i: Int): FloatArray = nodes[i].world

  /** Moves the model to time `sec` (looping) and re-skins; call once per frame before drawing. */
  fun update(sec: Float) {
    if (anim != null && anim.duration > 0f) {
      val t = sec % anim.duration
      for (ch in anim.channels) sample(ch, t, nodes[ch.node])
    }
    for (i in order) {
      val n = nodes[i]
      val local = n.matrix ?: composeTrs(n)
      if (n.parent < 0) System.arraycopy(local, 0, n.world, 0, 16) else Matrix.multiplyMM(n.world, 0, nodes[n.parent].world, 0, local, 0)
    }
    if (skins.isNotEmpty()) for (p in prims) if (p.skin >= 0) skinPrim(p)
  }

  private fun composeTrs(n: Node): FloatArray {
    val m = FloatArray(16); Matrix.setIdentityM(m, 0)
    Matrix.translateM(m, 0, n.t[0], n.t[1], n.t[2])
    val x = n.r[0]; val y = n.r[1]; val z = n.r[2]; val w = n.r[3]
    val r = floatArrayOf(
      1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w), 0f,
      2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w), 0f,
      2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y), 0f,
      0f, 0f, 0f, 1f)
    val o = FloatArray(16); Matrix.multiplyMM(o, 0, m, 0, r, 0)
    Matrix.scaleM(o, 0, n.s[0], n.s[1], n.s[2])
    return o
  }

  private fun sample(ch: Channel, t: Float, n: Node) {
    val times = ch.times
    if (times.isEmpty()) return
    val comps = if (ch.path == 1) 4 else 3
    val stride = if (ch.interp == 2) comps * 3 else comps // cubic spline: in-tangent, value, out-tangent
    val valOff = if (ch.interp == 2) comps else 0
    fun valueAt(k: Int, out: FloatArray) { for (c in 0 until comps) out[c] = ch.values[k * stride + valOff + c] }
    val a = FloatArray(comps); val b = FloatArray(comps)
    var k = 0
    while (k + 1 < times.size && times[k + 1] <= t) k++
    valueAt(k, a)
    val res = a
    if (k + 1 < times.size && ch.interp != 1 && t > times[k]) {
      valueAt(k + 1, b)
      val f = ((t - times[k]) / (times[k + 1] - times[k])).coerceIn(0f, 1f)
      if (ch.path == 1) {
        var dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]
        if (dot < 0f) { for (i in 0..3) b[i] = -b[i]; dot = -dot }
        if (dot > 0.9995f) for (i in 0..3) res[i] = a[i] + (b[i] - a[i]) * f
        else {
          val th = acos(dot.toDouble()).toFloat(); val s = sin(th)
          val w1 = sin((1 - f) * th) / s; val w2 = sin(f * th) / s
          for (i in 0..3) res[i] = a[i] * w1 + b[i] * w2
        }
      } else for (i in 0 until comps) res[i] = a[i] + (b[i] - a[i]) * f
    }
    when (ch.path) {
      0 -> { n.t = res; n.matrix = null }
      1 -> { val l = sqrt(res[0] * res[0] + res[1] * res[1] + res[2] * res[2] + res[3] * res[3]).let { if (it == 0f) 1f else it }; n.r = floatArrayOf(res[0] / l, res[1] / l, res[2] / l, res[3] / l); n.matrix = null }
      else -> { n.s = res; n.matrix = null }
    }
  }

  private val jointMats = HashMap<Int, FloatArray>()
  private fun skinPrim(p: Prim) {
    val sk = skins[p.skin]
    val jmAll = jointMats.getOrPut(p.skin) { FloatArray(sk.joints.size * 16) }
    for (j in sk.joints.indices) {
      System.arraycopy(sk.inverseBind, j * 16, tmp, 0, 16)
      Matrix.multiplyMM(jm, 0, nodes[sk.joints[j]].world, 0, tmp, 0)
      System.arraycopy(jm, 0, jmAll, j * 16, 16)
    }
    val src = p.data; val joints = p.joints ?: return; val weights = p.weights ?: return
    val out = FloatArray(src.size)
    for (v in 0 until p.count) {
      val o = v * 8
      val x = src[o]; val y = src[o + 1]; val z = src[o + 2]
      val nx = src[o + 3]; val ny = src[o + 4]; val nz = src[o + 5]
      var px = 0f; var py = 0f; var pz = 0f; var qx = 0f; var qy = 0f; var qz = 0f
      for (k in 0..3) {
        val w = weights[v * 4 + k]; if (w == 0f) continue
        val m = joints[v * 4 + k] * 16
        px += w * (jmAll[m] * x + jmAll[m + 4] * y + jmAll[m + 8] * z + jmAll[m + 12])
        py += w * (jmAll[m + 1] * x + jmAll[m + 5] * y + jmAll[m + 9] * z + jmAll[m + 13])
        pz += w * (jmAll[m + 2] * x + jmAll[m + 6] * y + jmAll[m + 10] * z + jmAll[m + 14])
        qx += w * (jmAll[m] * nx + jmAll[m + 4] * ny + jmAll[m + 8] * nz)
        qy += w * (jmAll[m + 1] * nx + jmAll[m + 5] * ny + jmAll[m + 9] * nz)
        qz += w * (jmAll[m + 2] * nx + jmAll[m + 6] * ny + jmAll[m + 10] * nz)
      }
      val l = sqrt(qx * qx + qy * qy + qz * qz).let { if (it == 0f) 1f else it }
      out[o] = px; out[o + 1] = py; out[o + 2] = pz; out[o + 3] = qx / l; out[o + 4] = qy / l; out[o + 5] = qz / l; out[o + 6] = src[o + 6]; out[o + 7] = src[o + 7]
    }
    p.buf.position(0); p.buf.put(out); p.buf.position(0)
  }

  companion object {
    fun load(url: String): GlbModel? = try {
      val bytes = ArTarget.download(url)
      if (bytes == null) null else if (FbxLoader.isFbx(bytes)) FbxLoader.parse(bytes) else parse(bytes)
    } catch (e: Throwable) { null }

    /** A static model from ready-made triangle lists (8 floats per vertex: position, normal, uv) with a colour each. */
    fun fromBaked(meshes: List<Pair<FloatArray, FloatArray>>): GlbModel? {
      if (meshes.isEmpty()) return null
      val node = Node(-1); Matrix.setIdentityM(node.world, 0)
      var minX = Float.MAX_VALUE; var minY = Float.MAX_VALUE; var minZ = Float.MAX_VALUE
      var maxX = -Float.MAX_VALUE; var maxY = -Float.MAX_VALUE; var maxZ = -Float.MAX_VALUE
      val prims = ArrayList<Prim>()
      for ((data, color) in meshes) {
        val n = data.size / 8
        for (k in 0 until n) { val x = data[k * 8]; val y = data[k * 8 + 1]; val z = data[k * 8 + 2]; if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; if (z < minZ) minZ = z; if (z > maxZ) maxZ = z }
        val fb = ByteBuffer.allocateDirect(data.size * 4).order(ByteOrder.nativeOrder()).asFloatBuffer(); fb.put(data); fb.position(0)
        prims.add(Prim(0, -1, n, color, null, fb, data, null, null))
      }
      val dim = max(maxX - minX, max(maxY - minY, maxZ - minZ)).let { if (it <= 0f) 1f else it }
      return GlbModel(arrayOf(node), intArrayOf(0), prims, emptyList(), null, dim)
    }

    private fun parse(bytes: ByteArray): GlbModel? {
      val bb = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
      if (bytes.size < 20 || bb.getInt(0) != 0x46546C67) return null // not a .glb file
      var off = 12
      var json: JSONObject? = null
      var bin: ByteBuffer? = null
      while (off + 8 <= bytes.size) {
        val len = bb.getInt(off); val type = bb.getInt(off + 4); val start = off + 8
        if (type == 0x4E4F534A) json = JSONObject(String(bytes, start, len, Charsets.UTF_8))
        else if (type == 0x004E4942) bin = ByteBuffer.wrap(bytes, start, len).slice().order(ByteOrder.LITTLE_ENDIAN)
        off = start + len
      }
      val j = json ?: return null
      val b = bin ?: return null
      val accessors = j.optJSONArray("accessors") ?: return null
      val views = j.optJSONArray("bufferViews") ?: return null
      val nodesJ = j.optJSONArray("nodes") ?: return null
      val meshesJ = j.optJSONArray("meshes") ?: return null
      val materials = j.optJSONArray("materials")
      val textures = j.optJSONArray("textures")
      val images = j.optJSONArray("images")
      val imageCache = HashMap<Int, Bitmap?>()

      fun compSize(t: Int) = when (t) { 5120, 5121 -> 1; 5122, 5123 -> 2; else -> 4 }
      fun numComps(t: String) = when (t) { "SCALAR" -> 1; "VEC2" -> 2; "VEC3" -> 3; "VEC4" -> 4; "MAT4" -> 16; else -> 1 }
      fun readComp(pos: Int, type: Int, norm: Boolean): Float = when (type) {
        5126 -> b.getFloat(pos)
        5120 -> b.get(pos).toFloat().let { if (norm) max(it / 127f, -1f) else it }
        5121 -> (b.get(pos).toInt() and 0xFF).toFloat().let { if (norm) it / 255f else it }
        5122 -> b.getShort(pos).toFloat().let { if (norm) max(it / 32767f, -1f) else it }
        5123 -> (b.getShort(pos).toInt() and 0xFFFF).toFloat().let { if (norm) it / 65535f else it }
        5125 -> (b.getInt(pos).toLong() and 0xFFFFFFFFL).toFloat()
        else -> 0f
      }
      fun floatsOf(ai: Int): FloatArray? {
        val a = accessors.optJSONObject(ai) ?: return null
        if (!a.has("bufferView")) return null
        val v = views.getJSONObject(a.getInt("bufferView"))
        val count = a.getInt("count"); val comps = numComps(a.getString("type")); val ct = a.getInt("componentType")
        val size = compSize(ct)
        val stride = if (v.optInt("byteStride", 0) > 0) v.getInt("byteStride") else comps * size
        val base = v.optInt("byteOffset", 0) + a.optInt("byteOffset", 0)
        val norm = a.optBoolean("normalized", false)
        val out = FloatArray(count * comps)
        for (i in 0 until count) for (c in 0 until comps) out[i * comps + c] = readComp(base + i * stride + c * size, ct, norm)
        return out
      }
      fun indicesOf(ai: Int): IntArray? = floatsOf(ai)?.let { f -> IntArray(f.size) { f[it].toInt() } }

      fun imageBitmap(imageIdx: Int): Bitmap? = imageCache.getOrPut(imageIdx) {
        val im = images?.optJSONObject(imageIdx) ?: return@getOrPut null
        if (!im.has("bufferView")) return@getOrPut null
        val v = views.getJSONObject(im.getInt("bufferView"))
        val o = v.optInt("byteOffset", 0); val l = v.getInt("byteLength")
        val arr = ByteArray(l); val dup = b.duplicate(); dup.position(o); dup.get(arr)
        BitmapFactory.decodeByteArray(arr, 0, l)?.let { bm ->
          if (max(bm.width, bm.height) > 1024) { val k = 1024f / max(bm.width, bm.height); Bitmap.createScaledBitmap(bm, (bm.width * k).toInt().coerceAtLeast(1), (bm.height * k).toInt().coerceAtLeast(1), true) } else bm
        }
      }

      // ---- node tree ----
      val parents = IntArray(nodesJ.length()) { -1 }
      for (i in 0 until nodesJ.length()) nodesJ.getJSONObject(i).optJSONArray("children")?.let { c -> for (k in 0 until c.length()) { val ch = c.getInt(k); if (ch in parents.indices) parents[ch] = i } }
      val nodes = Array(nodesJ.length()) { i ->
        val nj = nodesJ.getJSONObject(i)
        Node(parents[i]).also { n ->
          if (nj.has("matrix")) { val a = nj.getJSONArray("matrix"); n.matrix = FloatArray(16) { a.getDouble(it).toFloat() } }
          nj.optJSONArray("translation")?.let { n.t = floatArrayOf(it.getDouble(0).toFloat(), it.getDouble(1).toFloat(), it.getDouble(2).toFloat()) }
          nj.optJSONArray("rotation")?.let { n.r = floatArrayOf(it.getDouble(0).toFloat(), it.getDouble(1).toFloat(), it.getDouble(2).toFloat(), it.getDouble(3).toFloat()) }
          nj.optJSONArray("scale")?.let { n.s = floatArrayOf(it.getDouble(0).toFloat(), it.getDouble(1).toFloat(), it.getDouble(2).toFloat()) }
        }
      }
      // parents-before-children order, starting from the scene's roots
      val order = ArrayList<Int>()
      fun visit(i: Int, depth: Int) { if (depth > 64) return; order.add(i); nodesJ.getJSONObject(i).optJSONArray("children")?.let { c -> for (k in 0 until c.length()) visit(c.getInt(k), depth + 1) } }
      val roots = j.optJSONArray("scenes")?.optJSONObject(j.optInt("scene", 0))?.optJSONArray("nodes")
      if (roots != null) for (i in 0 until roots.length()) visit(roots.getInt(i), 0) else for (i in nodes.indices) if (parents[i] < 0) visit(i, 0)
      val orderArr = order.toIntArray()
      val local = FloatArray(16)
      for (i in orderArr) {
        val n = nodes[i]
        val m = n.matrix ?: FloatArray(16).also { Matrix.setIdentityM(it, 0); Matrix.translateM(it, 0, n.t[0], n.t[1], n.t[2]) ; val x = n.r[0]; val y = n.r[1]; val z = n.r[2]; val w = n.r[3]
          val r = floatArrayOf(1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w), 0f, 2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w), 0f, 2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y), 0f, 0f, 0f, 0f, 1f)
          val o = FloatArray(16); Matrix.multiplyMM(o, 0, it, 0, r, 0); System.arraycopy(o, 0, it, 0, 16); Matrix.scaleM(it, 0, n.s[0], n.s[1], n.s[2]) }
        System.arraycopy(m, 0, local, 0, 16)
        if (n.parent < 0) System.arraycopy(local, 0, n.world, 0, 16) else Matrix.multiplyMM(n.world, 0, nodes[n.parent].world, 0, local, 0)
      }

      // ---- skins ----
      val skinsJ = j.optJSONArray("skins")
      val skins = ArrayList<Skin>()
      if (skinsJ != null) for (si in 0 until skinsJ.length()) {
        val sj = skinsJ.getJSONObject(si)
        val ja = sj.getJSONArray("joints"); val joints = IntArray(ja.length()) { ja.getInt(it) }
        val ibm = if (sj.has("inverseBindMatrices")) floatsOf(sj.getInt("inverseBindMatrices")) else null
        skins.add(Skin(joints, ibm ?: FloatArray(joints.size * 16).also { for (k in joints.indices) Matrix.setIdentityM(it, k * 16) }))
      }

      // ---- meshes ----
      val prims = ArrayList<Prim>()
      var minX = Float.MAX_VALUE; var minY = Float.MAX_VALUE; var minZ = Float.MAX_VALUE
      var maxX = -Float.MAX_VALUE; var maxY = -Float.MAX_VALUE; var maxZ = -Float.MAX_VALUE
      for (ni in orderArr) {
        val nj = nodesJ.getJSONObject(ni)
        if (!nj.has("mesh")) continue
        val skinIdx = if (nj.has("skin")) nj.getInt("skin") else -1
        val primsJ = meshesJ.optJSONObject(nj.getInt("mesh"))?.optJSONArray("primitives") ?: continue
        for (pi in 0 until primsJ.length()) {
          val p = primsJ.getJSONObject(pi)
          if (p.optInt("mode", 4) != 4) continue
          val attrs = p.optJSONObject("attributes") ?: continue
          val pos = floatsOf(attrs.optInt("POSITION", -1)) ?: continue
          val nor = if (attrs.has("NORMAL")) floatsOf(attrs.getInt("NORMAL")) else null
          val uv = if (attrs.has("TEXCOORD_0")) floatsOf(attrs.getInt("TEXCOORD_0")) else null
          val jIn = if (skinIdx >= 0 && attrs.has("JOINTS_0")) floatsOf(attrs.getInt("JOINTS_0")) else null
          val wIn = if (skinIdx >= 0 && attrs.has("WEIGHTS_0")) floatsOf(attrs.getInt("WEIGHTS_0")) else null
          val skinned = jIn != null && wIn != null && skinIdx in skins.indices
          val idx = (if (p.has("indices")) indicesOf(p.getInt("indices")) else IntArray(pos.size / 3) { it }) ?: continue
          val tri = idx.size / 3 * 3
          val data = FloatArray(tri * 8)
          val joints = if (skinned) IntArray(tri * 4) else null
          val weights = if (skinned) FloatArray(tri * 4) else null
          for (k in 0 until tri) {
            val vi = idx[k]
            data[k * 8] = pos[vi * 3]; data[k * 8 + 1] = pos[vi * 3 + 1]; data[k * 8 + 2] = pos[vi * 3 + 2]
            if (nor != null) { data[k * 8 + 3] = nor[vi * 3]; data[k * 8 + 4] = nor[vi * 3 + 1]; data[k * 8 + 5] = nor[vi * 3 + 2] }
            if (uv != null) { data[k * 8 + 6] = uv[vi * 2]; data[k * 8 + 7] = uv[vi * 2 + 1] }
            if (skinned) for (q in 0..3) { joints!![k * 4 + q] = jIn!![vi * 4 + q].toInt(); weights!![k * 4 + q] = wIn!![vi * 4 + q] }
          }
          if (nor == null) {
            var t = 0
            while (t + 2 < tri) {
              val ax = data[(t + 1) * 8] - data[t * 8]; val ay = data[(t + 1) * 8 + 1] - data[t * 8 + 1]; val az = data[(t + 1) * 8 + 2] - data[t * 8 + 2]
              val bx = data[(t + 2) * 8] - data[t * 8]; val by = data[(t + 2) * 8 + 1] - data[t * 8 + 1]; val bz = data[(t + 2) * 8 + 2] - data[t * 8 + 2]
              var nx = ay * bz - az * by; var ny = az * bx - ax * bz; var nz = ax * by - ay * bx
              val l = sqrt(nx * nx + ny * ny + nz * nz).let { if (it == 0f) 1f else it }
              nx /= l; ny /= l; nz /= l
              for (q in 0..2) { data[(t + q) * 8 + 3] = nx; data[(t + q) * 8 + 4] = ny; data[(t + q) * 8 + 5] = nz }
              t += 3
            }
          }
          // bounds in rest pose (model space), for the auto-fit size
          val wm = nodes[ni].world; val tv = FloatArray(4); val rv = FloatArray(4)
          for (k in 0 until tri) {
            tv[0] = data[k * 8]; tv[1] = data[k * 8 + 1]; tv[2] = data[k * 8 + 2]; tv[3] = 1f
            if (skinned) { rv[0] = tv[0]; rv[1] = tv[1]; rv[2] = tv[2] } else Matrix.multiplyMV(rv, 0, wm, 0, tv, 0)
            if (rv[0] < minX) minX = rv[0]; if (rv[0] > maxX) maxX = rv[0]
            if (rv[1] < minY) minY = rv[1]; if (rv[1] > maxY) maxY = rv[1]
            if (rv[2] < minZ) minZ = rv[2]; if (rv[2] > maxZ) maxZ = rv[2]
          }
          var color = floatArrayOf(1f, 1f, 1f, 1f)
          var bmp: Bitmap? = null
          val mat = if (p.has("material")) materials?.optJSONObject(p.getInt("material")) else null
          val pbr = mat?.optJSONObject("pbrMetallicRoughness")
          pbr?.optJSONArray("baseColorFactor")?.let { a -> color = floatArrayOf(a.getDouble(0).toFloat(), a.getDouble(1).toFloat(), a.getDouble(2).toFloat(), a.getDouble(3).toFloat()) }
          val ti = pbr?.optJSONObject("baseColorTexture")?.optInt("index", -1) ?: -1
          if (ti >= 0 && uv != null) {
            val src = textures?.optJSONObject(ti)?.optInt("source", -1) ?: -1
            if (src >= 0) bmp = imageBitmap(src)
          }
          val fb = ByteBuffer.allocateDirect(data.size * 4).order(ByteOrder.nativeOrder()).asFloatBuffer()
          if (!skinned) { fb.put(data); fb.position(0) }
          prims.add(Prim(ni, if (skinned) skinIdx else -1, tri, color, bmp, fb, data, joints, weights))
        }
      }
      if (prims.isEmpty()) return null

      // ---- the first baked-in animation ----
      var anim: Anim? = null
      val animsJ = j.optJSONArray("animations")
      val aj = animsJ?.optJSONObject(0)
      if (aj != null) {
        val samplers = aj.optJSONArray("samplers"); val chans = aj.optJSONArray("channels")
        if (samplers != null && chans != null) {
          val list = ArrayList<Channel>(); var dur = 0f
          for (ci in 0 until chans.length()) {
            val c = chans.getJSONObject(ci); val tgt = c.optJSONObject("target") ?: continue
            val path = when (tgt.optString("path")) { "translation" -> 0; "rotation" -> 1; "scale" -> 2; else -> -1 }
            if (path < 0 || !tgt.has("node")) continue
            val sj = samplers.getJSONObject(c.getInt("sampler"))
            val times = floatsOf(sj.getInt("input")) ?: continue
            val values = floatsOf(sj.getInt("output")) ?: continue
            val interp = when (sj.optString("interpolation", "LINEAR")) { "STEP" -> 1; "CUBICSPLINE" -> 2; else -> 0 }
            if (times.isNotEmpty()) dur = max(dur, times[times.size - 1])
            list.add(Channel(tgt.getInt("node"), path, times, values, interp))
          }
          if (list.isNotEmpty()) anim = Anim(list, dur)
        }
      }
      val dim = max(maxX - minX, max(maxY - minY, maxZ - minZ)).let { if (it <= 0f) 1f else it }
      val model = GlbModel(nodes, orderArr, prims, skins, anim, dim)
      model.update(0f)
      return model
    }
  }
}
