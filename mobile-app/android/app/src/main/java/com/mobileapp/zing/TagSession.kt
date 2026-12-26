package com.mobileapp.zing

/**
 * One reader's conversation with the emulated Type 4 Tag: SELECT application, SELECT file (CC / NDEF), READ BINARY.
 * Plain Kotlin (no Android classes) so the exact bytes can be unit-tested. Every write is refused: the tag is read-only.
 */
class TagSession {
  private enum class File { NONE, CC, NDEF }

  private var selected = File.NONE

  fun reset() { selected = File.NONE }

  fun process(apdu: ByteArray, url: String): ByteArray {
    if (apdu.size < 4) return NOT_FOUND
    val ins = apdu[1].toInt() and 0xFF
    val p1 = apdu[2].toInt() and 0xFF
    val p2 = apdu[3].toInt() and 0xFF

    return when (ins) {
      INS_SELECT -> {
        val lc = if (apdu.size > 4) apdu[4].toInt() and 0xFF else 0
        val data = if (apdu.size >= 5 + lc) apdu.copyOfRange(5, 5 + lc) else ByteArray(0)
        when {
          p1 == 0x04 && data.contentEquals(AID) -> { selected = File.NONE; OK }  // the tag application
          p1 == 0x00 && data.contentEquals(FILE_CC) -> { selected = File.CC; OK }
          p1 == 0x00 && data.contentEquals(FILE_NDEF) -> { selected = File.NDEF; OK }
          else -> NOT_FOUND
        }
      }
      INS_READ_BINARY -> {
        val offset = (p1 shl 8) or p2
        val le = if (apdu.size > 4) (apdu[4].toInt() and 0xFF).let { if (it == 0) 256 else it } else 256
        val ndef = NdefTag.ndefFile(url)
        val file = when (selected) {
          File.CC -> NdefTag.capabilityContainer(ndef.size)
          File.NDEF -> ndef
          File.NONE -> return NOT_FOUND
        }
        if (offset > file.size) return OFFSET_WRONG
        file.copyOfRange(offset, minOf(file.size, offset + le)) + OK
      }
      INS_UPDATE_BINARY -> NOT_ALLOWED // read-only tag
      else -> INS_NOT_SUPPORTED
    }
  }

  companion object {
    const val INS_SELECT = 0xA4
    const val INS_READ_BINARY = 0xB0
    const val INS_UPDATE_BINARY = 0xD6
    val AID = byteArrayOf(0xD2.toByte(), 0x76, 0x00, 0x00, 0x85.toByte(), 0x01, 0x01)
    val FILE_CC = byteArrayOf(0xE1.toByte(), 0x03)
    val FILE_NDEF = byteArrayOf(0xE1.toByte(), 0x04)
    val OK = byteArrayOf(0x90.toByte(), 0x00)
    val NOT_FOUND = byteArrayOf(0x6A, 0x82.toByte())      // file / application not found
    val OFFSET_WRONG = byteArrayOf(0x6B, 0x00)            // wrong offset
    val NOT_ALLOWED = byteArrayOf(0x69, 0x86.toByte())    // command not allowed (read-only)
    val INS_NOT_SUPPORTED = byteArrayOf(0x6D, 0x00)
  }
}
