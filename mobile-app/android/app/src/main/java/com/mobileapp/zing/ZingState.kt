package com.mobileapp.zing

/**
 * What the card-emulation service shares, and whether it may answer at all.
 * Set from ZingModule while the "Zing Configure" screen is open; the service reads it on every tap.
 */
object ZingState {
  @Volatile var url: String? = null
  @Volatile var active: Boolean = false

  /** True when the service should answer a reader right now. */
  fun ready(): Boolean = active && !url.isNullOrEmpty()
}
