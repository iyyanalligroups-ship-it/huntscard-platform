import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { AccessibilityInfo, Animated, Easing, StyleSheet, Text, View } from 'react-native';
import { api } from '../api/client.js';

// The moving ribbon at the top of the main screens, same as the website's: lines come from the admin (Magic Poster
// Settings > Top ribbon); until something is saved there these short built-in lines show. No prices, delivery times,
// address or phone here.
export const BUILT_IN_LINES = [
  'Magic Posters that play a video when you scan them with your phone camera',
  'No app to install, no login to scan',
  'We deliver across India',
];
export const SECONDS_PER_LINE = { slow: 9, normal: 6, fast: 3.5 };
export const RIBBON_BG = '#1565ff';

// One shared copy of the setting: the ribbon and the header that holds it agree on whether it is shown.
let config = { enabled: true, speed: 'normal', items: undefined };
let requested = false;
const listeners = new Set();
const subscribe = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };

function request() {
  if (requested) return;
  requested = true;
  api.getSiteSettings()
    .then((s) => { if (s?.topRibbon) { config = { ...config, ...s.topRibbon }; listeners.forEach((fn) => fn()); } })
    .catch(() => { requested = false; }); // keep the built-in lines, try again next time
}

// The lines to show, or null when the admin switched the ribbon off.
export function ribbonLines(cfg) {
  const items = (Array.isArray(cfg.items) ? cfg.items : BUILT_IN_LINES).filter(Boolean);
  return cfg.enabled === false || items.length === 0 ? null : items;
}

export function useTopRibbon() {
  const cfg = useSyncExternalStore(subscribe, () => config);
  useEffect(request, []);
  return { lines: ribbonLines(cfg), speed: cfg.speed };
}

export default function TopRibbon({ lines, speed = 'normal' }) {
  const x = useRef(new Animated.Value(0)).current;
  const [width, setWidth] = useState(0); // width of one full set of lines
  const [still, setStill] = useState(false);
  useEffect(() => { AccessibilityInfo.isReduceMotionEnabled().then(setStill).catch(() => {}); }, []);

  // One set is repeated until it is wider than a phone, then drawn twice so the loop has no gap.
  const set = Array.from({ length: Math.max(1, Math.ceil(8 / lines.length)) }, () => lines).flat();
  const seconds = Math.max(14, set.length * (SECONDS_PER_LINE[speed] || 6));

  useEffect(() => {
    if (!width || still) return undefined;
    x.setValue(0);
    const loop = Animated.loop(Animated.timing(x, { toValue: -width, duration: seconds * 1000, easing: Easing.linear, useNativeDriver: true }));
    loop.start();
    return () => loop.stop();
  }, [width, seconds, still, x]);

  const row = (copy) => (
    <View key={copy} style={styles.set} onLayout={copy === 0 ? (e) => setWidth(e.nativeEvent.layout.width) : undefined}>
      {set.map((text, i) => (
        <View key={i} style={styles.item}>
          <Text style={styles.text} numberOfLines={1}>{text}</Text>
          <Text style={styles.dot}>•</Text>
        </View>
      ))}
    </View>
  );

  return (
    <View style={styles.bar} accessibilityRole="header" accessibilityLabel={lines.join('. ')}>
      <Animated.View style={[styles.track, { transform: [{ translateX: x }] }]}>
        {row(0)}
        {still ? null : row(1)}
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { height: 30, backgroundColor: RIBBON_BG, overflow: 'hidden', justifyContent: 'center' },
  track: { position: 'absolute', left: 0, top: 0, bottom: 0, flexDirection: 'row', alignItems: 'center' },
  set: { flexDirection: 'row', alignItems: 'center', flexShrink: 0 },
  item: { flexDirection: 'row', alignItems: 'center', flexShrink: 0 },
  text: { color: '#fff', fontSize: 12, fontWeight: '700' },
  dot: { color: 'rgba(255,255,255,0.7)', fontSize: 12, marginHorizontal: 18 },
});
