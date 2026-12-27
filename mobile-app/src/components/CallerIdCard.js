import { useCallback, useState } from 'react';
import { Alert, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { api } from '../api/client.js';
import { Button, Card, Field, Message, Pill, SectionTitle } from './ui.js';
import { disableCallerIdOnDevice, enableCallerIdOnDevice, getCallerIdStatus, openDefaultAppsSettings, openOverlaySettings } from '../native/callerId.js';
import { colors } from '../theme/colors.js';

// Settings card for Caller ID. Two independent switches:
//  1. "Show my name when I call someone" -- on the ACCOUNT, off until the person proves the number with an SMS code.
//  2. "Identify callers on this phone" -- on this DEVICE: makes HuntsTAG the phone's caller-ID app (Android allows only one).
export default function CallerIdCard() {
  const [account, setAccount] = useState(null); // { optIn, phone, hasPhone }
  const [device, setDevice] = useState(null); // see native/callerId.js getCallerIdStatus
  const [otpSent, setOtpSent] = useState(false);
  const [otp, setOtp] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [note, setNote] = useState('');

  const load = useCallback(() => {
    api.callerIdStatus().then(setAccount).catch(() => setAccount(null));
    getCallerIdStatus().then(setDevice).catch(() => setDevice(null));
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  async function run(key, fn) {
    setError(''); setNote(''); setBusy(key);
    try { await fn(); } catch (err) { setError(err.message || 'Something went wrong.'); } finally { setBusy(''); }
  }

  const sendCode = () => run('send', async () => {
    await api.callerIdRequestOtp();
    setOtpSent(true); setOtp('');
    setNote(`We sent a 6-digit code by SMS to ${account?.phone || 'your phone number'}.`);
  });
  const confirmCode = () => run('confirm', async () => {
    await api.callerIdEnable(otp.trim());
    setOtpSent(false); setOtp(''); load();
    setNote('Done. People you call will now see your name if they use HuntsTAG caller ID.');
  });
  const turnOffAccount = () => run('off', async () => { await api.callerIdDisable(); load(); });

  const enableDevice = () => Alert.alert(
    'Identify callers on this phone?',
    'When someone calls you, HuntsTAG sends the number of whoever is calling to our server to check whether they are a HuntsTAG member who chose to show their name. The number is not stored. Android will ask you to choose HuntsTAG as your caller ID app, which replaces any other (for example Truecaller).',
    [{ text: 'Cancel', style: 'cancel' }, { text: 'Continue', onPress: () => run('device', async () => {
      const r = await enableCallerIdOnDevice();
      if (!r.ok) setError(r.reason);
      load();
    }) }],
  );
  const disableDevice = () => run('device', async () => { await disableCallerIdOnDevice(); load(); setNote('Caller ID is off on this phone. To give the caller ID role back to another app, open Default apps.'); });

  const deviceOn = Boolean(device?.supported && device.roleHeld && device.configured);

  return <Card style={{ gap: 14 }}>
    <SectionTitle hint="See who is calling when the caller is a HuntsTAG member, and let members see you.">Caller ID</SectionTitle>
    <Message>{error}</Message>
    {note && !error ? <Message tone="success">{note}</Message> : null}

    <View style={styles.block}>
      <View style={styles.row}><Text style={styles.name}>Show my name when I call someone</Text>{account ? <Pill tone={account.optIn ? 'cyan' : 'dim'}>{account.optIn ? 'On' : 'Off'}</Pill> : null}</View>
      <Text style={styles.dim}>Off unless you turn it on. Only your name is shown, and only to HuntsTAG members you call from {account?.phone || 'your registered number'}. Tapping it opens your public profile.</Text>
      {account && !account.hasPhone ? <Text style={styles.dim}>Add a 10-digit phone number to your profile first.</Text> : null}
      {account?.optIn
        ? <Button kind="secondary" title={busy === 'off' ? 'Turning off…' : 'Turn off'} disabled={Boolean(busy)} onPress={turnOffAccount} />
        : otpSent
          ? <>
            <Field label="6-digit code" value={otp} onChangeText={setOtp} keyboardType="number-pad" maxLength={6} />
            <Button title={busy === 'confirm' ? 'Checking…' : 'Confirm and turn on'} disabled={Boolean(busy) || otp.trim().length !== 6} onPress={confirmCode} />
            <Button kind="ghost" title={busy === 'send' ? 'Sending…' : 'Send a new code'} disabled={Boolean(busy)} onPress={sendCode} />
          </>
          : <Button title={busy === 'send' ? 'Sending code…' : 'Turn on (verify my number)'} disabled={Boolean(busy) || !account?.hasPhone} onPress={sendCode} />}
    </View>

    <View style={styles.block}>
      <View style={styles.row}><Text style={styles.name}>Identify callers on this phone</Text>{device?.supported ? <Pill tone={deviceOn ? 'cyan' : 'dim'}>{deviceOn ? 'On' : 'Off'}</Pill> : null}</View>
      {device && !device.supported ? <Text style={styles.dim}>This needs the HuntsTAG Android app on Android 10 or newer.</Text> : <>
        <Text style={styles.dim}>Shows the caller's name when a HuntsTAG member who chose to show their name calls you, even if you have them saved. Incoming numbers are sent to HuntsTAG for the check and are not stored. Needs notification permission, and contacts permission so people you saved are identified too.</Text>
        {device?.roleHeld && !device.configured ? <Text style={styles.dim}>Reconnecting… open this screen again in a moment.</Text> : null}
        {deviceOn
          ? <>
            {device.overlay
              ? <Text style={styles.dim}>The name also pops up over the call screen.</Text>
              : <>
                <Text style={styles.dim}>Right now the name only shows as a notification, which can sit behind the call screen. Allow "Display over other apps" for HuntsTAG to see it on top of the call.</Text>
                <Button kind="secondary" title="Allow popup over the call screen" onPress={openOverlaySettings} />
              </>}
            <Button kind="secondary" title={busy === 'device' ? 'Turning off…' : 'Turn off on this phone'} disabled={Boolean(busy)} onPress={disableDevice} />
            <Button kind="ghost" title="Change caller ID app (Android settings)" onPress={openDefaultAppsSettings} />
          </>
          : <Button title={busy === 'device' ? 'Working…' : 'Turn on for this phone'} disabled={Boolean(busy) || !device} onPress={enableDevice} />}
      </>}
    </View>
  </Card>;
}

const styles = StyleSheet.create({
  block: { gap: 10, padding: 12, borderRadius: 12, borderWidth: 1, borderColor: colors.panelBorder },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  name: { color: colors.text, fontWeight: '800', flex: 1 },
  dim: { color: colors.textDim, fontSize: 13, lineHeight: 19 },
});
