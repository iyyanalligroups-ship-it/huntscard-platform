import { useCallback, useEffect, useState } from 'react';
import { Alert, AppState, Linking, PermissionsAndroid, Platform, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { Button, Card, Pill, SectionTitle } from './ui.js';
import { callerIdSupported, fixSetupItem, getCallerIdStatus } from '../native/callerId.js';
import { getZingStatus, openNfcSettings, zingSupported } from '../native/zing.js';
import { colors } from '../theme/colors.js';

// One place that shows every phone permission HuntsTAG uses, with a clear Allowed / Not allowed state and a button that asks (Android's
// own popup) or opens the right settings page. Works in the installed app; the items that need native code say so in Expo Go.
const P = PermissionsAndroid.PERMISSIONS;
const ANDROID = Platform.OS === 'android';
let askedThisSession = false;

async function has(permission) {
  if (!ANDROID) return null;
  try { return await PermissionsAndroid.check(permission); } catch { return null; }
}

async function readAll() {
  const notifications = Platform.Version >= 33 ? await has('android.permission.POST_NOTIFICATIONS') : true;
  const out = {
    camera: await has(P.CAMERA),
    notifications,
    contacts: await has(P.READ_CONTACTS),
    caller: callerIdSupported ? await getCallerIdStatus().catch(() => null) : null,
    zing: zingSupported ? await getZingStatus().catch(() => null) : null,
  };
  return out;
}

async function ask(key) {
  const perm = key === 'camera' ? P.CAMERA : key === 'contacts' ? P.READ_CONTACTS : 'android.permission.POST_NOTIFICATIONS';
  if (key === 'notifications' && Platform.Version < 33) return true;
  const r = await PermissionsAndroid.request(perm).catch(() => 'denied');
  if (r === 'granted') return true;
  if (r === 'never_ask_again' || r === 'denied') { Linking.openSettings(); } // Android stops showing its popup after two refusals
  return false;
}

export default function PermissionsCard({ title = 'Phone permissions', hint = 'What HuntsTAG needs on this phone. Tap Allow to get Android\'s permission popup.', autoAsk = true }) {
  const [s, setS] = useState(null);
  const load = useCallback(() => { readAll().then(setS); }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  useEffect(() => {
    const sub = AppState.addEventListener('change', (st) => { if (st === 'active') load(); });
    return () => sub.remove();
  }, [load]);

  // Once per app session, offer to allow whatever is still missing.
  useEffect(() => {
    if (!autoAsk || !s || !ANDROID || askedThisSession) return;
    const missing = [['camera', 'Camera'], ['notifications', 'Notifications'], ['contacts', 'Contacts']].filter(([k]) => s[k] === false);
    if (!missing.length) return;
    askedThisSession = true;
    Alert.alert('Allow permissions?', `HuntsTAG needs: ${missing.map(([, l]) => l).join(', ')}.\n\nCamera is for the AR camera and scanning, Notifications for caller ID, Contacts so saved callers are identified and you can save contacts.`,
      [{ text: 'Later', style: 'cancel' }, { text: 'Allow', onPress: async () => { for (const [k] of missing) { await ask(k); } load(); } }]);
  }, [s, autoAsk]);

  if (!ANDROID) return null;
  if (!s) return null;
  const rows = [
    { key: 'camera', label: 'Camera', why: 'AR camera, Magic Camera and scanning cards.', ok: s.camera, fix: () => ask('camera') },
    { key: 'notifications', label: 'Notifications', why: 'Shows the caller\'s name and alerts.', ok: s.notifications, fix: () => ask('notifications') },
    { key: 'contacts', label: 'Contacts', why: 'Identifies callers you saved, and saves contacts.', ok: s.contacts, fix: () => ask('contacts') },
  ];
  if (s.caller?.supported) {
    rows.push(
      { key: 'role', label: 'Caller ID app', why: 'HuntsTAG must be your caller ID app.', ok: s.caller.roleHeld, fix: () => fixSetupItem('role') },
      { key: 'overlay', label: 'Display over other apps', why: 'Shows the name card over the call screen.', ok: s.caller.overlay, fix: () => fixSetupItem('overlay') },
      { key: 'battery', label: 'Battery: unrestricted', why: 'Lets caller ID work while the app is closed.', ok: s.caller.battery, fix: () => fixSetupItem('battery') },
    );
  }
  if (s.zing?.hasNfc) rows.push({ key: 'nfc', label: 'NFC (tap to share)', why: 'Turn NFC on to share by tapping.', ok: Boolean(s.zing.enabled), fix: async () => openNfcSettings() });
  const nativeMissing = !callerIdSupported || !zingSupported;
  const missingCount = rows.filter((r) => r.ok === false).length;

  return <Card style={{ gap: 10 }}>
    <SectionTitle hint={hint}>{title}</SectionTitle>
    {rows.map((r) => <View key={r.key} style={styles.item}>
      <View style={{ flex: 1, gap: 2 }}>
        <View style={styles.row}><Text style={styles.name}>{r.label}</Text>{r.ok === null || r.ok === undefined ? null : <Pill tone={r.ok ? 'cyan' : 'danger'}>{r.ok ? 'Allowed' : 'Not allowed'}</Pill>}</View>
        {r.ok === false ? <Text style={styles.dim}>{r.why}</Text> : null}
      </View>
      {r.ok === false ? <Button compact title="Allow" onPress={() => { Promise.resolve(r.fix()).then(load).catch(load); }} /> : null}
    </View>)}
    {nativeMissing ? <Text style={styles.dim}>Caller ID, Display over other apps, Battery and NFC status appear here in the installed HuntsTAG app (they cannot be read inside Expo Go).</Text> : null}
    {missingCount > 1 ? <Button kind="secondary" title="Allow everything missing" onPress={async () => { for (const r of rows) { if (r.ok === false && ['camera', 'notifications', 'contacts'].includes(r.key)) await ask(r.key); } load(); }} /> : null}
  </Card>;
}

const styles = StyleSheet.create({
  item: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 4 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  name: { color: colors.text, fontWeight: '700', flexShrink: 1 },
  dim: { color: colors.textDim, fontSize: 13, lineHeight: 19 },
});
