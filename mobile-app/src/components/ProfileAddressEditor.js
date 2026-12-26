import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { api } from '../api/client.js';
import { onlyDigits } from '../lib/format.js';
import { colors } from '../theme/colors.js';
import { Button, Field, SelectField } from './ui.js';

// The Address tab of Profile Settings -- same fields and rules as the website:
// type the address (country/state/district/city/PIN, PIN auto-fills the rest)
// or paste a Google Maps link. `form`/`setForm` belong to the parent screen.
export default function ProfileAddressEditor({ form, setForm, onEdit }) {
  const [countries, setCountries] = useState([]);
  const [states, setStates] = useState([]);
  const [districts, setDistricts] = useState([]);
  const [districtsReady, setDistrictsReady] = useState(true);
  const [cities, setCities] = useState([]);
  const [pinStatus, setPinStatus] = useState('');

  const country = form.addressCountryCode || 'IN';
  const stateCode = form.addressStateCode || '';
  const set = (patch) => { setForm((f) => ({ ...f, ...patch })); onEdit?.(); };

  useEffect(() => { api.getCountries().then((l) => setCountries(Array.isArray(l) ? l : [])).catch(() => setCountries([])); }, []);

  useEffect(() => {
    let off = false;
    api.getStates(country).then((items) => {
      if (off) return;
      setStates(items);
      // A saved state name without its code: find the code.
      setForm((f) => {
        if (f.addressCountryCode !== country || f.addressStateCode || !f.addressState) return f;
        const match = items.find((i) => i.name.toLowerCase() === f.addressState.toLowerCase());
        return match ? { ...f, addressStateCode: match.isoCode } : f;
      });
    }).catch(() => !off && setStates([]));
    return () => { off = true; };
  }, [country, setForm]);

  useEffect(() => {
    if (country !== 'IN' || !stateCode) { setDistricts([]); setDistrictsReady(true); return undefined; }
    let off = false;
    setDistrictsReady(false);
    api.getDistricts(stateCode)
      .then((items) => { if (!off) { setDistricts(Array.isArray(items) ? items : []); setDistrictsReady(true); } })
      .catch(() => { if (!off) { setDistricts([]); setDistrictsReady(true); } });
    return () => { off = true; };
  }, [country, stateCode]);

  useEffect(() => {
    if (!stateCode) { setCities([]); return undefined; }
    const byDistrict = country === 'IN';
    if (byDistrict && !districtsReady) return undefined;
    if (byDistrict && districts.length > 0 && !form.addressDistrict) { setCities([]); return undefined; }
    let off = false;
    api.getCities(country, stateCode, byDistrict ? form.addressDistrict || undefined : undefined)
      .then((items) => !off && setCities(Array.isArray(items) ? items : []))
      .catch(() => !off && setCities([]));
    return () => { off = true; };
  }, [country, stateCode, form.addressDistrict, districts, districtsReady]);

  async function onPincode(raw) {
    const pincode = onlyDigits(raw, 6);
    set({ addressPincode: pincode });
    setPinStatus('');
    if (pincode.length !== 6 || country !== 'IN') return;
    setPinStatus('Looking up PIN code…');
    try {
      const loc = await api.lookupPincode(pincode);
      const indiaStates = states.length ? states : await api.getStates('IN');
      const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, '');
      const match = indiaStates.find((i) => norm(i.name) === norm(loc.state));
      setForm((f) => f.addressPincode === pincode ? {
        ...f, addressCountry: loc.country || 'India', addressCountryCode: 'IN', addressState: loc.state || f.addressState,
        addressStateCode: match?.isoCode || f.addressStateCode, addressDistrict: loc.city || f.addressDistrict, addressCity: loc.city || f.addressCity,
      } : f);
      setPinStatus('✓ State and city loaded from PIN code.');
    } catch (err) { setPinStatus(err.message); }
  }

  const google = form.addressMode === 'google';
  return <View style={{ gap: 12 }}>
    <View style={styles.modes}>
      <Button compact kind={google ? 'secondary' : 'primary'} title="Enter address" onPress={() => set({ addressMode: 'manual' })} style={styles.flex} />
      <Button compact kind={google ? 'primary' : 'secondary'} title="Google Maps link" onPress={() => set({ addressMode: 'google' })} style={styles.flex} />
    </View>
    {!google ? <>
      <Field label="Address line 1" value={form.addressLine1 || ''} onChangeText={(v) => set({ addressLine1: v })} placeholder="House/building, street" />
      <Field label="Address line 2 (optional)" value={form.addressLine2 || ''} onChangeText={(v) => set({ addressLine2: v })} placeholder="Area, landmark" />
      <SelectField label="Country" value={country} searchable placeholder="Select country"
        options={countries.map((c) => ({ value: c.isoCode, label: c.name }))}
        onChange={(iso, o) => set({ addressCountryCode: iso, addressCountry: o?.label || '', addressStateCode: '', addressState: '', addressDistrict: '', addressCity: '', addressPincode: '' })} />
      <SelectField label="State" value={stateCode} searchable placeholder="Select state" disabled={!country}
        options={states.map((s) => ({ value: s.isoCode, label: s.name }))}
        onChange={(iso, o) => set({ addressStateCode: iso, addressState: o?.label || '', addressDistrict: '', addressCity: '' })} />
      {country === 'IN' ? <SelectField label="District" value={form.addressDistrict || ''} searchable placeholder="Select district" disabled={!stateCode}
        options={districts.map((d) => ({ value: d, label: d }))} onChange={(v) => set({ addressDistrict: v, addressCity: '' })} /> : null}
      <SelectField label="City" value={form.addressCity || ''} searchable placeholder="Select city" disabled={!stateCode || (districts.length > 0 && !form.addressDistrict)}
        options={cities.map((c) => ({ value: c, label: c }))} onChange={(v) => set({ addressCity: v })} />
      <Field label="PIN code" value={form.addressPincode || ''} onChangeText={onPincode} keyboardType="number-pad" maxLength={6} placeholder="6-digit PIN code" />
      {pinStatus ? <Text style={[styles.hint, pinStatus.startsWith('✓') && { color: colors.holoCyan }]}>{pinStatus}</Text> : null}
    </> : <>
      <Field label="Google Maps location link" value={form.googleMapsUrl || ''} onChangeText={(v) => set({ googleMapsUrl: v })} keyboardType="url" autoCapitalize="none" placeholder="https://maps.app.goo.gl/…" />
      <Text style={styles.hint}>Paste the Share link from Google Maps.</Text>
    </>}
  </View>;
}

const styles = StyleSheet.create({
  modes: { flexDirection: 'row', gap: 8 }, flex: { flex: 1 },
  hint: { color: colors.textDim, fontSize: 12, lineHeight: 17 },
});
