import { useCallback, useState } from 'react';
import { StyleSheet, Text } from 'react-native';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { api } from '../api/client.js';
import { getCallerIdStatus, setupChecklist } from '../native/callerId.js';
import { colors } from '../theme/colors.js';
import { Button, Card } from './ui.js';

// Shown on the dashboard after login until Caller ID is fully set up: the account switch ("show my name when I call") and, on an
// Android phone, the phone side (caller ID app role + every permission in the Settings checklist). "Later" hides it until the app is
// opened again. Everything is done on the Settings -> Caller ID card, which this opens.
let hiddenThisRun = false;

export default function CallerIdSetupBanner() {
  const navigation = useNavigation();
  const [todo, setTodo] = useState([]);

  useFocusEffect(useCallback(() => {
    if (hiddenThisRun) return undefined;
    let live = true;
    Promise.all([api.callerIdStatus().catch(() => null), getCallerIdStatus().catch(() => null)]).then(([account, device]) => {
      if (!live) return;
      const missing = [];
      if (account && account.hasPhone && !account.optIn) missing.push('Show my name when I call someone');
      if (device?.supported) {
        if (!(device.roleHeld && device.configured)) missing.push('See who is calling you on this phone');
        setupChecklist(device).filter((i) => i.ok === false).forEach((i) => missing.push(i.label));
      }
      setTodo([...new Set(missing)]);
    });
    return () => { live = false; };
  }, []));

  if (!todo.length) return null;
  return <Card style={{ gap: 10 }}>
    <Text style={styles.title}>Set up Caller ID</Text>
    <Text style={styles.text}>See which HuntsTAG member is calling you, and let members see you. Still to do:</Text>
    {todo.map((t) => <Text key={t} style={styles.text}>• {t}</Text>)}
    <Button title="Set up now" onPress={() => navigation.navigate('Settings')} />
    <Button kind="secondary" title="Later" onPress={() => { hiddenThisRun = true; setTodo([]); }} />
  </Card>;
}

const styles = StyleSheet.create({
  title: { color: colors.text, fontWeight: '800', fontSize: 15 },
  text: { color: colors.textDim, fontSize: 13, lineHeight: 19 },
});
