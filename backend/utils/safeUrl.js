// Links that people type into their profile (Instagram, X, portfolio, Huntsworld, Google Maps ...) are shown to strangers as
// clickable links on the public card page. A link such as  javascript:alert(1)  runs code when it is clicked, so only
// http and https links may be saved.
//
//   checkLink(value) -> { ok: true, value }   value is trimmed; "instagram.com/x" becomes "https://instagram.com/x"
//                    -> { ok: false, reason }
//   An empty value is fine (it clears the field).

const MAX_LENGTH = 2000;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/; // tab / newline inside "java\tscript:" are ignored by browsers, so they are refused
const HAS_SCHEME = /^([a-z][a-z0-9+.-]*):/i;
const HOST_AND_PORT = /^[^\s/?#:@]+:\d+([/?#]|$)/; // "example.com:8080/page" is a host, not a scheme

function checkLink(value) {
  if (value === undefined || value === null) return { ok: true, value: '' };
  if (typeof value !== 'string') return { ok: false, reason: 'must be text' };
  const v = value.trim();
  if (!v) return { ok: true, value: '' };
  if (v.length > MAX_LENGTH) return { ok: false, reason: 'is too long' };
  if (CONTROL_CHARS.test(v)) return { ok: false, reason: 'contains characters that are not allowed' };

  const scheme = HAS_SCHEME.exec(v);
  if (scheme && !HOST_AND_PORT.test(v)) {
    const s = scheme[1].toLowerCase();
    if (s !== 'http' && s !== 'https') return { ok: false, reason: 'must start with http:// or https://' };
    if (!/^https?:\/\/[^\s/?#]+/i.test(v)) return { ok: false, reason: 'is not a valid link' };
    return { ok: true, value: v };
  }

  // No scheme typed: "instagram.com/name" gets https://. Text that is not link-like (a bare handle) is left as typed.
  try {
    const u = new URL(`https://${v}`);
    if (u.hostname.includes('.')) return { ok: true, value: `https://${v}` };
  } catch { /* not link-like */ }
  return { ok: true, value: v };
}

// Checks a set of named link fields of a request body. Returns { values, error }:
// values has the cleaned value for every field present, error is a message for the first bad one (or null).
function checkLinkFields(body, fields, labels = {}) {
  const values = {};
  for (const f of fields) {
    if (!(f in (body || {}))) continue;
    const r = checkLink(body[f]);
    if (!r.ok) return { values, error: `${labels[f] || f} ${r.reason}.` };
    values[f] = r.value;
  }
  return { values, error: null };
}

module.exports = { checkLink, checkLinkFields };
