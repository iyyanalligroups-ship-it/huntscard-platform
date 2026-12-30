import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Linking, Platform, StyleSheet, Text, UIManager, View } from 'react-native';
import { Camera } from 'expo-camera';
import { api, API_URL, resolveAssetUrl } from '../api/client.js';
import { Button } from '../components/ui.js';
import { colors } from '../theme/colors.js';
import { arLinkValue } from '../lib/arLink.js';
import NativeArView from '../components/NativeArView.js';
import { useAuth } from '../auth/AuthContext.js';

// The app's own AR camera (native, no web page). Looks for ALL of a client's cards at once and shows the content of whichever card is in
// front of the camera: AR view = that card's AR video/banner at its saved layout position; Magic Camera = that card's magic video over the card.
const HAS_NATIVE = Platform.OS === 'android' && Boolean(UIManager.getViewManagerConfig?.('HuntsArView'));

const ELEMENTS = {
  contact: { label: 'Contact Info', color: '#14b8a6' },
  portfolio: { label: 'Portfolio', color: '#4f8ef7' },
  social: { label: 'Social Icons', color: '#ec4899' },
  huntsworld: { label: 'Huntsworld Link', color: '#f5a524' },
};

// What each icon opens, from the profile (same rules as the website).
function profileLinks(profile) {
  const social = [
    profile.instagramUrl && { id: 'instagram', label: 'Instagram', href: profile.instagramUrl },
    profile.twitterUrl && { id: 'x', label: 'Twitter / X', href: profile.twitterUrl },
    profile.whatsapp && { id: 'whatsapp', label: 'WhatsApp', href: `https://wa.me/${String(profile.whatsapp).replace(/\D/g, '')}` },
  ].filter(Boolean);
  if (!social.length && profile.phone) social.push({ id: 'whatsapp', label: 'WhatsApp', href: `https://wa.me/${String(profile.phone).replace(/\D/g, '')}` });
  return {
    contact: profile.phone ? `tel:${profile.phone}` : profile.publicEmail ? `mailto:${profile.publicEmail}` : '',
    portfolio: profile.portfolioUrl || '',
    huntsworld: profile.huntsworldUrl || '',
    social,
  };
}

