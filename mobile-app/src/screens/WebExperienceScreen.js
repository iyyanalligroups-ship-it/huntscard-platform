import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, BackHandler, Linking, Platform, StyleSheet, Text, View } from 'react-native';
import { WebView } from 'react-native-webview';
import { Camera } from 'expo-camera';
import { useFocusEffect } from '@react-navigation/native';
import { WEB_URL } from '../api/client.js';
import { Button } from '../components/ui.js';
import { colors } from '../theme/colors.js';

// Hosts the website's own camera/AR experiences (Magic Camera, 3D Magic
// Camera, HuntsAR World). Those pages run MindAR + three.js against the live
// camera feed -- logic that exists, is tuned, and is shared with the website --
// so the app loads the very same pages in a camera-enabled WebView instead of
// maintaining a second AR pipeline that could drift from it.
// Run inside the page before it loads: tells the app how the camera is doing ('ready' = a camera video is playing, 'own' = the page shows
// its own loading message, 'none' = black so far), so the app can keep "Starting camera…" up until a live picture is on screen.
const CAMERA_WATCH = `(function () {
  var post = function (m) { try { window.ReactNativeWebView.postMessage(JSON.stringify(m)); } catch (e) {} };
  var last = '';
  setInterval(function () {
    var state = 'none', vids = document.querySelectorAll('video');
    for (var i = 0; i < vids.length; i++) {
      var v = vids[i];
      if (v.srcObject && v.videoWidth > 0 && v.readyState >= 2 && !v.paused && v.currentTime > 0.2) { state = 'ready'; break; }
    }
    if (state === 'none') {
      var txt = (document.body && document.body.innerText) || '';
      if (/Starting camera|Preparing|Compiling|Loading/i.test(txt)) state = 'own';
    }
    if (state !== last) { last = state; post({ type: 'cam', state: state }); }
  }, 400);
})(); true;`;

function WebExperience({ path, navigation }) {
  const [camState, setCamState] = useState('none');
  const [camTimeout, setCamTimeout] = useState(false);
  useEffect(() => { const t = setTimeout(() => setCamTimeout(true), 30000); return () => clearTimeout(t); }, []);
  const [permission, setPermission] = useState('checking');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const webRef = useRef(null);
  const canGoBack = useRef(false);

  useEffect(() => {
    Camera.requestCameraPermissionsAsync().then((result) => setPermission(result.granted ? 'granted' : 'denied')).catch(() => setPermission('denied'));
  }, []);

  useFocusEffect(useCallback(() => {
    if (Platform.OS !== 'android') return undefined;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (canGoBack.current && webRef.current) { webRef.current.goBack(); return true; }
      return false;
    });
    return () => sub.remove();
  }, []));

  if (permission === 'checking') return <View style={styles.center}><ActivityIndicator color={colors.holoCyan} /></View>;
  if (permission === 'denied') {
    return <View style={styles.center}>
      <Text style={styles.title}>Camera access needed</Text>
      <Text style={styles.text}>Allow camera access so the AR experience can see the card or poster you point it at.</Text>
      <Button title="Open app settings" onPress={() => Linking.openSettings()} style={{ alignSelf: 'stretch' }} />
      <Button kind="secondary" title="Try again" onPress={() => Camera.requestCameraPermissionsAsync().then((r) => setPermission(r.granted ? 'granted' : 'denied'))} style={{ alignSelf: 'stretch' }} />
      <Button kind="ghost" title="Go back" onPress={() => navigation.goBack()} />
    </View>;
  }

  return <View style={{ flex: 1, backgroundColor: '#000' }}>
    <WebView
      ref={webRef}
      source={{ uri: `${WEB_URL}${path}` }}
      style={{ flex: 1, backgroundColor: '#000' }}
      javaScriptEnabled
      domStorageEnabled
      allowsInlineMediaPlayback
      mediaPlaybackRequiresUserAction={false}
      mediaCapturePermissionGrantType="grant"
      allowsFullscreenVideo
      setSupportMultipleWindows={false}
      injectedJavaScriptBeforeContentLoaded={CAMERA_WATCH}
      onMessage={(e) => { try { const m = JSON.parse(e.nativeEvent.data); if (m.type === 'cam') setCamState(m.state); } catch { /* not ours */ } }}
      onLoadStart={() => setCamState('none')}
      onNavigationStateChange={(state) => { canGoBack.current = state.canGoBack; }}
      onLoadEnd={() => setLoading(false)}
      onError={(event) => { setLoading(false); setError(event.nativeEvent.description || 'Could not load the experience.'); }}
      onHttpError={(event) => { setLoading(false); setError(`The page returned an error (${event.nativeEvent.statusCode}).`); }}
    />
    {loading || (camState === 'none' && !camTimeout) ? <View style={[StyleSheet.absoluteFill, styles.center, !loading && { backgroundColor: 'transparent' }]} pointerEvents="none"><ActivityIndicator color={colors.holoCyan} /><Text style={styles.text}>Starting camera…</Text></View> : null}
    {error ? <View style={[StyleSheet.absoluteFill, styles.center, { backgroundColor: colors.space }]}>
      <Text style={styles.title}>Couldn't open the experience</Text><Text style={styles.text}>{error}</Text>
      <Text style={styles.text}>Check that EXPO_PUBLIC_WEB_URL points at the running website ({WEB_URL}).</Text>
      <Button title="Go back" kind="secondary" onPress={() => navigation.goBack()} style={{ alignSelf: 'stretch' }} />
    </View> : null}
  </View>;
}

const card = (route) => (route.params?.cardNumber ? `?card=${route.params.cardNumber}` : '');

export function MagicCameraScreen({ navigation, route }) {
  const id = route.params?.clientId;
  return <WebExperience navigation={navigation} path={id ? `/magic-camera/${id}${card(route)}` : '/magic-camera'} />;
}

export function MagicCamera3DScreen({ navigation, route }) {
  const id = route.params?.clientId;
  return <WebExperience navigation={navigation} path={id ? `/magic-camera-3d/${id}${card(route)}` : '/magic-camera-3d'} />;
}

export function ArExperienceScreen({ navigation, route }) {
  const { clientId, cardNumber } = route.params || {};
  return <WebExperience navigation={navigation} path={`/c/${clientId}?ar=1${cardNumber ? `&card=${cardNumber}` : ''}`} />;
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24, backgroundColor: colors.space },
  title: { color: colors.text, fontSize: 20, fontWeight: '800', textAlign: 'center' }, text: { color: colors.textDim, textAlign: 'center', lineHeight: 20 },
});
