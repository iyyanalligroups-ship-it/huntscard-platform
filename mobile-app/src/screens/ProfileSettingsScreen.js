import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { api, resolveAssetUrl } from '../api/client.js';
import { Glyph } from '../components/Glyph.js';
import DateTimeField from '../components/DateTimeField.js';
import MediaUploader, { pickMedia } from '../components/MediaUploader.js';
import { Avatar, Button, Card, Field, Loading, Message, Screen, SelectField, Tabs, Title } from '../components/ui.js';
import ProfileAddressEditor from '../components/ProfileAddressEditor.js';
import { colors } from '../theme/colors.js';

const MAX_HIGHLIGHTS = 8;
const MAX_HEADLINE = 120;
const MAX_BIO = 300;
const OTP_COOLDOWN = 45;
const ADDRESS_FIELDS = ['addressMode', 'addressLine1', 'addressLine2', 'addressCountry', 'addressCountryCode', 'addressState', 'addressStateCode', 'addressDistrict', 'addressCity', 'addressPincode', 'googleMapsUrl'];

const IDENTITY_FIELDS = [
  { key: 'fullName', label: 'Full name', required: true },
  { key: 'jobTitle', label: 'Company name' },
  { key: 'designation', label: 'Occupation (optional)' },
  { key: 'headline', label: 'Profile headline (optional)', maxLength: MAX_HEADLINE, placeholder: 'e.g. Helping businesses turn ideas into useful products' },
];
const SECTION_FIELDS = {
  contact: [{ key: 'phone', label: 'Phone number', type: 'phone' }, { key: 'whatsapp', label: 'WhatsApp number', type: 'phone' }, { key: 'publicEmail', label: 'Public email', type: 'email' }],
  portfolio: [{ key: 'portfolioUrl', label: 'Portfolio link', type: 'url' }],
  social: [{ key: 'instagramUrl', label: 'Instagram link', type: 'url' }, { key: 'twitterUrl', label: 'Twitter / X link', type: 'url' }],
  huntsworld: [{ key: 'huntsworldUrl', label: 'Huntsworld profile link', type: 'url' }],
};
const BASE_TABS = [{ key: 'bio', label: 'My Bio' }, { key: 'contact', label: 'Contact' }, { key: 'portfolio', label: 'Portfolio' }, { key: 'social', label: 'Social' }, { key: 'huntsworld', label: 'Huntsworld' }, { key: 'address', label: 'Address' }];

// Fields that count toward the profile score -- the same list as the website, each with the tab it lives on.
const SCORE_FIELDS = [
  { key: 'fullName', label: 'Full name', tab: null, anchor: 'identity' },
  { key: 'jobTitle', label: 'Company name', tab: null, anchor: 'identity' },
  { key: 'bio', label: 'About (short bio)', tab: 'bio', anchor: 'identity' },
  { key: 'photoUrl', label: 'Profile photo', tab: null, anchor: 'photo' },
  { key: 'phone', label: 'Phone number', tab: 'contact', anchor: 'identity' },
  { key: 'whatsapp', label: 'WhatsApp number', tab: 'contact', anchor: 'identity' },
  { key: 'publicEmail', label: 'Verified public email', tab: 'contact', anchor: 'identity' },
  { key: 'instagramUrl', label: 'Instagram link', tab: 'social', anchor: 'identity' },
  { key: 'twitterUrl', label: 'Twitter / X link', tab: 'social', anchor: 'identity' },
  { key: 'portfolioUrl', label: 'Portfolio link', tab: 'portfolio', anchor: 'identity' },
  { key: 'huntsworldUrl', label: 'Huntsworld profile link', tab: 'huntsworld', anchor: 'identity' },
];
const incompleteStyle = { borderLeftWidth: 3, borderLeftColor: colors.warning, paddingLeft: 8, borderRadius: 4 };

const keyboardFor = (type) => (type === 'phone' ? 'phone-pad' : type === 'email' ? 'email-address' : type === 'url' ? 'url' : 'default');

