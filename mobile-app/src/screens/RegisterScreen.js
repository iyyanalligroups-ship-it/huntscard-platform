import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { api } from '../api/client.js';
import { useAuth } from '../auth/AuthContext.js';
import DateTimeField from '../components/DateTimeField.js';
import { Button, Card, Field, Message, PasswordField, Screen, SelectField, Title } from '../components/ui.js';
import { onlyDigits } from '../lib/format.js';
import { MIN_PASSWORD_LENGTH, newPasswordError } from '../lib/passwordRules.js';
import { colors } from '../theme/colors.js';

const OTP_RESEND_COOLDOWN_SECONDS = 45; // the server refuses a new code sooner than this

export default function RegisterScreen({ navigation }) {
  const { register } = useAuth();
  const [form, setForm] = useState({ fullName: '', phone: '', gender: '', loginEmail: '', password: '', designation: '' });
  const [dob, setDob] = useState(null);
  const [agreed, setAgreed] = useState(false); // Privacy Policy accepted + 18 or older (DPDP)
  // phone verification: a 6-digit code sent by SMS proves the number before the account is created
  const [otpSent, setOtpSent] = useState(false);
  const [otp, setOtp] = useState('');
  const [phoneToken, setPhoneToken] = useState('');
  const [cooldown, setCooldown] = useState(0);
  const [otpBusy, setOtpBusy] = useState(false);
  const [otpError, setOtpError] = useState('');
  useEffect(() => {
    if (cooldown <= 0) return undefined;
    const timer = setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => clearTimeout(timer);
  }, [cooldown]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (key, fn = (v) => v) => (value) => setForm((c) => ({ ...c, [key]: fn(value) }));

  // changing the number starts the verification again
  function changePhone(value) {
    setForm((c) => ({ ...c, phone: onlyDigits(value, 10) }));
    setOtpSent(false); setOtp(''); setPhoneToken(''); setCooldown(0); setOtpError('');
  }

  async function sendOtp() {
    setOtpError('');
    if (form.phone.length !== 10) return setOtpError('Enter exactly 10 digits.');
    setOtpBusy(true);
    try { await api.requestRegistrationOtp(form.phone); setOtpSent(true); setOtp(''); setPhoneToken(''); setCooldown(OTP_RESEND_COOLDOWN_SECONDS); }
    catch (err) { setOtpError(err.message); } finally { setOtpBusy(false); }
  }

  async function verifyOtp() {
    setOtpError('');
    if (otp.length !== 6) return setOtpError('Enter the 6-digit verification code.');
    setOtpBusy(true);
    try { const res = await api.verifyRegistrationOtp(form.phone, otp); setPhoneToken(res.verificationToken); setCooldown(0); }
    catch (err) { setOtpError(err.message); } finally { setOtpBusy(false); }
  }

  async function submit() {
    setError('');
    if (!phoneToken) return setError('Verify your phone number before creating your account.');
    if (!dob) return setError('Enter your date of birth.');
    const eighteenth = new Date(dob.getFullYear() + 18, dob.getMonth(), dob.getDate());
    if (eighteenth > new Date()) return setError('You must be 18 years or older to create an account.');
    if (!agreed) return setError('Please accept the Privacy Policy and confirm that you are 18 years or older.');
    setBusy(true);
    try {
      const dateOfBirth = dob ? `${dob.getFullYear()}-${String(dob.getMonth() + 1).padStart(2, '0')}-${String(dob.getDate()).padStart(2, '0')}` : undefined;
      await register({ fullName: form.fullName, phone: form.phone, gender: form.gender || undefined, dateOfBirth, acceptedPrivacy: true, confirmedAdult: true, phoneVerificationToken: phoneToken, loginEmail: form.loginEmail.trim().toLowerCase(), password: form.password, designation: form.designation || undefined });
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  }

  return <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
    <Screen><Card style={styles.form}>
      <Title subtitle="Free to sign up — pick and pay for your card once you're in.">Create your account</Title>
      <Field label="Full name" placeholder="e.g. Priya Sharma" autoComplete="name" value={form.fullName} onChangeText={set('fullName')} />
      <Field label="Contact number" placeholder="e.g. 9876543210" autoComplete="tel" value={form.phone} onChangeText={changePhone} keyboardType="number-pad" maxLength={10} editable={!phoneToken} hint={phoneToken ? 'Phone number verified ✓' : 'Enter exactly 10 digits, then verify it with a code sent by SMS.'} />
      {!phoneToken ? <View style={styles.otpBox}>
        <Button kind="secondary" title={otpBusy && !otpSent ? 'Sending…' : otpSent ? (cooldown > 0 ? `Resend code in ${cooldown}s` : 'Resend code') : 'Send verification code'} disabled={otpBusy || form.phone.length !== 10 || cooldown > 0} onPress={sendOtp} />
        {otpSent ? <>
          <Field label="Verification code" placeholder="6-digit code" autoComplete="sms-otp" textContentType="oneTimeCode" value={otp} onChangeText={(v) => setOtp(onlyDigits(v, 6))} keyboardType="number-pad" maxLength={6} />
          <Button title={otpBusy ? 'Verifying…' : 'Verify phone'} disabled={otpBusy || otp.length !== 6} onPress={verifyOtp} />
        </> : null}
        <Message>{otpError}</Message>
      </View> : null}
      <SelectField label="Gender (optional)" value={form.gender} onChange={set('gender')} options={[{ value: '', label: 'Prefer not to say' }, { value: 'male', label: 'Male' }, { value: 'female', label: 'Female' }, { value: 'other', label: 'Other' }]} />
      <DateTimeField label="Date of birth (you must be 18 or older)" value={dob} onChange={setDob} maximumDate={new Date()} placeholder="Select date" />
      <Field label="Email" placeholder="e.g. priya@example.com" value={form.loginEmail} onChangeText={set('loginEmail', (v) => v.toLowerCase())} keyboardType="email-address" autoCapitalize="none" />
      <Field label="Designation (optional)" placeholder="e.g. Software Engineer, Manager" value={form.designation} onChangeText={set('designation')} />
      <PasswordField label="Password" placeholder="Create a password" value={form.password} onChangeText={set('password')} hint={`At least ${MIN_PASSWORD_LENGTH} characters.`} error={newPasswordError(form.password)} />
      <Pressable onPress={() => setAgreed((a) => !a)} accessibilityRole="checkbox" accessibilityState={{ checked: agreed }} style={styles.consent}>
        <View style={[styles.box, agreed && styles.boxOn]}>{agreed ? <Text style={styles.tick}>✓</Text> : null}</View>
        <Text style={styles.consentText}>I am 18 years or older and I accept the <Text style={{ fontWeight: '700' }} onPress={() => navigation.navigate('Privacy Policy')}>Privacy Policy</Text> and <Text style={{ fontWeight: '700' }} onPress={() => navigation.navigate('Terms & Conditions')}>Terms</Text>. My name, phone number and the details I add are used to create and run my account and my card, verify me and contact me about it.</Text>
      </Pressable>
      <Message>{error}</Message>
      <Button title={busy ? 'Creating account…' : 'Create account'} disabled={busy || !phoneToken || !agreed || !dob || !form.fullName || form.phone.length !== 10 || !form.loginEmail || form.password.length < MIN_PASSWORD_LENGTH} onPress={submit} />
      <Text style={{ color: colors.textDim, fontSize: 12, textAlign: 'center' }}>By creating an account you agree to our <Text style={{ fontWeight: '700' }} onPress={() => navigation.navigate('Terms & Conditions')}>Terms</Text> and <Text style={{ fontWeight: '700' }} onPress={() => navigation.navigate('Privacy Policy')}>Privacy Policy</Text>.</Text>
      <Button kind="ghost" title="Already have an account? Log in" onPress={() => navigation.navigate('Login')} />
    </Card></Screen>
  </KeyboardAvoidingView>;
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.space }, form: { gap: 14 },
  otpBox: { gap: 10 },
  consent: { flexDirection: 'row', gap: 10, alignItems: 'flex-start' },
  box: { width: 22, height: 22, borderRadius: 5, borderWidth: 2, borderColor: colors.textDim, alignItems: 'center', justifyContent: 'center', marginTop: 1 },
  boxOn: { backgroundColor: colors.text, borderColor: colors.text },
  tick: { color: colors.space, fontWeight: '900', fontSize: 14, lineHeight: 16 },
  consentText: { flex: 1, color: colors.textDim, fontSize: 12, lineHeight: 18 },
});
