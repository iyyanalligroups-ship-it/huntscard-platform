package com.mobileapp.zing

import android.nfc.cardemulation.HostApduService
import android.os.Bundle

/**
 * Makes the phone look like an NFC Forum Type 4 Tag (AID D2760000850101) holding one NDEF URL record, so another
 * phone that taps it reads the profile link. The tag logic is in TagSession. This service answers only while
 * ZingState.ready() is true, i.e. while the Zing Configure screen is open and the switch is on.
 */
class ZingHceService : HostApduService() {
  private val session = TagSession()

  override fun onDeactivated(reason: Int) = session.reset()

  override fun processCommandApdu(apdu: ByteArray?, extras: Bundle?): ByteArray {
    val url = ZingState.url
    if (apdu == null || !ZingState.ready() || url == null) return TagSession.NOT_FOUND
    return session.process(apdu, url)
  }
}
