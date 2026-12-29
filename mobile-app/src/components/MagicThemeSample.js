import { Pressable, StyleSheet, Text, View } from 'react-native';
import { colors } from '../theme/colors.js';
import Svg, { Circle, G, Path, Polygon, Rect } from 'react-native-svg';
import { BRAND_PATHS } from '../lib/magicIcons.js';

// The Magic button styles a client can choose from. Ids match backend/utils/magicThemes.js and the website's picker.
export const MAGIC_THEMES = [
  { id: 'classic', label: 'Classic (with text)' },
  { id: 'brand', label: 'Brand Colour' },
  { id: 'onyx', label: 'Black Gloss' },
  { id: 'glass', label: 'Glass Tile' },
  { id: 'ring', label: 'Soft Ring' },
  { id: 'diamond', label: 'Diamond' },
  { id: 'sticker', label: 'Sticker' },
  { id: 'neon', label: 'Neon Ring' },
];

const PHONE = 'M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8.1 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2Z';
export const SAMPLES = [
  { key: 'instagram', color: '#E4405F', path: BRAND_PATHS.instagram },
  { key: 'whatsapp', color: '#25D366', path: BRAND_PATHS.whatsapp },
  { key: 'call', color: '#16a34a', path: PHONE, line: true },
];

const star = (cx, cy, outer, inner, n) => Array.from({ length: n * 2 }, (_, i) => {
  const a = (Math.PI * i) / n - Math.PI / 2; const r = i % 2 ? inner : outer;
  return `${(cx + r * Math.cos(a)).toFixed(1)},${(cy + r * Math.sin(a)).toFixed(1)}`;
}).join(' ');

// One icon-only button drawn in a theme's shape (40x40).
export function ThemedIcon({ theme, sample, size = 40 }) {
  const c = sample.color;
  const onShape = theme === 'ring' || theme === 'neon' ? c : '#ffffff';
  const icon = sample.line
    ? <Path d={sample.path} fill="none" stroke={onShape} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" />
    : <Path d={sample.path} fill={onShape} />;
  let shape;
  if (theme === 'onyx') shape = <Circle cx={20} cy={20} r={18} fill="#1b1f2a" stroke="#5b6377" strokeWidth={1.5} />;
  else if (theme === 'glass') shape = <Rect x={3} y={3} width={34} height={34} rx={9} fill="#ffffff" fillOpacity={0.28} stroke="#ffffff" strokeOpacity={0.7} strokeWidth={1.5} />;
  else if (theme === 'ring') shape = <Circle cx={20} cy={20} r={17} fill="#ffffff" stroke={c} strokeWidth={3} />;
  else if (theme === 'diamond') shape = <Rect x={9} y={9} width={22} height={22} rx={5} fill={c} rotation={45} origin="20, 20" />;
  else if (theme === 'sticker') shape = <Polygon points={star(20, 20, 19, 16.5, 12)} fill={c} />;
  else if (theme === 'neon') shape = <Circle cx={20} cy={20} r={17} fill="#0b0f1a" stroke={c} strokeWidth={2.5} />;
  else shape = <Circle cx={20} cy={20} r={18} fill={c} />;
  const scale = theme === 'diamond' ? 0.6 : 0.72;
  const off = 20 - 12 * scale;
  return <Svg width={size} height={size} viewBox="0 0 40 40">{shape}<G transform={`translate(${off} ${off}) scale(${scale})`}>{icon}</G></Svg>;
}

// Which logo(s) a button shows in the icon styles (same idea as the website: Social = one button per platform).
const LINE_PATHS = {
  portfolio: 'M16 20V4a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16M4 6H20A2 2 0 0 1 22 8V18A2 2 0 0 1 20 20H4A2 2 0 0 1 2 18V8A2 2 0 0 1 4 6Z',
  huntsworld: 'M2 12a10 10 0 1 0 20 0a10 10 0 1 0-20 0M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20M2 12h20',
  link: 'M9 17H7A5 5 0 0 1 7 7h2M15 7h2a5 5 0 1 1 0 10h-2M8 12h8',
};
export function previewFaces(key, profile) {
  if (key === 'contact') return [SAMPLES[2]];
  if (key === 'portfolio') return [{ key, color: '#2563eb', path: LINE_PATHS.portfolio, line: true }];
  if (key === 'huntsworld') return [{ key, color: '#f59e0b', path: LINE_PATHS.huntsworld, line: true }];
  if (key === 'social') {
    const out = [];
    if (profile?.instagramUrl) out.push(SAMPLES[0]);
    if (profile?.twitterUrl) out.push({ key: 'x', color: '#111111', path: BRAND_PATHS.x });
    if (profile?.whatsapp || (!out.length && profile?.phone)) out.push(SAMPLES[1]);
    return out.length ? out : [SAMPLES[1]];
  }
  return [{ key, color: '#2563eb', path: LINE_PATHS.link, line: true }];
}

// A row of sample buttons for the picker tile.
export function ThemeSamples({ theme }) {
  if (theme === 'classic') {
    return <View style={{ flexDirection: 'row', gap: 6 }}>{['Call', 'Social'].map((t) => <View key={t} style={{ backgroundColor: '#2563eb', borderRadius: 8, paddingHorizontal: 9, paddingVertical: 6 }}><Text style={{ color: '#fff', fontSize: 11, fontWeight: '700' }}>{t}</Text></View>)}</View>;
  }
  return <View style={{ flexDirection: 'row', gap: 2 }}>{SAMPLES.map((s) => <ThemedIcon key={s.key} theme={theme} sample={s} size={38} />)}</View>;
}

// The "Button style" tiles (shared by the Magic Business Card and AR Layout screens).
export function ThemePicker({ value, onChoose }) {
  const current = value || 'classic';
  return <View style={pickerStyles.grid}>{MAGIC_THEMES.map((t) => {
    const on = current === t.id;
    return <Pressable key={t.id} onPress={() => onChoose(t.id)} style={[pickerStyles.tile, on && pickerStyles.tileOn]}>
      <View style={pickerStyles.sample}><ThemeSamples theme={t.id} /></View>
      <Text style={pickerStyles.name}>{t.label}{on ? ' ✓' : ''}</Text>
    </Pressable>;
  })}</View>;
}

const pickerStyles = StyleSheet.create({
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  tile: { width: '48%', borderRadius: 12, borderWidth: 2, borderColor: colors.panelBorder, backgroundColor: colors.panelRaised, padding: 8, gap: 6, alignItems: 'center' },
  tileOn: { borderColor: colors.holoCyan },
  sample: { minHeight: 44, alignItems: 'center', justifyContent: 'center', backgroundColor: '#8a93a8', borderRadius: 8, alignSelf: 'stretch' },
  name: { color: colors.text, fontSize: 12, fontWeight: '700' },
});
