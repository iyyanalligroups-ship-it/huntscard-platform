// Little phone pictures of the two incoming-call popups (kind="classic" | "full"), drawn in SVG so they stay sharp at any size.
// The app's Settings -> Caller ID uses the same drawing (mobile-app/src/components/PopupPreview.js).
export default function PopupPreview({ kind = 'classic', height = 190 }) {
  const full = kind === 'full';
  const id = `pp-${kind}`;
  return (
    <svg viewBox="0 0 120 210" height={height} role="img" aria-label={full ? 'Full screen popup preview' : 'Classic popup preview'} style={{ display: 'block', margin: '0 auto' }}>
      <defs>
        <linearGradient id={`${id}-bg`} x1="0" y1="0" x2="0" y2="1">
          {full ? <><stop offset="0" stopColor="#1d4fb8" /><stop offset="1" stopColor="#08142f" /></> : <><stop offset="0" stopColor="#3a3a44" /><stop offset="1" stopColor="#16161c" /></>}
        </linearGradient>
      </defs>
      <rect x="4" y="2" width="112" height="206" rx="16" fill="#0b1220" stroke="#2a3550" strokeWidth="2" />
      <rect x="9" y="7" width="102" height="196" rx="12" fill={`url(#${id}-bg)`} />
      <rect x="48" y="10" width="24" height="4" rx="2" fill="#0b1220" />
      {full ? (
        <>
          <text x="60" y="27" textAnchor="middle" fontSize="6" fill="#a9bbe0">Incoming call · HuntsTAG ID</text>
          <circle cx="60" cy="56" r="21" fill="#1565ff" opacity="0.35" />
          <circle cx="60" cy="56" r="17" fill="#1565ff" />
          <text x="60" y="61" textAnchor="middle" fontSize="13" fontWeight="800" fill="#fff">PS</text>
          <text x="60" y="92" textAnchor="middle" fontSize="10" fontWeight="800" fill="#fff">Priya Sharma</text>
          <text x="60" y="102" textAnchor="middle" fontSize="6" fill="#a9bbe0">+91 98XXX XXXXX</text>
          <rect x="24" y="110" width="72" height="14" rx="7" fill="#eef4ff" />
          <text x="60" y="119.5" textAnchor="middle" fontSize="6.5" fontWeight="700" fill="#1565ff">View Profile</text>
          <rect x="16" y="130" width="27" height="11" rx="5.5" fill="#16a34a" /><text x="29.5" y="137.6" textAnchor="middle" fontSize="5.5" fontWeight="700" fill="#fff">Call</text>
          <rect x="46.5" y="130" width="27" height="11" rx="5.5" fill="#ffffff" opacity="0.22" /><text x="60" y="137.6" textAnchor="middle" fontSize="5.5" fontWeight="700" fill="#fff">Message</text>
          <rect x="77" y="130" width="27" height="11" rx="5.5" fill="#25d366" /><text x="90.5" y="137.6" textAnchor="middle" fontSize="5" fontWeight="700" fill="#fff">WhatsApp</text>
          <line x1="14" y1="152" x2="106" y2="152" stroke="#ffffff" strokeOpacity="0.15" strokeDasharray="2 2" />
          <circle cx="36" cy="180" r="11" fill="#ef4444" /><path d="M31 175l10 10M41 175l-10 10" stroke="#fff" strokeWidth="2" strokeLinecap="round" />
          <circle cx="84" cy="180" r="11" fill="#22c55e" /><path d="M80 184c3-1 5-4 6-8l3 2c-1 5-4 8-9 8z" fill="#fff" />
        </>
      ) : (
        <>
          <rect x="14" y="19" width="92" height="52" rx="10" fill="#101820" stroke="#2c3a4a" />
          <circle cx="29" cy="35" r="9" fill="#1565ff" /><text x="29" y="38" textAnchor="middle" fontSize="7" fontWeight="800" fill="#fff">PS</text>
          <text x="43" y="33" fontSize="8" fontWeight="800" fill="#fff">Priya Sharma</text>
          <text x="43" y="42" fontSize="5" fill="#9fe8e0">HuntsTAG member</text>
          <text x="99" y="31" textAnchor="middle" fontSize="8" fill="#fff">✕</text>
          <rect x="20" y="52" width="24" height="12" rx="6" fill="#16a34a" /><text x="32" y="60.4" textAnchor="middle" fontSize="5.5" fontWeight="700" fill="#fff">Call</text>
          <rect x="48" y="52" width="24" height="12" rx="6" fill="#ffffff" opacity="0.22" /><text x="60" y="60.4" textAnchor="middle" fontSize="5.5" fontWeight="700" fill="#fff">Message</text>
          <rect x="76" y="52" width="24" height="12" rx="6" fill="#25d366" /><text x="88" y="60.4" textAnchor="middle" fontSize="5" fontWeight="700" fill="#fff">WhatsApp</text>
          <circle cx="60" cy="112" r="17" fill="#6b7280" /><circle cx="60" cy="107" r="6" fill="#9ca3af" /><path d="M47 123c2-8 24-8 26 0z" fill="#9ca3af" />
          <text x="60" y="144" textAnchor="middle" fontSize="6.5" fill="#cbd5e1">INCOMING CALL</text>
          <text x="60" y="154" textAnchor="middle" fontSize="7" fontWeight="700" fill="#e5e7eb">+91 98765 43210</text>
          <circle cx="36" cy="182" r="11" fill="#22c55e" /><path d="M32 186c3-1 5-4 6-8l3 2c-1 5-4 8-9 8z" fill="#fff" />
          <circle cx="84" cy="182" r="11" fill="#ef4444" /><path d="M79 177l10 10M89 177l-10 10" stroke="#fff" strokeWidth="2" strokeLinecap="round" />
        </>
      )}
    </svg>
  );
}
