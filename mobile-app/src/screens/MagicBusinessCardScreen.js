import { useCallback, useMemo, useRef, useState } from 'react';
import { Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { manipulateAsync, SaveFormat } from 'expo-image-manipulator';
import { captureRef } from 'react-native-view-shot';
import * as Sharing from 'expo-sharing';
import { api, publicUrl, resolveAssetUrl } from '../api/client.js';
import ArLayoutCanvas from '../components/ArLayoutCanvas.js';
import CardPreview from '../components/CardPreview.js';
import { Glyph } from '../components/Glyph.js';
import { ThemePicker, previewFaces } from '../components/MagicThemeSample.js';
import { NativeVideo } from '../components/Media.js';
import { pickMedia } from '../components/MediaUploader.js';
import { downloadAndShare } from '../lib/files.js';
import { Button, Card, Field, Loading, Message, Pill, Screen, Tabs, Title } from '../components/ui.js';
import { colors } from '../theme/colors.js';
import { arLinkValue } from '../lib/arLink.js';

const MAX_VIDEO_BYTES = 80 * 1024 * 1024;
const MAX_MODEL_BYTES = 50 * 1024 * 1024;
const CARD_MM = { width: 85, height: 55 };
const CARD_UPLOAD_SIZES = { horizontal: { width: 1004, height: 650 }, vertical: { width: 650, height: 1004 } };
const COMPONENT_DEFS = [{ key: 'contact', label: 'Call' }, { key: 'portfolio', label: 'Portfolio' }, { key: 'social', label: 'Social' }, { key: 'huntsworld', label: 'Huntsworld' }];
const QR_SWATCHES = ['#000000', '#ffffff', '#0d9394', '#7367f0', '#e58a16', '#111827'];
const HEX = /^#[0-9a-fA-F]{6}$/;
// Room around the card for the buttons: above it (-60) and to its right (200) so the advertisement video fits beside it.
const PLACE_RANGE = { xMin: -50, xMax: 200, yMin: -60, yMax: 180 };

// Same math as MagicBusinessCard.jsx's initialCropForAspect: the largest
// centred crop of the picked video that matches the card image's aspect.
function initialCropForAspect(naturalWidth, naturalHeight, aspectRatio) {
  const heightIfFullWidth = naturalWidth / (naturalHeight * aspectRatio);
  if (heightIfFullWidth <= 1) return { x: 0, y: (1 - heightIfFullWidth) / 2, width: 1, height: heightIfFullWidth };
  const widthIfFullHeight = (naturalHeight * aspectRatio) / naturalWidth;
  return { x: (1 - widthIfFullHeight) / 2, y: 0, width: widthIfFullHeight, height: 1 };
}

function Step({ label, value, display, onMinus, onPlus, minDisabled, plusDisabled }) {
  return <View style={styles.step}>
    <Text style={styles.stepLabel}>{label}</Text>
    <Pressable style={[styles.stepBtn, minDisabled && { opacity: 0.4 }]} disabled={minDisabled} onPress={onMinus}><Glyph name="minus" size={13} /></Pressable>
    <Text style={styles.stepValue}>{display ?? value}</Text>
    <Pressable style={[styles.stepBtn, plusDisabled && { opacity: 0.4 }]} disabled={plusDisabled} onPress={onPlus}><Glyph name="plus" size={13} /></Pressable>
  </View>;
}

export default function MagicBusinessCardScreen({ navigation }) {
  const [cards, setCards] = useState(null);
  const [selected, setSelected] = useState(null);
  const [card, setCard] = useState(null);
  const [clientId, setClientId] = useState(null);
  const [magicComponents, setMagicComponents] = useState([]);
  const [modelStatus, setModelStatus] = useState('');
  const [ownProfile, setOwnProfile] = useState(null); // only buttons this client has a value for are shown
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [imageDims, setImageDims] = useState(null);
  const [qrFg, setQrFg] = useState('#000000');
  const [qrBg, setQrBg] = useState('#ffffff');
  const [qrTransparent, setQrTransparent] = useState(false);
  const [saveStatus, setSaveStatus] = useState('');
  const previewRef = useRef(null);
  const scrollRef = useRef(null);
  const [selKey, setSelKey] = useState(null); // the button last tapped in the placement preview -- its controls are highlighted
  const [dragging, setDragging] = useState(false);
  const sectionY = useRef({}); // y of the AR components card and of each button's controls, for the tap-to-jump

  useFocusEffect(useCallback(() => {
    api.getMyCards().then((list) => { setCards(list); setSelected((c) => c ?? list[0]?.cardNumber ?? null); }).catch((err) => setError(err.message));
    api.getProfile().then((p) => { setClientId(p.clientId); setOwnProfile(p); }).catch(() => {});
    api.getAttributeDefinitions().then((all) => setMagicComponents(all.filter((a) => a.magicComponent))).catch(() => {});
  }, []));

  const selectedCard = cards?.find((c) => c.cardNumber === selected) || null;

  useFocusEffect(useCallback(() => {
    setCard(null);
    if (!selected || !selectedCard?.magicEnabled) return undefined;
    let cancelled = false;
    api.getMyMagicCard(selected).then((c) => !cancelled && setCard(c)).catch((err) => !cancelled && setError(err.message));
    return () => { cancelled = true; };
  }, [selected, selectedCard?.magicEnabled]));

  useFocusEffect(useCallback(() => {
    if (!card?.imageUrl) { setImageDims(null); return undefined; }
    let cancelled = false;
    Image.getSize(resolveAssetUrl(card.imageUrl), (width, height) => !cancelled && setImageDims({ width, height }), () => !cancelled && setImageDims(null));
    return () => { cancelled = true; };
  }, [card?.imageUrl]));

  const chooseTheme = async (theme) => {
    if (theme === (card?.buttonTheme || 'classic')) return;
    const before = card?.buttonTheme || 'classic';
    setError(''); setCard((p) => ({ ...p, buttonTheme: theme }));
    try { await api.saveMyMagicButtonTheme(theme, selected); } catch (err) { setCard((p) => ({ ...p, buttonTheme: before })); setError(err.message); }
  };
  const merge = (updated) => setCard((prev) => ({ ...prev, ...updated }));
  const guard = (key, fn) => async () => { setError(''); setBusy(key); try { await fn(); } catch (err) { setError(err.message); } finally { setBusy(''); } };

  // Same rule as the live scan and the website: a button exists only when this client has a value for it.
  const allComponents = useMemo(() => {
    const p = ownProfile;
    const has = {
      contact: Boolean(p?.phone || p?.publicEmail), portfolio: Boolean(p?.portfolioUrl),
      social: Boolean(p?.instagramUrl || p?.twitterUrl || p?.whatsapp), huntsworld: Boolean(p?.huntsworldUrl),
    };
    return [...COMPONENT_DEFS.filter((d) => has[d.key]), ...magicComponents.filter((c) => arLinkValue(p, c.key)).map((c) => ({ key: c.key, label: c.label }))];
  }, [magicComponents, ownProfile]);
  const isBuiltin = (key) => COMPONENT_DEFS.some((d) => d.key === key);
  const getPos = (key) => card?.componentPositions?.[key] || card?.magicElements?.[key] || { x: 50, y: 120, z: 0, rotation: 0 };
  const MODEL_DEFAULT = { x: 50, y: 50, z: 20, scale: 1, rotX: 0, rotY: 0, rotZ: 0 };
  const modelLayout = { ...MODEL_DEFAULT, ...(card?.modelLayout || {}) };
  function setModelLayout(patch) { setCard((prev) => ({ ...prev, modelLayout: { ...MODEL_DEFAULT, ...(prev?.modelLayout || {}), ...patch } })); setModelStatus(''); }
  function setPos(key, patch) {
    if (key === '__model') { setModelLayout(patch); return; }
    setCard((prev) => (isBuiltin(key)
      ? { ...prev, componentPositions: { ...prev.componentPositions, [key]: { ...prev.componentPositions?.[key], ...patch } } }
      : { ...prev, magicElements: { ...prev.magicElements, [key]: { ...prev.magicElements?.[key], ...patch } } }));
    setSaveStatus('');
  }

  const chooseImage = guard('image', async () => {
    const target = CARD_UPLOAD_SIZES[card?.cardType === 'vertical' ? 'vertical' : 'horizontal'];
    const asset = await pickMedia({ kind: 'image', editing: true, aspect: [target.width, target.height], quality: 1 });
    if (!asset) return;
    const resized = await manipulateAsync(asset.uri, [{ resize: { width: target.width, height: target.height } }], { compress: 0.92, format: SaveFormat.JPEG });
    merge(await api.uploadMyMagicCardImage({ uri: resized.uri, mimeType: 'image/jpeg', fileName: 'card.jpg' }, target.width, target.height, selected));
  });

  const chooseVideo = guard('video', async () => {
    if (!imageDims) throw new Error('This card has no design image to match yet.');
    const asset = await pickMedia({ kind: 'video' });
    if (!asset) return;
    if (asset.fileSize && asset.fileSize > MAX_VIDEO_BYTES) throw new Error('That video is over 80MB -- pick a smaller one.');
    const crop = asset.width && asset.height ? initialCropForAspect(asset.width, asset.height, imageDims.width / imageDims.height) : { x: 0, y: 0, width: 1, height: 1 };
    merge(await api.uploadMyMagicCardVideo(asset, crop, selected));
  });

  const chooseModel = guard('model', async () => {
    const asset = await pickMedia({ kind: 'model' });
    if (!asset) return;
    if (asset.size && asset.size > MAX_MODEL_BYTES) throw new Error('That 3D model is over 50MB -- pick a smaller one.');
    merge(await api.uploadMyMagicCardModel(asset, selected));
  });

  const chooseAdVideo = guard('adVideo', async () => {
    const asset = await pickMedia({ kind: 'video' });
    if (!asset) return;
    if (asset.fileSize && asset.fileSize > MAX_VIDEO_BYTES) throw new Error('That video is over 80MB -- pick a smaller one.');
    merge(await api.uploadMyMagicCardAdVideo(asset, selected));
  });
  const removeAdVideo = guard('rmAd', async () => merge(await api.removeMyMagicCardAdVideo(selected)));
  const toggleAd = guard('adToggle', async () => merge(await api.setMyMagicCardAdEnabled(!card?.adEnabled, selected)));

  // A tap on a button in the placement preview: highlight its controls and scroll down to them.
  const jumpTo = (key) => {
    setSelKey(key);
    const y = (sectionY.current.card ?? 0) + (sectionY.current[key] ?? 0);
    scrollRef.current?.scrollTo({ y: Math.max(0, y - 12), animated: true });
  };

  const toggleActive = guard('active', async () => merge(card?.active ? await api.deactivateMyMagicCard(selected) : await api.activateMyMagicCard(selected)));
  const removeVideo = guard('rmVideo', async () => merge(await api.removeMyMagicCardVideo(selected)));
  const removeImage = guard('rmImage', async () => merge(await api.removeMyMagicCardImage(selected)));
  const toggleModel = guard('modelToggle', async () => merge(await api.setMyMagicCardModelEnabled(!card?.modelEnabled, selected)));
  const saveModel = guard('modelSave', async () => { merge(await api.saveMyMagicCardModelLayout({ x: modelLayout.x, y: modelLayout.y, z: modelLayout.z, scale: modelLayout.scale, rotX: modelLayout.rotX, rotY: modelLayout.rotY, rotZ: modelLayout.rotZ }, selected)); setModelStatus('Saved.'); });
  const resetModel = guard('modelReset', async () => { merge(await api.saveMyMagicCardModelLayout({ reset: true }, selected)); setModelStatus('Back to the default place.'); });
  const removeModel = guard('rmModel', async () => merge(await api.removeMyMagicCardModel(selected)));

  const savePositions = guard('save', async () => {
    setSaveStatus('Saving...');
    try {
      await Promise.all(allComponents.map(({ key }) => { const pos = getPos(key); return api.saveMyMagicCardComponentPosition(key, pos.x ?? 50, pos.y ?? 120, pos.z ?? 0, pos.rotation ?? 0, selected); }));
      setSaveStatus('Saved.');
    } catch (err) { setSaveStatus(''); throw err; }
  });

  const downloadCard = guard('download', async () => {
    const target = CARD_UPLOAD_SIZES[card?.cardType === 'vertical' ? 'vertical' : 'horizontal'];
    const uri = await captureRef(previewRef, { format: 'png', quality: 1, width: target.width, height: target.height, result: 'tmpfile' });
    if (await Sharing.isAvailableAsync()) await Sharing.shareAsync(uri, { mimeType: 'image/png', dialogTitle: 'Magic Business Card' });
  });

  const downloadQrOnly = guard('qr', async () => {
    await downloadAndShare({ url: qrUrl, filename: `HuntsTAG-ar-qr-${clientId}.png`, mimeType: 'image/png', dialogTitle: 'AR QR' });
  });

  const picker = cards && cards.length > 1 ? <Tabs value={selected} onChange={setSelected} tabs={cards.map((c) => ({ key: c.cardNumber, label: `Card ${c.cardNumber}${c.label ? ` · ${c.label}` : c.variantName ? ` · ${c.variantName}` : ''}` }))} /> : null;

  if (!cards) return <Screen><Title>Magic Business Card</Title><Message>{error}</Message>{!error ? <Loading /> : null}</Screen>;
  if (!cards.length) return <Screen><Title subtitle="You don't have a card yet -- pick a plan to get started.">Magic Business Card</Title><Button title="See plans" onPress={() => navigation.navigate('Shop')} /></Screen>;
  if (!selectedCard?.magicEnabled) return <Screen>
    <Title>Magic Business Card</Title>{picker}
    <Card style={{ gap: 10, alignItems: 'center', paddingVertical: 28 }}>
      <Text style={styles.text}>{selectedCard?.planName ? `Magic Business Card isn't included in this card's plan (${selectedCard.planName}).` : "Magic Business Card isn't included until you've got a card plan."}</Text>
      <Button title="See plans" onPress={() => navigation.navigate('Shop')} />
    </Card>
  </Screen>;
  if (!card && !error) return <Screen><Title>Magic Business Card</Title>{picker}<Loading /></Screen>;

  const canActivate = Boolean(card?.available && card?.videoUrl);
  const qrParams = `fg=${qrFg.slice(1)}&bg=${qrBg.slice(1)}${qrTransparent ? '&transparent=1' : ''}`;
  const qrUrl = clientId ? publicUrl(`/api/public/qr/${clientId}?type=ar&card=${selected}&${qrParams}`) : null;
  const qrPos = card?.qrPosition || { x: 78, y: 80 };
  const aspect = imageDims ? imageDims.width / imageDims.height : card?.cardType === 'vertical' ? CARD_MM.height / CARD_MM.width : CARD_MM.width / CARD_MM.height;

  return <Screen scrollRef={scrollRef} scrollEnabled={!dragging}>
    <Title subtitle={card?.available ? "Your card's design, an AR video that plays on it, and where the AR buttons float." : "Magic Business Card isn't available for this card yet."}>Magic Business Card</Title>
    {picker}
    <Message>{error}</Message>

    {qrUrl ? <Card style={{ gap: 12 }}>
      <Text style={styles.cardTitle}>Scan QR</Text>
      <Text style={styles.hint}>The same QR as your AR Layout page -- scanning it lets people choose between this Magic effect and your HuntsAR World AR components. Pick colors that stay readable against your card.</Text>
      <Text style={styles.label}>Foreground</Text>
      <View style={styles.swatches}>{QR_SWATCHES.map((c) => <Pressable key={c} onPress={() => setQrFg(c)} style={[styles.swatch, { backgroundColor: c }, qrFg === c && styles.swatchOn]} />)}</View>
      <Field label="Foreground hex" value={qrFg} onChangeText={(v) => setQrFg(v.startsWith('#') ? v : `#${v}`)} autoCapitalize="none" maxLength={7} />
      <Text style={styles.label}>Background</Text>
      <View style={[styles.swatches, qrTransparent && { opacity: 0.4 }]}>{QR_SWATCHES.map((c) => <Pressable key={c} disabled={qrTransparent} onPress={() => setQrBg(c)} style={[styles.swatch, { backgroundColor: c }, qrBg === c && styles.swatchOn]} />)}</View>
      <Button compact kind={qrTransparent ? 'primary' : 'secondary'} icon={qrTransparent ? 'check' : undefined} title="Transparent background" onPress={() => setQrTransparent((v) => !v)} style={{ alignSelf: 'flex-start' }} />
      <Image source={{ uri: HEX.test(qrFg) && HEX.test(qrBg) ? qrUrl : publicUrl(`/api/public/qr/${clientId}?type=ar&card=${selected}`) }} style={styles.qr} />
      <Button compact kind="secondary" icon="download" title={busy === 'qr' ? 'Preparing…' : 'Download QR only'} disabled={busy === 'qr'} onPress={downloadQrOnly} style={{ alignSelf: 'flex-start' }} />
    </Card> : null}

    <Card style={{ gap: 14 }}>
      <View style={styles.between}>
        {card?.active ? <Pill>Live -- visible now</Pill> : <Pill tone="dim">Draft -- not live yet</Pill>}
        {!card?.active ? <Button compact kind="secondary" title="Go live" disabled={busy === 'active' || !canActivate} onPress={toggleActive} /> : null}
      </View>
      {!card?.active && !canActivate ? <Text style={styles.hint}>Add both an image and a video first to go live.</Text> : null}
      <View><Text style={styles.cardTitle}>Card type</Text><Text style={styles.hint}>Real business card size either way (85 x 55mm) -- locked to whatever you actually purchased for this card.</Text><Text style={[styles.text, { textTransform: 'capitalize', textAlign: 'left', fontWeight: '800' }]}>{card?.cardType || '—'}</Text></View>

      <Text style={styles.hint}>Card preview{card?.videoUrl ? ' -- video below' : ''}</Text>
      {card?.imageUrl ? <View ref={previewRef} collapsable={false} style={{ borderRadius: 14, overflow: 'hidden' }}>
        <CardPreview uri={resolveAssetUrl(card.imageUrl)} aspect={aspect} fit="cover" qrUri={qrUrl} qrPos={qrPos} style={{ maxHeight: 360 }} />
      </View> : <View style={[styles.empty, { aspectRatio: aspect }]}><Text style={styles.hint}>Add a card image below to see your Magic Business Card.</Text></View>}
      {card?.imageUrl ? <Button compact kind="secondary" icon="download" title={busy === 'download' ? 'Preparing…' : 'Download card (with QR)'} disabled={busy === 'download'} onPress={downloadCard} style={{ alignSelf: 'flex-start' }} /> : null}

      <View style={styles.divider} />
      <Text style={styles.cardTitle}>Card image</Text>
      <View style={styles.btnRow}>
        <Button compact kind="secondary" icon="upload" title={busy === 'image' ? 'Uploading…' : card?.imageUrl ? 'Replace image' : 'Upload image'} disabled={busy === 'image'} onPress={chooseImage} />
        {card?.imageUrl ? <Button compact kind="danger" icon="trash" title="Remove" disabled={busy === 'rmImage'} onPress={removeImage} /> : null}
      </View>
      <Text style={styles.hint}>Cropped to {card?.cardType === 'vertical' ? '650×1004' : '1004×650'} for printing. JPEG/PNG/WEBP up to 50MB.</Text>

      <View style={styles.divider} />
      <Text style={styles.cardTitle}>AR video</Text>
      {card?.videoUrl ? <NativeVideo uri={card.videoUrl} style={{ width: '100%', aspectRatio: aspect, backgroundColor: '#000', borderRadius: 12 }} muted /> : null}
      <View style={styles.btnRow}>
        <Button compact kind="secondary" icon="upload" title={busy === 'video' ? 'Uploading…' : card?.videoUrl ? 'Replace video' : 'Upload video'} disabled={busy === 'video' || !card?.imageUrl} onPress={chooseVideo} />
        {card?.videoUrl ? <Button compact kind="danger" icon="trash" title="Remove" disabled={busy === 'rmVideo'} onPress={removeVideo} /> : null}
      </View>
      <Text style={styles.hint}>{card?.imageUrl ? 'The video is centre-cropped to match your card image. MP4/MOV up to 80MB.' : 'Add the card image first -- the video is cropped to match it.'}</Text>

    </Card>

    {card?.available ? <Card style={{ gap: 10 }}>
      <Text style={styles.cardTitle}>Advertisement video</Text>
      <Text style={styles.hint}>Opens beside the card when it is scanned: the video slides out from the card's right edge, its width growing left to right, and plays on a loop. MP4/MOV up to 80MB. Switch it off any time without losing the upload.</Text>
      {card?.adVideoUrl ? <NativeVideo uri={card.adVideoUrl} style={{ width: '100%', aspectRatio: 16 / 9, backgroundColor: '#000', borderRadius: 12 }} muted /> : null}
      <View style={styles.btnRow}>
        <Button compact kind="secondary" icon="upload" title={busy === 'adVideo' ? 'Uploading…' : card?.adVideoUrl ? 'Replace video' : 'Upload video'} disabled={busy === 'adVideo'} onPress={chooseAdVideo} />
        {card?.adVideoUrl ? <Button compact kind={card?.adEnabled ? 'primary' : 'secondary'} icon={card?.adEnabled ? 'check' : undefined} title={card?.adEnabled ? 'Enabled -- turn off' : 'Turn on'} disabled={busy === 'adToggle'} onPress={toggleAd} /> : null}
        {card?.adVideoUrl ? <Button compact kind="danger" icon="trash" title="Remove" disabled={busy === 'rmAd'} onPress={removeAdVideo} /> : null}
      </View>
    </Card> : null}

    {card?.available ? <Card style={{ gap: 10 }}>
      <Text style={styles.cardTitle}>3D model</Text>
      <Text style={styles.hint}>Shown standing on this card when it is scanned. .glb or .fbx, up to 50MB, for this card only. Once it is on, a "3D" marker appears in the preview under AR components -- drag it, then set its height, size and turn below and save.</Text>
      <View style={styles.btnRow}>
        <Button compact kind="secondary" icon="upload" title={busy === 'model' ? 'Uploading…' : card?.arModel ? 'Replace model' : 'Upload model'} disabled={busy === 'model'} onPress={chooseModel} />
        {card?.arModel ? <Button compact kind={card?.modelEnabled ? 'primary' : 'secondary'} icon={card?.modelEnabled ? 'check' : undefined} title={card?.modelEnabled ? 'Showing -- turn off' : 'Show on this card'} disabled={busy === 'modelToggle'} onPress={toggleModel} /> : null}
        {card?.arModel && !card?.modelInherited ? <Button compact kind="danger" icon="trash" title={busy === 'rmModel' ? 'Removing…' : 'Remove'} disabled={busy === 'rmModel'} onPress={removeModel} /> : null}
      </View>
    </Card> : null}

    {card?.imageUrl ? <Card style={{ gap: 12 }} onLayout={(e) => { sectionY.current.card = e.nativeEvent.layout.y; }}>
      <Text style={styles.cardTitle}>AR components</Text>
      <Text style={styles.hint}>Call, Portfolio, Social, and any extra fields admin has marked for Magic -- shown as rectangular buttons that float with your card when someone scans it in Magic mode. Set where each sits (X across, Y down, as % of the card), how high it floats off the card toward the viewer, and its rotation, then save.</Text>
      <ArLayoutCanvas
        cardUri={card.imageUrl}
        aspect={aspect}
        range={PLACE_RANGE}
        theme={card?.buttonTheme || 'classic'}
        items={[...allComponents.map(({ key, label }) => ({ key, label, faces: previewFaces(key, ownProfile), pos: { x: getPos(key).x ?? 50, y: getPos(key).y ?? 120 } })), ...(card?.arModel && card?.modelEnabled ? [{ key: '__model', label: '3D', pos: { x: modelLayout.x, y: modelLayout.y } }] : [])]}
        selectedKey={selKey}
        onSelect={setSelKey}
        onTap={jumpTo}
        onDragPosition={setPos}
        onDragStateChange={setDragging}
        adUri={card?.adVideoUrl}
        adEnabled={card?.adEnabled}
      />
      <Text style={styles.hint}>Drag a button to place it -- there is room above the card and to its right{card?.adVideoUrl ? ', where the advertisement video opens' : ''}. Tap one to jump to its controls.</Text>
      {allComponents.map(({ key, label }) => {
        const pos = getPos(key);
        return <View key={key} onLayout={(e) => { sectionY.current[key] = e.nativeEvent.layout.y; }} style={[styles.component, selKey === key && styles.componentOn]}>
          <Text style={styles.componentName}>{label}</Text>
          <Step label="Across (X)" value={pos.x ?? 50} display={`${Math.round(pos.x ?? 50)}%`} onMinus={() => setPos(key, { x: Math.max(-50, (pos.x ?? 50) - 5) })} onPlus={() => setPos(key, { x: Math.min(200, (pos.x ?? 50) + 5) })} minDisabled={(pos.x ?? 50) <= -50} plusDisabled={(pos.x ?? 50) >= 200} />
          <Step label="Down (Y)" value={pos.y ?? 120} display={`${Math.round(pos.y ?? 120)}%`} onMinus={() => setPos(key, { y: Math.max(-60, (pos.y ?? 120) - 5) })} onPlus={() => setPos(key, { y: Math.min(180, (pos.y ?? 120) + 5) })} minDisabled={(pos.y ?? 120) <= -60} plusDisabled={(pos.y ?? 120) >= 180} />
          <Step label="Height" value={pos.z ?? 0} display={`${pos.z ?? 0}%`} onMinus={() => setPos(key, { z: Math.max(0, (pos.z ?? 0) - 5) })} onPlus={() => setPos(key, { z: Math.min(100, (pos.z ?? 0) + 5) })} minDisabled={(pos.z ?? 0) <= 0} plusDisabled={(pos.z ?? 0) >= 100} />
          <Step label="Rotation" value={pos.rotation ?? 0} display={`${pos.rotation ?? 0}°`} onMinus={() => setPos(key, { rotation: ((((pos.rotation ?? 0) - 15 + 180) % 360) + 360) % 360 - 180 })} onPlus={() => setPos(key, { rotation: ((((pos.rotation ?? 0) + 15 + 180) % 360) + 360) % 360 - 180 })} />
        </View>;
      })}
      {card?.arModel && card?.modelEnabled ? <View style={[styles.component, selKey === '__model' && styles.componentOn]}>
        <Text style={styles.componentName}>3D model</Text>
        <Step label="Across (X)" value={modelLayout.x} display={`${Math.round(modelLayout.x)}%`} onMinus={() => setModelLayout({ x: Math.max(-150, modelLayout.x - 5) })} onPlus={() => setModelLayout({ x: Math.min(300, modelLayout.x + 5) })} />
        <Step label="Down (Y)" value={modelLayout.y} display={`${Math.round(modelLayout.y)}%`} onMinus={() => setModelLayout({ y: Math.max(-150, modelLayout.y - 5) })} onPlus={() => setModelLayout({ y: Math.min(300, modelLayout.y + 5) })} />
        <Step label="Height" value={modelLayout.z} display={`${Math.round(modelLayout.z)}%`} onMinus={() => setModelLayout({ z: Math.max(0, modelLayout.z - 5) })} onPlus={() => setModelLayout({ z: Math.min(100, modelLayout.z + 5) })} minDisabled={modelLayout.z <= 0} plusDisabled={modelLayout.z >= 100} />
        <Step label="Size" value={modelLayout.scale} display={`${modelLayout.scale.toFixed(1)}x`} onMinus={() => setModelLayout({ scale: Math.max(0.2, Math.round((modelLayout.scale - 0.1) * 10) / 10) })} onPlus={() => setModelLayout({ scale: Math.min(4, Math.round((modelLayout.scale + 0.1) * 10) / 10) })} minDisabled={modelLayout.scale <= 0.2} plusDisabled={modelLayout.scale >= 4} />
        <Step label="Turn" value={modelLayout.rotY} display={`${modelLayout.rotY}°`} onMinus={() => setModelLayout({ rotY: Math.max(-180, modelLayout.rotY - 15) })} onPlus={() => setModelLayout({ rotY: Math.min(180, modelLayout.rotY + 15) })} minDisabled={modelLayout.rotY <= -180} plusDisabled={modelLayout.rotY >= 180} />
        <Step label="Tilt" value={modelLayout.rotX} display={`${modelLayout.rotX}°`} onMinus={() => setModelLayout({ rotX: Math.max(-180, modelLayout.rotX - 15) })} onPlus={() => setModelLayout({ rotX: Math.min(180, modelLayout.rotX + 15) })} minDisabled={modelLayout.rotX <= -180} plusDisabled={modelLayout.rotX >= 180} />
        <Step label="Roll" value={modelLayout.rotZ} display={`${modelLayout.rotZ}°`} onMinus={() => setModelLayout({ rotZ: Math.max(-180, modelLayout.rotZ - 15) })} onPlus={() => setModelLayout({ rotZ: Math.min(180, modelLayout.rotZ + 15) })} minDisabled={modelLayout.rotZ <= -180} plusDisabled={modelLayout.rotZ >= 180} />
        <View style={styles.btnRow}>
          <Button compact icon="check" title={busy === 'modelSave' ? 'Saving…' : 'Save 3D model'} disabled={busy === 'modelSave'} onPress={saveModel} />
          <Button compact kind="secondary" title="Back to default" disabled={busy === 'modelReset'} onPress={resetModel} />
        </View>
        {modelStatus ? <Text style={[styles.hint, { color: colors.holoCyan }]}>{modelStatus}</Text> : null}
      </View> : null}
      <Text style={styles.cardTitle}>Button style</Text>
      <Text style={styles.hint}>Pick how the buttons look on your card. Every style except Classic shows just the logo -- Social becomes one button per platform. Saved as soon as you tap.</Text>
      <ThemePicker value={card?.buttonTheme} onChoose={chooseTheme} />
      <Button icon="check" title={busy === 'save' ? 'Saving…' : 'Save positions'} disabled={busy === 'save'} onPress={savePositions} />
      {saveStatus ? <Text style={[styles.hint, { color: colors.holoCyan }]}>{saveStatus}</Text> : null}
    </Card> : null}
  </Screen>;
}

const styles = StyleSheet.create({
  text: { color: colors.text, fontSize: 14, textAlign: 'center' }, hint: { color: colors.textDim, fontSize: 12, lineHeight: 17 }, cardTitle: { color: colors.text, fontWeight: '800', fontSize: 15 },
  label: { color: colors.textDim, fontSize: 12, fontWeight: '700', textTransform: 'uppercase' }, between: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  swatches: { flexDirection: 'row', gap: 10 }, swatch: { width: 34, height: 34, borderRadius: 17, borderWidth: 2, borderColor: colors.panelBorder }, swatchOn: { borderColor: colors.holoCyan, borderWidth: 3 },
  qr: { width: 150, height: 150, backgroundColor: '#fff', borderRadius: 8 }, divider: { height: 1, backgroundColor: colors.panelBorder }, btnRow: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  empty: { width: '100%', backgroundColor: '#000', borderRadius: 14, alignItems: 'center', justifyContent: 'center', padding: 12 },
  modelBox: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12, borderRadius: 12, backgroundColor: colors.panelRaised },
  component: { gap: 4, padding: 12, borderRadius: 12, backgroundColor: colors.panelRaised, borderWidth: 2, borderColor: 'transparent' }, componentOn: { borderColor: colors.holoCyan }, componentName: { color: colors.holoCyan, fontWeight: '800', marginBottom: 2 },
  themeGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 }, themeTile: { width: '48%', borderRadius: 12, borderWidth: 2, borderColor: colors.panelBorder, backgroundColor: colors.panelRaised, padding: 8, gap: 6, alignItems: 'center' },
  themeTileOn: { borderColor: colors.holoCyan }, themeSample: { minHeight: 44, alignItems: 'center', justifyContent: 'center', backgroundColor: '#8a93a8', borderRadius: 8, alignSelf: 'stretch' }, themeName: { color: colors.text, fontSize: 12, fontWeight: '700' },
  step: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 2 }, stepLabel: { color: colors.textDim, fontSize: 12, flex: 1 },
  stepBtn: { width: 30, height: 30, borderRadius: 8, backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.panelBorder, alignItems: 'center', justifyContent: 'center' }, stepValue: { color: colors.text, width: 48, textAlign: 'center', fontWeight: '700', fontSize: 12 },
});
