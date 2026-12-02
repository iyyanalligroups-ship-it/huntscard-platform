import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ShieldCheck } from 'lucide-react';
import { api } from '../api.js';

// Shown on the dashboard to people who signed up before the sign-up consent existed: they accept the Privacy Policy and
// confirm they are 18 or older, once. "Later" hides it for this visit. Switched off for everyone by setting
// SHOW_CONSENT_BANNER=false on the server. (English first, then Hindi.)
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
          <span style={{ fontSize: 14 }}>
            कृपया हमारी गोपनीयता नीति (Privacy Policy) पढ़ें। हम आपका नाम, फ़ोन नंबर और आपके जोड़े गए विवरण का उपयोग आपका खाता और कार्ड चलाने, आपकी पहचान जाँचने और इसके बारे में आपसे संपर्क करने के लिए करते हैं। नीति पढ़ें और नीचे पुष्टि करें।
          </span>
          <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 14, cursor: 'pointer' }}>
            <input type="checkbox" checked={adult} onChange={(e) => setAdult(e.target.checked)} style={{ marginTop: 3, width: 18, height: 18 }} />
            <span>
              I am 18 years or older and I accept the Privacy Policy.
              <br />
              मैं 18 वर्ष या उससे अधिक आयु का हूँ और मैं गोपनीयता नीति स्वीकार करता/करती हूँ।
            </span>
          </label>
          {error ? <div className="error-banner">{error}</div> : null}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" style={{ width: 'auto' }} onClick={accept} disabled={!adult || busy}>
              {busy ? 'Saving…' : 'Accept / स्वीकार करें'}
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
              Later / बाद में
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
