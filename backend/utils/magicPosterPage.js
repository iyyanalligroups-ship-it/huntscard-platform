// Admin-editable text for the Magic Poster / Street Art detail page (client-app's MagicPosterDetail.jsx). Every
// field is optional: an empty field means "use the page's built-in text", so a fresh install looks exactly as before
// and the admin only fills in what they want to change. Each text has an English and a Hindi line.

const TEXT_FIELDS = ['packaging', 'shipping', 'descriptionSingle', 'descriptionSet', 'colourNote', 'deliveryNote'];
const MAX_LEN = 1200;
const MAX_LABEL_LEN = 40;
const MAX_BULLETS = 10;
const MAX_FAQS = 30;

// The questions shown until the admin saves their own list. The admin editor starts from these, so each one can be
// edited or deleted. (client-app/src/magicPosterCopy.js keeps a copy of this list only as a fallback for when the
// page cannot reach the server -- keep the two in step.)
const DEFAULT_FAQS = [
  {
    q: { en: 'Do I need to install an app to see the video?', hi: 'Video dekhne ke liye kya app install karna padta hai?' },
    a: {
      en: 'No. Magic Camera opens in your phone browser. Open it, allow the camera and point it at the poster.',
      hi: 'Nahi. Magic Camera aapke phone ke browser mein khulta hai. Use kholiye, camera allow kijiye aur poster par point kijiye.',
    },
  },
  {
    q: { en: 'Does the poster need NFC or the internet?', hi: 'Kya poster ko NFC ya internet chahiye?' },
    a: {
      en: "No NFC is involved. The phone camera recognises the picture, and the video loads over your phone's internet connection.",
      hi: 'NFC ki zaroorat nahi. Phone ka camera tasveer pehchanta hai aur video aapke phone ke internet se load hota hai.',
    },
  },
  {
    q: { en: 'Can I scan it from a screen instead of a print?', hi: 'Kya main print ke bajaye screen se scan kar sakta hoon?' },
    a: {
      en: 'Yes. Pointing Magic Camera at the picture on a screen works too, which is a quick way to try it before you buy.',
      hi: 'Haan. Screen par dikh rahi tasveer par Magic Camera point karna bhi kaam karta hai. Kharidne se pehle try karne ka aasaan tareeka hai.',
    },
  },
  {
    q: { en: 'Will it damage my wall paint?', hi: 'Kya isse deewar ka paint kharab hoga?' },
    a: {
      en: 'It depends on the paint and the adhesive. Use a wall-safe adhesive and test it on a small hidden spot first.',
      hi: 'Yeh paint aur adhesive par nirbhar karta hai. Wall-safe adhesive use kijiye aur pehle kisi chhupi hui jagah par test kar lijiye.',
    },
  },
  {
    q: { en: 'Where can I see the charges?', hi: 'Charges kahan dikhte hain?' },
    a: {
      en: 'All charges are shown at checkout before you pay.',
      hi: 'Saare charges payment se pehle checkout par dikhte hain.',
    },
  },
];

const clean = (v, max = MAX_LEN) => String(v ?? '').trim().slice(0, max);
const cleanPair = (v) => ({ en: clean(v?.en), hi: clean(v?.hi) });

// Turns the admin form body into what gets stored. Returns { value } or { error }.
function cleanPageContent(body) {
  if (!body || typeof body !== 'object') return { error: 'Content is required' };
  const out = {};
  for (const field of TEXT_FIELDS) {
    if (body[field] !== undefined) out[field] = cleanPair(body[field]);
  }
  if (body.quantityLabel !== undefined) out.quantityLabel = cleanPair({ en: clean(body.quantityLabel?.en, MAX_LABEL_LEN), hi: clean(body.quantityLabel?.hi, MAX_LABEL_LEN) });
  if (body.bullets === null) out.bullets = null; // go back to the page's built-in bullet points
  else if (body.bullets !== undefined) {
    if (!Array.isArray(body.bullets)) return { error: 'bullets must be a list' };
    if (body.bullets.length > MAX_BULLETS) return { error: `At most ${MAX_BULLETS} bullet points` };
    out.bullets = body.bullets.map(cleanPair).filter((b) => b.en || b.hi);
  }
  if (body.faqs === null) out.faqs = null; // go back to the built-in questions
  else if (body.faqs !== undefined) {
    if (!Array.isArray(body.faqs)) return { error: 'faqs must be a list' };
    if (body.faqs.length > MAX_FAQS) return { error: `At most ${MAX_FAQS} questions` };
    out.faqs = body.faqs
      .map((f) => ({ q: cleanPair(f?.q), a: cleanPair(f?.a) }))
      .filter((f) => f.q.en || f.q.hi); // a question needs a question; an answer can follow
  }
  return { value: out };
}

// What the public page receives: only the fields that have text, so the page can fall back to its own text for the rest.
// `bullets` is sent whenever the admin has saved a list (even an empty one means "show none").
function publicPageContent(stored) {
  const src = stored && typeof stored.toObject === 'function' ? stored.toObject() : stored || {};
  const out = {};
  for (const field of [...TEXT_FIELDS, 'quantityLabel']) {
    const v = src[field];
    if (v && (v.en || v.hi)) out[field] = { en: v.en || '', hi: v.hi || '' };
  }
  if (Array.isArray(src.bullets)) out.bullets = src.bullets.map((b) => ({ en: b.en || '', hi: b.hi || '' }));
  if (Array.isArray(src.faqs)) out.faqs = src.faqs.map(cleanFaqOut);
  return out;
}

function cleanFaqOut(f) {
  return { q: { en: f?.q?.en || '', hi: f?.q?.hi || '' }, a: { en: f?.a?.en || '', hi: f?.a?.hi || '' } };
}

// Mongoose paths for one poster's own page text (same shape as SiteSetting.magicPosterPage). Spread into a model.
// Anything left empty falls back to the shared text, then to the page's built-in text.
function pageTextFieldsDefinition(mongoose) {
  const pair = { en: String, hi: String };
  return {
    packaging: pair,
    shipping: pair,
    descriptionSingle: pair,
    descriptionSet: pair,
    colourNote: pair,
    deliveryNote: pair,
    quantityLabel: pair,
    bullets: { type: [new mongoose.Schema(pair, { _id: false })], default: undefined },
    faqs: {
      type: [new mongoose.Schema({ q: pair, a: pair }, { _id: false })],
      default: undefined,
    },
  };
}

module.exports = { pageTextFieldsDefinition, TEXT_FIELDS, DEFAULT_FAQS, cleanPageContent, publicPageContent };
