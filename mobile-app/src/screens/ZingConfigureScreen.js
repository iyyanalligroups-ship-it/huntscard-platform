import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, AppState, Share, StyleSheet, Switch, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import * as SecureStore from 'expo-secure-store';
import QRCode from 'react-native-qrcode-svg';
import { api, WEB_URL } from '../api/client.js';
import PermissionsCard from '../components/PermissionsCard.js';
import { Button, Card, Loading, Message, Screen, SelectField, Title } from '../components/ui.js';
import { getZingStatus, openNfcSettings, startZing, stopZing, zingLink, zingSupported } from '../native/zing.js';
import { colors } from '../theme/colors.js';

const PREF_KEY = 'huntstag_zing_tap_on';

// Menu > Zing Configure (Android app only). Lets the phone act like an NFC tag that holds the profile link, so
// another phone can read it by tapping. It shares ONLY while this screen is open and the switch is on: the native
// side takes the NFC "preferred service" when the screen opens and gives it back when it closes.
export default function ZingConfigureScreen({ navigation }) {
  const [profile, setProfile] = useState(null);
  const [cards, setCards] = useState([]);
  const [cardNumber, setCardNumber] = useState(null);
  const [status, setStatus] = useState(null); // { hasNfc, hasHce, enabled }
  const [on, setOn] = useState(false); // the switch
  const [sharing, setSharing] = useState(false); // really answering taps right now
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const openRef = useRef(false); // the screen is focused
  const askedRef = useRef(false); // the "turn on NFC" popup was shown during this visit

  useEffect(() => {
    Promise.all([api.getProfile(), api.getMyCards().catch(() => []), SecureStore.getItemAsync(PREF_KEY).catch(() => null)])
      .then(([p, c, pref]) => {
        setProfile(p); setCards(Array.isArray(c) ? c : []);
        const zingCards = (Array.isArray(c) ? c : []).filter((x) => x.zingEnabled !== false);
        setCardNumber(zingCards.find((x) => x.cardNumber === p.primaryCardNumber)?.cardNumber ?? zingCards[0]?.cardNumber ?? p.primaryCardNumber ?? c?.[0]?.cardNumber ?? null);
        setOn(pref === '1');
      })
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, []);

  const refreshStatus = useCallback(() => getZingStatus().then(setStatus).catch(() => {}), []);

  // Three versions of the same page link, so the dashboard's Card taps can tell how it was opened.
  const linkFor = (src) => (profile?.clientId ? zingLink(WEB_URL, profile.clientId, cardNumber, profile.primaryCardNumber, src) : '');
  const link = linkFor('nfc'); // read by the other phone when it taps this one
  const qrLink = linkFor('qr');
  const shareLinkUrl = linkFor('link');
  const canTap = Boolean(status?.hasNfc && status?.hasHce && status?.enabled);

  // Sharing runs only while the screen is focused AND the switch is on AND NFC works.
  const apply = useCallback(async (shouldShare, url) => {
    try {
      if (shouldShare && url) { setSharing(Boolean(await startZing(url))); setError(''); }
      else { await stopZing(); setSharing(false); }
    } catch (e) { setSharing(false); setError(e.message); }
  }, []);

  useFocusEffect(useCallback(() => {
    openRef.current = true;
    askedRef.current = false;
    refreshStatus();
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') refreshStatus(); }); // back from NFC settings
    return () => { openRef.current = false; sub.remove(); stopZing().catch(() => {}); setSharing(false); };
  }, [refreshStatus]));

  // Tap to share needs NFC. If it is off, ask right away (once per visit) instead of leaving a message to be found.
  useEffect(() => {
    if (!zingSupported || !status || askedRef.current || !openRef.current || !profile?.zingEnabled) return;
    if (status.hasNfc && status.hasHce && !status.enabled) {
      askedRef.current = true;
      Alert.alert('Turn on NFC', 'Tap to share needs NFC. Turn it on now? You will come back here afterwards.', [
        { text: 'Not now', style: 'cancel' },
        { text: 'Open NFC settings', onPress: openNfcSettings },
      ]);
    }
  }, [status, profile?.zingEnabled]);

  // (Re)start or stop whenever the switch, the chosen card, or NFC availability changes while the screen is open.
  useEffect(() => {
    if (!zingSupported || !openRef.current || !profile?.zingEnabled) return;
    apply(on && canTap, link);
  }, [on, canTap, link, profile?.zingEnabled, apply]);

  async function toggle(value) {
    setOn(value);
    SecureStore.setItemAsync(PREF_KEY, value ? '1' : '0').catch(() => {});
  }

  async function shareLink() {
    try { await Share.share({ title: `${profile?.fullName || 'My profile'} — HuntsTAG`, message: `${profile?.fullName || 'My profile'} — HuntsTAG\n${shareLinkUrl}`, url: shareLinkUrl }); } catch { /* closed */ }
  }

  if (loading) return <Screen><Loading /></Screen>;
  if (!profile) return <Screen><Message>{error || 'Could not load your profile.'}</Message></Screen>;

  if (!profile.zingEnabled) {
    return <Screen>
      <Title subtitle="Share your profile by tapping phones.">Zing Configure</Title>
      <Card style={{ gap: 10 }}>
        <Text style={styles.body}>Zing is not part of your current plan. Paid plans that include Zing can use tap to share.</Text>
        <Button title="See plans" onPress={() => navigation.navigate('Shop')} />
      </Card>
    </Screen>;
  }

  const cardOptions = cards.filter((c) => c.zingEnabled !== false).map((c) => ({ value: String(c.cardNumber), label: `${c.label || c.variantName || c.planName || 'Card'} #${c.cardNumber}` }));

  return <Screen>
    <Title subtitle="Tap your phone on another phone to share your profile link. It works only while this screen is open.">Zing Configure</Title>
    <Message>{error}</Message>

    {!zingSupported ? <Message tone="info">Tap to share needs the HuntsTAG Android app. Use the QR code or Share button below.</Message> : null}
    {zingSupported && status && !status.hasNfc ? <Message tone="info">This phone has no NFC, so tap to share is not available. Use the QR code or Share button below.</Message> : null}
    {zingSupported && status && status.hasNfc && !status.hasHce ? <Message tone="info">This phone cannot share by tapping (it has no NFC card emulation). Use the QR code or Share button below.</Message> : null}
    {zingSupported && status && status.hasNfc && status.hasHce && !status.enabled ? <Card style={{ gap: 10 }}>
      <Text style={styles.warn}>NFC is turned off. Turn it on to share by tapping.</Text>
      <Button kind="secondary" title="Open NFC settings" onPress={openNfcSettings} />
    </Card> : null}

    <PermissionsCard title="Permissions" hint="Allowed or not allowed on this phone. Tap Allow to get Android's popup." />
    {zingSupported && status ? <Card style={{ gap: 8 }}>
      <Text style={styles.h2}>Setup checklist</Text>
      {[
        { ok: status.hasNfc && status.hasHce, label: 'This phone can share by tapping (NFC)' },
        { ok: status.enabled, label: 'NFC is turned on', fix: !status.enabled && status.hasNfc ? { title: 'Open NFC settings', onPress: openNfcSettings } : null },
        { ok: on, label: 'Tap to share is switched on (below)' },
      ].map((item) => <View key={item.label} style={styles.checkRow}>
        <Text style={[styles.check, { color: item.ok ? colors.holoCyan : colors.danger }]}>{item.ok ? '✓' : '✕'}</Text>
        <Text style={[styles.body, { flex: 1 }]}>{item.label}</Text>
        {!item.ok && item.fix ? <Button compact kind="secondary" title={item.fix.title} onPress={item.fix.onPress} /> : null}
      </View>)}
      <Text style={styles.dim}>Also keep this screen open and both phones unlocked while you tap.</Text>
    </Card> : null}

    <Card style={{ gap: 12 }}>
      <View style={styles.switchRow}>
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={styles.h2}>Tap to share</Text>
          <Text style={styles.dim}>{sharing ? 'On. Your phone is ready to be tapped.' : on && canTap ? 'Starting…' : 'Off'}</Text>
        </View>
        <Switch value={on} onValueChange={toggle} disabled={!zingSupported || !canTap} trackColor={{ true: colors.holoCyan }} />
      </View>
      {cardOptions.length > 1 ? <SelectField label="Card profile to share" value={String(cardNumber)} options={cardOptions} onChange={(v) => setCardNumber(Number(v))} /> : null}
      {shareLinkUrl ? <Text style={styles.link} selectable>{shareLinkUrl}</Text> : null}
    </Card>

    <Card style={{ gap: 8 }}>
      <Text style={styles.h2}>How to test</Text>
      <Text style={styles.body}>1. Turn on NFC on both phones and unlock their screens.</Text>
      <Text style={styles.body}>2. Keep this screen open here and switch "Tap to share" on.</Text>
      <Text style={styles.body}>3. Touch the back of the other phone to the back of this one, near the NFC area, and hold for a second.</Text>
      <Text style={styles.body}>4. The other phone shows your profile link. Tap it to open your page.</Text>
      <Text style={styles.dim}>iPhone XS or newer can read it from the Home screen. Older iPhones can use the QR code below.</Text>
    </Card>

    <Card style={{ gap: 12, alignItems: 'center' }}>
      <Text style={styles.h2}>Backup: QR code and Share</Text>
      <View style={styles.qr}>{qrLink ? <QRCode value={qrLink} size={190} /> : null}</View>
      <Button title="Share my link" icon="share" onPress={shareLink} style={{ alignSelf: 'stretch' }} />
    </Card>
  </Screen>;
}

const styles = StyleSheet.create({
  checkRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  check: { fontWeight: '900', fontSize: 16, width: 18, textAlign: 'center' },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  h2: { color: colors.text, fontWeight: '800', fontSize: 17 },
  body: { color: colors.text, lineHeight: 21, fontSize: 14 },
  dim: { color: colors.textDim, lineHeight: 19, fontSize: 13 },
  warn: { color: colors.warning, fontWeight: '700', fontSize: 14 },
  link: { color: colors.holoCyan, fontSize: 13 },
  qr: { padding: 12, backgroundColor: '#fff', borderRadius: 12, borderWidth: 1, borderColor: colors.panelBorder },
});
