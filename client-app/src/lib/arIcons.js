import { arLinkValue } from './arLink.js';

// The ONE rule for which round icons a client has on the AR Layout page. The two previews (the icons you drag) and the "Icon controls"
// list below them both use this, so an icon you can drag always has its controls, and the other way round.
// Matches the live scan: Huntsworld is always there (it falls back to the general Huntsworld site), the rest need a value.
export function visibleArIcons(profile, arComponents = []) {
  return [
    (profile?.phone || profile?.publicEmail) && { key: 'contact', label: 'Call' },
    profile?.portfolioUrl && { key: 'portfolio', label: 'Portfolio' },
    (profile?.instagramUrl || profile?.twitterUrl || profile?.whatsapp || profile?.phone) && { key: 'social', label: 'Social' },
    { key: 'huntsworld', label: 'Huntsworld' },
    ...arComponents.filter((c) => arLinkValue(profile, c.key)).map((c) => ({ key: c.key, label: c.label || c.key })),
  ].filter(Boolean);
}
