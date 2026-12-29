import { useState } from 'react';
import { Image, KeyboardAvoidingView, Platform, StyleSheet, Text, View } from 'react-native';
import { useAuth } from '../auth/AuthContext.js';
import { api } from '../api/client.js';
import { Button, Card, Field, PasswordField, Screen, Title, ui } from '../components/ui.js';
import { useToast } from '../components/Toast.js';
import { colors } from '../theme/colors.js';
import { onlyDigits } from '../lib/format.js';

export default function LoginScreen({ navigation }) {
  const { signIn, signInWithOtp } = useAuth();
  const [mode, setMode] = useState('password');
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [phone, setPhone] = useState('');
  const [otp, setOtp] = useState('');
  const [otpSent, setOtpSent] = useState(false);
  const [busy, setBusy] = useState(false);
  // Messages pop up as a toast at the top instead of sitting inside the form. setError('') / setMessage('') just do nothing.
  const [toast, showToast] = useToast();
  const setError = (text) => { if (text) showToast(text, 'error'); };
  const setMessage = (text) => { if (text) showToast(text, 'success'); };

  // The buttons stay disabled until the form is valid: a real email or a 10-digit phone number, plus a password; a 10-digit phone for OTP, plus the code.
  const id = identifier.trim();
  const identifierOk = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(id) || /^\d{10}$/.test(id.replace(/[\s-]/g, ''));
  const passwordFormOk = identifierOk && password.length > 0;
  const otpFormOk = phone.length === 10 && (!otpSent || otp.trim().length >= 4);

  async function submitPassword() {
    if (busy) return;
    if (!passwordFormOk) { setError(identifierOk ? 'Enter your password.' : 'Enter a valid email or 10-digit phone number.'); return; }
    setBusy(true); setError('');
    try { await signIn(identifier.trim(), password); } catch (err) { setError(err.message); } finally { setBusy(false); }
  }

  async function requestOtp() {
    if (busy) return;
    if (phone.length !== 10) { setError('Enter your 10-digit phone number.'); return; }
    setBusy(true); setError(''); setMessage('');
    try {
      const response = await api.requestLoginOtp(phone.trim());
      setOtpSent(true);
      setMessage(response.message || 'OTP sent.');
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  }

  async function verifyOtp() {
    if (busy) return;
    if (otp.trim().length < 4) { setError('Enter the code you received.'); return; }
    setBusy(true); setError('');
    try { await signInWithOtp(phone.trim(), otp.trim()); } catch (err) { setError(err.message); } finally { setBusy(false); }
  }

  return (
    <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      {toast}
      <Screen contentStyle={styles.content} keyboardTaps="handled">
        <View style={styles.brand}><View style={styles.logoTile}><Image source={require('../../assets/wolf-source.png')} style={styles.logoImg} resizeMode="contain" /></View><Text style={styles.logo}>HuntsTAG</Text><Text style={styles.tagline}>Your smart identity, in your pocket.</Text></View>
        <Card style={styles.form}>
          <Title subtitle="Use the same account as the HuntsTAG client website.">Welcome back</Title>
          <View style={styles.tabs}>
            <Button compact title="Password" kind={mode === 'password' ? 'primary' : 'secondary'} onPress={() => { setMode('password'); setError(''); }} style={styles.tab} />
            <Button compact title="Phone OTP" kind={mode === 'otp' ? 'primary' : 'secondary'} onPress={() => { setMode('otp'); setPhone((p) => p || onlyDigits(identifier, 10)); setError(''); }} style={styles.tab} />
          </View>
          {mode === 'password' ? <>
            <Field label="Email or phone" placeholder="Email or 10-digit phone number" value={identifier} onChangeText={setIdentifier} autoCapitalize="none" keyboardType="email-address" returnKeyType="next" />
            <PasswordField label="Password" placeholder="Your password" value={password} onChangeText={setPassword} returnKeyType="go" onSubmitEditing={submitPassword} />
            <Button title={busy ? 'Signing in…' : 'Sign in'} disabled={busy} onPress={submitPassword} />
          </> : <>
            <Field label="Phone number" placeholder="10-digit phone number" value={phone} onChangeText={(v) => setPhone(onlyDigits(v, 10))} keyboardType="number-pad" maxLength={10} hint="OTP login works with the phone number only." />
            {otpSent && <Field label="6-digit OTP" placeholder="Enter the code you received" value={otp} onChangeText={setOtp} keyboardType="number-pad" maxLength={6} />}
            <Button title={busy ? 'Please wait…' : otpSent ? 'Verify OTP' : 'Send OTP'} disabled={busy} onPress={otpSent ? verifyOtp : requestOtp} />
          </>}
          <Button title="Create an account" kind="secondary" onPress={() => navigation.navigate('Register')} />
          <Button title="Forgot password?" kind="secondary" onPress={() => navigation.navigate('ForgotPassword')} />
          <Button title="Browse without an account" kind="ghost" onPress={() => navigation.navigate('Public')} />
        </Card>
      </Screen>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  logoTile: { width: 76, height: 76, borderRadius: 22, backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: colors.panelBorder, marginBottom: 10 },
  logoImg: { width: 56, height: 36 },
  flex: { flex: 1, backgroundColor: colors.space },
  content: { flexGrow: 1, justifyContent: 'flex-start', paddingTop: 28, paddingBottom: 48 },
  brand: { alignItems: 'center', marginBottom: 10 },
  logo: { color: colors.holoCyan, fontSize: 32, fontWeight: '900', letterSpacing: -1 },
  tagline: { ...ui.subtitle, textAlign: 'center' },
  form: { gap: 14 },
  tabs: { flexDirection: 'row', gap: 8 },
  tab: { flex: 1 },
});
