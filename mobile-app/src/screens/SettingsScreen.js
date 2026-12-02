import { useCallback, useState } from 'react';
import { Alert, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { api } from '../api/client.js';
import { useAuth } from '../auth/AuthContext.js';
import { Button, Card, Field, Loading, Message, PasswordField, Pill, Screen, SectionTitle, SelectField, Title } from '../components/ui.js';
import { colors } from '../theme/colors.js';

function confirm(title, message, confirmLabel, onConfirm) {
  Alert.alert(title, message, [{ text: 'Cancel', style: 'cancel' }, { text: confirmLabel, style: 'destructive', onPress: onConfirm }]);
}

const DATA_REQUESTS = [
  { value: 'copy', label: 'Send me a copy of my data / मेरे डेटा की प्रति भेजें', wording: 'a copy of my personal data' },
  { value: 'correct', label: 'Correct my data / मेरा डेटा सुधारें', wording: 'correction of my personal data' },
  { value: 'erase', label: 'Delete my data / मेरा डेटा हटाएँ', wording: 'deletion of my personal data' },
];

export default function SettingsScreen() {
  const { signOut } = useAuth();
  const navigation = useNavigation();
  // DPDP: Privacy & consent (see the cards below)
  const [accepted, setAccepted] = useState(undefined);
  const [reqKind, setReqKind] = useState('copy');
  const [reqText, setReqText] = useState('');
  const [reqBusy, setReqBusy] = useState(false);
  const [reqError, setReqError] = useState('');
  const [reqSent, setReqSent] = useState(false);
  const [wdPassword, setWdPassword] = useState('');
  const [wdBusy, setWdBusy] = useState(false);
  const [wdError, setWdError] = useState('');
  const [cardActive, setCardActive] = useState(null);
  const [cards, setCards] = useState(null);
  const [statusBusy, setStatusBusy] = useState(false);
  const [statusError, setStatusError] = useState('');
  const [cardsError, setCardsError] = useState('');
  const [busyCard, setBusyCard] = useState(null);
  const [form, setForm] = useState({ current: '', next: '', confirm: '' });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);

  const load = useCallback(async () => {
    api.getProfile().then((p) => { setCardActive(p.cardActive !== false); setAccepted(p.consentAcceptedAt || null); }).catch(() => {});
    api.getMyCards().then(setCards).catch((err) => setCardsError(err.message));
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  const set = (key) => (value) => { setForm((f) => ({ ...f, [key]: value })); setSaved(false); };

  async function submitPassword() {
    setError(''); setSaved(false);
    if (form.next !== form.confirm) return setError("New passwords don't match.");
    setSaving(true);
    try { await api.changePassword(form.current, form.next); setForm({ current: '', next: '', confirm: '' }); setSaved(true); }
    catch (err) { setError(err.message); } finally { setSaving(false); }
  }

  async function togglePause() {
    setStatusError(''); setStatusBusy(true);
    try { if (cardActive) { await api.pauseCard(); setCardActive(false); } else { await api.unpauseCard(); setCardActive(true); } }
    catch (err) { setStatusError(err.message); } finally { setStatusBusy(false); }
  }

  async function toggleCard(card) {
    setCardsError(''); setBusyCard(card.cardNumber);
    try {
      const updated = card.active ? await api.pauseMyCard(card.cardNumber) : await api.unpauseMyCard(card.cardNumber);
      setCards((prev) => prev.map((c) => (c.cardNumber === card.cardNumber ? updated : c)));
    } catch (err) { setCardsError(err.message); } finally { setBusyCard(null); }
  }

  async function sendDataRequest() {
    setReqError(''); setReqSent(false);
    const chosen = DATA_REQUESTS.find((r) => r.value === reqKind);
    if (reqKind === 'correct' && reqText.trim().length < 10) return setReqError('Write what is wrong and what it should be. / बताएँ कि क्या गलत है और क्या होना चाहिए।');
    setReqBusy(true);
    try {
      const extra = reqText.trim() ? '\n\n' + reqText.trim() : '';
      await api.createTicket({ category: 'account', subject: `Data request: ${chosen.wording}`.slice(0, 120), description: `DATA REQUEST (DPDP): I ask for ${chosen.wording}.${extra}`.slice(0, 2000) });
      setReqSent(true); setReqText('');
    } catch (err) { setReqError(err.message); } finally { setReqBusy(false); }
  }

  async function withdrawConsent() {
    setWdError('');
    if (!wdPassword) return setWdError('Enter your current password to confirm. / पुष्टि के लिए अपना वर्तमान पासवर्ड डालें।');
    setWdBusy(true);
    try { await api.withdrawConsent(wdPassword); await signOut(); }
    catch (err) { setWdError(err.message); setWdBusy(false); }
  }

  return <Screen refreshing={false} onRefresh={load}>
    <Title subtitle="Change your password whenever you like.">Settings</Title>
    <Card style={{ gap: 14 }}>
      <SectionTitle>Change password</SectionTitle>
      <Message>{error}</Message>
      {saved && !error ? <Message tone="success">Password updated.</Message> : null}
      <PasswordField label="Current password" value={form.current} onChangeText={set('current')} />
      <PasswordField label="New password" value={form.next} onChangeText={set('next')} hint="At least 8 characters." />
      <PasswordField label="Confirm new password" value={form.confirm} onChangeText={set('confirm')} />
      <Button title={saving ? 'Saving…' : 'Update password'} disabled={saving || !form.current || form.next.length < 8} onPress={submitPassword} />
    </Card>

    {cardActive === null ? <Loading /> : <Card style={{ gap: 12 }}>
      <SectionTitle>Card status</SectionTitle>
      <Text style={styles.dim}>{cardActive ? 'Your card is active. Anyone who taps or scans it sees your live profile.' : 'Your card is deactivated. Anyone who taps or scans it sees a "card deactivated" message -- your profile, vCard, and AR experience are all hidden until you reactivate it.'}</Text>
      <Message>{statusError}</Message>
      <Button kind={cardActive ? 'danger' : 'primary'} title={statusBusy ? 'Saving…' : cardActive ? 'Deactivate card' : 'Reactivate card'} disabled={statusBusy}
        onPress={() => (cardActive ? confirm('Deactivate your card?', 'Anyone who taps or scans it will see a "card deactivated" message until you turn it back on.', 'Deactivate', togglePause) : togglePause())} />
    </Card>}

    {cards?.length ? <Card style={{ gap: 12 }}>
      <SectionTitle hint="Each physical card you've been issued, listed separately -- deactivating one only affects that specific card, not the others.">Your cards</SectionTitle>
      <Message>{cardsError}</Message>
      {cards.map((card) => <View key={card.cardNumber} style={styles.cardRow}>
        <View style={{ flex: 1, gap: 3 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}><Text style={styles.name}>Card #{card.cardNumber}</Text>{!card.active ? <Pill tone="danger">Deactivated</Pill> : null}</View>
          <Text style={styles.dim}>{card.cardType || 'No plan set'} · {card.encoded ? 'Encoded' : 'Not yet encoded'}</Text>
        </View>
        <Button compact kind={card.active ? 'secondary' : 'primary'} title={busyCard === card.cardNumber ? 'Saving…' : card.active ? 'Deactivate' : 'Reactivate'} disabled={busyCard === card.cardNumber}
          onPress={() => (card.active ? confirm(`Deactivate card #${card.cardNumber}?`, 'Anyone who taps or scans THIS specific physical card will see a "card deactivated" message until you turn it back on.', 'Deactivate', () => toggleCard(card)) : toggleCard(card))} />
      </View>)}
    </Card> : null}

    <Card style={{ gap: 10 }}>
      <SectionTitle>Privacy & consent / गोपनीयता और सहमति</SectionTitle>
      <Text style={styles.dim}>{accepted === undefined ? 'Checking…' : accepted ? `Privacy Policy accepted on ${new Date(accepted).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })}. / गोपनीयता नीति स्वीकार की गई।` : 'No acceptance recorded yet. You will see a banner on your dashboard to accept. / अभी कोई स्वीकृति दर्ज नहीं है।'}</Text>
      <Text style={styles.dim}>Your name, phone number and email run your account and card. What you put on your card is shown to people who tap or scan it. Your contacts, their photos, card artwork, orders and messages stay private to you. / आपके कार्ड पर रखी जानकारी कार्ड टैप या स्कैन करने वालों को दिखती है; आपके संपर्क, उनकी फ़ोटो, कार्ड डिज़ाइन, ऑर्डर और संदेश निजी रहते हैं।</Text>
      <Button kind="secondary" title="Read the Privacy Policy / गोपनीयता नीति" onPress={() => navigation.navigate('Privacy Policy')} />
    </Card>

    <Card style={{ gap: 12 }}>
      <SectionTitle hint="We answer within 90 days and send your data only to the phone number or email on your account. / हम 90 दिनों के भीतर उत्तर देते हैं और डेटा केवल आपके खाते के फ़ोन नंबर या ईमेल पर भेजते हैं।">Request my data / मेरा डेटा माँगें</SectionTitle>
      <SelectField label="What do you need?" value={reqKind} onChange={setReqKind} options={DATA_REQUESTS.map((r) => ({ value: r.value, label: r.label }))} />
      <Field label={reqKind === 'correct' ? 'What should be corrected? *' : 'Anything we should know? (optional)'} multiline value={reqText} onChangeText={setReqText} />
      <Message>{reqError}</Message>
      {reqSent ? <Message tone="success">Request sent. We answer within 90 days. / अनुरोध भेज दिया गया है।</Message> : null}
      <Button title={reqBusy ? 'Sending…' : 'Send request / अनुरोध भेजें'} disabled={reqBusy} onPress={sendDataRequest} />
    </Card>

    <Card style={{ gap: 12 }}>
      <SectionTitle hint="We stop using your data, delete your profile, cards, contacts and files, and close your account. Paid orders are kept as accounting records. This cannot be undone. / हम आपके डेटा का उपयोग बंद करते हैं, प्रोफ़ाइल, कार्ड, संपर्क और फ़ाइलें हटाते हैं और खाता बंद करते हैं। भुगतान किए गए ऑर्डर लेखा रिकॉर्ड के रूप में रखे जाते हैं।">Withdraw consent / सहमति वापस लें</SectionTitle>
      <PasswordField label="Current password" value={wdPassword} onChangeText={setWdPassword} />
      <Message>{wdError}</Message>
      <Button kind="danger" title={wdBusy ? 'Working…' : 'Withdraw consent and close account / सहमति वापस लें'} disabled={wdBusy}
        onPress={() => confirm('Withdraw your consent?', 'We will delete your profile, cards, contacts and files and close your account. Paid orders are kept as accounting records. This cannot be undone.', 'Withdraw and close', withdrawConsent)} />
    </Card>

    <Button kind="danger" icon="logout" title="Log out" onPress={() => confirm('Log out?', 'You will need to sign in again to use your dashboard.', 'Log out', signOut)} />
  </Screen>;
}

const styles = StyleSheet.create({
  dim: { color: colors.textDim, fontSize: 13, lineHeight: 19 }, name: { color: colors.text, fontWeight: '800' },
  cardRow: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, borderRadius: 12, borderWidth: 1, borderColor: colors.panelBorder },
});
