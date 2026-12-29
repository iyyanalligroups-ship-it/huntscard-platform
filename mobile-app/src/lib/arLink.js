// The link an AR/Magic icon opens, taken from the normal Profile Settings fields (same rule as the website):
//   address -> Google Maps location link, an older saved link, or the written address as a Maps search; anything else -> the value typed in
//   that field (a link, a phone number or an email) -- plain text has nothing to open.
export function arLinkValue(profile, key) {
  if (!profile) return '';
  if (key === 'address') {
    const legacy = String(profile.customAttributes?.address || '').trim();
    const maps = String(profile.googleMapsUrl || '').trim();
    if (maps) return maps;
    if (/^https?:\/\//i.test(legacy)) return legacy;
    const text = [profile.addressLine1, profile.addressLine2, profile.addressCity, profile.addressState, profile.addressCountry, profile.addressPincode]
      .map((p) => String(p || '').trim()).filter(Boolean).join(', ');
    return text ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(text)}` : '';
  }
  const v = String(profile.customAttributes?.[key] || '').trim();
  if (!v) return '';
  if (/^(https?:|tel:|mailto:)/i.test(v)) return v;
  if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) return `mailto:${v}`;
  if (/^\+?[\d\s()-]{7,}$/.test(v)) return `tel:${v.replace(/[^\d+]/g, '')}`;
  return '';
}
