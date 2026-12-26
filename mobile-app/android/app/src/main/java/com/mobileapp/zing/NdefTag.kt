package com.mobileapp.zing

/**
 * The bytes of an NFC Forum Type 4 Tag that holds ONE NDEF URL record, and nothing else.
 * Kept free of Android classes so it can be unit-tested and reasoned about on its own.
 */
object NdefTag {
  const val MAX_URL_BYTES = 200 // keeps the whole NDEF file inside one short record and a small CC "max size"

  // NDEF URI identifier codes (NFC Forum URI RTD): the prefix is stored as one byte.
  private val PREFIXES = listOf(
    "https://www." to 0x02, "http://www." to 0x01, "https://" to 0x04, "http://" to 0x03,
  )

  /** NDEF message with a single short URI record. */
  fun uriRecord(url: String): ByteArray {
    val (code, rest) = PREFIXES.firstOrNull { url.startsWith(it.first, ignoreCase = true) }
      ?.let { it.second to url.substring(it.first.length) } ?: (0x00 to url)
    val restBytes = rest.toByteArray(Charsets.UTF_8)
    require(restBytes.size + 1 <= 0xFF) { "URL too long" }
    // header D1 = MB | ME | SR | TNF=1 (well-known), type length 1, payload length, type 'U', identifier code, rest
    return byteArrayOf(0xD1.toByte(), 0x01, (restBytes.size + 1).toByte(), 0x55, code.toByte()) + restBytes
  }

  /** The NDEF file: a 2-byte length (NLEN) followed by the message. */
  fun ndefFile(url: String): ByteArray {
    val msg = uriRecord(url)
    return byteArrayOf((msg.size shr 8).toByte(), (msg.size and 0xFF).toByte()) + msg
  }

  /** Capability Container (file E103): version 2.0, read-only (write access FF), points at NDEF file E104. */
  fun capabilityContainer(ndefFileSize: Int): ByteArray {
    val max = maxOf(ndefFileSize, 0xFF)
    return byteArrayOf(
      0x00, 0x0F,             // CCLEN = 15
      0x20,                   // mapping version 2.0
      0x00, 0x3B,             // MLe: most bytes a reader may ask for in one READ BINARY
      0x00, 0x34,             // MLc: most bytes a reader may send in one UPDATE BINARY (unused, the tag is read-only)
      0x04, 0x06,             // NDEF File Control TLV (tag 04, length 6)
      0xE1.toByte(), 0x04,    // NDEF file id
      (max shr 8).toByte(), (max and 0xFF).toByte(), // maximum NDEF file size
      0x00,                   // read access: open
      0xFF.toByte(),          // write access: none (read-only tag)
    )
  }
}
