import { NativeModules, Platform } from 'react-native';

const { Zing } = NativeModules;

// Wrapper for the Android card-emulation module (android/.../zing/ZingModule.kt). Android app only: on iOS, in
// Expo Go and in builds without the module, every call reports "not supported" instead of throwing.
export const zingSupported = Platform.OS === 'android' && Boolean(Zing);

// { hasNfc, hasHce, enabled }
export async function getZingStatus() {
  if (!zingSupported) return { hasNfc: false, hasHce: false, enabled: false, unavailable: true };
  return Zing.getStatus();
}

// Starts sharing `url` by tap. Only call while the Zing Configure screen is open.
export function startZing(url) {
  if (!zingSupported) return Promise.reject(new Error('Tap to share needs the HuntsTAG Android app.'));
  return Zing.start(url);
}

export function stopZing() {
  if (!zingSupported) return Promise.resolve(true);
  return Zing.stop();
}

export function openNfcSettings() {
  if (zingSupported) Zing.openNfcSettings();
}

// The link a tap (or the QR code) shares: the profile page, plus ?card=N for a card that is not the main one.
// src ('nfc' | 'qr' | 'link', optional) tells the dashboard's tap count how the page was reached.
export function zingLink(webUrl, clientId, cardNumber, primaryCardNumber, src) {
  const base = `${String(webUrl || '').replace(/\/$/, '')}/c/${clientId}`;
  const query = [
    cardNumber != null && primaryCardNumber != null && Number(cardNumber) !== Number(primaryCardNumber) ? `card=${cardNumber}` : '',
    src ? `src=${src}` : '',
  ].filter(Boolean).join('&');
  return query ? `${base}?${query}` : base;
}
