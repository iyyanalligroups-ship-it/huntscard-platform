package com.mobileapp.ar

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.PixelFormat
import androidx.camera.view.PreviewView
import android.graphics.SurfaceTexture
import android.media.MediaPlayer
import android.opengl.GLES11Ext
import android.opengl.GLES20
import android.opengl.GLSurfaceView
import android.opengl.GLUtils
import android.opengl.Matrix
import android.view.MotionEvent
import java.util.concurrent.ConcurrentHashMap
import android.util.Size
import android.view.Surface
import android.widget.FrameLayout
import androidx.camera.core.AspectRatio
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.core.resolutionselector.AspectRatioStrategy
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.core.content.ContextCompat
import androidx.lifecycle.LifecycleOwner
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.LifecycleEventListener
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.UIManagerHelper
import com.facebook.react.uimanager.events.Event
import com.facebook.react.uimanager.events.RCTEventEmitter
import org.opencv.android.OpenCVLoader
import org.opencv.android.Utils
import org.opencv.calib3d.Calib3d
import org.opencv.core.Core
import org.opencv.core.CvType
import org.opencv.core.Mat
import org.opencv.core.MatOfDMatch
import org.opencv.core.MatOfDouble
import org.opencv.core.MatOfKeyPoint
import org.opencv.core.MatOfPoint2f
import org.opencv.core.MatOfPoint3f
import org.opencv.core.Point
import org.opencv.core.Point3
import org.opencv.features2d.BFMatcher
import org.opencv.features2d.ORB
import org.opencv.imgproc.Imgproc
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.FloatBuffer
import java.util.concurrent.Executors
import javax.microedition.khronos.egl.EGLConfig
import javax.microedition.khronos.opengles.GL10
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.tan

class ArEvent(viewId: Int, private val data: com.facebook.react.bridge.WritableMap) : Event<ArEvent>(viewId) {
  override fun getEventName() = "topArEvent"
  override fun canCoalesce() = false
  override fun getCoalescingKey(): Short = 0
  override fun dispatch(rctEventEmitter: RCTEventEmitter) { rctEventEmitter.receiveEvent(viewTag, "topArEvent", data) }
}

/** A card the camera looks for: the tracking picture's image features, learned once. */
private class RefTarget(val t: ArTarget, val kp: MatOfKeyPoint, val desc: Mat, val w: Int, val h: Int) {
  val aspect: Float get() = w.toFloat() / h.toFloat()
}

/**
 * The app's own AR camera, for every Android phone (no ARCore needed). CameraX supplies the camera picture, OpenCV finds the card in it
 * (ORB features + homography, then a pose), and OpenGL draws the camera picture and, on the card, the client's ad video or banner at the
 * position saved in the AR layout. Everything is native -- no web page, no website code; only backend data comes in as props.
 */
class HuntsArView(private val rc: ThemedReactContext) : FrameLayout(rc), GLSurfaceView.Renderer, LifecycleEventListener {
  private val previewView = PreviewView(rc)
  private val glView = GLSurfaceView(rc)
  private var targets: List<ArTarget> = emptyList()
  private var targetsKey = ""
  private var preparedKey = ""
  @Volatile private var refs: List<RefTarget> = emptyList()
  @Volatile private var preparingKey = ""
  private var resumed = false
  private var lastStatus = ""
  private var cvReady = false

  // camera
  private var provider: ProcessCameraProvider? = null
  private val analysisExecutor = Executors.newSingleThreadExecutor()
  @Volatile private var bgSt: SurfaceTexture? = null
  @Volatile private var previewRotation = -1
  @Volatile private var frameRotation = 90
  @Volatile private var upW = 0
  @Volatile private var upH = 0
  @Volatile private var cameraStarted = false

  // latest card pose from the tracker (GL column-major, object -> camera), consumed by the GL thread
  @Volatile private var poseM: FloatArray? = null
  @Volatile private var poseAt = 0L
  @Volatile private var poseTarget: String? = null

  // GL (GL thread only)
  private var bgTex = 0; private var bgProg = 0; private var bgPos = 0; private var bgUv = 0
  private var ctProg = 0; private var ctPos = 0; private var ctUv = 0; private var ctMvp = 0; private var ctTex = 0
  private var surfaceReady = false
  private var vw = 0; private var vh = 0
  private val bgStM = FloatArray(16)
  private val contents = HashMap<String, Content>()
  private var announced = false
  private var announcedId: String? = null
  private var seenAt = 0L
  private var switchVotes = 0
  private var switchTo: String? = null
  private val t0 = System.currentTimeMillis()
  // gallery mode (many pictures): one combined match picks the likely pictures, then only those are checked in detail
  @Volatile private var galleryMode = false
  private var bigMatcher: BFMatcher? = null
  private val tileRequested = HashSet<String>()
  private val modelRequested = HashSet<String>()
  private val adStart = HashMap<String, Long>() // when each card was (re)found: the ad video slides open from there
  // extra content: icon tiles and 3D models, prepared off the GL thread and uploaded here
  private val tileBitmaps = ConcurrentHashMap<String, Bitmap>()
  private val models = ConcurrentHashMap<String, GlbModel>()
  private val tileTex = HashMap<String, Int>()
  private val tileAspect = HashMap<String, Float>()
  private var tileProg = 0; private var tilePos = 0; private var tileUv = 0; private var tileMvp = 0; private var tileSampler = 0
  private var mdProg = 0; private var mdPos = 0; private var mdNor = 0; private var mdUv = 0; private var mdMvp = 0; private var mdMv = 0; private var mdTex = 0; private var mdColor = 0; private var mdUseTex = 0
  private val quadVerts: FloatBuffer = floatBuf(FloatArray(12)); private val quadUvs: FloatBuffer = floatBuf(FloatArray(8))
  private class TileHit(val key: String, val target: String, val cx: Float, val cy: Float, val hw: Float, val hh: Float)
  @Volatile private var hits: List<TileHit> = emptyList()
  @Volatile private var modelYaw = 0f
  @Volatile private var modelPinch = 1f

