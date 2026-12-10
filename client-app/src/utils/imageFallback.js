// A picture that is missing, deleted or fails to load shows a neutral placeholder instead of a broken-image icon
// or an empty gap. Works for every <img> in the app (profile photos, cards, products, AR layouts, art, shop):
//  - an "error" event on an image (capture phase: image errors do not bubble)
//  - an image that has no src at all (React leaves the attribute off when the value is empty)
//  - an image that had already failed before the handler saw it
// Put data-no-fallback on an <img> that must be left alone (e.g. a 1px tracking pixel).

const svg = (body) => `data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" preserveAspectRatio="xMidYMid slice"><rect width="120" height="120" fill="#eef0f5"/>${body}</svg>`)}`;

// a picture: frame, sun, hills
const PICTURE = svg('<g fill="none" stroke="#9aa3b5" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"><rect x="32" y="36" width="56" height="48" rx="7"/><circle cx="48" cy="52" r="5" fill="#9aa3b5" stroke="none"/><path d="M34 80l17-17 12 12 9-9 14 14"/></g>');
// a person: head and shoulders
const PERSON = svg('<g fill="#9aa3b5"><circle cx="60" cy="48" r="17"/><path d="M26 98c0-19 15-31 34-31s34 12 34 31z"/></g>');

const isRound = (img) => {
  const r = img.getBoundingClientRect();
  const radius = parseFloat(getComputedStyle(img).borderTopLeftRadius) || 0;
  const pct = getComputedStyle(img).borderTopLeftRadius.includes('%') ? radius : 0;
  const near = r.width > 0 && Math.abs(r.width - r.height) < 4;
  return near && (pct >= 40 || (radius > 0 && radius >= Math.min(r.width, r.height) * 0.4));
};

function fall(img) {
  if (!(img instanceof HTMLImageElement) || img.dataset.noFallback !== undefined || img.dataset.fellBack) return;
  const src = img.getAttribute('src') || '';
  if (src.startsWith('data:image/svg+xml')) return; // already a placeholder (or an inline icon)
  img.dataset.fellBack = '1';
  img.removeAttribute('srcset');
  img.src = isRound(img) ? PERSON : PICTURE; // round pictures are avatars
  if (!img.alt) img.alt = 'Image not available';
}

function check(img) {
  if (!(img instanceof HTMLImageElement) || img.dataset.noFallback !== undefined || img.dataset.fellBack) return;
  const src = img.getAttribute('src');
  if (!src || !src.trim()) { fall(img); return; }
  if (/\.svg(\?|#|$)|^data:/i.test(src)) return; // an SVG without a fixed size can report width 0 while it is fine
  if (img.complete && img.naturalWidth === 0) fall(img);
}

export function installImageFallback() {
  document.addEventListener('error', (e) => fall(e.target), true);
  let queued = false;
  const scan = (root) => root.querySelectorAll && root.querySelectorAll('img').forEach(check);
  const observer = new MutationObserver((records) => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      records.forEach((r) => {
        if (r.type === 'attributes') {
          const t = r.target;
          // a new real source (e.g. a freshly uploaded photo) gets its own chance to load
          if (t.dataset && t.dataset.fellBack && !(t.getAttribute('src') || '').startsWith('data:image/svg+xml')) delete t.dataset.fellBack;
          check(t);
        }
        r.addedNodes.forEach((n) => { if (n.nodeType === 1) { check(n); scan(n); } });
      });
    });
  });
  observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });
  scan(document);
}
