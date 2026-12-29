import { useCallback, useState } from 'react';
import { Alert, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { api } from '../api/client.js';
import { useAuth } from '../auth/AuthContext.js';
import { Button, Card, Field, Loading, Message, PasswordField, Pill, Screen, SectionTitle, SelectField, Title } from '../components/ui.js';
import CallerIdCard from '../components/CallerIdCard.js';
import PermissionsCard from '../components/PermissionsCard.js';
import { colors } from '../theme/colors.js';

function confirm(title, message, confirmLabel, onConfirm) {
  Alert.alert(title, message, [{ text: 'Cancel', style: 'cancel' }, { text: confirmLabel, style: 'destructive', onPress: onConfirm }]);
}

const DATA_REQUESTS = [
  { value: 'copy', label: 'Send me a copy of my data', wording: 'a copy of my personal data' },
  { value: 'correct', label: 'Correct my data', wording: 'correction of my personal data' },
  { value: 'erase', label: 'Delete my data', wording: 'deletion of my personal data' },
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
  const [graceDays, setGraceDays] = useState(7); // how long a withdrawn account can still be restored (0 = deleted at once)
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
    api.getProfile().then((p) => { setCardActive(p.cardActive !== false); setAccepted(p.consentAcceptedAt || null); if (typeof p.withdrawalGraceDays === 'number') setGraceDays(p.withdrawalGraceDays); }).catch(() => {});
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
    if (reqKind === 'correct' && reqText.trim().length < 10) return setReqError('Write what is wrong and what it should be.');
    setReqBusy(true);
    try {
      const extra = reqText.trim() ? '\n\n' + reqText.trim() : '';
      await api.createTicket({ category: 'account', subject: `Data request: ${chosen.wording}`.slice(0, 120), description: `DATA REQUEST (DPDP): I ask for ${chosen.wording}.${extra}`.slice(0, 2000) });
      setReqSent(true); setReqText('');
    } catch (err) { setReqError(err.message); } finally { setReqBusy(false); }
  }

  async function withdrawConsent() {
    setWdError('');
    if (!wdPassword) return setWdError('Enter your current password to confirm.');
    setWdBusy(true);
    try {
      const r = await api.withdrawConsent(wdPassword);
      if (r && r.pending && r.purgeAt) {
        // tell them now: they are about to be signed out
        const until = new Date(r.purgeAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' });
        Alert.alert('Your account is closed', `You have ${graceDays} days to get it back. Contact support before ${until} and we can restore it. After that date your data is deleted for good and cannot be recovered.`);
      }
      await signOut();
    }
    catch (err) { setWdError(err.message); setWdBusy(false); }
  }

  return <Screen refreshing={false} onRefresh={load}>
    <Title subtitle="Change your password whenever you like.">Settings</Title>
    <PermissionsCard />
    <CallerIdCard />
    <Card style={{ gap: 14 }}>
      <SectionTitle>Change password</SectionTitle>
      <Message>{error}</Message>
      {saved && !error ? <Message tone="success">Password updated.</Message> : null}
      <PasswordField label="Current password" placeholder="Enter your current password" value={form.current} onChangeText={set('current')} />
      <PasswordField label="New password" placeholder="Enter a new password" value={form.next} onChangeText={set('next')} hint="At least 8 characters." />
      <PasswordField label="Confirm new password" placeholder="Re-enter the new password" value={form.confirm} onChangeText={set('confirm')} />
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
      <SectionTitle>Privacy & consent</SectionTitle>
      <Text style={styles.dim}>{accepted === undefined ? 'Checking…' : accepted ? `Privacy Policy accepted on ${new Date(accepted).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })}.` : 'No acceptance recorded yet. You will see a banner on your dashboard to accept.'}</Text>
      <Text style={styles.dim}>Your name, phone number and email run your account and card. What you put on your card is shown to people who tap or scan it. Your contacts, their photos, card artwork, orders and messages stay private to you.</Text>
      <Button kind="secondary" title="Read the Privacy Policy" onPress={() => navigation.navigate('Privacy Policy')} />
    </Card>

    <Card style={{ gap: 12 }}>
      <SectionTitle hint="We answer within 90 days and send your data only to the phone number or email on your account.">Request my data</SectionTitle>
      <SelectField label="What do you need?" value={reqKind} onChange={setReqKind} options={DATA_REQUESTS.map((r) => ({ value: r.value, label: r.label }))} />
      <Field label={reqKind === 'correct' ? 'What should be corrected? *' : 'Anything we should know? (optional)'} multiline value={reqText} onChangeText={setReqText} />
      <Message>{reqError}</Message>
      {reqSent ? <Message tone="success">Request sent. We answer within 90 days.</Message> : null}
      <Button title={reqBusy ? 'Sending…' : 'Send request'} disabled={reqBusy} onPress={sendDataRequest} />
    </Card>

    <Card style={{ gap: 12 }}>
      <SectionTitle hint={graceDays > 0 ? `Your account is closed right away. Your profile, cards, contacts and files are deleted for good after ${graceDays} days. If you change your mind before then, contact support and we can bring it back. Paid orders are kept as accounting records.` : 'We stop using your data, delete your profile, cards, contacts and files, and close your account. Paid orders are kept as accounting records. This cannot be undone.'}>Withdraw consent</SectionTitle>
      <PasswordField label="Current password" placeholder="Enter your current password" value={wdPassword} onChangeText={setWdPassword} />
      <Message>{wdError}</Message>
      <Button kind="danger" title={wdBusy ? 'Working…' : 'Withdraw consent and close account'} disabled={wdBusy}
        onPress={() => confirm('Withdraw your consent?', graceDays > 0 ? `Your account is closed right away and your data is deleted for good after ${graceDays} days. Contact support before then if you change your mind. Paid orders are kept as accounting records.` : 'We will delete your profile, cards, contacts and files and close your account. Paid orders are kept as accounting records. This cannot be undone.', 'Withdraw and close', withdrawConsent)} />
    </Card>

    <Button kind="danger" icon="logout" title="Log out" onPress={() => confirm('Log out?', 'You will need to sign in again to use your dashboard.', 'Log out', signOut)} />
  </Screen>;
}

const styles = StyleSheet.create({
  dim: { color: colors.textDim, fontSize: 13, lineHeight: 19 }, name: { color: colors.text, fontWeight: '800' },
  cardRow: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, borderRadius: 12, borderWidth: 1, borderColor: colors.panelBorder },
});
