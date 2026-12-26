import { PillFace, pillVars, socialPlatformKey } from '../lib/brandIcons.jsx';
import { pillClass } from '../lib/magicThemes.js';

// One icon-only AR button in the client's chosen style (see lib/magicThemes.js). `kind` is contact / portfolio / huntsworld / custom,
// or a social platform id. `scale` makes it bigger in the full-screen scan, where the old round icons were bigger too.
export function ThemedPill({ theme, kind, label, href, scale = 1 }) {
  return (
    <span className={pillClass(theme)} style={{ ...pillVars(kind, href), ...(scale !== 1 ? { transform: `scale(${scale})`, transformOrigin: 'center' } : {}) }} title={label}>
      <PillFace kind={kind} label={label} href={href} />
    </span>
  );
}

// Social as one logo button per platform. With `links` they open the platform; without (the editor preview) they are only drawn.
export function ThemedSocial({ theme, socialLinks, scale = 1, link = true, onNavigate }) {
  return (
    <span className="magic-pill-group" style={scale !== 1 ? { gap: 6 + 24 * (scale - 1) } : undefined}>
      {socialLinks.map((s) => {
        const pill = <ThemedPill theme={theme} kind={socialPlatformKey(s.key)} label={s.label} scale={scale} />;
        return link
          ? <a key={s.key} href={s.href} target="_blank" rel="noopener noreferrer" onClick={onNavigate} style={{ display: 'block' }}>{pill}</a>
          : <span key={s.key} style={{ display: 'block' }}>{pill}</span>;
      })}
    </span>
  );
}