  init {
    ArTarget.appContext = rc.applicationContext
    // the camera picture is CameraX's own PreviewView (it handles rotation and crop); the video is drawn by GL on a transparent layer above it
    previewView.implementationMode = PreviewView.ImplementationMode.PERFORMANCE
    previewView.scaleType = PreviewView.ScaleType.FILL_CENTER
    addView(previewView, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
    glView.setEGLContextClientVersion(2)
    glView.setEGLConfigChooser(8, 8, 8, 8, 16, 0)
    glView.holder.setFormat(PixelFormat.TRANSLUCENT)
    glView.setZOrderMediaOverlay(true)
    glView.preserveEGLContextOnPause = true
    glView.setRenderer(this)
    glView.renderMode = GLSurfaceView.RENDERMODE_CONTINUOUSLY
    addView(glView, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
    rc.addLifecycleEventListener(this)
  }

  // React Native lays this view out but does not measure native children; do it here so the camera and GL layers get a size
  private val relayout = Runnable { measure(MeasureSpec.makeMeasureSpec(width, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(height, MeasureSpec.EXACTLY)); layout(left, top, right, bottom) }
  override fun requestLayout() { super.requestLayout(); post(relayout) }

  // ---- props / events ----
  fun setTargets(arr: ReadableArray?) {
    val list = ArTarget.parse(arr)
    val key = list.joinToString("|") { "${it.id}:${it.designUrl}:${it.qrUrl}:${it.qrX}:${it.qrY}:${it.vertical}" }
    targets = list
    ensureTileBitmaps(list)
    if (key != targetsKey) { targetsKey = key; if (resumed) prepare() }
  }

  private fun emit(state: String, message: String? = null, extra: String? = null) {
    val sig = "$state|$message|$extra"
    if (sig == lastStatus) return
    lastStatus = sig
    val map = Arguments.createMap()
    map.putString("state", state)
    if (message != null) map.putString("message", message)
    if (extra != null) map.putString("target", extra)
    try { UIManagerHelper.getEventDispatcherForReactTag(rc, id)?.dispatchEvent(ArEvent(id, map)) } catch (_: Exception) { }
  }

  // ---- lifecycle ----
  override fun onHostResume() {
    resumed = true; glView.onResume()
    if (!cvReady) { cvReady = try { OpenCVLoader.initLocal() } catch (e: Throwable) { false } }
    if (!cvReady) { emit("error", "The tracking engine could not start on this phone."); return }
    emit("starting", "Starting camera")
    prepare()
    startCameraIfReady()
  }

  override fun onHostPause() {
    resumed = false; cameraStarted = false
    try { provider?.unbindAll() } catch (_: Exception) { }
    glView.onPause()
    glView.queueEvent { contents.values.forEach { it.release() }; contents.clear() }
  }

  override fun onHostDestroy() { release() }

  fun release() {
    try { rc.removeLifecycleEventListener(this) } catch (_: Exception) { }
    try { provider?.unbindAll() } catch (_: Exception) { }
    cameraStarted = false
    analysisExecutor.shutdown()
    glView.queueEvent { contents.values.forEach { it.release() }; contents.clear() }
  }

  /** Builds the icon pictures of any tile not built yet (also called when tiles arrive later, e.g. after a gallery card is recognised). */
  private fun ensureTileBitmaps(list: List<ArTarget>) {
    val todo = ArrayList<Pair<String, ArTile>>()
    synchronized(tileRequested) { for (t in list) for (tile in t.tiles) { val k = t.id + ":" + tile.key; if (tileRequested.add(k)) todo.add(Pair(k, tile)) } }
    if (todo.isEmpty()) return
    Thread { for ((k, tile) in todo) { try { tileBitmaps[k] = ArTarget.buildTileBitmap(tile) } catch (_: Throwable) { } } }.start()
  }

  private fun ensureModel(t: ArTarget) {
    val mu = t.modelUrl ?: return
    if (t.modelIsImage) return
    synchronized(modelRequested) { if (!modelRequested.add(t.id)) return }
    Thread {
      val m = GlbModel.load(mu)
      if (m != null) models[t.id] = m else emit("warn", "The 3D model could not be loaded.", t.id)
    }.start()
  }

  // ---- learning the cards ----
  /** Downloads each card's design + QR, builds the tracking picture and learns its image features (off the UI thread). */
  private fun prepare() {
    val key = targetsKey
    if (!cvReady || key.isEmpty() || key == preparedKey || key == preparingKey) return
    preparingKey = key
    val list = targets
    emit("preparing", "Preparing tracking data")
    Thread {
      try {
        val gallery = list.size > 6
        val orb = ORB.create(if (gallery) 700 else 2000, 1.2f, 8, 15, 0, 2, ORB.HARRIS_SCORE, 31, 8)
        val out = ArrayList<RefTarget>()
        val hashes = HashMap<String, BooleanArray>()
        for (t in list) {
          val bmp = ArTarget.buildTargetBitmap(t) ?: continue
          if (!t.id.startsWith("art-") && !t.id.startsWith("street-")) hashes[t.id] = dHash(bmp)
          val rgba = Mat(); Utils.bitmapToMat(bmp, rgba)
          val grayFull = Mat(); Imgproc.cvtColor(rgba, grayFull, Imgproc.COLOR_RGBA2GRAY)
          // the card fills roughly half of the camera picture, so learn it at about that size (long side 480 px)
          val sc = 480.0 / max(grayFull.cols(), grayFull.rows())
          val gray = Mat(); Imgproc.resize(grayFull, gray, org.opencv.core.Size(Math.round(grayFull.cols() * sc).toDouble(), Math.round(grayFull.rows() * sc).toDouble()), 0.0, 0.0, Imgproc.INTER_AREA)
          val kp = MatOfKeyPoint(); val desc = Mat()
          orb.detectAndCompute(gray, Mat(), kp, desc)
          if (desc.empty() || desc.rows() < 20) { emit("warn", "This card picture has too little detail to track.", t.id); continue }
          out.add(RefTarget(t, kp, desc, gray.cols(), gray.rows()))
        }
        // Same rule as the website's Magic Camera (dropLookAlikeCards): cards of ONE client whose pictures look alike are tracked as a single
        // target -- the one the client has set up (own layout, then ad video, then lowest card number). The tracker cannot tell look-alikes
        // apart, so choosing between them while scanning made the screen jump from one card to another.
        val kept = dropLookAlikes(out, hashes)
        dedupeInfo = "hashed ${hashes.size}, dropped ${out.size - kept.size}"
        if (kept.size < out.size) { out.clear(); out.addAll(kept) }
        if (out.isEmpty()) { emit("error", "No card picture could be prepared for tracking."); preparingKey = ""; return@Thread }
        if (gallery) { bigMatcher = BFMatcher.create(Core.NORM_HAMMING, false).also { it.add(out.map { r -> r.desc }) } }
        galleryMode = gallery
        refs = out; preparedKey = key; preparingKey = ""
        emit("scanning", "Point the camera at your card")
        // models of a few cards load now; in a gallery they load when a card is recognised
        for (r in out) ensureModel(r.t) // models are fetched in the background so they are ready when the card is found
      } catch (e: Throwable) { emit("error", e.message ?: "Could not prepare the tracking data."); preparingKey = "" }
    }.start()
  }

  /** 64-bit difference hash of a picture (9x8 greys, each compared with its right neighbour) -- the website's imageHash. */
  private fun dHash(bmp: Bitmap): BooleanArray {
    val sm = Bitmap.createScaledBitmap(bmp, 9, 8, true)
    fun lum(px: Int) = Color.red(px) * 0.3 + Color.green(px) * 0.59 + Color.blue(px) * 0.11
    val bits = BooleanArray(64)
    for (y in 0 until 8) for (x in 0 until 8) bits[y * 8 + x] = lum(sm.getPixel(x, y)) > lum(sm.getPixel(x + 1, y))
    if (sm !== bmp) sm.recycle()
    return bits
  }

  /** How many of two learned pictures' features agree (same artwork, even cropped differently, gives many; different pictures give a handful). */
  private fun featureAgreement(a: RefTarget, b: RefTarget): Int {
    return try {
      val knn = ArrayList<MatOfDMatch>()
      matcher.knnMatch(a.desc, b.desc, knn, 2)
      var n = 0
      for (m in knn) { val d = m.toArray(); if (d.size >= 2 && d[0].distance < 0.75f * d[1].distance) n++ }
      n
    } catch (e: Throwable) { 0 }
  }

  /**
   * Look-alike cards of ONE client are tracked as a single card (the best ranked), like the website. Two cards are look-alikes when their
   * pictures' fingerprints are close (the website's test) OR when their learned features agree strongly (same artwork cropped differently --
   * this is what the camera itself would confuse, whatever the fingerprint says).
   */
  private fun dropLookAlikes(list: List<RefTarget>, hashes: Map<String, BooleanArray>): List<RefTarget> {
    val drop = HashSet<String>()
    val info = StringBuilder()
    val byClient = list.groupBy { it.t.id.substringBeforeLast('-') }.filter { e -> e.value.size > 1 && e.value.all { hashes.containsKey(it.t.id) } }
    for (group in byClient.values) {
      val kept = ArrayList<RefTarget>()
      for (cand in group.sortedBy { it.t.rank }) {
        val h = hashes[cand.t.id]!!
        var twin = false
        for (k in kept) {
          val kh = hashes[k.t.id]!!
          var d = 0; for (i in 0 until 64) if (kh[i] != h[i]) d++
          val agree = if (d <= 18) 0 else featureAgreement(k, cand)
          info.append(k.t.id.takeLast(2)).append('~').append(cand.t.id.takeLast(2)).append(" d").append(d).append(" m").append(agree).append("; ")
          if (d <= 18 || agree >= 40) { twin = true; break }
        }
        if (twin) drop.add(cand.t.id) else kept.add(cand)
      }
    }
    dedupeDetail = info.toString()
    return if (drop.isEmpty()) list else list.filter { it.t.id !in drop }
  }

  // ---- camera ----
  private fun startCameraIfReady() {
    if (!resumed || cameraStarted || !cvReady) return
    val activity = rc.currentActivity as? LifecycleOwner ?: run { emit("error", "Could not open the camera."); return }
    cameraStarted = true
    val future = ProcessCameraProvider.getInstance(rc)
    future.addListener({
      try {
        val p = future.get(); provider = p
        val mainExec = ContextCompat.getMainExecutor(rc)
        val sel = ResolutionSelector.Builder()
          .setAspectRatioStrategy(AspectRatioStrategy(AspectRatio.RATIO_4_3, AspectRatioStrategy.FALLBACK_RULE_AUTO)).build()
        val preview = Preview.Builder().setResolutionSelector(sel).build()
        preview.setSurfaceProvider(previewView.surfaceProvider)
        val analysis = ImageAnalysis.Builder()
          .setResolutionSelector(ResolutionSelector.Builder()
            .setAspectRatioStrategy(AspectRatioStrategy(AspectRatio.RATIO_4_3, AspectRatioStrategy.FALLBACK_RULE_AUTO))
            .setResolutionStrategy(ResolutionStrategy(Size(640, 480), ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER)).build())
          .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST).build()
        analysis.setAnalyzer(analysisExecutor) { img -> track(img) }
        p.unbindAll()
        p.bindToLifecycle(activity, CameraSelector.DEFAULT_BACK_CAMERA, preview, analysis)
      } catch (e: Exception) { cameraStarted = false; emit("error", e.message ?: "Could not open the camera.") }
    }, ContextCompat.getMainExecutor(rc))
  }

  // ---- tracking (analysis thread) ----
  private val orbFrame: ORB by lazy { ORB.create(1200, 1.2f, 8, 15, 0, 2, ORB.HARRIS_SCORE, 31, 8) }
  private val orbFrameGallery: ORB by lazy { ORB.create(700, 1.2f, 8, 15, 0, 2, ORB.HARRIS_SCORE, 31, 8) }
  private var dbgAt = 0L
  private fun debug(text: String) {
    val now = System.currentTimeMillis()
    if (now - dbgAt < 700) return
    dbgAt = now
    val map = Arguments.createMap(); map.putString("state", "debug"); map.putString("message", text)
    try { UIManagerHelper.getEventDispatcherForReactTag(rc, id)?.dispatchEvent(ArEvent(id, map)) } catch (_: Exception) { }
  }
  @Volatile private var dedupeInfo = ""
  @Volatile private var dedupeDetail = ""
  @Volatile private var poseTargetRank = Double.MAX_VALUE
  @Volatile private var dbgGood = 0
  @Volatile private var dbgInl = 0
  private val matcher: BFMatcher by lazy { BFMatcher.create(Core.NORM_HAMMING, false) }

  private fun track(img: ImageProxy) {
    try {
      val w = img.width; val h = img.height
      val plane = img.planes[0]
      val buf = plane.buffer
      val bytes = ByteArray(buf.remaining()); buf.get(bytes)
      val full = Mat(h, plane.rowStride, CvType.CV_8UC1); full.put(0, 0, bytes)
      val gray = full.submat(0, h, 0, w)
      val rot = img.imageInfo.rotationDegrees
      frameRotation = rot
      val up = Mat()
      when (rot) {
        90 -> Core.rotate(gray, up, Core.ROTATE_90_CLOCKWISE)
        180 -> Core.rotate(gray, up, Core.ROTATE_180)
        270 -> Core.rotate(gray, up, Core.ROTATE_90_COUNTERCLOCKWISE)
        else -> gray.copyTo(up)
      }
      upW = up.cols(); upH = up.rows()
      val list = refs
      if (list.isEmpty()) return
      val kp = MatOfKeyPoint(); val desc = Mat()
      (if (galleryMode) orbFrameGallery else orbFrame).detectAndCompute(up, Mat(), kp, desc)
      if (desc.empty() || desc.rows() < 12) { debug("features ${desc.rows()} (too few: plain or blurry picture)"); return }
      val frameKp = kp.toArray()
      dbgGood = 0; dbgInl = 0
      // every card is looked for. Once one is locked it STAYS the shown card (the screen no longer flips between look-alike cards); it
      // only changes when another card clearly matches better for several frames, or when the locked card has been gone for a moment.
      val candidates = if (galleryMode) pickCandidates(desc, list) else list
      val results = ArrayList<Pair<RefTarget, Pair<FloatArray, Int>>>()
      for (r in candidates) { val res = locate(r, frameKp, desc) ?: continue; results.add(Pair(r, res)) }
      debug("features ${desc.rows()}  matches $dbgGood  agree $dbgInl\nshowing ${poseTarget ?: "-"}  |  tracking ${refs.size}: ${refs.joinToString(",") { it.t.id.takeLast(8) }}  |  ${dedupeInfo} ${dedupeDetail}")
      if (results.isNotEmpty()) {
        val now = System.currentTimeMillis()
        val curId = if (now - poseAt < 1500) poseTarget else null
        val best = results.maxByOrNull { it.second.second }!!
        var pick: Pair<RefTarget, Pair<FloatArray, Int>>? = results.firstOrNull { it.first.t.id == curId }
        if (pick == null) {
          if (curId != null && now - poseAt < 700) pick = null // the locked card just dropped out for a moment: wait for it
          else {
            // nothing locked: among near-equal matches take the one listed first (the card that was opened)
            val floor = best.second.second * 0.5
            // a card that was locked a moment ago and dropped out (a blurry frame) must not hand over to a WORSE-ranked look-alike: the better
            // card (customised layout / ad video) is the one the person is holding, so for 4 seconds only equally or better ranked cards may take over
            val keepRank = if (poseTarget != null && now - poseAt < 4000) poseTargetRank else Double.MAX_VALUE
            pick = results.filter { it.second.second >= floor && it.first.t.rank <= keepRank }.minByOrNull { it.first.t.rank }
            switchVotes = 0; switchTo = null
          }
        } else {
          val cur = pick
          // look-alike pictures: a better-ranked card that matches about as well takes over; otherwise only a clearly better match does
          val better = results.filter { it.first.t.rank < cur.first.t.rank && it.second.second >= cur.second.second * 0.5 }.minByOrNull { it.first.t.rank }
          val target = better ?: if (best.first.t.id != cur.first.t.id && best.second.second > cur.second.second * 1.6 + 6 && best.first.t.rank <= cur.first.t.rank) best else null
          if (target == null) { switchVotes = 0; switchTo = null }
          else {
            if (switchTo == target.first.t.id) switchVotes++ else { switchTo = target.first.t.id; switchVotes = 1 }
            if (switchVotes >= 3) { pick = target; switchVotes = 0; switchTo = null }
          }
        }
        if (pick != null) {
          val prev = poseM
          val pose = pick.second.first
          poseM = if (prev != null && poseTarget == pick.first.t.id && now - poseAt < 700) smooth(prev, pose) else pose
          poseAt = now; poseTarget = pick.first.t.id; poseTargetRank = pick.first.t.rank
        }
      }
    } catch (_: Throwable) {
      /* a bad frame must not stop tracking */
    } finally { img.close() }
  }

  /** Gallery: one combined match of the camera picture against every learned picture; the two with the most agreeing features are checked closely. */
  private fun pickCandidates(frameDesc: Mat, list: List<RefTarget>): List<RefTarget> {
    val bm = bigMatcher ?: return list
    val knn = ArrayList<MatOfDMatch>()
    bm.knnMatch(frameDesc, knn, 3)
    val votes = IntArray(list.size)
    // Look-alike cards (same picture) match a feature equally well, so the plain best-vs-second test used to throw those features away and
    // the card that got checked was random. Test against the third best instead and let every near-identical top match vote.
    for (m in knn) {
      val d = m.toArray()
      if (d.size < 3) { if (d.size == 2 && d[0].distance < 0.75f * d[1].distance && d[0].imgIdx in votes.indices) votes[d[0].imgIdx]++; continue }
      if (d[0].distance >= 0.75f * d[2].distance) continue
      for (k in 0..1) if (k == 0 || d[k].distance <= d[0].distance * 1.05f + 1f) { if (d[k].imgIdx in votes.indices) votes[d[k].imgIdx]++ }
    }
    return votes.indices.filter { votes[it] >= 6 }.sortedByDescending { votes[it] }.take(6).map { list[it] }
  }

  private fun smooth(a: FloatArray, b: FloatArray): FloatArray = FloatArray(16) { a[it] * 0.4f + b[it] * 0.6f }

  /** Finds the card in this frame; returns its pose (object -> camera, GL column-major) or null. */
  private fun locate(r: RefTarget, frameKp: Array<org.opencv.core.KeyPoint>, frameDesc: Mat): Pair<FloatArray, Int>? {
    val knn = ArrayList<MatOfDMatch>()
    matcher.knnMatch(r.desc, frameDesc, knn, 2)
    val refPts = r.kp.toArray()
    val src = ArrayList<Point>(); val dst = ArrayList<Point>()
    for (m in knn) {
      val d = m.toArray()
      if (d.size < 2 || d[0].distance >= 0.8f * d[1].distance) continue
      src.add(refPts[d[0].queryIdx].pt); dst.add(frameKp[d[0].trainIdx].pt)
    }
    if (src.size > dbgGood) dbgGood = src.size
    if (src.size < 8) return null
    val mask = Mat()
    val hMat = Calib3d.findHomography(MatOfPoint2f().also { it.fromList(src) }, MatOfPoint2f().also { it.fromList(dst) }, Calib3d.RANSAC, 4.0, mask)
    if (hMat.empty()) return null
    val inliers = Core.countNonZero(mask)
    if (inliers > dbgInl) dbgInl = inliers
    if (inliers < 8) return null
    val refCorners = MatOfPoint2f(Point(0.0, 0.0), Point(r.w.toDouble(), 0.0), Point(r.w.toDouble(), r.h.toDouble()), Point(0.0, r.h.toDouble()))
    val img = MatOfPoint2f()
    Core.perspectiveTransform(refCorners, img, hMat)
    val q = img.toArray()
    if (!convexAndSane(q)) return null
    val hh = 0.5 / r.aspect
    val obj = MatOfPoint3f(Point3(-0.5, -hh, 0.0), Point3(0.5, -hh, 0.0), Point3(0.5, hh, 0.0), Point3(-0.5, hh, 0.0))
    val f = max(upW, upH) / (2.0 * tan(Math.toRadians(32.5)))
    val k = Mat.eye(3, 3, CvType.CV_64F); k.put(0, 0, f); k.put(1, 1, f); k.put(0, 2, upW / 2.0); k.put(1, 2, upH / 2.0)
    val rvec = Mat(); val tvec = Mat()
    if (!Calib3d.solvePnP(obj, img, k, MatOfDouble(), rvec, tvec, false, Calib3d.SOLVEPNP_IPPE)) return null
    val rm = Mat(); Calib3d.Rodrigues(rvec, rm)
    val t = DoubleArray(3); tvec.get(0, 0, t)
    if (t[2] <= 0.0) return null
    val m = FloatArray(16)
    for (row in 0..2) {
      val sign = if (row == 0) 1f else -1f // OpenCV camera (y down, z forward) -> GL camera (y up, z back)
      for (col in 0..2) m[col * 4 + row] = sign * rm.get(row, col)[0].toFloat()
      m[12 + row] = sign * t[row].toFloat()
    }
    m[15] = 1f
    return Pair(m, inliers)
  }

  private fun convexAndSane(q: Array<Point>): Boolean {
    if (q.size != 4) return false
    var sign = 0
    for (i in 0..3) {
      val a = q[i]; val b = q[(i + 1) % 4]; val c = q[(i + 2) % 4]
      val cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x)
      val s = if (cross > 0) 1 else -1
      if (sign == 0) sign = s else if (s != sign) return false
    }
    var area = 0.0
    for (i in 0..3) { val a = q[i]; val b = q[(i + 1) % 4]; area += a.x * b.y - b.x * a.y }
    area = abs(area) / 2.0
    val frameArea = (upW * upH).toDouble()
    return area > frameArea * 0.01 && area < frameArea * 4.0
  }

  // ---- GL ----
  override fun onSurfaceCreated(gl: GL10?, config: EGLConfig?) {
    GLES20.glClearColor(0f, 0f, 0f, 0f)
    ctProg = program(CT_VS, CT_FS)
    ctPos = GLES20.glGetAttribLocation(ctProg, "aPos"); ctUv = GLES20.glGetAttribLocation(ctProg, "aUv")
    ctMvp = GLES20.glGetUniformLocation(ctProg, "uMvp"); ctTex = GLES20.glGetUniformLocation(ctProg, "uTex")
    tileProg = program(TILE_VS, TILE_FS)
    tilePos = GLES20.glGetAttribLocation(tileProg, "aPos"); tileUv = GLES20.glGetAttribLocation(tileProg, "aUv")
    tileMvp = GLES20.glGetUniformLocation(tileProg, "uMvp"); tileSampler = GLES20.glGetUniformLocation(tileProg, "uTex")
    mdProg = program(MD_VS, MD_FS)
    mdPos = GLES20.glGetAttribLocation(mdProg, "aPos"); mdNor = GLES20.glGetAttribLocation(mdProg, "aNor"); mdUv = GLES20.glGetAttribLocation(mdProg, "aUv")
    mdMvp = GLES20.glGetUniformLocation(mdProg, "uMvp"); mdMv = GLES20.glGetUniformLocation(mdProg, "uMv"); mdTex = GLES20.glGetUniformLocation(mdProg, "uTex")
    mdColor = GLES20.glGetUniformLocation(mdProg, "uColor"); mdUseTex = GLES20.glGetUniformLocation(mdProg, "uUseTex")
    tileTex.clear()
    contents.clear()
    surfaceReady = true
  }

  override fun onSurfaceChanged(gl: GL10?, width: Int, height: Int) { GLES20.glViewport(0, 0, width, height); vw = width; vh = height }

  private val projM = FloatArray(16); private val modelM = FloatArray(16); private val tmpM = FloatArray(16)
  private val mvpM = FloatArray(16); private val posM = FloatArray(16)
  private val bgVerts: FloatBuffer = floatBuf(FloatArray(8)); private val bgUvs: FloatBuffer = floatBuf(FloatArray(8))

  override fun onDrawFrame(gl: GL10?) {
    GLES20.glClear(GLES20.GL_COLOR_BUFFER_BIT or GLES20.GL_DEPTH_BUFFER_BIT)
    val iw = upW; val ih = upH
    if (iw == 0 || ih == 0 || vw == 0) return
    // the camera picture fills the view (centre-cropped); the same mapping places the 3D content on top of it
    val s = max(vw.toFloat() / iw, vh.toFloat() / ih)
    val ox = (vw - iw * s) / 2f; val oy = (vh - ih * s) / 2f
    val now = System.currentTimeMillis()
    val pose = poseM; val tid = poseTarget
    val t = targets.firstOrNull { it.id == tid }
    val ref = refs.firstOrNull { it.t.id == tid }
    // Magic Camera: the card's video has SOUND while that card is in view, and goes quiet the moment it is not (the advertisement stays silent)
    val audibleId = if (pose != null && t != null && ref != null && now - poseAt <= 900 && t.rawImage) t.id else null
    for ((k, c) in contents) c.setAudible(c.soundCapable && audibleId != null && (k == audibleId || k.startsWith(audibleId + "#ov")))
    if (pose == null || t == null || ref == null || now - poseAt > 900) {
      if (announced && now - seenAt > 1200) { announced = false; emit("scanning", "Point the camera at your card") }
      return
    }
    seenAt = now
    if (!announced || announcedId != t.id) { announced = true; announcedId = t.id; adStart[t.id] = now; ensureModel(t); emit("tracking", "Card found", t.id) }
    projection(iw, ih, s, ox, oy)
    GLES20.glDisable(GLES20.GL_BLEND)
    drawContent(t, ref.aspect, pose)
    drawOverlays(t, ref.aspect, pose)
    drawAd(t, ref.aspect, pose)
    drawTiles(t, ref.aspect, pose)
    drawModel(t, ref.aspect, pose)
  }

  private fun drawBackground(iw: Int, ih: Int, s: Float, ox: Float, oy: Float) {
    val x0 = 2f * ox / vw - 1f; val x1 = 2f * (ox + iw * s) / vw - 1f
    val yT = 1f - 2f * oy / vh; val yB = 1f - 2f * (oy + ih * s) / vh
    // corners: top-left, top-right, bottom-left, bottom-right of the upright picture
    val corners = arrayOf(floatArrayOf(0f, 0f), floatArrayOf(1f, 0f), floatArrayOf(0f, 1f), floatArrayOf(1f, 1f))
    val pos = floatArrayOf(x0, yT, x1, yT, x0, yB, x1, yB)
    val rot = if (previewRotation >= 0) previewRotation else frameRotation
    val uv = FloatArray(8)
    for (i in 0..3) {
      val u = corners[i][0]; val v = corners[i][1]
      // upright (u,v) -> sensor image (a right, b down)
      val a: Float; val b: Float
      when (rot) { 90 -> { a = v; b = 1f - u }; 180 -> { a = 1f - u; b = 1f - v }; 270 -> { a = 1f - v; b = u }; else -> { a = u; b = v } }
      val inV = floatArrayOf(a, 1f - b, 0f, 1f); val outV = FloatArray(4)
      Matrix.multiplyMV(outV, 0, bgStM, 0, inV, 0)
      uv[i * 2] = outV[0]; uv[i * 2 + 1] = outV[1]
    }
    bgVerts.position(0); bgVerts.put(pos); bgVerts.position(0)
    bgUvs.position(0); bgUvs.put(uv); bgUvs.position(0)
    GLES20.glDisable(GLES20.GL_DEPTH_TEST)
    GLES20.glUseProgram(bgProg)
    GLES20.glActiveTexture(GLES20.GL_TEXTURE0)
    GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, bgTex)
    GLES20.glVertexAttribPointer(bgPos, 2, GLES20.GL_FLOAT, false, 0, bgVerts)
    GLES20.glVertexAttribPointer(bgUv, 2, GLES20.GL_FLOAT, false, 0, bgUvs)
    GLES20.glEnableVertexAttribArray(bgPos); GLES20.glEnableVertexAttribArray(bgUv)
    GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4)
    GLES20.glDisableVertexAttribArray(bgPos); GLES20.glDisableVertexAttribArray(bgUv)
  }

  /** Camera intrinsics (same ones the tracker used) mapped through the centre-crop into the view's clip space. */
  private fun projection(iw: Int, ih: Int, s: Float, ox: Float, oy: Float) {
    val f = (max(iw, ih) / (2.0 * tan(Math.toRadians(32.5)))).toFloat()
    val cx = iw / 2f; val cy = ih / 2f
    val a = (2f * s * cx + 2f * ox) / vw - 1f
    val b = 1f - 2f * (s * cy + oy) / vh
    val n = 0.01f; val fr = 20f
    java.util.Arrays.fill(projM, 0f)
    projM[0] = 2f * s * f / vw
    projM[8] = -a
    projM[5] = 2f * s * f / vh
    projM[9] = -b
    projM[10] = -(fr + n) / (fr - n); projM[14] = -2f * fr * n / (fr - n)
    projM[11] = -1f
  }

  private fun drawContent(t: ArTarget, aspect: Float, pose: FloatArray) {
    if (t.contentUrl == null) return
    val c = contents.getOrPut(t.id) { Content(t.id, t.contentUrl!!, t.contentIsVideo, t.rawImage).also { it.start() } }
    if (!c.updateFrame()) return
    // marker space: 1 = card width, x right, y DOWN, z into the card (so "raised toward the viewer" is -z)
    val cx = if (t.fullCard) 0f else (t.videoX / 100.0 - 0.5).toFloat()
    val cy = if (t.fullCard) 0f else ((t.videoY / 100.0 - 0.5) / aspect).toFloat()
    val cz = if (t.fullCard) -0.002f else -(t.videoZ / 100.0 * 0.3).toFloat() - 0.002f
    val hw = if (t.fullCard) 0.5f else 0.15f * t.videoScaleX.toFloat() / 2f
    val hh = if (t.fullCard) 0.5f / aspect else (0.15f / aspect) * t.videoScaleY.toFloat() / 2f
    System.arraycopy(pose, 0, modelM, 0, 16)
    Matrix.multiplyMM(tmpM, 0, projM, 0, modelM, 0)
    Matrix.setIdentityM(posM, 0); Matrix.translateM(posM, 0, cx, cy, cz)
    Matrix.multiplyMM(mvpM, 0, tmpM, 0, posM, 0)
    val verts = floatBuf(floatArrayOf(-hw, -hh, 0f, hw, -hh, 0f, -hw, hh, 0f, hw, hh, 0f))
    val x0 = t.cropX.toFloat(); val x1 = (t.cropX + t.cropW).toFloat(); val yT = 1f - t.cropY.toFloat(); val yB = 1f - (t.cropY + t.cropH).toFloat()
    val uvs = floatBuf(if (t.fullCard) floatArrayOf(x0, yT, x1, yT, x0, yB, x1, yB) else floatArrayOf(0f, 1f, 1f, 1f, 0f, 0f, 1f, 0f))
    GLES20.glDisable(GLES20.GL_CULL_FACE); GLES20.glDisable(GLES20.GL_DEPTH_TEST)
    GLES20.glUseProgram(ctProg)
    GLES20.glActiveTexture(GLES20.GL_TEXTURE0)
    GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, c.texId)
    GLES20.glUniformMatrix4fv(ctMvp, 1, false, mvpM, 0)
    GLES20.glUniformMatrix4fv(ctTex, 1, false, c.texMatrix, 0)
    GLES20.glVertexAttribPointer(ctPos, 3, GLES20.GL_FLOAT, false, 0, verts)
    GLES20.glVertexAttribPointer(ctUv, 2, GLES20.GL_FLOAT, false, 0, uvs)
    GLES20.glEnableVertexAttribArray(ctPos); GLES20.glEnableVertexAttribArray(ctUv)
    GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4)
    GLES20.glDisableVertexAttribArray(ctPos); GLES20.glDisableVertexAttribArray(ctUv)
  }

  private fun placeMvp(pose: FloatArray, tx: Float, ty: Float, tz: Float) {
    System.arraycopy(pose, 0, modelM, 0, 16)
    Matrix.multiplyMM(tmpM, 0, projM, 0, modelM, 0)
    Matrix.setIdentityM(posM, 0); Matrix.translateM(posM, 0, tx, ty, tz)
    Matrix.multiplyMM(mvpM, 0, tmpM, 0, posM, 0)
  }

  private fun drawExternal(c: Content, hw: Float, hh: Float, uv: FloatArray) {
    quadVerts.position(0); quadVerts.put(floatArrayOf(-hw, -hh, 0f, hw, -hh, 0f, -hw, hh, 0f, hw, hh, 0f)); quadVerts.position(0)
    quadUvs.position(0); quadUvs.put(uv); quadUvs.position(0)
    GLES20.glDisable(GLES20.GL_CULL_FACE); GLES20.glDisable(GLES20.GL_DEPTH_TEST)
    GLES20.glUseProgram(ctProg)
    GLES20.glActiveTexture(GLES20.GL_TEXTURE0)
    GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, c.texId)
    GLES20.glUniformMatrix4fv(ctMvp, 1, false, mvpM, 0)
    GLES20.glUniformMatrix4fv(ctTex, 1, false, c.texMatrix, 0)
    GLES20.glVertexAttribPointer(ctPos, 3, GLES20.GL_FLOAT, false, 0, quadVerts)
    GLES20.glVertexAttribPointer(ctUv, 2, GLES20.GL_FLOAT, false, 0, quadUvs)
    GLES20.glEnableVertexAttribArray(ctPos); GLES20.glEnableVertexAttribArray(ctUv)
    GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4)
    GLES20.glDisableVertexAttribArray(ctPos); GLES20.glDisableVertexAttribArray(ctUv)
  }

  /** Magic Art / Street Art: each overlay video covers its rectangle of the picture. */
  private fun drawOverlays(t: ArTarget, aspect: Float, pose: FloatArray) {
    for ((i, o) in t.overlays.withIndex()) {
      val c = contents.getOrPut(t.id + "#ov" + i) { Content(t.id + "#ov" + i, o.url, true, true).also { it.start() } }
      if (!c.updateFrame()) continue
      val cx = ((o.x + o.w / 2.0) / 100.0 - 0.5).toFloat()
      val cy = (((o.y + o.h / 2.0) / 100.0 - 0.5) / aspect).toFloat()
      val hw = (o.w / 200.0).toFloat(); val hh = (o.h / 100.0 / 2.0 / aspect).toFloat()
      placeMvp(pose, cx, cy, -0.002f - i * 0.0005f)
      val x0 = o.cropX.toFloat(); val x1 = (o.cropX + o.cropW).toFloat(); val yT = 1f - o.cropY.toFloat(); val yB = 1f - (o.cropY + o.cropH).toFloat()
      drawExternal(c, hw, hh, floatArrayOf(x0, yT, x1, yT, x0, yB, x1, yB))
    }
  }

  /** Magic Camera: the advertisement video that sits beside the card, placed from the saved layout. */
  private fun drawAd(t: ArTarget, aspect: Float, pose: FloatArray) {
    val url = t.adUrl ?: return
    val c = contents.getOrPut(t.id + "#ad") { Content(t.id + "#ad", url, true).also { it.start() } }
    if (!c.updateFrame()) return
    val fullH = 1f / aspect
    val adW = (t.adW / 100.0).toFloat()
    val ratio = if (c.vidW > 0 && c.vidH > 0) c.vidH.toFloat() / c.vidW else 9f / 16f
    val adH = if (t.adH >= 0) (t.adH / 100.0).toFloat() * fullH else Math.min(adW * ratio, fullH)
    val cx = (t.adX / 100.0 - 0.5).toFloat() + adW / 2f
    val cyUp = ((0.5 - t.adY / 100.0) * fullH).toFloat() - adH / 2f
    // opens like the website: a short pause, then it slides out from its left edge once (ease-out), and stays open
    val started = adStart[t.id] ?: System.currentTimeMillis().also { adStart[t.id] = it }
    val p = ((System.currentTimeMillis() - started - 400) / 1100f).coerceIn(0f, 1f)
    val eased = (1f - Math.pow(1.0 - p.toDouble(), 3.0).toFloat()).coerceAtLeast(0.0001f)
    placeMvp(pose, cx, -cyUp, -0.003f)
    if (t.adRot != 0.0) Matrix.rotateM(mvpM, 0, t.adRot.toFloat(), 0f, 0f, 1f) // clockwise on screen
    Matrix.translateM(mvpM, 0, -adW / 2f + adW / 2f * eased, 0f, 0f)
    drawExternal(c, adW / 2f * eased, adH / 2f, floatArrayOf(0f, 1f, 1f, 1f, 0f, 0f, 1f, 0f))
  }

  /** The round icon buttons (Call, Portfolio, ...) floating on the card; their screen areas are remembered so a tap can find them. */
  private fun drawTiles(t: ArTarget, aspect: Float, pose: FloatArray) {
    if (t.tiles.isEmpty()) return
    val found = ArrayList<TileHit>()
    GLES20.glEnable(GLES20.GL_BLEND); GLES20.glBlendFunc(GLES20.GL_ONE, GLES20.GL_ONE_MINUS_SRC_ALPHA)
    GLES20.glDisable(GLES20.GL_CULL_FACE); GLES20.glDisable(GLES20.GL_DEPTH_TEST)
    GLES20.glUseProgram(tileProg)
    for (tile in t.tiles) {
      val key = t.id + ":" + tile.key
      var tex = tileTex[key]
      if (tex == null) {
        val bmp = tileBitmaps[key] ?: continue
        val ids = IntArray(1); GLES20.glGenTextures(1, ids, 0); tex = ids[0]
        GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, tex)
        GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_MIN_FILTER, GLES20.GL_LINEAR)
        GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_MAG_FILTER, GLES20.GL_LINEAR)
        GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_WRAP_S, GLES20.GL_CLAMP_TO_EDGE)
        GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_WRAP_T, GLES20.GL_CLAMP_TO_EDGE)
        GLUtils.texImage2D(GLES20.GL_TEXTURE_2D, 0, bmp, 0)
        tileAspect[key] = bmp.width.toFloat() / bmp.height.toFloat()
        tileTex[key] = tex; tileBitmaps.remove(key)
      }
      val icon = tile.iconUrl != null
      val themed = tile.theme != null
      val hh = (if (themed) (if (tile.theme == "classic") 0.085f else 0.13f) else if (icon) 0.13f else 0.1f) / 2f * tile.scale.toFloat()
      val hw = if (themed) hh * (tileAspect[key] ?: 1f) else (if (icon) 0.13f else 0.3f) / 2f * tile.scale.toFloat()
      val lx = (tile.x / 100.0 - 0.5).toFloat()
      val ly = ((tile.y / 100.0 - 0.5) / aspect).toFloat()
      val lz = -(tile.z / 100.0 * 0.3).toFloat() - 0.03f // floats a little above the card, toward the viewer
      placeMvp(pose, lx, ly, lz)
      quadVerts.position(0); quadVerts.put(floatArrayOf(-hw, -hh, 0f, hw, -hh, 0f, -hw, hh, 0f, hw, hh, 0f)); quadVerts.position(0)
      quadUvs.position(0); quadUvs.put(floatArrayOf(0f, 0f, 1f, 0f, 0f, 1f, 1f, 1f)); quadUvs.position(0)
      GLES20.glActiveTexture(GLES20.GL_TEXTURE0)
      GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, tex)
      GLES20.glUniformMatrix4fv(tileMvp, 1, false, mvpM, 0)
      GLES20.glUniform1i(tileSampler, 0)
      GLES20.glVertexAttribPointer(tilePos, 3, GLES20.GL_FLOAT, false, 0, quadVerts)
      GLES20.glVertexAttribPointer(tileUv, 2, GLES20.GL_FLOAT, false, 0, quadUvs)
      GLES20.glEnableVertexAttribArray(tilePos); GLES20.glEnableVertexAttribArray(tileUv)
      GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4)
      GLES20.glDisableVertexAttribArray(tilePos); GLES20.glDisableVertexAttribArray(tileUv)
      // where this tile is on the screen (view pixels), for taps
      val o = FloatArray(4); val a = FloatArray(4); val b2 = FloatArray(4)
      Matrix.multiplyMV(o, 0, mvpM, 0, floatArrayOf(0f, 0f, 0f, 1f), 0)
      Matrix.multiplyMV(a, 0, mvpM, 0, floatArrayOf(hw, 0f, 0f, 1f), 0)
      Matrix.multiplyMV(b2, 0, mvpM, 0, floatArrayOf(0f, hh, 0f, 1f), 0)
      if (o[3] > 0f && a[3] > 0f && b2[3] > 0f) {
        val cxp = (o[0] / o[3] + 1f) / 2f * vw; val cyp = (1f - o[1] / o[3]) / 2f * vh
        val hwp = abs((a[0] / a[3] + 1f) / 2f * vw - cxp); val hhp = abs((1f - b2[1] / b2[3]) / 2f * vh - cyp)
        found.add(TileHit(tile.key, t.id, cxp, cyp, max(hwp, hhp * 0.6f), max(hhp, hwp * 0.6f)))
      }
    }
    hits = found
    GLES20.glDisable(GLES20.GL_BLEND)
  }

  /** The client's 3D model (.glb) standing on the card, or their model picture; turned and resized by touch. */
  private fun drawModel(t: ArTarget, aspect: Float, pose: FloatArray) {
    val mx = (t.modelX / 100.0 - 0.5).toFloat()
    val my = ((t.modelY / 100.0 - 0.5) / aspect).toFloat()
    val mz = -(t.modelZ / 100.0 * 0.3).toFloat()
    if (t.modelIsImage) {
      val url = t.modelUrl ?: return
      val c = contents.getOrPut(t.id + "#model") { Content(t.id + "#model", url, false).also { it.start() } }
      if (!c.updateFrame()) return
      val w = 0.25f * t.modelScale.toFloat() * modelPinch
      val h = if (c.imgW > 0) w * c.imgH / c.imgW else w
      placeMvp(pose, mx, my, mz - 0.01f)
      drawExternal(c, w / 2f, h / 2f, floatArrayOf(0f, 1f, 1f, 1f, 0f, 0f, 1f, 0f))
      return
    }
    val m = models[t.id] ?: return
    // glTF is y-up facing +z; the card frame here is y-down with z into the card, so flip once (a proper 180-degree turn about x)
    System.arraycopy(pose, 0, modelM, 0, 16)
    Matrix.translateM(modelM, 0, mx, my, mz)
    Matrix.scaleM(modelM, 0, 1f, -1f, -1f)
    Matrix.rotateM(modelM, 0, modelYaw, 0f, 1f, 0f)
    Matrix.rotateM(modelM, 0, t.modelRotY.toFloat(), 0f, 1f, 0f)
    Matrix.rotateM(modelM, 0, t.modelRotX.toFloat(), 1f, 0f, 0f)
    Matrix.rotateM(modelM, 0, t.modelRotZ.toFloat(), 0f, 0f, 1f)
    val k = 0.25f / m.maxDim * t.modelScale.toFloat() * modelPinch
    Matrix.scaleM(modelM, 0, k, k, k)
    Matrix.multiplyMM(mvpM, 0, projM, 0, modelM, 0)
    GLES20.glEnable(GLES20.GL_DEPTH_TEST); GLES20.glDepthFunc(GLES20.GL_LEQUAL); GLES20.glDisable(GLES20.GL_CULL_FACE)
    GLES20.glClear(GLES20.GL_DEPTH_BUFFER_BIT)
    GLES20.glUseProgram(mdProg)
    if (m.animated || m.hasSkin) m.update((System.currentTimeMillis() - t0) / 1000f)
    val nodeMv = FloatArray(16); val nodeMvp = FloatArray(16)
    for (mesh in m.prims) {
      mesh.ensureTexture()
      if (mesh.skin >= 0) { System.arraycopy(modelM, 0, nodeMv, 0, 16) } else Matrix.multiplyMM(nodeMv, 0, modelM, 0, m.nodeWorld(mesh.node), 0)
      Matrix.multiplyMM(nodeMvp, 0, projM, 0, nodeMv, 0)
      GLES20.glUniformMatrix4fv(mdMvp, 1, false, nodeMvp, 0)
      GLES20.glUniformMatrix4fv(mdMv, 1, false, nodeMv, 0)
      GLES20.glUniform4fv(mdColor, 1, mesh.color, 0)
      if (mesh.tex != 0) {
        GLES20.glActiveTexture(GLES20.GL_TEXTURE0); GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, mesh.tex)
        GLES20.glUniform1i(mdTex, 0); GLES20.glUniform1f(mdUseTex, 1f)
      } else GLES20.glUniform1f(mdUseTex, 0f)
      mesh.buf.position(0); GLES20.glVertexAttribPointer(mdPos, 3, GLES20.GL_FLOAT, false, 32, mesh.buf)
      mesh.buf.position(3); GLES20.glVertexAttribPointer(mdNor, 3, GLES20.GL_FLOAT, false, 32, mesh.buf)
      mesh.buf.position(6); GLES20.glVertexAttribPointer(mdUv, 2, GLES20.GL_FLOAT, false, 32, mesh.buf)
      GLES20.glEnableVertexAttribArray(mdPos); GLES20.glEnableVertexAttribArray(mdNor); GLES20.glEnableVertexAttribArray(mdUv)
      GLES20.glDrawArrays(GLES20.GL_TRIANGLES, 0, mesh.count)
      GLES20.glDisableVertexAttribArray(mdPos); GLES20.glDisableVertexAttribArray(mdNor); GLES20.glDisableVertexAttribArray(mdUv)
    }
    GLES20.glDisable(GLES20.GL_DEPTH_TEST)
  }

  // ---- touch: tap an icon, drag to turn the model, pinch to resize it ----
  private var downX = 0f; private var downY = 0f; private var downAt = 0L; private var lastX = 0f; private var lastPinch = 0f; private var moved = false
  override fun onTouchEvent(e: MotionEvent): Boolean {
    when (e.actionMasked) {
      MotionEvent.ACTION_DOWN -> { downX = e.x; downY = e.y; downAt = System.currentTimeMillis(); lastX = e.x; moved = false; lastPinch = 0f }
      MotionEvent.ACTION_POINTER_DOWN -> { moved = true; lastPinch = pinchDist(e) }
      MotionEvent.ACTION_MOVE -> {
        if (e.pointerCount >= 2) {
          val d = pinchDist(e)
          if (lastPinch > 0f && d > 0f) modelPinch = (modelPinch * d / lastPinch).coerceIn(0.3f, 4f)
          lastPinch = d
        } else {
          if (abs(e.x - downX) > 16f || abs(e.y - downY) > 16f) moved = true
          if (moved) modelYaw += (e.x - lastX) * 0.5f
          lastX = e.x
        }
      }
      MotionEvent.ACTION_UP -> if (!moved && System.currentTimeMillis() - downAt < 500) tapAt(e.x, e.y)
    }
    return true
  }
  private fun pinchDist(e: MotionEvent): Float { val dx = e.getX(0) - e.getX(1); val dy = e.getY(0) - e.getY(1); return Math.sqrt((dx * dx + dy * dy).toDouble()).toFloat() }
  private fun tapAt(x: Float, y: Float) {
    val hit = hits.firstOrNull { abs(x - it.cx) <= it.hw * 1.25f && abs(y - it.cy) <= it.hh * 1.25f } ?: return
    val map = Arguments.createMap(); map.putString("state", "tile"); map.putString("message", hit.key); map.putString("target", hit.target)
    try { UIManagerHelper.getEventDispatcherForReactTag(rc, id)?.dispatchEvent(ArEvent(id, map)) } catch (_: Exception) { }
  }

  /** The ad video (or banner picture) shown on one card: decoded into an external texture the renderer samples. */
  private inner class Content(val key: String, val url: String, val isVideo: Boolean, val soundCapable: Boolean = false) {
    @Volatile private var audible = false
    fun setAudible(on: Boolean) {
      if (on == audible) return
      audible = on
      applyVolume()
    }
    private fun applyVolume() {
      try { player?.setVolume(if (audible) 1f else 0f, if (audible) 1f else 0f) } catch (_: Exception) { }
    }
    @Volatile var vidW = 0
    @Volatile var vidH = 0
    @Volatile var imgW = 0
    @Volatile var imgH = 0
    var texId = 0
    val texMatrix = FloatArray(16).also { Matrix.setIdentityM(it, 0) }
    private var st: SurfaceTexture? = null
    private var surface: Surface? = null
    private var player: MediaPlayer? = null
    @Volatile private var frameReady = false
    private var hasFrame = false

    fun start() {
      val tex = IntArray(1); GLES20.glGenTextures(1, tex, 0); texId = tex[0]
      GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, texId)
      GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_MIN_FILTER, GLES20.GL_LINEAR)
      GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_MAG_FILTER, GLES20.GL_LINEAR)
      GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_WRAP_S, GLES20.GL_CLAMP_TO_EDGE)
      GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_WRAP_T, GLES20.GL_CLAMP_TO_EDGE)
      val s = SurfaceTexture(texId); st = s
      s.setOnFrameAvailableListener { frameReady = true }
      val sf = Surface(s); surface = sf
      if (isVideo) {
        try {
          val mp = MediaPlayer(); player = mp
          if (soundCapable) mp.setAudioAttributes(android.media.AudioAttributes.Builder().setUsage(android.media.AudioAttributes.USAGE_MEDIA).setContentType(android.media.AudioAttributes.CONTENT_TYPE_MOVIE).build())
          mp.setSurface(sf); mp.setDataSource(url); mp.isLooping = true; mp.setVolume(0f, 0f)
          mp.setOnPreparedListener {
            // the volume is set again once the video is ready: some phones ignore it while the player is still preparing
            applyVolume()
            it.start()
            applyVolume()
            if (soundCapable) {
              try {
                val hasAudio = it.trackInfo.any { ti -> ti.trackType == MediaPlayer.TrackInfo.MEDIA_TRACK_TYPE_AUDIO }
                if (!hasAudio) emit("warn", "This card's video has no sound track.", key)
              } catch (_: Exception) { }
            }
          }
          mp.setOnCompletionListener { try { it.seekTo(0); it.start() } catch (_: Exception) { } } // plays again and again even where looping is dropped
          mp.setOnVideoSizeChangedListener { _, w, h -> vidW = w; vidH = h }
          mp.setOnErrorListener { _, _, _ -> emit("warn", "The AR video could not be played.", key); true }
          mp.prepareAsync()
        } catch (e: Exception) { emit("warn", "The AR video could not be played.", key) }
      } else {
        Thread {
          val bmp = ArTarget.downloadBitmap(url)
          if (bmp == null) { emit("warn", "The AR banner picture could not be loaded.", key); return@Thread }
          paintBitmap(bmp)
        }.start()
      }
    }

    private fun paintBitmap(bmp: Bitmap) {
      try {
        val s = st ?: return; val sf = surface ?: return
        imgW = bmp.width; imgH = bmp.height
        s.setDefaultBufferSize(bmp.width, bmp.height)
        val canvas = sf.lockCanvas(null)
        canvas.drawBitmap(bmp, 0f, 0f, null)
        sf.unlockCanvasAndPost(canvas)
      } catch (_: Exception) { }
    }

    /** Pulls the newest decoded frame into the texture; false until there is something to show. */
    fun updateFrame(): Boolean {
      val s = st ?: return false
      if (frameReady) { frameReady = false; try { s.updateTexImage(); s.getTransformMatrix(texMatrix); hasFrame = true } catch (_: Exception) { } }
      return hasFrame
    }

    fun release() {
      try { player?.release() } catch (_: Exception) { }
      try { surface?.release() } catch (_: Exception) { }
      try { st?.release() } catch (_: Exception) { }
      player = null; surface = null; st = null
    }
  }

  companion object {
    private fun floatBuf(a: FloatArray): FloatBuffer =
      ByteBuffer.allocateDirect(a.size * 4).order(ByteOrder.nativeOrder()).asFloatBuffer().also { it.put(a); it.position(0) }

    private fun program(vs: String, fs: String): Int {
      fun sh(type: Int, src: String): Int { val s = GLES20.glCreateShader(type); GLES20.glShaderSource(s, src); GLES20.glCompileShader(s); return s }
      val p = GLES20.glCreateProgram()
      GLES20.glAttachShader(p, sh(GLES20.GL_VERTEX_SHADER, vs)); GLES20.glAttachShader(p, sh(GLES20.GL_FRAGMENT_SHADER, fs))
      GLES20.glLinkProgram(p); return p
    }

    private const val BG_VS = "attribute vec4 aPos; attribute vec2 aUv; varying vec2 vUv; void main(){ gl_Position = aPos; vUv = aUv; }"
    private const val BG_FS = "#extension GL_OES_EGL_image_external : require\nprecision mediump float; varying vec2 vUv; uniform samplerExternalOES uSampler; void main(){ gl_FragColor = texture2D(uSampler, vUv); }"
    private const val TILE_VS = "uniform mat4 uMvp; attribute vec3 aPos; attribute vec2 aUv; varying vec2 vUv; void main(){ gl_Position = uMvp * vec4(aPos, 1.0); vUv = aUv; }"
    private const val TILE_FS = "precision mediump float; varying vec2 vUv; uniform sampler2D uTex; void main(){ gl_FragColor = texture2D(uTex, vUv); }"
    private const val MD_VS = "uniform mat4 uMvp; uniform mat4 uMv; attribute vec3 aPos; attribute vec3 aNor; attribute vec2 aUv; varying vec2 vUv; varying vec3 vN; void main(){ gl_Position = uMvp * vec4(aPos, 1.0); vUv = aUv; vN = (uMv * vec4(aNor, 0.0)).xyz; }"
    private const val MD_FS = "precision mediump float; varying vec2 vUv; varying vec3 vN; uniform sampler2D uTex; uniform vec4 uColor; uniform float uUseTex; void main(){ vec4 c = uColor; if (uUseTex > 0.5) c *= texture2D(uTex, vUv); float l = abs(dot(normalize(vN), normalize(vec3(0.3, 0.5, 0.8)))) * 0.55 + 0.5; gl_FragColor = vec4(c.rgb * l, c.a); }"
    private const val CT_VS = "uniform mat4 uMvp; uniform mat4 uTex; attribute vec3 aPos; attribute vec2 aUv; varying vec2 vUv; void main(){ gl_Position = uMvp * vec4(aPos, 1.0); vUv = (uTex * vec4(aUv, 0.0, 1.0)).xy; }"
    private const val CT_FS = "#extension GL_OES_EGL_image_external : require\nprecision mediump float; varying vec2 vUv; uniform samplerExternalOES uSampler; void main(){ gl_FragColor = texture2D(uSampler, vUv); }"
  }
}
