import { Briefcase, Globe, Link2, MapPin, Phone, Share2 } from 'lucide-react';
import {
  siBehance, siDiscord, siDribbble, siFacebook, siGithub, siInstagram, siPinterest, siReddit, siSnapchat, siSpotify,
  siSteam, siTelegram, siThreads, siTiktok, siTwitch, siWhatsapp, siX, siYoutube,
} from 'simple-icons';
import { PILL_ICONS } from './pillIcons.jsx';

// Logos for the Magic buttons. Brand logos come from the `simple-icons` package (one SVG path each); LinkedIn is not in
// that package, so it is drawn here. Everything else (call, portfolio, map pin, ...) uses plain line icons.
const SI = { facebook: siFacebook, instagram: siInstagram, x: siX, youtube: siYoutube, whatsapp: siWhatsapp, steam: siSteam,
  pinterest: siPinterest, telegram: siTelegram, tiktok: siTiktok, snapchat: siSnapchat, github: siGithub, discord: siDiscord,
  twitch: siTwitch, reddit: siReddit, behance: siBehance, dribbble: siDribbble, threads: siThreads, spotify: siSpotify };

// Brand colour per platform where the package's own colour is black / too plain to use as a button colour.
const HEX = { x: '#111111', tiktok: '#111111', threads: '#111111', github: '#24292f', steam: '#1b2838', linkedin: '#0a66c2',
  contact: '#16a34a', portfolio: '#2563eb', huntsworld: '#f59e0b', social: '#ec4899', maps: '#ef4444', link: '#2563eb' };
const LABEL = { x: 'X', linkedin: 'LinkedIn', youtube: 'YouTube', tiktok: 'TikTok', whatsapp: 'WhatsApp', maps: 'Map' };

const HOSTS = [
  [/(^|\.)facebook\.com$|(^|\.)fb\.com$|(^|\.)fb\.me$/, 'facebook'], [/(^|\.)instagram\.com$/, 'instagram'],
  [/(^|\.)x\.com$|(^|\.)twitter\.com$/, 'x'], [/(^|\.)youtube\.com$|(^|\.)youtu\.be$/, 'youtube'],
  [/(^|\.)linkedin\.com$|(^|\.)lnkd\.in$/, 'linkedin'], [/(^|\.)wa\.me$|(^|\.)whatsapp\.com$/, 'whatsapp'],
  [/(^|\.)t\.me$|(^|\.)telegram\.(me|org)$/, 'telegram'], [/(^|\.)pinterest\./, 'pinterest'], [/(^|\.)tiktok\.com$/, 'tiktok'],
  [/(^|\.)snapchat\.com$/, 'snapchat'], [/(^|\.)steampowered\.com$|(^|\.)steamcommunity\.com$/, 'steam'], [/(^|\.)github\.com$/, 'github'],
  [/(^|\.)discord\.(gg|com)$/, 'discord'], [/(^|\.)twitch\.tv$/, 'twitch'], [/(^|\.)reddit\.com$/, 'reddit'],
  [/(^|\.)behance\.net$/, 'behance'], [/(^|\.)dribbble\.com$/, 'dribbble'], [/(^|\.)threads\.net$/, 'threads'], [/(^|\.)spotify\.com$/, 'spotify'],
];

// Which platform a link belongs to, from its address ('' when it is just a website).
export function platformForUrl(href) {
  let url;
  try {
    url = new URL(String(href || ''));
  } catch {
    return '';
  }
  const host = url.hostname.toLowerCase();
  if (/(^|\.)goo\.gl$/.test(host) && url.pathname.startsWith('/maps')) return 'maps';
  if (/^maps\.(app\.goo\.gl|google\.)/.test(host) || (/(^|\.)google\.[a-z.]+$/.test(host) && url.pathname.startsWith('/maps'))) return 'maps';
  for (const [re, id] of HOSTS) if (re.test(host)) return id;
  return '';
}

const lum = (hex) => {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => v / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const mix = (hex, other, t) => {
  const a = parseInt(hex.slice(1), 16), b = parseInt(other.slice(1), 16);
  const ch = (s) => Math.round(((a >> s) & 255) * (1 - t) + ((b >> s) & 255) * t);
  return `#${[16, 8, 0].map((s) => ch(s).toString(16).padStart(2, '0')).join('')}`;
};

// The colours a button theme can use for one icon: the brand colour, a lighter and a darker shade, the icon ink that reads on it, and a
// bright version that still shows up on a dark background (white-ish for black logos like X and TikTok).
export function pillColors(face) {
  const hex = face.hex;
  return {
    '--brand': hex,
    '--brand-light': mix(hex, '#ffffff', 0.28),
    '--brand-dark': mix(hex, '#000000', 0.25),
    '--brand-ink': lum(hex) > 0.7 ? '#1b1b1b' : '#ffffff',
    '--brand-bright': lum(hex) < 0.2 ? '#e5e7eb' : hex,
  };
}

// What to draw for one button. kind: contact | portfolio | huntsworld | social | a platform id (instagram, x, ...) | custom (use href).
export function faceFor(kind, href) {
  const id = kind === 'custom' ? platformForUrl(href) || 'link' : kind;
  const hex = HEX[id] || (SI[id] ? `#${SI[id].hex}` : HEX.link);
  return { id, hex, label: LABEL[id] || id.charAt(0).toUpperCase() + id.slice(1) };
}

// Inline style that sets the colour variables on the button itself (themes read them).
export const pillVars = (kind, href) => pillColors(faceFor(kind, href));

function Glyph({ face }) {
  const si = SI[face.id];
  if (si) {
    return (
      <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d={si.path} /></svg>
    );
  }
  if (face.id === 'linkedin') {
    return (
      <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d="M4.98 3.5a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5ZM3 9.75h4V21H3V9.75Zm6.5 0h3.8v1.54h.06c.53-.95 1.83-1.94 3.77-1.94 4.03 0 4.77 2.55 4.77 5.87V21h-4v-5.1c0-1.22-.02-2.78-1.8-2.78-1.8 0-2.08 1.32-2.08 2.69V21h-4V9.75Z" />
      </svg>
    );
  }
  const Icon = { contact: Phone, portfolio: Briefcase, huntsworld: Globe, social: Share2, maps: MapPin, link: Link2 }[face.id] || Link2;
  return <Icon strokeWidth={2.2} aria-hidden="true" />;
}

// The inside of a button: the logo and the text. The text is hidden (but still read aloud) by the icon-only themes.
// `classic` keeps the original small line icons so the old look does not change.
export function PillFace({ kind, label, href, classic = false }) {
  if (classic) return <>{PILL_ICONS[kind] || PILL_ICONS.custom}{label}</>;
  const face = faceFor(kind, href);
  return (
    <>
      <span className="pill-ico"><Glyph face={face} /></span>
      <span className="pill-label">{label}</span>
    </>
  );
}

// The social links as separate platform buttons: [{ key, label, href }] -> same list with the platform id the logo needs.
export const socialPlatformKey = (key) => (key === 'twitter' ? 'x' : key);
