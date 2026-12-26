package com.mobileapp.zing

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** Plays a reader against the emulated tag, byte for byte, the way an NFC reader app does. */
class TagSessionTest {
  private val url = "https://huntstag.com/c/6a8e8930a8f0dabd56137718"

  private fun bytes(vararg v: Int) = ByteArray(v.size) { v[it].toByte() }
  private fun ByteArray.hex() = joinToString("") { "%02X".format(it) }
  private fun ByteArray.data() = copyOfRange(0, size - 2)
  private fun ByteArray.status() = copyOfRange(size - 2, size)

  private val selectApp = bytes(0x00, 0xA4, 0x04, 0x00, 0x07, 0xD2, 0x76, 0x00, 0x00, 0x85, 0x01, 0x01, 0x00)
  private val selectCc = bytes(0x00, 0xA4, 0x00, 0x0C, 0x02, 0xE1, 0x03)
  private val selectNdef = bytes(0x00, 0xA4, 0x00, 0x0C, 0x02, 0xE1, 0x04)

  @Test fun fullReadReturnsTheUrlRecord() {
    val s = TagSession()
    assertArrayEquals(TagSession.OK, s.process(selectApp, url))
    assertArrayEquals(TagSession.OK, s.process(selectCc, url))
    val cc = s.process(bytes(0x00, 0xB0, 0x00, 0x00, 0x0F), url)
    assertArrayEquals(TagSession.OK, cc.status())
    assertEquals("000F20003B00340406E104", cc.data().hex().substring(0, 22))
    assertEquals(0x0F, cc.data().size)
    assertEquals(0xFF, cc.data()[14].toInt() and 0xFF) // write access: none -> read-only

    assertArrayEquals(TagSession.OK, s.process(selectNdef, url))
    val nlenResp = s.process(bytes(0x00, 0xB0, 0x00, 0x00, 0x02), url)
    val nlen = ((nlenResp[0].toInt() and 0xFF) shl 8) or (nlenResp[1].toInt() and 0xFF)
    val body = s.process(bytes(0x00, 0xB0, 0x00, 0x02, nlen), url)
    assertArrayEquals(TagSession.OK, body.status())
    val msg = body.data()
    assertEquals(0xD1, msg[0].toInt() and 0xFF)   // MB | ME | SR | well-known
    assertEquals(0x55, msg[3].toInt())            // 'U' = URI record
    assertEquals(0x04, msg[4].toInt())            // identifier code: https://
    assertEquals("huntstag.com/c/6a8e8930a8f0dabd56137718", String(msg, 5, msg.size - 5, Charsets.UTF_8))
  }

  @Test fun readInSmallChunksGivesTheSameBytes() {
    val s = TagSession()
    s.process(selectApp, url); s.process(selectNdef, url)
    val whole = NdefTag.ndefFile(url)
    var got = ByteArray(0)
    var offset = 0
    while (offset < whole.size) {
      val r = s.process(bytes(0x00, 0xB0, offset shr 8, offset and 0xFF, 8), url)
      got += r.data(); offset += r.data().size
    }
    assertArrayEquals(whole, got)
  }

  @Test fun writesAreRefused() {
    val s = TagSession()
    s.process(selectApp, url); s.process(selectNdef, url)
    assertArrayEquals(TagSession.NOT_ALLOWED, s.process(bytes(0x00, 0xD6, 0x00, 0x00, 0x02, 0x00, 0x00), url))
  }

  @Test fun wrongAidOrFileIsNotFound() {
    val s = TagSession()
    assertArrayEquals(TagSession.NOT_FOUND, s.process(bytes(0x00, 0xA4, 0x04, 0x00, 0x07, 0xA0, 0x00, 0x00, 0x00, 0x03, 0x10, 0x10), url))
    s.process(selectApp, url)
    assertArrayEquals(TagSession.NOT_FOUND, s.process(bytes(0x00, 0xA4, 0x00, 0x0C, 0x02, 0xE1, 0x05), url))
    assertArrayEquals(TagSession.NOT_FOUND, TagSession().process(bytes(0x00, 0xB0, 0x00, 0x00, 0x02), url)) // read before select
  }

  @Test fun httpAndPlainPrefixesAndLimits() {
    assertEquals(0x03, NdefTag.uriRecord("http://a.b")[4].toInt())
    assertEquals(0x00, NdefTag.uriRecord("huntstag://x")[4].toInt())
    assertEquals(0x02, NdefTag.uriRecord("https://www.huntstag.com/c/1")[4].toInt())
    assertTrue(NdefTag.ndefFile(url).size <= 0xFF)
  }
}
