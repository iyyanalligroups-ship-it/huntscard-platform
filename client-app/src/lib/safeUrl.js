// Links typed into a profile are shown to strangers as clickable links. A link such as  javascript:alert(1)  runs code
// when clicked, so before the profile reaches any page, unsafe links are blanked here (one place, so no page can forget).
// The server refuses to save such links too (backend/utils/safeUrl.js); this protects links saved before that check existed.

// Fields that must be a web link: only http / https.
export const LINK_FIELDS = ['googleMapsUrl', 'instagramUrl', 'twitterUrl', 'portfolioUrl', 'huntsworldUrl'];

// Removes what browsers ignore inside a scheme (tab, line breaks, other control characters) before looking at it.
const squash = (v) => String(v).replace(/[\u0000-\u001f\u007f\s]+/g, '');
const SCHEME = /^([a-z][a-z0-9+.-]*):/i;
const HOST_AND_PORT = /^[^\s/?#:@]+:\d+([/?#]|$)/;

// true for a value that is empty, has no scheme (a relative or bare value) or is http(s)
export function isWebLink(value) {
  if (value === undefined || value === null || value === '') return true;
  if (typeof value !== 'string') return false;
  const v = squash(value);
  const m = SCHEME.exec(v);
  if (!m || HOST_AND_PORT.test(v)) return true;
  return m[1].toLowerCase() === 'http' || m[1].toLowerCase() === 'https';
}

// Free-text custom fields (phone, address, e-mail, links) only lose the schemes that can run code or load a page of the sender's choosing.
const BLOCKED_SCHEMES = new Set(['javascript', 'data', 'vbscript', 'file', 'blob', 'about']);
export function hasBlockedScheme(value) {
  if (typeof value !== 'string') return false;
  const m = SCHEME.exec(squash(value));
  return Boolean(m && !HOST_AND_PORT.test(squash(value)) && BLOCKED_SCHEMES.has(m[1].toLowerCase()));
}

// Returns a copy of the profile with unsafe links set to ''. Anything that is not a profile object is returned unchanged.
export function cleanProfileLinks(profile) {
  if (!profile || typeof profile !== 'object' || Array.isArray(profile)) return profile;
  const out = { ...profile };
  for (const f of LINK_FIELDS) {
    if (typeof out[f] === 'string' && !isWebLink(out[f])) out[f] = '';
  }
  if (out.customAttributes && typeof out.customAttributes === 'object') {
    const attrs = {};
    for (const [k, v] of Object.entries(out.customAttributes)) attrs[k] = hasBlockedScheme(v) ? '' : v;
    out.customAttributes = attrs;
  }
  return out;
}
