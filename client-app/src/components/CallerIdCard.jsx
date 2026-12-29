import { useEffect, useState } from 'react';
import { PhoneCall } from 'lucide-react';
import { api } from '../api.js';
import PopupPreview from './PopupPreview.jsx';

// Caller ID, account side: "Show my name when I call someone". Off until the person proves the number with an SMS code.
//   variant="banner" -- dashboard prompt after login; hidden once it is on, has no phone number, or "Later" was pressed in the last 3 days.
//   variant="card"   -- the always-visible switch on the Settings page.
// Seeing WHO IS CALLING you is a phone feature: it needs the HuntsTAG Android app (Settings -> Caller ID there).
const LATER_KEY = 'callerid-banner-later';
const LATER_MS = 3 * 24 * 60 * 60 * 1000;

export default function CallerIdCard({ variant = 'card' }) {
  const [status, setStatus] = useState(null); // { optIn, phone, hasPhone } | null while loading
  const [otpSent, setOtpSent] = useState(false);
  const [otp, setOtp] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [hidden, setHidden] = useState(() => {
    if (variant !== 'banner') return false;
    const at = Number(localStorage.getItem(LATER_KEY) || 0);
    return Boolean(at && Date.now() - at < LATER_MS);
  });

  function load() {
    api.callerIdStatus().then(setStatus).catch(() => setStatus(null));
  }
  useEffect(() => { if (!hidden) load(); }, [hidden]);

  async function run(key, fn) {
    setError(''); setNote(''); setBusy(key);
    try { await fn(); } catch (err) { setError(err.message || 'Something went wrong.'); } finally { setBusy(''); }
  }
  const sendCode = () => run('send', async () => {
    await api.callerIdRequestOtp();
    setOtpSent(true); setOtp('');
    setNote(`We sent a 6-digit code by SMS to ${status?.phone || 'your phone number'}.`);
  });
  const confirmCode = () => run('confirm', async () => {
    await api.callerIdEnable(otp.trim());
    setOtpSent(false); setOtp(''); load();
    setNote('Done. People you call will now see your name if they use HuntsTAG caller ID.');
  });
  const pickStyle = (style) => run('style', async () => {
    await api.callerIdSetPopupStyle(style);
    setStatus((s) => (s ? { ...s, popupStyle: style } : s));
    setNote('Saved. It applies to your next incoming call (open the HuntsTAG app once if it was closed for a long time).');
  });
  const turnOff = () => run('off', async () => { await api.callerIdDisable(); load(); });

  if (hidden || !status) return null;
  if (variant === 'banner' && (status.optIn || !status.hasPhone) && !note) return null;

  const body = (
    <div style={{ flex: 1, display: 'grid', gap: 10 }}>
      <strong>{variant === 'banner' ? 'Turn on Caller ID' : 'Caller ID'}</strong>
      <span style={{ fontSize: 14 }}>
        Show your name when you call someone who uses HuntsTAG caller ID. It is off unless you turn it on, only your name is shown, and
        tapping it opens your public profile. To also see <em>who is calling you</em>, install the HuntsTAG Android app and turn on
        Settings &rarr; Caller ID there.
      </span>
      {status.optIn ? (
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <span className="hint" style={{ margin: 0 }}>On for {status.phone}.</span>
          {variant === 'card' ? <button type="button" className="secondary" style={{ width: 'auto' }} disabled={Boolean(busy)} onClick={turnOff}>{busy === 'off' ? 'Turning off…' : 'Turn off'}</button> : null}
        </div>
      ) : otpSent ? (
        <div style={{ display: 'grid', gap: 8, maxWidth: 320 }}>
          <input inputMode="numeric" maxLength={6} placeholder="6-digit code" value={otp} onChange={(e) => setOtp(e.target.value.replace(/\D/g, ''))} aria-label="6-digit code" />
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" style={{ width: 'auto' }} disabled={Boolean(busy) || otp.length !== 6} onClick={confirmCode}>{busy === 'confirm' ? 'Checking…' : 'Confirm and turn on'}</button>
            <button type="button" className="secondary" style={{ width: 'auto' }} disabled={Boolean(busy)} onClick={sendCode}>{busy === 'send' ? 'Sending…' : 'Send a new code'}</button>
          </div>
        </div>
      ) : status.hasPhone ? (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" style={{ width: 'auto' }} disabled={Boolean(busy)} onClick={sendCode}>{busy === 'send' ? 'Sending code…' : 'Turn on (verify my number)'}</button>
          {variant === 'banner' ? (
            <button type="button" className="secondary" style={{ width: 'auto' }} onClick={() => { localStorage.setItem(LATER_KEY, String(Date.now())); setHidden(true); }}>Later</button>
          ) : null}
        </div>
      ) : (
        <span className="hint" style={{ margin: 0 }}>Add a 10-digit phone number to your profile first.</span>
      )}
      {variant === 'card' ? (
        <div style={{ display: 'grid', gap: 8 }}>
          <strong style={{ fontSize: 14 }}>Popup layout on your phone</strong>
          <span className="hint" style={{ margin: 0 }}>How a HuntsTAG member's name appears over an incoming call in the HuntsTAG Android app.</span>
          <div role="radiogroup" aria-label="Popup layout" style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
            {[['classic', 'Classic popup', 'Small card at the top with Call, Message and WhatsApp'], ['full', 'Full screen', 'Big panel with avatar, name, number and the same buttons']].map(([key, title, sub]) => {
              const picked = (status.popupStyle || 'classic') === key;
              return (
                <button key={key} type="button" role="radio" aria-checked={picked} disabled={Boolean(busy)} onClick={() => pickStyle(key)}
                  className="secondary" style={{ width: 'auto', flex: '1 1 220px', textAlign: 'left', display: 'grid', gap: 8, padding: 12, borderWidth: picked ? 2 : 1, borderStyle: 'solid', borderColor: picked ? 'var(--accent, #1565ff)' : 'var(--panel-border, #ddd)' }}>
                  <span aria-hidden="true" style={{ display: 'block', padding: '10px 0', borderRadius: 10, background: 'var(--surface-alt, #eef2fb)' }}><PopupPreview kind={key} /></span>
                  <span><strong>{picked ? '● ' : '○ '}{title}</strong><br /><span className="hint" style={{ margin: 0 }}>{sub}</span></span>
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
      {error ? <div className="error-banner">{error}</div> : null}
      {note && !error ? <div className="hint" style={{ margin: 0, color: 'var(--accent)' }}>{note}</div> : null}
    </div>
  );

  return (
    <div role="region" aria-label="Caller ID" className="card" style={{ margin: variant === 'banner' ? '0 0 16px' : '20px 0 0' }}>
      <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
        <PhoneCall size={22} aria-hidden="true" style={{ flexShrink: 0, marginTop: 2 }} />
        {body}
      </div>
    </div>
  );
}