export default function ProfileSettingsScreen({ navigation }) {
  const [profile, setProfile] = useState(null);
  const [form, setForm] = useState({});
  const [attributes, setAttributes] = useState([]);
  const [highlightInput, setHighlightInput] = useState('');
  const [activeTab, setActiveTab] = useState('bio');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [emailOtp, setEmailOtp] = useState('');
  const [emailOtpSent, setEmailOtpSent] = useState(false);
  const [emailOtpCooldown, setEmailOtpCooldown] = useState(0);
  const [emailBusy, setEmailBusy] = useState(false);
  const [emailMsg, setEmailMsg] = useState('');
  const [emailErr, setEmailErr] = useState('');
  const scrollRef = useRef(null);
  const anchors = useRef({}); // y of the photo card and of the identity/tabs card, for the score chips' jump

  const load = useCallback(async () => {
    try {
      const [data, attrs] = await Promise.all([api.getProfile(), api.getAttributeDefinitions().catch(() => [])]);
      setProfile(data); setAttributes(attrs);
      const legacy = data.customAttributes?.address || '';
      const legacyUrl = /^https?:\/\//i.test(legacy);
      const structured = Boolean(data.addressLine1 || data.addressLine2 || data.addressCity || data.addressState || data.addressPincode || data.googleMapsUrl);
      setForm((current) => (Object.keys(current).length ? current : {
        ...data,
        addressMode: structured ? data.addressMode || (data.googleMapsUrl ? 'google' : 'manual') : legacyUrl ? 'google' : 'manual',
        addressCountry: data.addressCountry || 'India', addressCountryCode: data.addressCountryCode || 'IN',
        addressLine1: data.addressLine1 || (!legacyUrl ? legacy : ''), googleMapsUrl: data.googleMapsUrl || (legacyUrl ? legacy : ''),
      }));
    } catch (err) { setError(err.message); } finally { setLoading(false); }
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  useEffect(() => {
    if (emailOtpCooldown <= 0) return undefined;
    const t = setTimeout(() => setEmailOtpCooldown((s) => Math.max(0, s - 1)), 1000);
    return () => clearTimeout(t);
  }, [emailOtpCooldown]);

  const tabs = useMemo(() => {
    const baseKeys = new Set(BASE_TABS.map((t) => t.key));
    const custom = new Map();
    for (const attr of attributes) if (!baseKeys.has(attr.section) && !custom.has(attr.section)) custom.set(attr.section, { key: attr.section, label: attr.sectionLabel || attr.section });
    return [...BASE_TABS, ...custom.values()];
  }, [attributes]);

  const update = (key) => (value) => { setForm((f) => ({ ...f, [key]: value })); setSaved(false); };
  const updateCustom = (key) => (value) => { setForm((f) => ({ ...f, customAttributes: { ...(f.customAttributes || {}), [key]: value } })); setSaved(false); };

  function changePublicEmail(value) {
    update('publicEmail')(value.toLowerCase());
    setEmailOtp(''); setEmailOtpSent(false); setEmailOtpCooldown(0); setEmailErr(''); setEmailMsg('');
  }
  async function sendEmailOtp() {
    const email = (form.publicEmail || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return setEmailErr('Enter a valid email address.');
    setEmailErr(''); setEmailMsg(''); setEmailBusy(true);
    try {
      const result = await api.requestPublicEmailOtp(email);
      if (result.verified) { setProfile((p) => ({ ...p, publicEmail: email, publicEmailVerified: true })); setEmailMsg('Email already verified.'); return; }
      setEmailOtpSent(true); setEmailOtp(''); setEmailOtpCooldown(OTP_COOLDOWN); setEmailMsg(`Verification code sent to ${email}.`);
    } catch (err) { setEmailErr(err.message); } finally { setEmailBusy(false); }
  }
  async function verifyEmailOtp() {
    const email = (form.publicEmail || '').trim().toLowerCase();
    if (!/^\d{6}$/.test(emailOtp)) return setEmailErr('Enter the 6-digit verification code.');
    setEmailErr(''); setEmailBusy(true);
    try {
      const updated = await api.verifyPublicEmailOtp(email, emailOtp);
      setProfile(updated); setForm((f) => ({ ...f, publicEmail: updated.publicEmail || email }));
      setEmailOtpSent(false); setEmailOtp(''); setEmailOtpCooldown(0); setEmailMsg('Email verified successfully.');
    } catch (err) { setEmailErr(err.message); } finally { setEmailBusy(false); }
  }

  function addHighlight() {
    const clean = highlightInput.trim().replace(/^#/, '');
    const existing = form.highlights || [];
    if (clean && existing.length < MAX_HIGHLIGHTS && !existing.some((t) => t.toLowerCase() === clean.toLowerCase())) update('highlights')([...existing, clean]);
    setHighlightInput('');
  }

  async function changePhoto() {
    setError('');
    try {
      const asset = await pickMedia({ kind: 'image', editing: true, aspect: [1, 1], quality: 0.85 });
      if (!asset) return;
      setPhotoBusy(true);
      setProfile(await api.uploadPhoto(asset));
    } catch (err) { setError(err.message); } finally { setPhotoBusy(false); }
  }

  async function save() {
    setError(''); setSaving(true); setSaved(false);
    try {
      const updates = { bio: form.bio || '', highlights: form.highlights || [], gender: form.gender || '', dateOfBirth: form.dateOfBirth || '', customAttributes: form.customAttributes || {} };
      for (const { key } of IDENTITY_FIELDS) updates[key] = form[key] || '';
      for (const fields of Object.values(SECTION_FIELDS)) for (const { key } of fields) if (key !== 'publicEmail') updates[key] = form[key] || '';
      for (const key of ADDRESS_FIELDS) updates[key] = form[key] || (key === 'addressCountry' ? 'India' : key === 'addressCountryCode' ? 'IN' : '');
      setProfile(await api.updateProfile(updates)); setSaved(true);
    } catch (err) { setError(err.message); } finally { setSaving(false); }
  }

  if (loading) return <Screen><Loading label="Loading profile…" /></Screen>;
  if (!profile) return <Screen><Message>{error}</Message></Screen>;

  // Profile score: live from the form, so it moves as the person types.
  const publicEmailVerified = Boolean(profile.publicEmailVerified && String(form.publicEmail || '').trim().toLowerCase() === String(profile.publicEmail || '').trim().toLowerCase());
  const scoreItems = SCORE_FIELDS.map((f) => {
    let done;
    if (f.key === 'photoUrl') done = Boolean(profile.photoUrl);
    else if (f.key === 'publicEmail') done = publicEmailVerified && Boolean(String(form.publicEmail || '').trim());
    else done = Boolean(String(form[f.key] || '').trim());
    return { ...f, done };
  });
  const scoreDone = scoreItems.filter((i) => i.done).length;
  const scorePct = Math.round((scoreDone / scoreItems.length) * 100);
  const missing = scoreItems.filter((i) => !i.done);
  const incomplete = new Set(missing.map((i) => i.key));
  const missingByTab = {};
  missing.forEach((i) => { if (i.tab) missingByTab[i.tab] = (missingByTab[i.tab] || 0) + 1; });
  const tabsWithBadges = tabs.map((t) => (missingByTab[t.key] ? { ...t, label: `${t.label} (${missingByTab[t.key]})` } : t));

  // Tapping an incomplete item opens its tab and scrolls to the section it lives in.
  function jumpTo(item) {
    if (item.tab) setActiveTab(item.tab);
    const y = anchors.current[item.anchor];
    if (y != null) setTimeout(() => scrollRef.current?.scrollTo({ y: Math.max(0, y - 8), animated: true }), item.tab ? 60 : 0);
  }

  const emailBlock = (key, label, type) => <View key={key} style={[{ gap: 8 }, incomplete.has(key) && incompleteStyle]}>
    <View style={styles.scoreHead}>
      <Text style={styles.cardTitle}>{label}</Text>
      <Text style={[styles.hint, { fontWeight: '800', color: publicEmailVerified ? colors.holoCyan : colors.warning }]}>{publicEmailVerified ? '✓ Verified' : 'Unverified'}</Text>
    </View>
    <Field value={form[key] || ''} onChangeText={changePublicEmail} keyboardType={keyboardFor(type)} autoCapitalize="none" placeholder="name@example.com" />
    <Button compact kind="secondary" disabled={publicEmailVerified || emailBusy || emailOtpCooldown > 0} style={{ alignSelf: 'flex-start' }}
      title={publicEmailVerified ? 'Verified' : emailBusy && !emailOtpSent ? 'Sending…' : emailOtpCooldown > 0 ? `Resend in ${emailOtpCooldown}s` : emailOtpSent ? 'Resend OTP' : 'Send OTP'} onPress={sendEmailOtp} />
    {emailOtpSent && !publicEmailVerified ? <>
      <Field value={emailOtp} onChangeText={(v) => setEmailOtp(v.replace(/\D/g, '').slice(0, 6))} keyboardType="number-pad" maxLength={6} placeholder="6-digit OTP" />
      <Button compact title={emailBusy ? 'Verifying…' : 'Verify email'} disabled={emailBusy || emailOtp.length !== 6} onPress={verifyEmailOtp} style={{ alignSelf: 'flex-start' }} />
    </> : null}
    {emailErr ? <Text style={[styles.hint, { color: colors.danger }]}>{emailErr}</Text> : null}
    {emailMsg && !emailErr ? <Text style={[styles.hint, { color: colors.holoCyan }]}>{emailMsg}</Text> : null}
  </View>;

  const dob = form.dateOfBirth ? new Date(String(form.dateOfBirth).slice(0, 10) + 'T00:00:00') : null;
  const arBannerUrl = profile.arBannerUrl || profile.arVideoUrl;
  const arBannerType = profile.arBannerUrl ? profile.arBannerType : profile.arVideoUrl ? 'video' : null;

  return <Screen scrollRef={scrollRef}>
    <Title subtitle="Everything here — photo, identity, and contact details — is what's shown when someone taps or scans your card. Changes go live immediately after saving.">Profile Settings</Title>
    <Card style={{ gap: 8 }}>
      <View style={styles.scoreHead}><Text style={styles.cardTitle}>Profile score</Text><Text style={styles.scorePct}>{scorePct}%</Text></View>
      <View style={styles.scoreBar}><View style={[styles.scoreFill, { width: `${scorePct}%` }]} /></View>
      <Text style={styles.hint}>{missing.length === 0 ? 'Your profile is complete.' : `${scoreDone} of ${scoreItems.length} done. Tap an item below to jump to it, and remember to Save changes.`}</Text>
      {missing.length > 0 ? <View style={styles.tags}>
        {missing.map((item) => <Pressable key={item.key} style={styles.chip} onPress={() => jumpTo(item)}><Text style={styles.chipText}>{item.label}</Text></Pressable>)}
      </View> : null}
    </Card>
    <Message>{error}</Message>
    {saved && !error ? <Message tone="success">Saved — your card reflects this the next time someone taps it.</Message> : null}

    <MediaUploader title="Banner (shown behind your photo on the card)" uri={profile.bannerUrl} chooseLabel="Choose banner" changeLabel="Change banner" hint="JPEG, PNG, or WEBP. Max 5MB. Wide images work best (about 3:1). Uploads immediately." editing aspect={[3, 1]}
      onPicked={async (asset) => setProfile(await api.uploadBanner(asset))} onRemove={async () => setProfile(await api.removeBanner())} />

    <MediaUploader title="HuntsAR World Banner (optional)" kind="media" type={arBannerType} uri={arBannerUrl} contain previewHeight={190} chooseLabel="Choose video or image" changeLabel="Change banner"
      description="Upload either a video (filmed against a plain green or blue background, plays as a floating hologram figure of you) or a still image -- whichever you have. Shown when someone scans your card in the HuntsAR World app. Without one, they'll just see your photo and name instead."
      hint="MP4/MOV video (max 80MB, green/blue screen required for the floating effect) or JPEG/PNG/WEBP image. Uploads immediately."
      onPicked={async (asset) => setProfile(await api.uploadArBanner(asset))} onRemove={async () => setProfile(await api.removeArBanner())} />

    {!profile.arEnabled ? <Card style={{ gap: 10, alignItems: 'center' }}>
      <Text style={styles.text}>3D model isn't included in your current plan{profile.cardType ? ` (${profile.cardType})` : ''}.</Text>
      <Text style={styles.hint}>Upgrade to a plan with AR to add a real 3D model to your HuntsAR World panel.</Text>
      <Button compact title="See plans with AR" onPress={() => navigation.navigate('Shop')} />
    </Card> : <MediaUploader title="3D model (optional)" kind="model" uri={profile.arModelUrl} type={profile.arModelType === 'image' ? 'image' : 'model'} contain previewHeight={160} chooseLabel="Choose model or image" changeLabel="Change model"
      description="Upload either a real 3D model (.glb or .fbx, shown as an actual 3D object) or a flat cutout image (PNG/JPEG/WEBP -- a transparent PNG works well, shown as a real 3D card in HuntsAR World, same as the banner). Without one, your video or photo panel is used instead."
      hint=".glb, .fbx, JPEG, PNG, or WEBP. Max 50MB. Uploads immediately."
      extraPreview={profile.arModelUrl && profile.arModelType !== 'image' ? <View style={styles.modelBox}><Glyph name="box" size={30} color={colors.holoCyan} /><Text style={styles.text}>3D model uploaded</Text><Text style={styles.hint}>Preview it in your AR Layout.</Text></View> : undefined}
      onPicked={async (asset) => setProfile(await api.uploadArModel(asset))} onRemove={async () => setProfile(await api.removeArModel())} />}

    <Card style={[styles.photoRow, incomplete.has('photoUrl') && { borderColor: colors.warning }]} onLayout={(e) => { anchors.current.photo = e.nativeEvent.layout.y; }}>
      <Avatar uri={resolveAssetUrl(profile.photoUrl)} name={profile.fullName} size={84} style={{ opacity: photoBusy ? 0.5 : 1 }} />
      <View style={{ flex: 1, gap: 6 }}>
        <Button compact kind="secondary" icon="camera" title={photoBusy ? 'Uploading…' : 'Choose photo'} disabled={photoBusy} onPress={changePhoto} style={{ alignSelf: 'flex-start' }} />
        <Text style={styles.hint}>JPEG, PNG, or WEBP. Max 5MB. Uploads immediately.</Text>
      </View>
    </Card>

    <Card style={{ gap: 14 }} onLayout={(e) => { anchors.current.identity = e.nativeEvent.layout.y; }}>
      {IDENTITY_FIELDS.map(({ key, label, maxLength, placeholder }) => <Field key={key} label={label} maxLength={maxLength} placeholder={placeholder} style={incomplete.has(key) ? incompleteStyle : undefined} value={form[key] || ''} onChangeText={update(key)} hint={maxLength ? `${(form[key] || '').length}/${maxLength}` : undefined} />)}

      <Text style={styles.private}>Private details (for our records only — never shown on your public card)</Text>
      <SelectField label="Gender" value={form.gender || ''} onChange={update('gender')} options={[{ value: '', label: 'Prefer not to say' }, { value: 'male', label: 'Male' }, { value: 'female', label: 'Female' }, { value: 'other', label: 'Other' }]} />
      <DateTimeField label="Date of birth" value={dob} maximumDate={new Date()} placeholder="Select date" clearable onChange={(date) => update('dateOfBirth')(date ? `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}` : '')} />

      <Tabs tabs={tabsWithBadges} value={activeTab} onChange={setActiveTab} />
      {activeTab === 'bio' ? <>
        <Field label="About (short bio)" style={incomplete.has('bio') ? incompleteStyle : undefined} multiline maxLength={MAX_BIO} value={form.bio || ''} onChangeText={update('bio')} hint={`${(form.bio || '').length} / ${MAX_BIO}`} />
        <View style={{ gap: 8 }}>
          <Text style={styles.cardTitle}>Expertise & highlights</Text>
          <Text style={styles.hint}>Shown as #tags under your bio on your public card. Add up to {MAX_HIGHLIGHTS}.</Text>
          <View style={styles.tags}>
            {(form.highlights || []).map((tag, i) => <Pressable key={`${tag}-${i}`} style={styles.tag} onPress={() => update('highlights')((form.highlights || []).filter((_, idx) => idx !== i))}>
              <Text style={styles.tagText}>#{tag}</Text><Glyph name="close" size={12} color={colors.holoCyan} />
            </Pressable>)}
          </View>
          <Field placeholder={(form.highlights || []).length >= MAX_HIGHLIGHTS ? `Max ${MAX_HIGHLIGHTS} reached` : 'Add a highlight…'} editable={(form.highlights || []).length < MAX_HIGHLIGHTS} value={highlightInput} onChangeText={setHighlightInput} onSubmitEditing={addHighlight} returnKeyType="done" right={<Pressable hitSlop={8} onPress={addHighlight}><Glyph name="plus" size={18} color={colors.holoCyan} /></Pressable>} />
        </View>
      </> : activeTab === 'address' ? <ProfileAddressEditor form={form} setForm={setForm} onEdit={() => setSaved(false)} /> : <>
        {(SECTION_FIELDS[activeTab] || []).map(({ key, label, type }) => key === 'publicEmail' ? emailBlock(key, label, type) : <Field key={key} label={label} style={incomplete.has(key) ? incompleteStyle : undefined} value={form[key] || ''} onChangeText={update(key)} keyboardType={keyboardFor(type)} autoCapitalize="none" />)}
        {attributes.filter((attr) => attr.section === activeTab).map((attr) => <Field key={attr.key} label={attr.label} value={form.customAttributes?.[attr.key] || ''} onChangeText={updateCustom(attr.key)} keyboardType={keyboardFor(attr.fieldType === 'text' ? 'text' : attr.fieldType)} autoCapitalize={attr.fieldType === 'text' ? 'sentences' : 'none'} />)}
      </>}

      <Button title={saving ? 'Saving…' : 'Save changes'} disabled={saving || !form.fullName?.trim()} onPress={save} />
      {saved && !error ? <Text style={[styles.hint, { color: colors.holoCyan }]}>✓ Saved — your card reflects this the next time someone taps it.</Text> : null}
      {error ? <Text style={[styles.hint, { color: colors.danger }]}>Couldn't save: {error}</Text> : null}
    </Card>
    {profile.clientId ? <Text style={styles.hint}>Your public card page: /c/{profile.clientId}</Text> : null}
  </Screen>;
}

const styles = StyleSheet.create({
  text: { color: colors.text, fontSize: 14 }, hint: { color: colors.textDim, fontSize: 12, lineHeight: 17 }, cardTitle: { color: colors.text, fontWeight: '800', fontSize: 15 },
  photoRow: { flexDirection: 'row', alignItems: 'center', gap: 16 }, private: { color: colors.textDim, fontWeight: '700', fontSize: 12, marginTop: 4 },
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 }, tag: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999, backgroundColor: 'rgba(21,101,255,0.12)' }, tagText: { color: colors.holoCyan, fontWeight: '700', fontSize: 12 },
  scoreHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }, scorePct: { color: colors.holoCyan, fontWeight: '900', fontSize: 18 },
  scoreBar: { height: 8, borderRadius: 4, backgroundColor: colors.panelBorder, overflow: 'hidden' }, scoreFill: { height: 8, borderRadius: 4, backgroundColor: colors.holoCyan },
  chip: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 999, borderWidth: 1, borderColor: colors.warning, backgroundColor: 'rgba(245,158,11,0.12)' }, chipText: { color: colors.warning, fontWeight: '700', fontSize: 12 },
  modelBox: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 4 },
});
