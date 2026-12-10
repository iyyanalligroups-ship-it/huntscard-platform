import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ShieldCheck } from 'lucide-react';
import { api } from '../api.js';

// Shown on the dashboard to people who signed up before the sign-up consent existed: they accept the Privacy Policy and
// confirm they are 18 or older, once. "Later" hides it for this visit. Switched off for everyone by setting
// SHOW_CONSENT_BANNER=false on the server. (English only.)
export default function PrivacyConsentBanner() {
  const [show, setShow] = useState(false);
  const [adult, setAdult] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (sessionStorage.getItem('consent-banner-later') === '1') return undefined;
    let live = true;
    api
      .getProfile()
      .then((p) => {
        if (live && !p.consentAcceptedAt && p.consentBanner !== false) setShow(true);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  if (!show) return null;

  async function accept() {
    setBusy(true);
    setError('');
    try {
      await api.acceptPrivacy();
      setShow(false);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div role="region" aria-label="Privacy Policy" className="card" style={{ margin: '0 0 16px' }}>
      <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
        <ShieldCheck size={22} aria-hidden="true" style={{ flexShrink: 0, marginTop: 2 }} />
        <div style={{ flex: 1, display: 'grid', gap: 10 }}>
          <strong>Please review our Privacy Policy</strong>
          <span style={{ fontSize: 14 }}>
            We use your name, phone number and the details you add to run your account and your card, verify you and contact you about it. Read the{' '}
            <Link to="/privacy-policy" target="_blank">Privacy Policy</Link> and confirm below.
          </span>
          <label style={{ display: 'flex', gap: 10, alignItems: 'center', margin: 0, fontSize: 14, fontWeight: 500, lineHeight: 1.4, cursor: 'pointer' }}>
            <input type="checkbox" checked={adult} onChange={(e) => setAdult(e.target.checked)} style={{ margin: 0, padding: 0, width: 18, height: 18, flexShrink: 0 }} />
            <span style={{ margin: 0 }}>
              I am 18 years or older and I accept the Privacy Policy.
            </span>
          </label>
          {error ? <div className="error-banner">{error}</div> : null}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" style={{ width: 'auto' }} onClick={accept} disabled={!adult || busy}>
              {busy ? 'Saving…' : 'Accept'}
            </button>
            <button
              type="button"
              className="secondary"
              style={{ width: 'auto' }}
              onClick={() => {
                sessionStorage.setItem('consent-banner-later', '1');
                setShow(false);
              }}
            >
              Later
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
