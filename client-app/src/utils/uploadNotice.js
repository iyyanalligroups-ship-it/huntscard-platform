// DPDP Rule 3: before personal data is collected, say what is taken, why, who sees it and how long it stays.
// This adds that notice to EVERY file upload on the site without touching each page: the first time a person opens a
// file picker for a kind of upload, a short notice (English) is shown; after they agree it is remembered on
// this browser. The notice is an in-page popup (not a browser alert); "I agree" opens the file picker straight away.

const TEXT = {
  contact: {
    en: 'About contact photos\n\nWhat we take: the photo you choose for a contact.\nWhy: to show it next to that contact in your own contacts list.\nWho sees it: only you (and HuntsTAG staff who support your account). It is not shown on your public card.\nHow long: until you remove it or close your account. Only add photos of people who are fine with it.',
  },
  design: {
    en: 'About your card design\n\nWhat we take: the front and back artwork you choose.\nWhy: to print your custom card.\nWho sees it: HuntsTAG staff who prepare and print your order. It is not shown publicly.\nHow long: until your order is complete and for as long as we must keep order records, or until you close your account.',
  },
  card: {
    en: 'About your card pictures and files\n\nWhat we take: the photo, banner, logo, video or 3D file you choose.\nWhy: to show on your digital card and your AR experience.\nWho sees it: everyone who taps or scans your card.\nHow long: until you remove it or close your account. Do not upload pictures of other people without their permission.',
  },
};

function kindFor(pathname) {
  if (pathname.includes('/contacts')) return 'contact';
  if (pathname.includes('/shop') || pathname.includes('/upgrade')) return 'design';
  return 'card';
}

let passing = false;

const CSS = `
.un-overlay{position:fixed;inset:0;z-index:100000;background:rgba(20,24,40,.55);display:flex;align-items:center;justify-content:center;padding:16px}
.un-card{background:#fff;color:#20243a;border-radius:18px;max-width:520px;width:100%;max-height:90vh;display:flex;flex-direction:column;box-shadow:0 20px 60px rgba(0,0,0,.3);font-family:inherit}
.un-body{padding:22px 24px 8px;overflow:auto}
.un-body h2{margin:0 0 4px;font-size:18px}
.un-body h2.un-hi{margin-top:18px;padding-top:16px;border-top:1px solid #e3e8f3}
.un-row{margin:10px 0 0;font-size:14px;line-height:1.5}
.un-row b{display:block;font-size:12px;letter-spacing:.03em;text-transform:uppercase;color:#0e9a94}
.un-actions{display:flex;gap:10px;justify-content:flex-end;padding:14px 24px 20px;border-top:1px solid #e3e8f3;flex-wrap:wrap}
.un-actions button{font:inherit;font-weight:700;font-size:14px;border-radius:12px;padding:11px 18px;cursor:pointer;border:1px solid #cfd8ea;background:#fff;color:#3b4256;box-shadow:none;width:auto;min-height:0;text-transform:none;letter-spacing:normal;transform:none;filter:none}
.un-actions button.un-ok{background:#0e9a94;border-color:#0e9a94;color:#fff}
.un-actions button:focus-visible{outline:3px solid #8fe0da;outline-offset:2px}
`;

// One language block: first line is the title, the rest are "Label: text" lines.
function section(text, hi) {
  const [title, ...rest] = text.split('\n').filter((l) => l.trim());
  let html = `<h2 class="un-title${hi ? ' un-hi' : ''}">${esc(title)}</h2>`;
  for (const line of rest) {
    const i = line.indexOf(':');
    html += i > 0 && i < 40 ? `<p class="un-row"><b>${esc(line.slice(0, i))}</b>${esc(line.slice(i + 1).trim())}</p>` : `<p class="un-row">${esc(line)}</p>`;
  }
  return html;
}
const esc = (t) => String(t).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]);

// Shows the popup; calls onAgree when the person agrees. Cancel, Esc or a click outside just closes it.
function showNotice({ en }, onAgree) {
  const overlay = document.createElement('div');
  overlay.className = 'un-overlay';
  overlay.innerHTML = `<style>${CSS}</style><div class="un-card" role="dialog" aria-modal="true" aria-labelledby="un-t"><div class="un-body">${section(en, false)}</div><div class="un-actions"><button type="button" class="un-cancel">Cancel</button><button type="button" class="un-ok">I agree, continue</button></div></div>`;
  overlay.querySelector('.un-title').id = 'un-t';
  const close = () => {
    document.removeEventListener('keydown', onKey, true);
    overlay.remove();
  };
  function onKey(e) {
    if (e.key === 'Escape') {
      e.stopPropagation();
      close();
    }
  }
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay || e.target.closest('.un-cancel')) close();
    else if (e.target.closest('.un-ok')) {
      close();
      onAgree(); // runs inside this click, so the browser still allows the file picker to open
    }
  });
  document.addEventListener('keydown', onKey, true);
  document.body.appendChild(overlay);
  overlay.querySelector('.un-ok').focus();
}

export function installUploadNotice() {
  if (typeof document === 'undefined') return;
  document.addEventListener(
    'click',
    (event) => {
      const input = event.target;
      if (passing || !(input instanceof HTMLInputElement) || input.type !== 'file') return;
      const kind = kindFor(window.location.pathname);
      const key = `upload-notice-${kind}`;
      try {
        if (localStorage.getItem(key) === '1') return;
      } catch {
        return; // storage blocked: do not get in the way
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      showNotice(TEXT[kind], () => {
        try {
          localStorage.setItem(key, '1');
        } catch {
          /* ignore */
        }
        passing = true;
        try {
          input.click();
        } finally {
          passing = false;
        }
      });
    },
    true
  );
}
