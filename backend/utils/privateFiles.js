// Private uploads (DPDP Rule 6: access control): photos of a client's contacts (other people's data) and the custom card
// artwork customers upload are NOT public. They open only with a signed, short-lived link.
//
// Everything a client shows on their public tap page (profile photo, banner, logo, AR media) stays public on purpose.
//
// The API signs these links when it puts them in a JSON answer, so the website, the admin app and the mobile app keep
// showing the image from the link they were given. It strips the signature again from anything sent back, so the
// database keeps the plain address. The same server checks the signature when the file is requested.
// The secret is FILE_URL_SECRET, or the JWT_SECRET this server already has.
const crypto = require('crypto');

const PRIVATE_PREFIXES = ['/uploads/contact-photos/', '/uploads/designs/'];
const TTL_SECONDS = 60 * 60; // a signed link works for one hour

const secret = () => process.env.FILE_URL_SECRET || process.env.JWT_SECRET || '';

// "/uploads/x/a b.webp" and "/uploads/x/a%20b.webp" are the same file: always compare the decoded path
const decodePath = (p) => {
  try {
    return decodeURIComponent(p);
  } catch {
    return null;
  }
};

const isPrivatePath = (pathname) => {
  const p = decodePath(pathname);
  return !!p && !p.includes('..') && PRIVATE_PREFIXES.some((x) => p.startsWith(x));
};

const signature = (decoded, expires) => crypto.createHmac('sha256', secret()).update(`${decoded}|${expires}`).digest('hex');

/** "e=<expiry>&s=<signature>" for a path, or "" when no secret is configured (then nothing is signed). */
function signaturePart(pathname, now = Date.now()) {
  const p = decodePath(pathname);
  if (!p || !secret()) return '';
  const expires = Math.floor(now / 1000) + TTL_SECONDS;
  return `e=${expires}&s=${signature(p, expires)}`;
}

/** True when the link's signature matches the path and has not expired. */
function verifySignature(pathname, expires, sig, now = Date.now()) {
  const p = decodePath(pathname);
  const exp = Number(expires);
  if (!p || !secret() || !Number.isFinite(exp) || typeof sig !== 'string' || sig.length !== 64) return false;
  if (exp * 1000 < now) return false;
  const good = Buffer.from(signature(p, exp), 'hex');
  const given = Buffer.from(sig, 'hex');
  return given.length === good.length && crypto.timingSafeEqual(given, good);
}

// the address of a private file inside any text: host + path (+ an optional query string)
const PRIVATE_URL = /(https?:\/\/[^\s"'<>\\]+?)(\/uploads\/(?:contact-photos|designs)\/[^\s"'<>\\?#]+)(\?[^\s"'<>\\#]*)?/g;
const OLD_SIGNATURE = /[?&]e=\d+&s=[0-9a-f]{64}/;

const withoutSignature = (query) => {
  const cleaned = (query || '').replace(OLD_SIGNATURE, (m) => (m.startsWith('?') ? '?' : '')).replace(/^\?&/, '?');
  return cleaned === '?' ? '' : cleaned;
};

function signString(text, now = Date.now()) {
  if (typeof text !== 'string' || !text.includes('/uploads/')) return text;
  return text.replace(PRIVATE_URL, (match, host, pathname, query) => {
    const part = signaturePart(pathname, now);
    if (!part) return match;
    const rest = withoutSignature(query);
    return `${host}${pathname}${rest ? `${rest}&` : '?'}${part}`;
  });
}

function stripString(text) {
  if (typeof text !== 'string' || !text.includes('/uploads/')) return text;
  return text.replace(PRIVATE_URL, (match, host, pathname, query) => `${host}${pathname}${withoutSignature(query)}`);
}

// apply a string transform to every string inside plain objects and arrays (a copy: the input is not changed)
function mapStrings(value, fn) {
  if (typeof value === 'string') return fn(value);
  if (Array.isArray(value)) return value.map((v) => mapStrings(v, fn));
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = mapStrings(v, fn);
    return out;
  }
  return value;
}

const signDeep = (value, now) => mapStrings(value, (s) => signString(s, now));
const stripDeep = (value) => mapStrings(value, stripString);

module.exports = { PRIVATE_PREFIXES, TTL_SECONDS, isPrivatePath, signaturePart, verifySignature, signString, stripString, signDeep, stripDeep };
