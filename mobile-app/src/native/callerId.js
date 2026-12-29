import { NativeModules, PermissionsAndroid, Platform } from 'react-native';
import { API_URL, WEB_URL, api } from '../api/client.js';

const { CallerId } = NativeModules;

// Wrapper for the Android caller-ID module (android/.../callerid). Android 10+ app only: on iOS, in Expo Go and in builds without the
// module every call reports "not supported" instead of throwing.
export const callerIdSupported = Platform.OS === 'android' && Boolean(CallerId);

const UNSUPPORTED = { supported: false, roleHeld: false, notifications: false, contacts: false, overlay: false, battery: false, autoRevokeExempt: null, manufacturer: '', configured: false, tokenInvalid: false };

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

// The popup look: 'classic' (compact card) or 'full' (tall panel). Saved on this phone.
export async function setPopupStyle(style) {
  if (!callerIdSupported) return 'classic';
  return CallerId.setPopupStyle(style);
}
// Shows the popup with a sample caller. Resolves false when "Display over other apps" is not allowed.
export async function previewPopup() {
  if (!callerIdSupported) return false;
  return CallerId.previewPopup();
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

// What the setup checklist shows. ok: true/false, or null when this phone can't tell. fix() asks for it with Android's own popup when
// there is one, otherwise opens the most specific settings page (HuntsTAG's App info page as the last resort).
export function setupChecklist(status) {
  if (!status?.supported) return [];
  const items = [
    { key: 'notifications', label: 'Notifications', why: 'Shows the caller\'s name.', ok: status.notifications },
    { key: 'contacts', label: 'Contacts', why: 'So people you saved are identified too.', ok: status.contacts },
    { key: 'role', label: 'Caller ID app', why: 'HuntsTAG must be your caller ID app.', ok: status.roleHeld },
    { key: 'overlay', label: 'Display over other apps', why: 'Shows the name card over the call screen. If the switch is greyed out, open App info, tap ⋮ and choose "Allow restricted settings".', ok: status.overlay },
    { key: 'battery', label: 'Battery: unrestricted', why: 'Lets HuntsTAG check a call while the app is closed.', ok: status.battery },
  ];
  if (status.autoRevokeExempt !== null && status.autoRevokeExempt !== undefined) {
    items.push({ key: 'autoRevoke', label: 'Manage app if unused: off', why: 'Otherwise Android can remove these permissions when you have not opened the app for a while.', ok: status.autoRevokeExempt });
  }
  if (/xiaomi|redmi|poco/.test(status.manufacturer || '')) {
    items.push({ key: 'miui', label: 'Autostart and pop-ups (Xiaomi)', why: 'Turn on Autostart, "Display pop-up windows while running in the background" and "Show on Lock screen".', ok: null });
  }
  return items;
}

export async function fixSetupItem(key) {
  if (!callerIdSupported) return;
  if (key === 'notifications') {
    if (Platform.Version >= 33) {
      const r = await PermissionsAndroid.request('android.permission.POST_NOTIFICATIONS').catch(() => 'denied');
      if (r === 'granted') return;
    }
    CallerId.openNotificationSettings();
  } else if (key === 'contacts') {
    const r = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.READ_CONTACTS).catch(() => 'denied');
    if (r !== 'granted') CallerId.openAppInfo(); // Android stops showing its popup after two refusals
  } else if (key === 'role') {
    const held = await CallerId.requestRole().catch(() => false);
    if (!held) CallerId.openDefaultAppsSettings();
  } else if (key === 'overlay') CallerId.openOverlaySettings();
  else if (key === 'battery') CallerId.requestBatteryUnrestricted();
  else if (key === 'autoRevoke') CallerId.openAutoRevokeSettings();
  else if (key === 'miui') CallerId.openMiuiPermissions();
  else CallerId.openAppInfo();
}

export function openAppInfo() {
  if (callerIdSupported) CallerId.openAppInfo();
}

export function openOverlaySettings() {
  if (callerIdSupported) CallerId.openOverlaySettings();
}

export function openDefaultAppsSettings() {
  if (callerIdSupported) CallerId.openDefaultAppsSettings();
}
