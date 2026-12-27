import { useCallback, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { api, publicUrl } from '../api/client.js';
import ArLayoutCanvas from '../components/ArLayoutCanvas.js';
import { Glyph } from '../components/Glyph.js';
import { Button, Card, Loading, Message, Screen, Stepper, Tabs, Title } from '../components/ui.js';
import { downloadAndShare } from '../lib/files.js';
import { cardAspect } from '../lib/format.js';
import { arLinkValue } from '../lib/arLink.js';
import { navigate } from '../navigation/navigationRef.js';
import { colors } from '../theme/colors.js';

const MODEL_SCALE_MIN = 0.3; const MODEL_SCALE_MAX = 2.5;
const VIDEO_SCALE_MIN = 0.3; const VIDEO_SCALE_MAX = 10;
const ROTATE_STEP = 5; const HEIGHT_STEP = 5; const SCALE_STEP = 0.1;
const clampHeight = (v) => Math.max(0, Math.min(100, v));
const round2 = (v) => Math.round(v * 100) / 100;

const BUILTIN = [['video', 'Video'], ['contact', 'Call'], ['portfolio', 'Portfolio'], ['social', 'Social'], ['huntsworld', 'Huntsworld'], ['model', '3D model']];

function Control({ label, value, onChange, step, min, max, display }) {
  return <View style={styles.control}>
    <Text style={styles.controlLabel}>{label}</Text>
    <Pressable2 onPress={() => onChange(Math.max(min, round2(value - step)))} disabled={value <= min} name="minus" />
    <Text style={styles.controlValue}>{display ?? value}</Text>
    <Pressable2 onPress={() => onChange(Math.min(max, round2(value + step)))} disabled={value >= max} name="plus" />
  </View>;
}

function Pressable2({ onPress, disabled, name }) {
  return <Button compact kind="secondary" onPress={onPress} disabled={disabled} title="" icon={name} style={{ minHeight: 30, width: 34, paddingHorizontal: 0 }} />;
}

// The ONE rule for which round icons a client has: the draggable handles and the "Icon controls" list both use it, so an icon you
// can drag always has its controls. Huntsworld is always there (the live scan falls back to the general Huntsworld site).
function iconListFor(profile, arComponents) {
  return [
    (profile?.phone || profile?.publicEmail) && ['contact', 'Call'],
    profile?.portfolioUrl && ['portfolio', 'Portfolio'],
    (profile?.instagramUrl || profile?.twitterUrl || profile?.whatsapp || profile?.phone) && ['social', 'Social'],
    ['huntsworld', 'Huntsworld'],
    ...arComponents.filter((c) => arLinkValue(profile, c.key)).map((c) => [c.key, c.label || c.key]),
  ].filter(Boolean);
}

export default function ArLayoutScreen({ navigation }) {
  const [profile, setProfile] = useState(null);
  const [cards, setCards] = useState(null);
  const [selected, setSelected] = useState(null);
  const [layout, setLayout] = useState(null);
  const [arComponents, setArComponents] = useState([]);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [selKey, setSelKey] = useState('video');
  const scrollRef = useRef(null);
  const sectionY = useRef({}); // y of each controls card, so a tap on a handle can scroll down to its controls

  const load = useCallback(async () => {
    try {
      const [p, list, attrs] = await Promise.all([api.getProfile(), api.getMyCards(), api.getAttributeDefinitions().catch(() => [])]);
      setProfile(p); setCards(list); setArComponents(attrs.filter((a) => a.arComponent));
      setSelected((current) => current ?? list[0]?.cardNumber ?? null);
    } catch (err) { setError(err.message); }
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  const card = cards?.find((c) => c.cardNumber === selected) || null;

  useFocusEffect(useCallback(() => {
    if (!card?.arEnabled) { setLayout(null); return; }
    let cancelled = false;
    setLayout(null);
    api.getMyArLayout(selected).then((raw) => { if (!cancelled) setLayout({ ...raw, ...(raw.customElements || {}) }); }).catch((err) => !cancelled && setError(err.message));
    return () => { cancelled = true; };
  }, [selected, card?.arEnabled]));

  const set = (key) => (value) => setLayout((prev) => ({ ...prev, [key]: value }));
  const setPos = useCallback((key, pos) => setLayout((prev) => ({ ...prev, [key]: { ...(prev?.[key] || {}), ...pos } })), []);
  const setZ = (key) => (z) => setLayout((prev) => ({ ...prev, [key]: { ...(prev?.[key] || {}), z: clampHeight(z) } }));
  const setScale = (key) => (scale) => setLayout((prev) => ({ ...prev, [key]: { ...(prev?.[key] || {}), scale: Math.min(3, Math.max(0.5, round2(scale))) } }));
  // A plain tap on a handle in the layout: highlight its controls and scroll down to them.
  const jumpTo = (key) => {
    setSelKey(key);
    const y = sectionY.current[key];
    if (y != null) scrollRef.current?.scrollTo({ y: Math.max(0, y - 12), animated: true });
  };

  const hasVideo = Boolean(profile?.arBannerUrl || profile?.arVideoUrl);
  const hasModel = Boolean(profile?.arModelUrl);

  const items = useMemo(() => {
    if (!layout) return [];
    const iconKeys = new Set(iconListFor(profile, arComponents).map(([key]) => key));
    const visible = BUILTIN.filter(([key]) => (key === 'video' ? hasVideo : key === 'model' ? hasModel : iconKeys.has(key)));
    const all = [...visible, ...arComponents.filter((c) => iconKeys.has(c.key)).map((c) => [c.key, c.label])];
    return [
      { key: 'qr', label: 'QR', pos: { x: layout.qr?.x ?? 50, y: layout.qr?.y ?? 50 }, fixed: true },
      ...all.map(([key, label]) => ({ key, label, scale: key === 'video' || key === 'model' ? 1 : layout[key]?.scale ?? 1, pos: { x: layout[key]?.x ?? 50, y: layout[key]?.y ?? 120 } })),
    ];
  }, [layout, hasVideo, hasModel, arComponents, profile]);

  const selItem = items.find((i) => i.key === selKey && !i.fixed) || items.find((i) => !i.fixed) || null;
  const nudge = (dx, dy) => { if (selItem) setPos(selItem.key, { x: Math.max(-60, Math.min(160, selItem.pos.x + dx * 2)), y: Math.max(-60, Math.min(160, selItem.pos.y + dy * 2)) }); };

  async function save() {
    setStatus('Saving...'); setError('');
    try {
      const { qr, video, contact, portfolio, social, huntsworld, model, modelRotationX, modelRotationY, modelRotationZ, modelScale, videoRotationX, videoRotationY, videoRotationZ, videoScaleX, videoScaleY } = layout;
      const customElements = {};
      for (const c of arComponents) {
        if (layout[c.key]) customElements[c.key] = layout[c.key];
        else if (arLinkValue(profile, c.key)) customElements[c.key] = { x: 50, y: 120, z: 0, scale: 1 }; // a new icon nobody moved still gets saved where its handle sits here (below the card), so the scan has it
      }
      const updated = await api.saveMyArLayout({ qr, video, contact, portfolio, social, huntsworld, model, modelRotationX, modelRotationY, modelRotationZ, modelScale, videoRotationX, videoRotationY, videoRotationZ, videoScaleX, videoScaleY, customElements }, selected);
      setLayout({ ...updated, ...(updated.customElements || {}) });
      if (qr) api.saveMyMagicCardQrPosition(qr.x, qr.y, selected).catch(() => {});
      setStatus('Saved -- this is how your card will look in HuntsAR World.');
    } catch (err) { setError(err.message); setStatus(''); }
  }

  async function downloadQr() {
    setBusy(true); setError('');
    try { await downloadAndShare({ url: publicUrl(`/api/public/qr/${profile.clientId}?type=ar&transparent=1&card=${selected}`), filename: `HuntsTAG-ar-qr-${profile.clientId}.png`, mimeType: 'image/png', dialogTitle: 'AR QR' }); }
    catch (err) { setError(err.message); } finally { setBusy(false); }
  }

  const picker = cards && cards.length > 1 ? <Tabs value={selected} onChange={setSelected} tabs={cards.map((c) => ({ key: c.cardNumber, label: `Card ${c.cardNumber}${c.label ? ` · ${c.label}` : c.variantName ? ` · ${c.variantName}` : ''}` }))} /> : null;

  if (error && !profile) return <Screen><Message>{error}</Message></Screen>;
  if (!profile || !cards) return <Screen><Loading /></Screen>;
  if (!cards.length) return <Screen><Title subtitle="You don't have a card yet -- pick a plan to get started.">AR Layout</Title><Button title="See plans" onPress={() => navigation.navigate('Shop')} /></Screen>;
  if (!card?.arEnabled) return <Screen>
    <Title>AR Layout</Title>{picker}
    <Card style={{ gap: 10, alignItems: 'center', paddingVertical: 28 }}>
      <Text style={styles.text}>{card?.planName ? `AR isn't included in this card's plan (${card.planName}).` : "AR isn't included until you've got a card plan."}</Text>
      <Text style={styles.hint}>Upgrade to a plan with AR to get your own AR QR code and control how your video, contact info, and links float around it in HuntsAR World.</Text>
      <Button title="See plans with AR" onPress={() => navigation.navigate('Shop')} />
    </Card>
  </Screen>;
  if (!layout) return <Screen><Title>AR Layout</Title>{picker}<Loading /></Screen>;

  // Round icons that exist for this client (same "no value, no icon" rule as the scan).
  const iconList = iconListFor(profile, arComponents);
  const cardStyle = (key) => [{ gap: 6 }, selKey === key && { borderWidth: 2, borderColor: colors.holoCyan }];

  return <Screen scrollRef={scrollRef} scrollEnabled={!dragging}>
    <Title subtitle={`Showing the ${card.qrSide === 'back' ? 'back' : 'front'} side where this card's QR is printed. The QR code is the anchor a phone locks onto when scanning -- its position is fixed. Drag anything else to where you want it to float relative to that QR.`}>AR Layout</Title>
    {picker}
    <Card style={{ gap: 10 }} >
      <Text style={styles.cardTitle}>Layout</Text>
      <Text style={styles.hint}>Drag an element to reposition it. Positions are percentages of the card, the same values the website editor uses.</Text>
      <ArLayoutCanvas cardUri={card.cardDesignUrl} aspect={cardAspect(card.shape)} items={items} selectedKey={selKey} onSelect={setSelKey} onTap={jumpTo} onDragPosition={setPos} onDragStateChange={setDragging} />
      {selItem ? <View style={styles.nudge}>
        <View style={{ flex: 1 }}>
          <Text style={styles.nudgeLabel}>Selected: {selItem.label}</Text>
          <Text style={styles.hint}>Tap a tile on the card to select it, drag it, or nudge with the arrows.</Text>
        </View>
        <View style={styles.pad}>
          <Pressable onPress={() => nudge(0, -1)} style={[styles.padBtn, styles.padUp]}><Glyph name="chevronUp" size={20} color="#ffffff" /></Pressable>
          <View style={styles.padRow}>
            <Pressable onPress={() => nudge(-1, 0)} style={styles.padBtn}><Glyph name="chevronLeft" size={20} color="#ffffff" /></Pressable>
            <Pressable onPress={() => nudge(1, 0)} style={styles.padBtn}><Glyph name="chevronRight" size={20} color="#ffffff" /></Pressable>
          </View>
          <Pressable onPress={() => nudge(0, 1)} style={[styles.padBtn, styles.padDown]}><Glyph name="chevronDown" size={20} color="#ffffff" /></Pressable>
        </View>
      </View> : null}
      {dragging ? <Text style={styles.hint}>Moving…</Text> : null}
      <Button kind="secondary" icon="scan" title="Open scan preview (live AR)" onPress={() => navigate('AR Experience', { clientId: profile.clientId, cardNumber: selected })} />
    </Card>

    {iconList.length ? <Card style={{ gap: 6 }}>
      <Text style={styles.cardTitle}>Icon controls</Text>
      <Text style={styles.hint}>Tap an icon in the layout above to jump to its controls.</Text>
      {iconList.map(([key, label]) => <View key={key} onLayout={(e) => { sectionY.current[key] = e.nativeEvent.layout.y + (sectionY.current.icons ?? 0); }} style={[{ gap: 4, padding: 8, borderRadius: 12, borderWidth: 2, borderColor: 'transparent' }, selKey === key && { borderColor: colors.holoCyan }]}>
        <Text style={styles.nudgeLabel}>{label}</Text>
        <Control label="Height off card" value={layout[key]?.z ?? 0} onChange={setZ(key)} step={HEIGHT_STEP} min={0} max={100} display={`${layout[key]?.z ?? 0}%`} />
        <Control label="Size" value={layout[key]?.scale ?? 1} onChange={setScale(key)} step={SCALE_STEP} min={0.5} max={3} display={(layout[key]?.scale ?? 1).toFixed(1)} />
      </View>)}
    </Card> : null}

    {hasModel ? <Card style={cardStyle('model')} onLayout={(e) => { sectionY.current.model = e.nativeEvent.layout.y; }}>
      <Text style={styles.cardTitle}>3D Model controls</Text>
      <Control label="Rotate left/right" value={layout.modelRotationY ?? 0} onChange={set('modelRotationY')} step={ROTATE_STEP} min={-180} max={180} display={`${Math.round(layout.modelRotationY ?? 0)}°`} />
      <Control label="Rotate up/down" value={layout.modelRotationX ?? 0} onChange={set('modelRotationX')} step={ROTATE_STEP} min={-90} max={90} display={`${Math.round(layout.modelRotationX ?? 0)}°`} />
      <Control label="Roll" value={layout.modelRotationZ ?? 0} onChange={set('modelRotationZ')} step={ROTATE_STEP} min={-180} max={180} display={`${Math.round(layout.modelRotationZ ?? 0)}°`} />
      <Control label="Height off card" value={layout.model?.z ?? 0} onChange={setZ('model')} step={HEIGHT_STEP} min={0} max={100} display={`${layout.model?.z ?? 0}%`} />
      <Control label="Size" value={layout.modelScale ?? 1} onChange={set('modelScale')} step={SCALE_STEP} min={MODEL_SCALE_MIN} max={MODEL_SCALE_MAX} display={(layout.modelScale ?? 1).toFixed(1)} />
    </Card> : null}

    {hasVideo ? <Card style={cardStyle('video')} onLayout={(e) => { sectionY.current.video = e.nativeEvent.layout.y; }}>
      <Text style={styles.cardTitle}>AR Video / Photo controls</Text>
      <Control label="Rotate left/right" value={layout.videoRotationY ?? 0} onChange={set('videoRotationY')} step={ROTATE_STEP} min={-180} max={180} display={`${Math.round(layout.videoRotationY ?? 0)}°`} />
      <Control label="Rotate up/down" value={layout.videoRotationX ?? 0} onChange={set('videoRotationX')} step={ROTATE_STEP} min={-90} max={90} display={`${Math.round(layout.videoRotationX ?? 0)}°`} />
      <Control label="Roll" value={layout.videoRotationZ ?? 0} onChange={set('videoRotationZ')} step={ROTATE_STEP} min={-180} max={180} display={`${Math.round(layout.videoRotationZ ?? 0)}°`} />
      <Control label="Height off card" value={layout.video?.z ?? 0} onChange={setZ('video')} step={HEIGHT_STEP} min={0} max={100} display={`${layout.video?.z ?? 0}%`} />
      <Control label="Width" value={layout.videoScaleX ?? 1} onChange={set('videoScaleX')} step={SCALE_STEP} min={VIDEO_SCALE_MIN} max={VIDEO_SCALE_MAX} display={(layout.videoScaleX ?? 1).toFixed(1)} />
      <Control label="Height" value={layout.videoScaleY ?? 1} onChange={set('videoScaleY')} step={SCALE_STEP} min={VIDEO_SCALE_MIN} max={VIDEO_SCALE_MAX} display={(layout.videoScaleY ?? 1).toFixed(1)} />
    </Card> : null}

    <View style={{ gap: 8 }}>
      <Button title="Save layout" onPress={save} />
      {status ? <Text style={[styles.hint, { color: colors.holoCyan }]}>{status}</Text> : null}
      <Message>{error}</Message>
    </View>
    <Card style={{ gap: 10 }}>
      <Button kind="secondary" icon="download" title={busy ? 'Preparing…' : 'Download AR QR'} disabled={busy} onPress={downloadQr} />
      <Text style={styles.hint}>To print or share separately from your NFC tap card -- your card's own design/color can be different from the QR's.</Text>
    </Card>
  </Screen>;
}

const styles = StyleSheet.create({
  text: { color: colors.text, fontSize: 14, textAlign: 'center' }, hint: { color: colors.textDim, fontSize: 12, lineHeight: 17 }, cardTitle: { color: colors.text, fontWeight: '800', fontSize: 15 },
  control: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 3 }, controlLabel: { color: colors.textDim, fontSize: 12, flex: 1 }, nudge: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: colors.panelRaised, borderRadius: 14, padding: 12 }, nudgeLabel: { color: colors.text, fontWeight: '800', fontSize: 14, marginBottom: 2 },
  pad: { alignItems: 'center', gap: 4 }, padRow: { flexDirection: 'row', gap: 40 }, padBtn: { width: 40, height: 40, borderRadius: 12, backgroundColor: colors.holoCyan, alignItems: 'center', justifyContent: 'center' }, padUp: {}, padDown: {},
  controlValue: { color: colors.text, fontWeight: '700', width: 48, textAlign: 'center', fontSize: 12 },
});