// The round icon buttons of one card: [{ key, label, color, iconUrl, x, y, z, scale }] plus what each one opens.
// Which logo a custom link shows in the button styles (same idea as the website: by the link's site).
const HOSTS = { 'facebook.com': 'facebook', 'fb.com': 'facebook', 'instagram.com': 'instagram', 'x.com': 'x', 'twitter.com': 'x', 'youtube.com': 'youtube', 'youtu.be': 'youtube', 'wa.me': 'whatsapp', 'whatsapp.com': 'whatsapp', 'linkedin.com': 'linkedin', 't.me': 'telegram', 'telegram.org': 'telegram', 'pinterest.com': 'pinterest', 'tiktok.com': 'tiktok', 'snapchat.com': 'snapchat', 'github.com': 'github', 'discord.gg': 'discord', 'discord.com': 'discord', 'twitch.tv': 'twitch', 'reddit.com': 'reddit', 'behance.net': 'behance', 'dribbble.com': 'dribbble', 'threads.net': 'threads', 'spotify.com': 'spotify', 'steamcommunity.com': 'steam' };
function faceFor(href) {
  const m = String(href || '').match(/^tel:/i) ? 'contact' : String(href || '').match(/^https?:\/\/(?:www\.|m\.)?([^/?#]+)/i);
  if (m === 'contact') return 'contact';
  const host = m ? m[1].toLowerCase() : '';
  const hit = Object.keys(HOSTS).find((h) => host === h || host.endsWith(`.${h}`));
  return hit ? HOSTS[hit] : 'link';
}

// `theme` is the Magic Camera button style the client picked (classic, brand, onyx, glass, ring, diamond, sticker, neon); AR view keeps its own tiles.
function buildTiles(mode, profile, positions, customPositions, defs, icons, theme) {
  const links = profileLinks(profile);
  const tiles = []; const opens = {};
  const styled = mode === 'magic' && theme;
  const add = (key, label, color, pos, open, faceId) => {
    const iconUrl = icons?.[key] ? resolveAssetUrl(icons[key]) : null;
    // an icon uploaded by admin still wins in the Classic style; the other styles draw the brand logo like the website
    const useTheme = styled && !(theme === 'classic' && iconUrl);
    tiles.push({ key, label, color, iconUrl: useTheme && theme !== 'classic' ? null : iconUrl, theme: useTheme ? theme : null, faceId: faceId || key, x: pos?.x ?? 50, y: pos?.y ?? (mode === 'magic' ? 120 : 50), z: pos?.z ?? 0, scale: pos?.scale ?? 1 });
    opens[key] = open;
  };
  if (links.contact) add('contact', ELEMENTS.contact.label, ELEMENTS.contact.color, positions.contact, links.contact);
  if (links.portfolio) add('portfolio', ELEMENTS.portfolio.label, ELEMENTS.portfolio.color, positions.portfolio, links.portfolio);
  const hasSocial = mode === 'magic' ? Boolean(profile.instagramUrl || profile.twitterUrl || profile.whatsapp) : links.social.length > 0;
  if (hasSocial && links.social.length && styled && theme !== 'classic') {
    // one button per platform, side by side from the Social position
    const base = positions.social || {};
    links.social.forEach((p, i) => add(`social:${p.id}`, p.label, ELEMENTS.social.color, { ...base, x: (base.x ?? 50) + (i - (links.social.length - 1) / 2) * 14 }, p.href, p.id));
  } else if (hasSocial && links.social.length) add('social', ELEMENTS.social.label, ELEMENTS.social.color, positions.social, links.social);
  // Huntsworld is always there in AR (falls back to the general site); Magic Camera needs the client's own link.
  if (mode === 'magic' ? links.huntsworld : true) add('huntsworld', ELEMENTS.huntsworld.label, ELEMENTS.huntsworld.color, positions.huntsworld, links.huntsworld || 'https://huntsworld.com/');
  (defs || []).forEach((d) => {
    const href = arLinkValue(profile, d.key);
    if (!href) return;
    add(d.key, d.label || d.key, '#22d3ee', customPositions?.[d.key] || { x: 50, y: mode === 'magic' ? 120 : 50, z: 0, scale: 1 }, href, faceFor(href));
  });
  return { tiles, opens };
}

function buildTarget(profile, layout, cardNumber, extras) {
  const num = Number(cardNumber) || 1;
  const bannerUrl = profile.arBannerUrl ? resolveAssetUrl(profile.arBannerUrl) : null;
  return {
    id: `${profile.clientId}-${num}`,
    designUrl: resolveAssetUrl(profile.cardDesignUrl || profile.customDesignFrontUrl),
    qrUrl: `${API_URL}/api/public/qr/${profile.clientId}?type=ar&transparent=1&engine=mindar&card=${num}`,
    qrX: layout?.qr?.x ?? 50, qrY: layout?.qr?.y ?? 50,
    vertical: profile.cardShape === 'vertical',
    videoUrl: profile.arVideoUrl ? resolveAssetUrl(profile.arVideoUrl) : null,
    bannerUrl,
    bannerIsVideo: profile.arBannerUrl ? profile.arBannerType === 'video' : false,
    videoX: layout?.video?.x ?? 50, videoY: layout?.video?.y ?? -42, videoZ: layout?.video?.z ?? 0,
    videoScaleX: layout?.videoScaleX ?? 1, videoScaleY: layout?.videoScaleY ?? 1,
    tiles: extras.tiles,
    modelUrl: profile.arModelUrl ? resolveAssetUrl(profile.arModelUrl) : null, modelIsImage: profile.arModelType === 'image',
    modelX: layout?.model?.x ?? 50, modelY: layout?.model?.y ?? 50, modelZ: layout?.model?.z ?? 0, modelScale: layout?.modelScale ?? 1,
    modelRotX: layout?.modelRotationX ?? 0, modelRotY: layout?.modelRotationY ?? 0, modelRotZ: layout?.modelRotationZ ?? 0,
  };
}

function buildMagicTarget(clientId, num, card, extras) {
  const crop = card.videoCrop || {};
  return {
    id: `${clientId}-${num}`, designUrl: resolveAssetUrl(card.imageUrl), qrUrl: null, qrX: 50, qrY: 50,
    vertical: Number(card.imageHeight) > Number(card.imageWidth),
    videoUrl: resolveAssetUrl(card.videoUrl), bannerUrl: null, bannerIsVideo: false,
    videoX: 50, videoY: 50, videoZ: 0, videoScaleX: 1, videoScaleY: 1,
    rawImage: true, fullCard: true, cropX: crop.x ?? 0, cropY: crop.y ?? 0, cropW: crop.width ?? 1, cropH: crop.height ?? 1,
    tiles: extras.tiles,
    modelUrl: card.arModel?.url ? resolveAssetUrl(card.arModel.url) : null, modelIsImage: card.arModel?.type === 'image',
    modelX: card.arModel?.layout?.x ?? 50, modelY: card.arModel?.layout?.y ?? 50, modelZ: card.arModel?.layout?.z ?? 20, modelScale: card.arModel?.layout?.scale ?? 1,
    modelRotX: card.arModel?.layout?.rotX ?? 0, modelRotY: card.arModel?.layout?.rotY ?? 0, modelRotZ: card.arModel?.layout?.rotZ ?? 0,
    adUrl: card.adVideoUrl ? resolveAssetUrl(card.adVideoUrl) : null,
    adX: card.adLayout?.x ?? 102, adY: card.adLayout?.y ?? 0, adW: card.adLayout?.width ?? 90, adH: card.adLayout?.height ?? -1, adRot: card.adLayout?.rotation ?? 0,
  };
}

// Every card of this client the camera should recognise. The tapped card is listed first, the rest follow (AR: the cards that have AR;
// Magic Camera: the cards with an active Magic Business Card).
// The open Magic Camera: every active Magic Business Card, Magic Art piece and Street Art piece, each recognised by its own picture.
async function loadGallery(ownClientId) {
  const [cards, art, street, icons, allDefs] = await Promise.all([
    api.getPublicMagicCards().catch(() => []), api.getPublicMagicArt().catch(() => []), api.getPublicStreetArt().catch(() => []),
    api.getPublicArIcons().catch(() => ({})), api.getAttributeDefinitions().catch(() => []),
  ]);
  const list = []; const meta = {};
  (cards || []).forEach((card) => {
    if (!card.imageUrl || !card.videoUrl) return;
    const id = `${card.clientId}-${card.cardNumber}`;
    // same rule as the website for look-alike pictures: customised layout first, then one with an ad video, then the lowest card number
    const rank = (card.layoutCustomized ? 0 : 1) * 10000 + (card.adVideoUrl ? 0 : 1) * 1000 + (Number(card.cardNumber) || 99);
    list.push({ ...buildMagicTarget(card.clientId, card.cardNumber, card, { tiles: [] }), rank });
    meta[id] = { clientId: card.clientId, cardNumber: card.cardNumber };
  });
  const overlaysOf = (o) => (o || []).filter((x) => x.videoUrl).map((x) => ({ url: resolveAssetUrl(x.videoUrl), x: x.x ?? 0, y: x.y ?? 0, w: x.width ?? 100, h: x.height ?? 100, cropX: x.videoCrop?.x ?? 0, cropY: x.videoCrop?.y ?? 0, cropW: x.videoCrop?.width ?? 1, cropH: x.videoCrop?.height ?? 1 }));
  const artBase = { qrUrl: null, qrX: 50, qrY: 50, videoUrl: null, bannerUrl: null, bannerIsVideo: false, videoX: 50, videoY: 50, videoZ: 0, videoScaleX: 1, videoScaleY: 1, rawImage: true, tiles: [], rank: 50000 };
  (art || []).forEach((p) => { const overlays = overlaysOf(p.overlays); if (p.imageUrl && overlays.length) list.push({ ...artBase, id: `art-${p._id}`, designUrl: resolveAssetUrl(p.imageUrl), vertical: false, overlays }); });
  (street || []).forEach((p, i) => { const overlays = overlaysOf(p.overlays); if (p.imageUrl && overlays.length) list.push({ ...artBase, id: `street-${i}`, designUrl: resolveAssetUrl(p.imageUrl), vertical: false, overlays }); });
  const defs = (allDefs || []).filter((a) => a.magicComponent);
  // A logged-in person's OWN cards load exactly like the card-page Magic Camera does (full card + profile up front: buttons in the style
  // they chose, 3D model, ad), instead of waiting for the lighter gallery data -- so the menu camera shows the same as the card page.
  const links = {};
  if (ownClientId) {
    const mine = (cards || []).filter((c) => c.clientId === ownClientId && c.imageUrl && c.videoUrl);
    await Promise.all(mine.map(async (c) => {
      const id = `${c.clientId}-${c.cardNumber}`;
      try {
        const [full, profile] = await Promise.all([api.getPublicMagicCard(c.clientId, c.cardNumber), api.getPublicProfile(c.clientId, c.cardNumber).catch(() => null)]);
        if (!full?.imageUrl || !full?.videoUrl) return;
        const { tiles, opens } = profile ? buildTiles('magic', profile, full.componentPositions || {}, full.magicElements || {}, defs, icons, full.buttonTheme || 'classic') : { tiles: [], opens: {} };
        const rank = (c.layoutCustomized ? 0 : 1) * 10000 + (c.adVideoUrl ? 0 : 1) * 1000 + (Number(c.cardNumber) || 99);
        const idx = list.findIndex((t) => t.id === id);
        const t = { ...buildMagicTarget(c.clientId, c.cardNumber, full, { tiles }), rank };
        if (idx >= 0) list[idx] = t; else list.push(t);
        links[id] = opens;
        delete meta[id];
      } catch { /* keep the lighter gallery entry */ }
    }));
  }
  return { list: list.slice(0, 40), links, meta, icons, defs };
}

async function loadTargets(mode, clientId, cardNumber, ownClientId) {
  if (mode === 'gallery') return loadGallery(ownClientId);
  const tapped = Number(cardNumber) || 1;
  let numbers = [];
  // Same as the website: /magic-camera/<id>?card=N is scoped to that ONE card; without a card number every active card of the person is
  // looked for (look-alike pictures are merged into one by the tracker, as the website does).
  // The website's rank for look-alike pictures (customised layout, then ad video, then lowest card number) comes from the list of active cards.
  const rankByNumber = {};
  const allMagic = await api.getPublicMagicCards().catch(() => []);
  const ownMagicNumbers = [];
  (allMagic || []).filter((c) => c.clientId === clientId).forEach((c) => { ownMagicNumbers.push(Number(c.cardNumber)); rankByNumber[c.cardNumber] = (c.layoutCustomized ? 0 : 1) * 10000 + (c.adVideoUrl ? 0 : 1) * 1000 + (Number(c.cardNumber) || 99); });
  if (mode === 'magic') {
    // All of this person's active cards are looked for (the tapped one is only listed first); look-alikes are merged by the tracker.
    numbers = ownMagicNumbers.length ? ownMagicNumbers : [1, 2, 3, 4, 5, 6, 7, 8];
  }
  else { try { numbers = await api.getPublicArCards(clientId); } catch { numbers = []; } }
  numbers = mode === 'magic' ? numbers : [tapped, ...numbers.filter((n) => n !== tapped)];
  const [icons, allDefs] = await Promise.all([api.getPublicArIcons().catch(() => ({})), api.getAttributeDefinitions().catch(() => [])]);
  const defs = (allDefs || []).filter((a) => (mode === 'magic' ? a.magicComponent : a.arComponent));
  const links = {};
  const found = await Promise.all(numbers.map(async (n) => {
    try {
      const id = `${clientId}-${n}`;
      if (mode === 'magic') {
        const [card, profile] = await Promise.all([api.getPublicMagicCard(clientId, n), api.getPublicProfile(clientId, n).catch(() => null)]);
        if (!card?.imageUrl || !card?.videoUrl) return null;
        const { tiles, opens } = profile ? buildTiles('magic', profile, card.componentPositions || {}, card.magicElements || {}, defs, icons, card.buttonTheme || 'classic') : { tiles: [], opens: {} };
        links[id] = opens;
        return { ...buildMagicTarget(clientId, n, card, { tiles }), rank: rankByNumber[n] ?? (card.layoutCustomized ? 0 : 1) * 10000 + (card.adVideoUrl ? 0 : 1) * 1000 + n };
      }
      const [profile, layout] = await Promise.all([api.getPublicProfile(clientId, n), api.getPublicArLayout(clientId, n)]);
      const { tiles, opens } = buildTiles('ar', profile, layout || {}, layout?.customElements || {}, defs, icons);
      links[id] = opens;
      // Same rule as the Magic Camera: the best-ranked of several look-alike cards is the one that is tracked, not the one the link names.
      return { ...buildTarget(profile, layout, n, { tiles }), rank: rankByNumber[n] ?? 20000 + n };
    } catch { return null; }
  }));
  return { list: found.filter(Boolean), links, meta: {}, icons, defs };
}

export default function ArCameraScreen({ navigation, route, mode = 'ar' }) {
  const { clientId, cardNumber } = route.params || {};
  const { session } = useAuth() || {};
  const [permission, setPermission] = useState('checking');
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [status, setStatus] = useState({ state: 'starting', message: 'Starting camera' });
  const [dbg, setDbg] = useState('');
  const linksRef = useRef({});
  const galleryRef = useRef({ meta: {}, icons: {}, defs: [] });
  const ownersLoaded = useRef(new Set());

  useEffect(() => { Camera.requestCameraPermissionsAsync().then((r) => setPermission(r.granted ? 'granted' : 'denied')).catch(() => setPermission('denied')); }, []);
  useEffect(() => {
    let live = true;
    loadTargets(mode, clientId, cardNumber, session?.clientId)
      .then(({ list, links, meta, icons, defs }) => { if (!live) return; linksRef.current = links; galleryRef.current = { meta, icons, defs }; if (!list.length) setLoadError(mode !== 'ar' ? (mode === 'gallery' ? 'No Magic cards or posters are active right now.' : 'No active Magic Business Card for this account yet.') : 'This card has no AR content yet.'); else setData(list); })
      .catch((e) => { if (live) setLoadError(e.message || 'Could not load this card.'); });
    return () => { live = false; };
  }, [mode, clientId, cardNumber, session?.clientId]);

  const targets = data || [];

  // Gallery: a recognised Magic Business Card brings its owner's icon buttons and model layout along.
  function loadOwner(id) {
    const m = galleryRef.current.meta[id];
    if (!m || ownersLoaded.current.has(id)) return;
    ownersLoaded.current.add(id);
    Promise.all([api.getPublicMagicCard(m.clientId, m.cardNumber), api.getPublicProfile(m.clientId, m.cardNumber)]).then(([card, profile]) => {
      const { tiles, opens } = buildTiles('magic', profile, card.componentPositions || {}, card.magicElements || {}, galleryRef.current.defs, galleryRef.current.icons, card.buttonTheme || 'classic');
      linksRef.current[id] = opens;
      setData((prev) => (prev || []).map((t) => (t.id === id ? { ...t, tiles } : t)));
    }).catch(() => ownersLoaded.current.delete(id));
  }

  if (!HAS_NATIVE) return <Centered title="AR camera needs the installed app" text="This camera is built into the HuntsTAG app on Android. Install the latest app (it does not run inside Expo Go)." onBack={() => navigation.goBack()} />;
  if (permission === 'checking') return <View style={styles.center}><ActivityIndicator color={colors.holoCyan} /></View>;
  if (permission === 'denied') return <Centered title="Camera access needed" text="Allow camera access so the AR camera can see your card." action="Open app settings" onAction={() => Linking.openSettings()} onBack={() => navigation.goBack()} />;
  if (loadError) return <Centered title="Couldn't load this card" text={loadError} onBack={() => navigation.goBack()} />;
  if (['unsupported', 'install', 'error'].includes(status.state)) return <Centered title={status.state === 'install' ? 'Update needed' : "AR camera can't start"} text={status.message} onBack={() => navigation.goBack()} />;

  const busy = !data || ['starting', 'preparing'].includes(status.state);
  return <View style={styles.fill}>
    {data ? <NativeArView style={StyleSheet.absoluteFill} targets={targets} onArEvent={(e) => { const ev = e.nativeEvent; if (ev.state === 'debug') setDbg(ev.message || ''); else if (ev.state === 'tile') openTile(linksRef.current[ev.target]?.[ev.message]); else { if (ev.state === 'tracking' && mode === 'gallery') loadOwner(ev.target); setStatus(ev); } }} /> : null}
    {busy ? <View style={[StyleSheet.absoluteFill, styles.center]} pointerEvents="none"><ActivityIndicator color={colors.holoCyan} /><Text style={styles.text}>{!data ? 'Loading your card…' : status.message || 'Starting camera…'}</Text></View> : null}
    {!busy && dbg ? <View style={styles.dbg} pointerEvents="none"><Text style={styles.dbgText}>{dbg}</Text></View> : null}
    {!busy ? <View style={styles.hint} pointerEvents="none"><Text style={styles.hintText}>{status.state === 'tracking' ? (String(status.target || '').startsWith('art-') ? 'Magic Art found' : String(status.target || '').startsWith('street-') ? 'Street Art found' : `Card #${String(status.target || '').split('-').pop()} found`) : (mode === 'gallery' ? 'Point the camera at a Magic card or poster' : 'Point the camera at your card')}</Text></View> : null}
  </View>;
}

// A tapped icon: open its link; the Social icon offers its list (Instagram, Twitter / X, WhatsApp).
function openTile(open) {
  if (!open) return;
  const go = (href) => Linking.openURL(href).catch(() => Alert.alert('Could not open this link'));
  if (Array.isArray(open)) {
    if (open.length === 1) go(open[0].href);
    else Alert.alert('Social', 'Open', [...open.map((o) => ({ text: o.label, onPress: () => go(o.href) })), { text: 'Cancel', style: 'cancel' }]);
  } else go(open);
}

function Centered({ title, text, action, onAction, onBack }) {
  return <View style={styles.center}>
    <Text style={styles.title}>{title}</Text><Text style={styles.text}>{text}</Text>
    {action ? <Button title={action} onPress={onAction} style={{ alignSelf: 'stretch' }} /> : null}
    <Button kind="ghost" title="Go back" onPress={onBack} />
  </View>;
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: '#000' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24, backgroundColor: colors.space },
  title: { color: colors.text, fontSize: 20, fontWeight: '800', textAlign: 'center' },
  text: { color: colors.textDim, textAlign: 'center', lineHeight: 20 },
  dbg: { position: 'absolute', top: 8, left: 8 },
  dbgText: { color: '#9ef', backgroundColor: 'rgba(0,0,0,0.5)', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6, fontSize: 11, overflow: 'hidden' },
  hint: { position: 'absolute', bottom: 48, left: 0, right: 0, alignItems: 'center' },
  hintText: { color: '#fff', backgroundColor: 'rgba(0,0,0,0.55)', paddingHorizontal: 16, paddingVertical: 8, borderRadius: 20, overflow: 'hidden', fontWeight: '700' },
});

export function MagicCameraNativeScreen(props) { return <ArCameraScreen {...props} mode={props.route.params?.clientId ? 'magic' : 'gallery'} />; }
