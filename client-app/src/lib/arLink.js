// The link a link/phone/email field opens in HuntsAR World, taken from the normal
// Profile Settings tabs -- there is no separate "AR links" box.
//   - address: the Address tab's "Google Maps location link"; else an older saved Address link; else the written
//     address turned into a Google Maps search link.
//   - anything else (e.g. steam): the value typed in that field's own tab (Profile.customAttributes[key]).
export function arLinkValue(profile, key) {
  if (!profile) return '';
  if (key === 'address') {
    const legacy = String(profile.customAttributes?.address || '').trim();
    const maps = String(profile.googleMapsUrl || '').trim();
    if (maps) return maps;
    if (/^https?:\/\//i.test(legacy)) return legacy;
    const text = [profile.addressLine1, profile.addressLine2, profile.addressCity, profile.addressState, profile.addressCountry, profile.addressPincode]
      .map((p) => String(p || '').trim())
      .filter(Boolean)
      .join(', ');
    return text ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(text)}` : '';
  }
  const v = String(profile.customAttributes?.[key] || '').trim();
  if (!v) return '';
  if (/^(https?:|tel:|mailto:)/i.test(v)) return v;
  if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) return `mailto:${v}`; // an email
  if (/^\+?[\d\s()-]{7,}$/.test(v)) return `tel:${v.replace(/[^\d+]/g, '')}`; // a phone number
  return ''; // plain text -- nothing to open
}
