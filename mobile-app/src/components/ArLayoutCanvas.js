import { useEffect, useMemo, useRef, useState } from 'react';
import { Animated, Easing, StyleSheet, Text, View } from 'react-native';
import SafeImage from './SafeImage.js';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { resolveAssetUrl } from '../api/client.js';
import { NativeVideo } from './Media.js';
import { colors } from '../theme/colors.js';
import { ThemedIcon } from './MagicThemeSample.js';

export const POSITION_MIN = -60;
export const POSITION_MAX = 160;
const DEFAULT_RANGE = { xMin: POSITION_MIN, xMax: POSITION_MAX, yMin: POSITION_MIN, yMax: POSITION_MAX };

function Handle({ theme, item, canvasW, canvasH, range, selected, onMove, onGrant, onRelease, onSelect, onTap }) {
  const start = useRef({ x: 0, y: 0 });
  const moved = useRef(false);
  // The gesture is created once; everything it needs is read from this ref, so re-renders during a drag
  // (every move updates the position) never replace it mid-gesture.
  const live = useRef({});
  live.current = { item, canvasW, canvasH, range, onMove, onGrant, onRelease, onSelect, onTap };
  const gesture = useMemo(() => Gesture.Pan()
    .runOnJS(true)
    .minDistance(0)
    .enabled(true)
    .onBegin(() => {
      const { item: it } = live.current;
      if (it.fixed) return;
      start.current = { x: it.pos.x, y: it.pos.y };
      moved.current = false;
      live.current.onSelect?.(it.key);
      live.current.onGrant?.();
    })
    .onUpdate((e) => {
      const { canvasW: w, canvasH: h, onMove: move, item: it, range: r } = live.current;
      if (it.fixed) return;
      if (Math.hypot(e.translationX, e.translationY) > 6) moved.current = true;
      const clampTo = (v, lo, hi) => Math.round(Math.max(lo, Math.min(hi, v)));
      move(it.key, {
        x: clampTo(start.current.x + (e.translationX / w) * (r.xMax - r.xMin), r.xMin, r.xMax),
        y: clampTo(start.current.y + (e.translationY / h) * (r.yMax - r.yMin), r.yMin, r.yMax),
      });
    })
    .onFinalize(() => {
      live.current.onRelease?.();
      // A plain tap (no real movement) is also a "pick this one" -- the screen scrolls to its controls.
      if (!moved.current && !live.current.item.fixed) live.current.onTap?.(live.current.item.key);
    }), []);

  const left = ((item.pos.x - range.xMin) / (range.xMax - range.xMin)) * canvasW;
  const top = ((item.pos.y - range.yMin) / (range.yMax - range.yMin)) * canvasH;
  // The chosen Magic button style: icon-only buttons (Social = one per platform); Classic keeps the text pills.
  if (theme && theme !== 'classic' && item.faces?.length) {
    const size = 36; const rowW = item.faces.length * (size - 2);
    return (
      <GestureDetector gesture={gesture}>
        <View collapsable={false} style={[{ position: 'absolute', left: left - rowW / 2, top: top - size / 2, flexDirection: 'row', transform: [{ scale: item.scale ?? 1 }] }, selected && styles.iconOn]}>
          {item.faces.map((f) => <ThemedIcon key={f.key} theme={theme} sample={f} size={size} />)}
        </View>
      </GestureDetector>
    );
  }
  return (
    <GestureDetector gesture={gesture}>
      <View collapsable={false} style={[styles.handle, { left: left - 34, top: top - 18, transform: [{ scale: item.scale ?? 1 }] }, item.fixed && styles.handleFixed, selected && styles.handleOn]}>
        <Text style={[styles.handleText, (item.fixed || selected) && { color: '#ffffff' }]} numberOfLines={1}>{item.label}</Text>
      </View>
    </GestureDetector>
  );
}

