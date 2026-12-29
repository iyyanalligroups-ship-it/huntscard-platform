package com.mobileapp.ar

import android.opengl.Matrix
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.zip.Inflater
import kotlin.math.cos
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * Reads the geometry of a binary .fbx model: meshes with their position/rotation/scale, normals and diffuse colour. Textures and animation
 * are not read (the model is drawn as a plain coloured shape). ASCII .fbx files are not supported.
 */
object FbxLoader {
  private class Rec(val name: String, val props: List<Any>, val children: List<Rec>)

  fun isFbx(bytes: ByteArray) = bytes.size > 27 && String(bytes, 0, 18, Charsets.ISO_8859_1) == "Kaydara FBX Binary"

  fun parse(bytes: ByteArray): GlbModel? {
    val bb = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
    val version = bb.getInt(23)
    val big = version >= 7500
    val top = ArrayList<Rec>()
    var pos = 27
    while (pos < bytes.size) {
      val (rec, next) = readRec(bb, pos, big) ?: break
      top.add(rec); pos = next
    }
    val objects = top.firstOrNull { it.name == "Objects" } ?: return null
    val conns = top.firstOrNull { it.name == "Connections" }
    // child id -> parent ids (object-to-object connections)
    val parentOf = HashMap<Long, ArrayList<Long>>()
    conns?.children?.forEach { c ->
      if (c.name == "C" && c.props.size >= 3 && c.props[0] == "OO") {
        val child = (c.props[1] as? Number)?.toLong() ?: return@forEach
        val parent = (c.props[2] as? Number)?.toLong() ?: return@forEach
        parentOf.getOrPut(child) { ArrayList() }.add(parent)
      }
    }
    val models = HashMap<Long, Rec>(); val geoms = HashMap<Long, Rec>(); val mats = HashMap<Long, Rec>()
    for (o in objects.children) {
      val id = (o.props.firstOrNull() as? Number)?.toLong() ?: continue
      when (o.name) { "Model" -> models[id] = o; "Geometry" -> geoms[id] = o; "Material" -> mats[id] = o }
    }
    fun p70(r: Rec, key: String): DoubleArray? {
      val props = r.children.firstOrNull { it.name == "Properties70" } ?: return null
      val p = props.children.firstOrNull { it.name == "P" && it.props.firstOrNull() == key } ?: return null
      if (p.props.size < 7) return null
      return doubleArrayOf((p.props[4] as Number).toDouble(), (p.props[5] as Number).toDouble(), (p.props[6] as Number).toDouble())
    }
    val worldCache = HashMap<Long, FloatArray>()
    fun world(id: Long, depth: Int): FloatArray {
      worldCache[id]?.let { return it }
      val m = FloatArray(16); Matrix.setIdentityM(m, 0)
      val r = models[id]
      if (r != null) {
        val t = p70(r, "Lcl Translation"); val ro = p70(r, "Lcl Rotation"); val s = p70(r, "Lcl Scaling")
        val local = FloatArray(16); Matrix.setIdentityM(local, 0)
        if (t != null) Matrix.translateM(local, 0, t[0].toFloat(), t[1].toFloat(), t[2].toFloat())
        if (ro != null) { // FBX default order XYZ: X is applied first, so the matrix is Rz * Ry * Rx
          Matrix.rotateM(local, 0, ro[2].toFloat(), 0f, 0f, 1f); Matrix.rotateM(local, 0, ro[1].toFloat(), 0f, 1f, 0f); Matrix.rotateM(local, 0, ro[0].toFloat(), 1f, 0f, 0f)
        }
        if (s != null) Matrix.scaleM(local, 0, s[0].toFloat(), s[1].toFloat(), s[2].toFloat())
        val parent = parentOf[id]?.firstOrNull { models.containsKey(it) }
        if (parent != null && depth < 64) Matrix.multiplyMM(m, 0, world(parent, depth + 1), 0, local, 0) else System.arraycopy(local, 0, m, 0, 16)
      }
      worldCache[id] = m
      return m
    }

    val out = ArrayList<Pair<FloatArray, FloatArray>>()
    for ((gid, g) in geoms) {
      val verts = g.children.firstOrNull { it.name == "Vertices" }?.props?.firstOrNull() as? DoubleArray ?: continue
      val pvi = g.children.firstOrNull { it.name == "PolygonVertexIndex" }?.props?.firstOrNull() as? IntArray ?: continue
      val normLayer = g.children.firstOrNull { it.name == "LayerElementNormal" }
      val normals = normLayer?.children?.firstOrNull { it.name == "Normals" }?.props?.firstOrNull() as? DoubleArray
      val byVertex = (normLayer?.children?.firstOrNull { it.name == "MappingInformationType" }?.props?.firstOrNull() as? String) == "ByVertice"
      // triangulate each polygon as a fan; remember which polygon-vertex each corner is (for per-corner normals)
      val tri = ArrayList<Int>(); val triCorner = ArrayList<Int>()
      var start = 0
      for (i in pvi.indices) {
        if (pvi[i] < 0) {
          val n = i - start + 1
          for (k in 1 until n - 1) {
            val a = start; val b = start + k; val c = start + k + 1
            for (q in intArrayOf(a, b, c)) { tri.add(if (pvi[q] < 0) -pvi[q] - 1 else pvi[q]); triCorner.add(q) }
          }
          start = i + 1
        }
      }
      val count = tri.size
      if (count == 0) continue
      val w = world(parentOf[gid]?.firstOrNull { models.containsKey(it) } ?: -1L, 0)
      val data = FloatArray(count * 8)
      val v4 = FloatArray(4); val r4 = FloatArray(4)
      for (k in 0 until count) {
        val vi = tri[k]
        v4[0] = verts[vi * 3].toFloat(); v4[1] = verts[vi * 3 + 1].toFloat(); v4[2] = verts[vi * 3 + 2].toFloat(); v4[3] = 1f
        Matrix.multiplyMV(r4, 0, w, 0, v4, 0)
        data[k * 8] = r4[0]; data[k * 8 + 1] = r4[1]; data[k * 8 + 2] = r4[2]
      }
      var t = 0
      while (t + 2 < count) { // flat normals per triangle, or the file's own when present
        val ni = if (normals != null) (if (byVertex) tri[t] else triCorner[t]) else -1
        var nx: Float; var ny: Float; var nz: Float
        if (normals != null && ni * 3 + 2 < normals.size) {
          v4[0] = normals[ni * 3].toFloat(); v4[1] = normals[ni * 3 + 1].toFloat(); v4[2] = normals[ni * 3 + 2].toFloat(); v4[3] = 0f
          Matrix.multiplyMV(r4, 0, w, 0, v4, 0); nx = r4[0]; ny = r4[1]; nz = r4[2]
        } else {
          val ax = data[(t + 1) * 8] - data[t * 8]; val ay = data[(t + 1) * 8 + 1] - data[t * 8 + 1]; val az = data[(t + 1) * 8 + 2] - data[t * 8 + 2]
          val bx = data[(t + 2) * 8] - data[t * 8]; val by = data[(t + 2) * 8 + 1] - data[t * 8 + 1]; val bz = data[(t + 2) * 8 + 2] - data[t * 8 + 2]
          nx = ay * bz - az * by; ny = az * bx - ax * bz; nz = ax * by - ay * bx
        }
        val l = sqrt(nx * nx + ny * ny + nz * nz).let { if (it == 0f) 1f else it }
        for (q in 0..2) { data[(t + q) * 8 + 3] = nx / l; data[(t + q) * 8 + 4] = ny / l; data[(t + q) * 8 + 5] = nz / l }
        t += 3
      }
      var color = floatArrayOf(0.8f, 0.8f, 0.8f, 1f)
      val modelId = parentOf[gid]?.firstOrNull { models.containsKey(it) }
      if (modelId != null) mats.entries.firstOrNull { e -> parentOf[e.key]?.contains(modelId) == true }?.let { e ->
        p70(e.value, "DiffuseColor")?.let { c -> color = floatArrayOf(c[0].toFloat(), c[1].toFloat(), c[2].toFloat(), 1f) }
      }
      out.add(Pair(data, color))
    }
    return GlbModel.fromBaked(out)
  }

