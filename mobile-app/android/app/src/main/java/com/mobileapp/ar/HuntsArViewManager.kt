package com.mobileapp.ar

import com.facebook.react.bridge.ReadableArray
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.SimpleViewManager
import com.facebook.react.uimanager.annotations.ReactProp

/** <HuntsArView targets=[...] onArEvent=... /> -- the app's own AR camera (ARCore image tracking), no web page involved. */
class HuntsArViewManager : SimpleViewManager<HuntsArView>() {
  override fun getName() = "HuntsArView"

  override fun createViewInstance(context: ThemedReactContext): HuntsArView = HuntsArView(context)

  @ReactProp(name = "targets")
  fun setTargets(view: HuntsArView, targets: ReadableArray?) {
    view.setTargets(targets)
  }

  override fun getExportedCustomDirectEventTypeConstants(): MutableMap<String, Any> =
    mutableMapOf("topArEvent" to mapOf("registrationName" to "onArEvent"))

  override fun onDropViewInstance(view: HuntsArView) {
    view.release()
    super.onDropViewInstance(view)
  }
}
