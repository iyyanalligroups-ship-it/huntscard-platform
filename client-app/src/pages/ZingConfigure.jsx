import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, API_URL } from '../api.js';
import { SITE } from '../siteConfig.js';

// Zing Configure on the website. Tap to share (phone-to-phone NFC) only exists in the HuntsTAG Android app, so this page
// covers what a browser can do: pick the card, copy/share the profile link, show the QR code, and explain how to turn on
// tap to share in the app. Only plans that include Zing can use it, same as the Zing button on the dashboard.
const SITE_URL = () => SITE.siteUrl || window.location.origin;

async function copyText(text) {
  try {
    if (navigator.clipboard?.writeText && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; }
  } catch { /* fall back below */ }
  const box = document.createElement('textarea');
  box.value = text; box.setAttribute('readonly', '');
  box.style.cssText = 'position:fixed;top:0;left:0;opacity:0;';
  document.body.appendChild(box); box.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  document.body.removeChild(box);
  return ok;
}

export default function ZingConfigure() {
  const [profile, setProfile] = useState(null);
  const [cards, setCards] = useState([]);
  const [cardNumber, setCardNumber] = useState(null);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');

  useEffect(() => {
    Promise.all([api.getProfile(), api.getMyCards().catch(() => [])])
      .then(([p, c]) => {
        setProfile(p);
        const list = (Array.isArray(c) ? c : []).filter((x) => x.zingEnabled !== false); // only cards on a plan with Zing
        setCards(list);
        setCardNumber(list.find((x) => x.cardNumber === p.primaryCardNumber)?.cardNumber ?? list[0]?.cardNumber ?? p.primaryCardNumber ?? null);
      })
      .catch((e) => setError(e.message || 'Could not load your profile.'));
  }, []);

  if (error) return <div className="error-banner">{error}</div>;
  if (!profile) return <p className="subtitle">Loading…</p>;

  if (!profile.zingEnabled) {
    return (
      <div>
        <h1 className="page-title">Zing Configure</h1>
        <p className="subtitle">Share your profile by tapping phones.</p>
        <div className="card" style={{ marginTop: 16 }}>
          <p style={{ margin: '0 0 12px' }}>Zing is not part of your current plan. Paid plans that include Zing can use tap to share.</p>
          <Link to="/dashboard/upgrade" className="dash-hero-btn">See plans</Link>
        </div>
      </div>
    );
  }

  const isOther = cardNumber != null && profile.primaryCardNumber != null && Number(cardNumber) !== Number(profile.primaryCardNumber);
  const linkFor = (src) => `${SITE_URL()}/c/${profile.clientId}?${[isOther ? `card=${cardNumber}` : '', src ? `src=${src}` : ''].filter(Boolean).join('&')}`.replace(/\?$/, '');
  const shareUrl = linkFor('link');
  const qrSrc = `${API_URL}/api/public/qr/${profile.clientId}?type=profile${cardNumber != null ? `&card=${cardNumber}` : ''}`;
  const title = `${profile.fullName || 'My profile'} — HuntsTAG`;

  async function share() {
    setNote('');
    try {
      if (navigator.share) { await navigator.share({ title, url: shareUrl }); return; }
      setNote((await copyText(shareUrl)) ? 'Link copied. Send it to share your profile.' : `Copy this link: ${shareUrl}`);
    } catch (err) {
      if (err?.name !== 'AbortError') setNote('Could not share. Copy the link above instead.');
    }
  }
  async function copy() {
    setNote((await copyText(shareUrl)) ? 'Link copied.' : `Copy this link: ${shareUrl}`);
  }

  return (
    <div>
      <h1 className="page-title">Zing Configure</h1>
      <p className="subtitle">Share your profile by tapping phones, or with a link or QR code.</p>

      <div className="card" style={{ marginTop: 16 }}>
        <p style={{ margin: '0 0 6px', fontWeight: 700 }}>Tap to share</p>
        <p className="hint" style={{ margin: 0 }}>
          Tapping phones together works from the HuntsTAG Android app on a phone with NFC. Open the app, go to Menu, then Zing Configure,
          and switch Tap to share on. It shares only while that screen is open. A browser cannot use the phone's NFC, so use the link or
          QR code below here.
        </p>
      </div>

      <div className="card" style={{ marginTop: 16 }}>
        {cards.length > 1 && (
          <label style={{ display: 'block', marginBottom: 14 }}>
            <span style={{ display: 'block', fontWeight: 700, marginBottom: 6 }}>Card profile to share</span>
            <select value={cardNumber ?? ''} onChange={(e) => setCardNumber(Number(e.target.value))} style={{ maxWidth: 360 }}>
              {cards.map((c) => (
                <option key={c.cardNumber} value={c.cardNumber}>{`${c.label || c.variantName || c.planName || 'Card'} #${c.cardNumber}`}</option>
              ))}
            </select>
          </label>
        )}
        <p style={{ margin: '0 0 6px', fontWeight: 700 }}>Your profile link</p>
        <p style={{ margin: '0 0 12px', wordBreak: 'break-all' }}>{shareUrl}</p>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <button type="button" onClick={share} style={{ width: 'auto' }}>Share my link</button>
          <button type="button" className="secondary" onClick={copy} style={{ width: 'auto' }}>Copy link</button>
        </div>
        {note && <p className="hint" style={{ margin: '10px 0 0' }}>{note}</p>}
      </div>

      <div className="card" style={{ marginTop: 16 }}>
        <p style={{ margin: '0 0 10px', fontWeight: 700 }}>QR code</p>
        <img src={qrSrc} alt="QR code for your profile link" width={200} height={200} style={{ background: '#fff', padding: 8, borderRadius: 12, border: '1px solid var(--panel-border, #ddd)' }} />
        <p className="hint" style={{ margin: '10px 0 0' }}>Anyone who scans this with a phone camera opens your profile.</p>
      </div>

      <div className="card" style={{ marginTop: 16 }}>
        <p style={{ margin: '0 0 8px', fontWeight: 700 }}>How to test tap to share (Android app)</p>
        <ol style={{ margin: 0, paddingLeft: 20, lineHeight: 1.7 }}>
          <li>Turn on NFC on both phones and unlock their screens.</li>
          <li>In the app, keep Zing Configure open and switch Tap to share on.</li>
          <li>Touch the back of the other phone to the back of this one, near the NFC area, and hold for a second.</li>
          <li>The other phone shows your profile link. Tap it to open your page.</li>
        </ol>
        <p className="hint" style={{ margin: '8px 0 0' }}>iPhone XS or newer can read it from the Home screen. Older iPhones can scan the QR code.</p>
      </div>
    </div>
  );
}
