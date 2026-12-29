import { useEffect, useState } from 'react';
import { api } from '../api.js';

// "Setup status" panel: what the website CAN see (the account side) with a tick or cross, plus what only the phone can show.
// A browser cannot read Android permissions (contacts, overlay, NFC, battery...), so those rows say where to look in the app
// and, on an Android phone, offer a button that opens that screen in the HuntsTAG app (huntstag://settings, huntstag://zing).
export default function SetupStatus({ zing = false, zingPlan = true }) {
  const [caller, setCaller] = useState(undefined); // undefined = loading, null = failed
  const android = /android/i.test(navigator.userAgent || '');
  useEffect(() => { api.callerIdStatus().then(setCaller).catch(() => setCaller(null)); }, []);

  const rows = [];
  if (zing) rows.push({ ok: zingPlan, label: 'Zing is part of your plan', hint: zingPlan ? '' : 'Upgrade your plan to use tap to share.' });
  if (caller === null) rows.push({ ok: null, label: 'Caller ID account status', hint: 'Could not load. Try again later.' });
  else if (caller) {
    rows.push({ ok: Boolean(caller.hasPhone), label: 'Phone number on your profile', hint: caller.hasPhone ? caller.phone : 'Add a 10-digit phone number to your profile.' });
    rows.push({ ok: Boolean(caller.optIn), label: 'Caller ID switched on for your account', hint: caller.optIn ? '' : 'Turn it on in the Caller ID card on the Settings page.' });
  }

  return (
    <div role="region" aria-label="Setup status" className="card" style={{ margin: '16px 0 0', display: 'grid', gap: 8 }}>
      <strong>Setup status</strong>
      {caller === undefined ? <span className="hint" style={{ margin: 0 }}>Checking…</span> : rows.map((r) => (
        <div key={r.label} style={{ display: 'flex', gap: 10, alignItems: 'baseline' }}>
          <span aria-hidden="true" style={{ fontWeight: 900, width: 16, color: r.ok ? 'var(--accent, green)' : r.ok === false ? 'crimson' : 'inherit' }}>{r.ok ? '✓' : r.ok === false ? '✕' : '?'}</span>
          <span style={{ fontSize: 14 }}>{r.label}{r.hint ? <span className="hint" style={{ margin: '0 0 0 6px' }}>{r.hint}</span> : null}</span>
        </div>
      ))}
      <div style={{ borderTop: '1px solid var(--panel-border, #ddd)', paddingTop: 8, display: 'grid', gap: 6 }}>
        <span style={{ fontSize: 14 }}>
          <strong>Phone permissions</strong> (call screening, contacts, display over other apps, battery{zing ? ', NFC' : ''}) can only be seen in the HuntsTAG
          Android app: open <em>Settings</em> and read the Caller ID checklist{zing ? ', and open Menu → Zing Configure for the NFC checklist' : ''}.
        </span>
        {android ? (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <a href="huntstag://settings" className="dash-hero-btn" style={{ width: 'auto' }}>Open app Settings</a>
            {zing ? <a href="huntstag://zing" className="dash-hero-btn" style={{ width: 'auto' }}>Open app Zing</a> : null}
          </div>
        ) : <span className="hint" style={{ margin: 0 }}>Open this page on your Android phone to get a button that opens the app.</span>}
      </div>
    </div>
  );
}