  private fun readRec(bb: ByteBuffer, at: Int, big: Boolean): Pair<Rec, Int>? {
    if (at + (if (big) 25 else 13) > bb.limit()) return null
    val end: Long; val nProps: Long; val propLen: Long; val head: Int
    if (big) { end = bb.getLong(at); nProps = bb.getLong(at + 8); propLen = bb.getLong(at + 16); head = 24 }
    else { end = bb.getInt(at).toLong() and 0xFFFFFFFFL; nProps = bb.getInt(at + 4).toLong() and 0xFFFFFFFFL; propLen = bb.getInt(at + 8).toLong() and 0xFFFFFFFFL; head = 12 }
    if (end == 0L) return null
    val nameLen = bb.get(at + head).toInt() and 0xFF
    val name = String(ByteArray(nameLen) { bb.get(at + head + 1 + it) }, Charsets.ISO_8859_1)
    var p = at + head + 1 + nameLen
    val props = ArrayList<Any>()
    val propsEnd = p + propLen.toInt()
    for (i in 0 until nProps.toInt()) {
      val type = bb.get(p).toInt().toChar(); p++
      when (type) {
        'Y' -> { props.add(bb.getShort(p).toInt()); p += 2 }
        'C' -> { props.add(bb.get(p).toInt()); p += 1 }
        'I' -> { props.add(bb.getInt(p)); p += 4 }
        'F' -> { props.add(bb.getFloat(p).toDouble()); p += 4 }
        'D' -> { props.add(bb.getDouble(p)); p += 8 }
        'L' -> { props.add(bb.getLong(p)); p += 8 }
        'S', 'R' -> { val l = bb.getInt(p); p += 4; props.add(if (type == 'S') String(ByteArray(l) { bb.get(p + it) }, Charsets.ISO_8859_1) else ByteArray(l) { bb.get(p + it) }); p += l }
        'f', 'd', 'l', 'i', 'b' -> {
          val len = bb.getInt(p); val enc = bb.getInt(p + 4); val clen = bb.getInt(p + 8); p += 12
          val raw: ByteBuffer = if (enc == 0) { val arr = ByteArray(clen) { bb.get(p + it) }; ByteBuffer.wrap(arr) }
          else {
            val comp = ByteArray(clen) { bb.get(p + it) }
            val inf = Inflater(); inf.setInput(comp)
            val esz = when (type) { 'f', 'i' -> 4; 'd', 'l' -> 8; else -> 1 }
            val buf = ByteArray(len * esz); var got = 0
            while (got < buf.size && !inf.finished()) { val n = inf.inflate(buf, got, buf.size - got); if (n == 0 && (inf.needsInput() || inf.needsDictionary())) break; got += n }
            inf.end(); ByteBuffer.wrap(buf)
          }
          raw.order(ByteOrder.LITTLE_ENDIAN)
          props.add(when (type) {
            'f' -> DoubleArray(len) { raw.getFloat(it * 4).toDouble() }
            'd' -> DoubleArray(len) { raw.getDouble(it * 8) }
            'i' -> IntArray(len) { raw.getInt(it * 4) }
            'l' -> LongArray(len) { raw.getLong(it * 8) }
            else -> ByteArray(len) { raw.get(it) }
          })
          p += clen
        }
        else -> return null
      }
    }
    p = propsEnd
    val kids = ArrayList<Rec>()
    while (p < end) {
      val r = readRec(bb, p, big)
      if (r == null) { p += if (big) 25 else 13; break }
      kids.add(r.first); p = r.second
    }
    return Pair(Rec(name, props, kids), end.toInt())
  }
}