// The advertisement video as it opens in the scan: beside the card, top edges level, its width growing from the card's edge
// outwards, on a loop.
function AdPreview({ uri, enabled, left, top, width }) {
  const grow = useRef(new Animated.Value(0.02)).current;
  useEffect(() => {
    const loop = Animated.loop(Animated.sequence([
      Animated.delay(300),
      Animated.timing(grow, { toValue: 1, duration: 1100, easing: Easing.out(Easing.cubic), useNativeDriver: true }),
      Animated.delay(2000),
      Animated.timing(grow, { toValue: 0.02, duration: 500, useNativeDriver: true }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [grow]);
  return (
    <Animated.View pointerEvents="none" style={{ position: 'absolute', left, top, width, opacity: enabled ? 1 : 0.35, transformOrigin: 'left center', transform: [{ scaleX: grow }], borderRadius: 6, overflow: 'hidden', backgroundColor: '#000' }}>
      <NativeVideo uri={uri} muted loop autoplay nativeControls={false} style={{ width: '100%', aspectRatio: 16 / 9 }} />
    </Animated.View>
  );
}

// 2D stand-in for the website's drag-and-orbit ArScanPreview: the card sits inside a larger canvas (by default positions
// run from -60% to 160% of the card), and every AR element is a draggable chip. Positions are the exact same {x, y}
// percentages the backend stores, so layouts stay interchangeable with the web editor. `range` widens or shifts the area
// (the Magic Business Card editor needs room above the card and to its right); `adUri` previews the advertisement video.
export default function ArLayoutCanvas({ cardUri, aspect, items, selectedKey, onSelect, onTap, onDragPosition, onDragStateChange, range = DEFAULT_RANGE, adUri, adEnabled, theme }) {
  const [width, setWidth] = useState(0);
  const rangeW = range.xMax - range.xMin;
  const rangeH = range.yMax - range.yMin;
  const cardW = (width * 100) / rangeW;
  const cardH = cardW / aspect;
  const canvasH = (cardH * rangeH) / 100;
  const cardLeft = ((0 - range.xMin) / rangeW) * width;
  const cardTop = ((0 - range.yMin) / rangeH) * canvasH;
  return (
    <View style={[styles.canvas, { height: canvasH || 200 }]} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      {width > 0 ? <>
        <View style={[styles.card, { left: cardLeft, top: cardTop, width: cardW, height: cardH }]}>
          {cardUri ? <SafeImage source={{ uri: resolveAssetUrl(cardUri) }} style={StyleSheet.absoluteFill} resizeMode="cover" /> : null}
        </View>
        {adUri ? <AdPreview uri={adUri} enabled={adEnabled} left={cardLeft + cardW * 1.02} top={cardTop} width={cardW * 0.9} /> : null}
        {items.map((item) => <Handle key={item.key} theme={theme} item={item} range={range} selected={item.key === selectedKey} onSelect={onSelect} onTap={onTap} canvasW={width} canvasH={canvasH} onMove={onDragPosition} onGrant={() => onDragStateChange?.(true)} onRelease={() => onDragStateChange?.(false)} />)}
      </> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  canvas: { width: '100%', backgroundColor: '#0c0f16', borderRadius: 14, borderWidth: 1, borderColor: colors.panelBorder, overflow: 'hidden' },
  card: { position: 'absolute', borderRadius: 8, overflow: 'hidden', backgroundColor: colors.panelRaised, borderWidth: 1, borderColor: 'rgba(255,255,255,0.2)' },
  handle: { position: 'absolute', minWidth: 68, height: 36, paddingHorizontal: 12, borderRadius: 18, backgroundColor: 'rgba(255,255,255,0.92)', borderWidth: 2, borderColor: colors.holoCyan, alignItems: 'center', justifyContent: 'center' },
  handleFixed: { backgroundColor: colors.holoCyan },
  iconOn: { borderRadius: 20, borderWidth: 2, borderColor: '#ea6a12', padding: 1 },
  handleOn: { backgroundColor: '#ea6a12', borderColor: '#ffffff' },
  handleText: { color: colors.holoCyan, fontSize: 12, fontWeight: '800' },
});
