// Fixed text for the Magic Poster / Street Art detail page. English first,
// then Hindi (Hinglish), as on the rest of the site. Kept free of prices,
// delivery times and ranking claims -- test/magicPosterCopy.test.mjs checks
// it with the same banned-claim list as landingPages.js.
// Every block is { en, hi }; steps and faqs are lists of those.

export const SCAN_STEPS = [
  { en: 'Open Magic Camera on your phone. No login and no app to install.', hi: 'Phone par Magic Camera kholiye. Login ya app install ki zaroorat nahi.' },
  { en: 'Point the camera at this poster, at the print or at this screen.', hi: 'Camera ko is poster par ya is screen par point kijiye.' },
  { en: 'Hold steady for a moment and the video starts playing on the poster.', hi: 'Camera thoda rok kar rakhiye, poster par video chalne lagega.' },
];

export const PACKAGING = {
  en: 'Your poster is packed carefully so that it reaches you undamaged. We choose the packing for you, so there is nothing to pick.',
  hi: 'Aapka poster dhyaan se pack hota hai taaki woh bina kharab hue aap tak pahunche. Packing hum chunte hain, aapko kuch chunna nahi padta.',
};

export const SHIPPING = {
  en: 'We deliver across India. Delivery charges and taxes are worked out from your address and shown at checkout, before you pay.',
  hi: 'Hum poore India mein deliver karte hain. Delivery charge aur tax aapke address se judte hain aur payment se pehle checkout par dikhte hain.',
};

export const STICK_NOTE = {
  en: 'These posters are printed sheets and are not self-adhesive. Use glue dots, double-sided tape or another wall-safe adhesive. Frames, lamps, plants and other props shown in photos are not included.',
  hi: 'Ye posters printed sheets hain, khud chipakne wale nahi. Glue dots, double-sided tape ya koi wall-safe adhesive use kijiye. Photo mein dikhne wale frame, lamp, paudhe aur baaki props shaamil nahi hain.',
};

export const SET_STEPS = [
  { en: 'Lay all the pieces out on the floor in the reference layout first.', hi: 'Pehle saare pieces ko floor par reference layout ke hisaab se rakhiye.' },
  { en: 'Start with the largest split set at eye level and leave a small, even gap between panels.', hi: 'Sabse bade split set se eye level par shuru kijiye aur panels ke beech barabar chhota gap rakhiye.' },
  { en: 'Work outward with the smaller sets, then fill the corners with the single posters.', hi: 'Phir chhote sets lagate hue bahar ki taraf badhiye aur corners mein single posters lagaiye.' },
];

export const SINGLE_STEPS = [
  { en: 'Choose a clean, dry spot on the wall at eye level.', hi: 'Deewar par eye level par ek saaf aur sukhi jagah chuniye.' },
  { en: 'Stick the poster with glue dots or double-sided tape at the corners.', hi: 'Poster ko corners par glue dots ya double-sided tape se chipkaiye.' },
  { en: 'Scan it with Magic Camera and watch it play.', hi: 'Magic Camera se scan kijiye aur video chalta dekhiye.' },
];

export const FAQS = [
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
      en: 'No NFC is involved. The phone camera recognises the picture, and the video loads over your phone\'s internet connection.',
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

// The delivery strip under Add to cart: no dates or times, only what is true for every order.
export const DELIVERY_STRIP = {
  from: { en: 'Order placed', hi: 'Order hua' },
  to: { en: 'At your door', hi: 'Aapke ghar par' },
  note: {
    en: 'We deliver across India. Track your order from your account once it ships.',
    hi: 'Hum poore India mein deliver karte hain. Order ship hone ke baad apne account se track kijiye.',
  },
};

// ---------------------------------------------------------------------------------------------------------------
// Texts the admin can change (Magic Poster Settings -> "Poster page text"). These are the built-in versions: used
// whenever the admin has left a field empty. resolvePageText() merges what the server sends over them.
// ---------------------------------------------------------------------------------------------------------------
export const DEFAULT_PAGE_TEXT = {
  packaging: PACKAGING,
  shipping: SHIPPING,
  descriptionSingle: {
    en: 'A single printed poster that plays a video when you scan it with Magic Camera.',
    hi: 'Ek single printed poster jis par Magic Camera se scan karte hi video chalta hai.',
  },
  descriptionSet: {
    en: 'A ready-to-hang set that makes one big picture on your wall. Follow the reference layout and every piece fits together.',
    hi: 'Deewar par ek bada picture banane wala ready-to-hang set. Reference layout ke hisaab se lagaiye, saare pieces ek saath fit honge.',
  },
  bullets: [
    { en: 'Scan with Magic Camera. No app, no login and no NFC.', hi: 'Magic Camera se scan kijiye. App, login ya NFC ki zaroorat nahi.' },
    { en: 'Not self-adhesive. Use glue dots or double-sided tape.', hi: 'Khud chipakne wala nahi hai. Glue dots ya double-sided tape use kijiye.' },
  ],
  colourNote: {
    en: 'The printed colours can look slightly different from your screen, depending on the screen and the printing. For the video to play, scan the poster in good light.',
    hi: 'Print ke rang aapki screen se thode alag dikh sakte hain. Video chalane ke liye poster ko achhi roshni mein scan kijiye.',
  },
  deliveryNote: {
    en: 'The delivery charge depends on your address and GST is added. Both are shown at checkout.',
    hi: 'Delivery charge aapke address par nirbhar karta hai aur GST jodi jaati hai. Dono checkout par dikhte hain.',
  },
  quantityLabel: { en: 'Quantity', hi: 'Matra' },
};

const hasText = (v) => Boolean(v && (v.en || v.hi));

// Admin text wins where it has any text; an empty field keeps the built-in text. `bullets` replaces the built-in
// list whenever the admin has saved one (an empty saved list means "no bullet points").
export function resolvePageText(content) {
  const c = content || {};
  const out = {};
  for (const key of Object.keys(DEFAULT_PAGE_TEXT)) {
    if (key === 'bullets') continue;
    out[key] = hasText(c[key]) ? { en: c[key].en || DEFAULT_PAGE_TEXT[key].en, hi: c[key].hi || '' } : DEFAULT_PAGE_TEXT[key];
  }
  out.bullets = Array.isArray(c.bullets) ? c.bullets.filter(hasText) : DEFAULT_PAGE_TEXT.bullets;
  // The questions: the server sends the admin's list (or the built-in one); FAQS here is only the fallback when the
  // page cannot reach the server. A saved empty list means "no questions" and hides the section.
  out.faqs = Array.isArray(c.faqs) ? c.faqs.filter((f) => hasText(f?.q)) : FAQS;
  return out;
}
