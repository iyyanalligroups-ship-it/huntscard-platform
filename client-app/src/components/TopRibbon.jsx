import { useEffect, useState } from 'react';
import { api } from '../api.js';
import '../top-ribbon.css';

// The moving ribbon above the site header. Lines come from the admin (Magic Poster Settings > Top ribbon); until
// something is saved there these short built-in lines show. No prices, delivery times, address or phone here.
const BUILT_IN = [
  'Magic Posters that play a video when you scan them with your phone camera',
  'No app to install, no login to scan',
  'We deliver across India',
];
const SECONDS_PER_LINE = { slow: 9, normal: 6, fast: 3.5 };

export default function TopRibbon() {
  const [cfg, setCfg] = useState({ enabled: true, speed: 'normal', items: undefined });
  useEffect(() => {
    let live = true;
    api.getSiteSettings().then((s) => { if (live && s?.topRibbon) setCfg(s.topRibbon); }).catch(() => {}); // keep the built-in lines
    return () => { live = false; };
  }, []);

  const items = (Array.isArray(cfg.items) ? cfg.items : BUILT_IN).filter(Boolean);
  if (!cfg.enabled || items.length === 0) return null;
  // One full set of lines is repeated until it is wider than the screen, then twice so the loop has no gap.
  const set = Array.from({ length: Math.max(1, Math.ceil(8 / items.length)) }, () => items).flat();
  const duration = Math.max(14, set.length * (SECONDS_PER_LINE[cfg.speed] || 6));
  return (
    <div className="top-ribbon" role="region" aria-label="Announcements">
      <div className="top-ribbon-track" style={{ animationDuration: `${duration}s` }}>
        {[0, 1].map((copy) => (
          <ul key={copy} aria-hidden={copy === 1 ? 'true' : undefined}>
            {set.map((text, i) => <li key={i}>{text}</li>)}
          </ul>
        ))}
      </div>
    </div>
  );
}
