// How a profile page was opened, for the dashboard's "Card taps" breakdown:
//   nfc  -- tapping the physical card (or another phone, Zing)
//   qr   -- scanning a QR code
//   link -- opening the profile link directly (shared, typed, pasted)
// The caller says which with ?src=nfc|qr|link. Cards already in the field carry only ?card=N in their NFC chip (no
// src), so a card number without a src counts as a card tap; a bare /c/<id> counts as a link.
const SOURCES = ['nfc', 'qr', 'link'];
const FIELD = { nfc: 'tapNfc', qr: 'tapQr', link: 'tapLink' };

function tapSource(query = {}) {
  const src = String(query.src || '').toLowerCase();
  if (SOURCES.includes(src)) return src;
  const card = query.card;
  return card !== undefined && card !== '' && Number.isFinite(Number(card)) ? 'nfc' : 'link';
}

// The $inc for one open: always the total, plus its source counter.
function tapIncrement(query) {
  return { tapCount: 1, [FIELD[tapSource(query)]]: 1 };
}

module.exports = { SOURCES, tapSource, tapIncrement };

// Coarse device kind from the User-Agent -- the raw string is never stored.
function deviceKind(ua) {
  const s = String(ua || '');
  if (/android/i.test(s)) return 'android';
  if (/iphone|ipad|ipod/i.test(s)) return 'iphone';
  if (/windows|macintosh|linux|cros/i.test(s)) return 'desktop';
  return 'other';
}

// The row saved to TapLog for one open.
function tapLogEntry(clientId, query, ua) {
  const n = Number(query && query.card);
  return {
    clientId,
    source: tapSource(query),
    cardNumber: Number.isInteger(n) && n > 0 ? n : null,
    device: deviceKind(ua),
  };
}

module.exports.deviceKind = deviceKind;
module.exports.tapLogEntry = tapLogEntry;
