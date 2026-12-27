import { NativeModules, PermissionsAndroid, Platform } from 'react-native';
import { API_URL, WEB_URL, api } from '../api/client.js';

const { CallerId } = NativeModules;

// Wrapper for the Android caller-ID module (android/.../callerid). Android 10+ app only: on iOS, in Expo Go and in builds without the
// module every call reports "not supported" instead of throwing.
export const callerIdSupported = Platform.OS === 'android' && Boolean(CallerId);

const UNSUPPORTED = { supported: false, roleHeld: false, notifications: false, contacts: false, overlay: false, configured: false, tokenInvalid: false };

// { supported, roleHeld, notifications, contacts, configured, tokenInvalid }
export async function getCallerIdStatus() {
  if (!callerIdSupported) return UNSUPPORTED;
  return CallerId.getStatus();
}

// Asks for what the feature needs, then becomes this phone's caller-ID app and hands the service its lookup token.
// Resolves { ok: true } or { ok: false, reason }.
export async function enableCallerIdOnDevice() {
  if (!callerIdSupported) return { ok: false, reason: 'Caller ID needs the HuntsTAG Android app.' };
  const status = await CallerId.getStatus();
  if (!status.supported) return { ok: false, reason: 'Caller ID needs Android 10 or newer.' };
  if (Platform.Version >= 33) {
    await PermissionsAndroid.request('android.permission.POST_NOTIFICATIONS').catch(() => {});
  }
  // Android hands the screening app only numbers that are NOT in the phone's contacts, unless the app may read contacts. Asked for here so
  // a caller who is also saved in your contacts still gets identified. Declining it still works for everyone not saved.
  await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.READ_CONTACTS).catch(() => {});
  const after = await CallerId.getStatus();
  if (!after.notifications) return { ok: false, reason: 'Allow notifications for HuntsTAG so the caller name can be shown.' };
  const held = await CallerId.requestRole();
  if (!held) return { ok: false, reason: 'Caller ID was not turned on. Choose HuntsTAG when Android asks.' };
  await refreshCallerIdToken(true);
  return { ok: true };
}

// A fresh lookup token for the service. With `force` it is fetched even when the phone has none yet; otherwise only when the
// switch is already on (called on every login so the 60-day token never runs out).
export async function refreshCallerIdToken(force = false) {
  if (!callerIdSupported) return;
  const status = await CallerId.getStatus();
  if (!force && !status.configured) return;
  const { token } = await api.callerIdEnroll();
  await CallerId.saveConfig(API_URL, WEB_URL, token);
}

export async function disableCallerIdOnDevice() {
  if (callerIdSupported) await CallerId.clearConfig();
}

// Logout: cancel this account's lookup tokens on the server and forget it on the phone.
export async function forgetCallerId() {
  if (!callerIdSupported) return;
  try { await api.callerIdRevoke(); } catch { /* best effort */ }
  await CallerId.clearConfig().catch(() => {});
}

export function openOverlaySettings() {
  if (callerIdSupported) CallerId.openOverlaySettings();
}

export function openDefaultAppsSettings() {
  if (callerIdSupported) CallerId.openDefaultAppsSettings();
}
