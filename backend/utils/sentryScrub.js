// Removes personal data and secrets from an error report BEFORE it leaves the server (used as Sentry's beforeSend).
// The report keeps the error type, message, stack and the path of the request, nothing about the person.

const JWT = /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g;
const BEARER = /Bearer\s+[A-Za-z0-9._~+/=-]{10,}/gi;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const MOBILE = /(?<!\d)(?:\+?91[\s-]?)?[6-9]\d{9}(?!\d)/g;
// keys whose value is never sent, whatever it holds
const SECRET_KEY = /pass|token|secret|otp|authorization|cookie|api[-_]?key|mobile|phone|whatsapp|email|dsn|verification[-_]?code|aadhaar|aadhar|pan[-_]?(no|number|card)?$|gst|razorpay|signature|address|pincode|dob|birth|upi|ifsc|account|^code$/i; // "status_code" is not a secret

const scrubText = (value) =>
  typeof value !== 'string'
    ? value
    : value.replace(JWT, '[token]').replace(BEARER, 'Bearer [token]').replace(EMAIL, '[email]').replace(MOBILE, '[mobile]');

// An address keeps its host and path; the query string (tokens, signed file links, search words, mobile numbers) is cut off.
const stripQuery = (value) => (/^https?:\/\//i.test(value) ? value.split(/[?#]/)[0] : value);

function scrubValue(value, depth = 0) {
  if (typeof value === 'string') return scrubText(stripQuery(value));
  if (!value || typeof value !== 'object' || depth > 5) return value;
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => scrubValue(v, depth + 1));
  const out = {};
  for (const [key, item] of Object.entries(value)) out[key] = SECRET_KEY.test(key) ? '[redacted]' : scrubValue(item, depth + 1);
  return out;
}

function scrubEvent(event) {
  if (!event || typeof event !== 'object') return event;
  delete event.user; // no user id, email or IP address
  if (event.request) {
    const { method, url } = event.request;
    event.request = { method, url: typeof url === 'string' ? scrubText(stripQuery(url)) : url }; // no body, cookies, headers or query string
  }
  if (Array.isArray(event.fingerprint)) event.fingerprint = event.fingerprint.map((f) => scrubText(String(f)));
  if (typeof event.message === 'string') event.message = scrubText(event.message);
  if (event.logentry && typeof event.logentry.message === 'string') event.logentry.message = scrubText(event.logentry.message);
  for (const ex of (event.exception && event.exception.values) || []) {
    if (typeof ex.value === 'string') ex.value = scrubText(ex.value);
  }
  if (Array.isArray(event.breadcrumbs)) {
    event.breadcrumbs = event.breadcrumbs.map((b) => ({ ...b, message: scrubText(b.message), data: b.data ? scrubValue(b.data) : b.data }));
  }
  if (event.extra) event.extra = scrubValue(event.extra);
  if (event.contexts) {
    for (const name of Object.keys(event.contexts)) event.contexts[name] = scrubValue(event.contexts[name]);
  }
  return event;
}

module.exports = { scrubText, scrubValue, scrubEvent, stripQuery };
