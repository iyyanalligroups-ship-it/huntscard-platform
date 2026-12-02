import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { api } from '../api/client.js';
import { colors } from '../theme/colors.js';
import { Button, Card, Message } from './ui.js';

// Shown on the dashboard to people who signed up before the sign-up consent existed: they accept the Privacy Policy and
// confirm they are 18 or older, once. "Later" hides it until the app is opened again. The server can switch it off for
// everyone (SHOW_CONSENT_BANNER=false). English first, then Hindi.
let hiddenThisRun = false;

export default function PrivacyConsentBanner() {
  const navigation = useNavigation();
  const [show, setShow] = useState(false);
  const [adult, setAdult] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (hiddenThisRun) return undefined;
    let live = true;
    api.getProfile().then((p) => { if (live && !p.consentAcceptedAt && p.consentBanner !== false) setShow(true); }).catch(() => {});
    return () => { live = false; };
  }, []);

  if (!show) return null;

  async function accept() {
    setBusy(true); setError('');
    try { await api.acceptPrivacy(); setShow(false); } catch (err) { setError(err.message); } finally { setBusy(false); }
  }

  return <Card style={{ gap: 10 }}>
    <Text style={styles.title}>Please review our Privacy Policy</Text>
    <Text style={styles.text}>We use your name, phone number and the details you add to run your account and your card, verify you and contact you about it. Read the <Text style={styles.link} onPress={() => navigation.navigate('Privacy Policy')}>Privacy Policy</Text> and confirm below.</Text>
    <Text style={styles.text}>कृपया हमारी गोपनीयता नीति पढ़ें। हम आपका नाम, फ़ोन नंबर और आपके जोड़े गए विवरण का उपयोग आपका खाता और कार्ड चलाने, आपकी पहचान जाँचने और इसके बारे में आपसे संपर्क करने के लिए करते हैं। नीति पढ़ें और नीचे पुष्टि करें।</Text>
    <Pressable onPress={() => setAdult((a) => !a)} accessibilityRole="checkbox" accessibilityState={{ checked: adult }} style={styles.row}>
      <View style={[styles.box, adult && styles.boxOn]}>{adult ? <Text style={styles.tick}>✓</Text> : null}</View>
      <Text style={[styles.text, { flex: 1 }]}>I am 18 years or older and I accept the Privacy Policy.{'\n'}मैं 18 वर्ष या उससे अधिक आयु का हूँ और मैं गोपनीयता नीति स्वीकार करता/करती हूँ।</Text>
    </Pressable>
    <Message>{error}</Message>
    <View style={{ flexDirection: 'row', gap: 8 }}>
      <View style={{ flex: 1 }}><Button title={busy ? 'Saving…' : 'Accept / स्वीकार करें'} disabled={!adult || busy} onPress={accept} /></View>
      <View style={{ flex: 1 }}><Button kind="secondary" title="Later / बाद में" disabled={busy} onPress={() => { hiddenThisRun = true; setShow(false); }} /></View>
    </View>
  </Card>;
}

const styles = StyleSheet.create({
  title: { color: colors.text, fontWeight: '800', fontSize: 15 },
  text: { color: colors.textDim, fontSize: 13, lineHeight: 19 },
  link: { color: colors.text, fontWeight: '700', textDecorationLine: 'underline' },
  row: { flexDirection: 'row', gap: 10, alignItems: 'flex-start' },
  box: { width: 22, height: 22, borderRadius: 5, borderWidth: 2, borderColor: colors.textDim, alignItems: 'center', justifyContent: 'center', marginTop: 1 },
  boxOn: { backgroundColor: colors.text, borderColor: colors.text },
  tick: { color: colors.space, fontWeight: '900', fontSize: 14, lineHeight: 16 },
});
