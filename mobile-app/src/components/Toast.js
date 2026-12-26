import { useCallback, useEffect, useRef, useState } from 'react';
import { Animated, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Glyph } from './Glyph.js';
import { colors } from '../theme/colors.js';

// A small message that slides in from the top, matches the app's blue/navy theme, and goes away by itself (or when tapped).
// const [toast, showToast] = useToast();  ...  showToast('Something went wrong', 'error');  ...  render {toast} once in the screen.
const TONES = {
  error: { color: colors.danger, icon: 'close', ms: 4500 },
  success: { color: '#16a34a', icon: 'check', ms: 3200 },
  info: { color: colors.holoCyan, icon: 'info', ms: 3500 },
};

export function Toast({ toast, onHide }) {
  const insets = useSafeAreaInsets();
  const y = useRef(new Animated.Value(-120)).current;
  const opacity = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (!toast) return undefined;
    y.setValue(-120); opacity.setValue(0);
    Animated.parallel([
      Animated.spring(y, { toValue: 0, useNativeDriver: true, speed: 16, bounciness: 6 }),
      Animated.timing(opacity, { toValue: 1, duration: 160, useNativeDriver: true }),
    ]).start();
    const timer = setTimeout(onHide, (TONES[toast.tone] || TONES.info).ms);
    return () => clearTimeout(timer);
  }, [toast]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!toast) return null;
  const tone = TONES[toast.tone] || TONES.info;
  return (
    <View pointerEvents="box-none" style={[styles.wrap, { top: insets.top + 10 }]}>
      <Animated.View style={{ width: '100%', maxWidth: 520, transform: [{ translateY: y }], opacity }}>
        <Pressable onPress={onHide} accessibilityRole="alert" style={[styles.toast, { borderLeftColor: tone.color }]}>
          <View style={[styles.iconBox, { backgroundColor: tone.color }]}><Glyph name={tone.icon} size={16} color="#ffffff" strokeWidth={2.6} /></View>
          <Text style={styles.text}>{toast.message}</Text>
        </Pressable>
      </Animated.View>
    </View>
  );
}

// Returns [element to render once, show(message, tone)].
export function useToast() {
  const [toast, setToast] = useState(null);
  const hide = useCallback(() => setToast(null), []);
  const show = useCallback((message, tone = 'info') => { if (message) setToast({ message: String(message), tone, id: Date.now() }); }, []);
  return [<Toast key="toast" toast={toast} onHide={hide} />, show];
}

const styles = StyleSheet.create({
  wrap: { position: 'absolute', left: 16, right: 16, zIndex: 1000, elevation: 1000, alignItems: 'center' }, // the toast itself is full width up to 520

  toast: {
    flexDirection: 'row', alignItems: 'center', gap: 12, width: '100%',
    backgroundColor: colors.panel, borderRadius: 14, borderWidth: 1, borderColor: colors.panelBorder, borderLeftWidth: 5,
    paddingVertical: 12, paddingHorizontal: 14, shadowColor: colors.navy, shadowOpacity: 0.18, shadowRadius: 14, shadowOffset: { width: 0, height: 6 }, elevation: 8,
  },
  iconBox: { width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  text: { flex: 1, color: colors.text, fontSize: 14, fontWeight: '600', lineHeight: 19 },
});
