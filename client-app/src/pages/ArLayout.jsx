import { useEffect, useRef, useState } from 'react';
import { Box, Film, Minus, Plus, RotateCcw, Save } from 'lucide-react';
import { api, API_URL } from '../api.js';
import ArScanPreview from '../components/ArScanPreview.jsx';
import StepValueInput from '../components/StepValueInput.jsx';
import ArModelPreview from '../components/ArModelPreview.jsx';
import { clampHeight } from '../lib/arProjection.js';
import { arLinkValue } from '../lib/arLink.js';

/**
 * Lets a client visually position where each element appears in their
 * own HuntsAR World floating panel -- video/photo, contact info,
 * portfolio, social icons, Huntsworld link. This is the client's own
 * arrangement, separate from anyone else's -- if they've never set one,
 * it starts from the admin's default template, but saving here only
 * changes their own card, not anyone else's.
 *
 * Both panels below are the SAME real 3D renderer (ArScanPreview, the
 * exact Three.js/projection code the live AR view uses) -- not a flat
 * top-down mockup. Drag either one to reposition anything EXCEPT the QR
 * itself, which is fixed (not client-editable) -- every other element's
 * position is stored relative to it. Orbit either preview freely to see
 * the arrangement from any angle, same as a real phone scanning at a
 * tilt would. Rotation/height/scale for the 3D model and AR Video/Photo
 * panel live in the controls
 * section below the previews instead of on-canvas handles, since those
 * wouldn't have a fixed screen position to attach to once the model/video
 * can be viewed from any orbit angle.
 *
 * Live scanning uses ArView.jsx (QR-corner/POSIT tracking, see that
 * file), not the mind-ar whole-card engine -- the downloaded QR below
 * deliberately omits `&engine=mindar`, so only the printed QR itself
 * needs to be recognizable; the card's own design/color can be anything.
 */

// One "label, -, value, +" row -- shared shape for every rotation/
// height/scale control below so they all read the same way.
function ControlRow({ label, current, suffix = '', decimals = 0, onAdjust, step, resetTo = 0, decrementDisabled, incrementDisabled }) {
  const onDecrement = () => onAdjust(-step);
  const onIncrement = () => onAdjust(step);
  return (
    <div className="mbc-ctrl-card">
      <span className="mbc-ctrl-label" title={label}>{label}</span>
      <div className="mbc-stepper">
        <button type="button" className="mbc-step-btn" onClick={onDecrement} disabled={decrementDisabled} aria-label={`Decrease ${label}`}>
          <Minus size={15} strokeWidth={2.5} />
        </button>
        <StepValueInput label={label} value={current} suffix={suffix} decimals={decimals} onSet={(n) => onAdjust(n - current)} />
        <button type="button" className="mbc-step-btn" onClick={onIncrement} disabled={incrementDisabled} aria-label={`Increase ${label}`}>
          <Plus size={15} strokeWidth={2.5} />
        </button>
      </div>
      <button type="button" className="mbc-step-btn mbc-reset" disabled={Number(current) === resetTo} title={`Reset to ${resetTo}${suffix}`} aria-label={`Reset ${label}`} onClick={() => onAdjust(resetTo - current)}>
        <RotateCcw size={14} strokeWidth={2.5} />
      </button>
    </div>
  );
}

export default function ArLayout() {
  const [profile, setProfile] = useState(null);
  // This client's own physical cards (see backend/models/Card.js) -- a
  // client can own several, each on a different plan/variant, so each
  // gets its OWN AR Layout arrangement + a locked shape derived from
  // whatever was actually purchased for it (see utils/cardVariant.js).
  // null while loading; [] once loaded (even if empty).
  const [cards, setCards] = useState(null);
  const [selectedCardNumber, setSelectedCardNumber] = useState(null);
  const [layout, setLayout] = useState(null);
  const [selectedControls, setSelectedControls] = useState(null); // 'model' | 'video' -- the controls last jumped to
  const [arComponents, setArComponents] = useState([]); // AR-flagged attributes (AttributeDefinition.arComponent) -- extra AR Layout panel elements
  const [error, setError] = useState('');
  const [saveStatus, setSaveStatus] = useState('');

  useEffect(() => {
    api.getProfile().then(setProfile).catch((err) => setError(err.message));
    api
      .getMyCards()
      .then((list) => {
        setCards(list);
        if (list.length > 0) setSelectedCardNumber(list[0].cardNumber);
      })
      .catch((err) => setError(err.message));
    api
      .getAttributeDefinitions()
      .then((all) => setArComponents(all.filter((a) => a.arComponent)))
      .catch(() => {});
  }, []);

  const selectedCard = cards?.find((c) => c.cardNumber === selectedCardNumber) || null;

  useEffect(() => {
    if (!selectedCard) return;
    setLayout(null);
    if (!selectedCard.arEnabled) return;
    // Custom AR component positions come back nested under customElements
    // (see ArLayout model) -- flattened onto the layout's own top level
    // here so every existing position handler works on a custom
    // component's key exactly like a built-in one, with zero changes to
    // that logic. Reassembled back into customElements on save, see
    // handleSave below.
    api
      .getMyArLayout(selectedCardNumber)
      .then((raw) => setLayout({ ...raw, ...(raw.customElements || {}) }))
      .catch((err) => setError(err.message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedCardNumber, selectedCard?.arEnabled]);

  const MODEL_SCALE_MIN = 0.3;
  const MODEL_SCALE_MAX = 2.5;
  const VIDEO_SCALE_MIN = 0.3;
  // Higher ceiling than the model's own MODEL_SCALE_MAX -- the banner's
  // base size is only 15% of the card width, so it needs more headroom to
  // grow to a comparable on-card size.
  const VIDEO_SCALE_MAX = 10;

  // Explicit per-axis buttons -- easier to land on an exact angle than
  // dragging or eyeballing, and the only way to set Z (roll) at all.
  const ROTATE_STEP = 5;
  const ROTATION_KEYS = { x: 'modelRotationX', y: 'modelRotationY', z: 'modelRotationZ' };
  // A plain click on the 3D model or video handle in either preview: bring its controls below into view and focus the first box.
  function focusControls(key) {
    setSelectedControls(key);
    const section = document.getElementById('ar-ctrl-' + key);
    if (!section) return;
    section.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setTimeout(() => section.querySelector('input')?.focus({ preventScroll: true }), 350);
  }
  // Round icons (Call, Social, Portfolio, ...): height off the card and size.
  function adjustIconHeight(key, delta) {
    setLayout((prev) => ({ ...prev, [key]: { ...(prev[key] || { x: 50, y: 50 }), z: clampHeight((prev[key]?.z ?? 0) + delta) } }));
  }
  function adjustIconScale(key, delta) {
    setLayout((prev) => ({ ...prev, [key]: { ...(prev[key] || { x: 50, y: 50 }), scale: Math.min(3, Math.max(0.5, Math.round(((prev[key]?.scale ?? 1) + delta) * 10) / 10)) } }));
  }
  function adjustModelRotation(axis, delta) {
    const key = ROTATION_KEYS[axis];
    setLayout((prev) => {
      const next = (prev[key] ?? 0) + delta;
      // Only pitch (X) is clamped -- past +/-90 it starts flipping upside
      // down, which never looks intentional. Yaw/roll wrap freely.
      return { ...prev, [key]: axis === 'x' ? Math.max(-90, Math.min(90, next)) : next };
    });
  }

  // Same X/Y/Z rotate + scale controls as the 3D model above, for the AR
  // Video/Photo panel -- it's rendered as a real 3D card in HuntsAR World
  // once a video or photo exists, so it gets the same orientation/resize
  // treatment.
  const VIDEO_ROTATION_KEYS = { x: 'videoRotationX', y: 'videoRotationY', z: 'videoRotationZ' };
  function adjustVideoRotation(axis, delta) {
    const key = VIDEO_ROTATION_KEYS[axis];
    setLayout((prev) => {
      const next = (prev[key] ?? 0) + delta;
      return { ...prev, [key]: axis === 'x' ? Math.max(-90, Math.min(90, next)) : next };
    });
  }

  // Height (Z) -- how far the model/video floats off the card's own
  // surface, toward the viewer. Same "- value +" button pattern as
  // rotation above (this codebase has no slider UI anywhere), but lives
  // on the position object itself (model.z / video.z) rather than a
  // separate flat key, since it's part of the same {x,y,z} the 3D Scan
  // preview reads via toLocalOffset/heightToLocalZ.
  const HEIGHT_STEP = 5;
  function adjustModelHeight(delta) {
    setLayout((prev) => ({ ...prev, model: { ...prev.model, z: clampHeight((prev.model?.z ?? 0) + delta) } }));
  }
  function adjustVideoHeight(delta) {
    setLayout((prev) => ({ ...prev, video: { ...prev.video, z: clampHeight((prev.video?.z ?? 0) + delta) } }));
  }

  // Scale -- previously only adjustable by dragging a corner-resize handle
  // on the flat editor's own model/video boxes. Now that both preview
  // panels are real 3D views (no fixed on-canvas position for a handle to
  // live at, since the model can be viewed from any orbit angle), this is
  // the only way to adjust size, so it gets the same button treatment as
  // rotation/height above rather than being dropped.
  const SCALE_STEP = 0.1;
  function adjustModelScale(delta) {
    setLayout((prev) => ({
      ...prev,
      modelScale: Math.round(Math.max(MODEL_SCALE_MIN, Math.min(MODEL_SCALE_MAX, (prev.modelScale ?? 1) + delta)) * 100) / 100,
    }));
  }
  // Width/height scale independently (matches the real Three.js plane's
  // non-uniform mesh.scale.set(scaleX, scaleY, 1) in ArView.jsx) -- the
  // old corner-drag handle changed both at once via dx/dy, but as
  // separate buttons each axis needs its own control.
  function adjustVideoScale(axis, delta) {
    const key = axis === 'x' ? 'videoScaleX' : 'videoScaleY';
    setLayout((prev) => ({
      ...prev,
      [key]: Math.round(Math.max(VIDEO_SCALE_MIN, Math.min(VIDEO_SCALE_MAX, (prev[key] ?? 1) + delta)) * 100) / 100,
    }));
  }

  async function handleSave() {
    setSaveStatus('Saving...');
    setError('');
    try {
      const {
        qr,
        video,
        contact,
        portfolio,
        social,
        huntsworld,
        model,
        modelRotationX,
        modelRotationY,
        modelRotationZ,
        modelScale,
        videoRotationX,
        videoRotationY,
        videoRotationZ,
        videoScaleX,
        videoScaleY,
      } = layout;
      // Reassemble the flattened custom-component positions (see the
      // load effect above) back into the nested shape the server
      // expects -- one entry per currently-active component, pulled
      // straight off the same top-level layout keys everything else
      // reads from.
      const customElements = {};
      for (const c of arComponents) {
        if (layout[c.key]) customElements[c.key] = layout[c.key];
      }
      const updated = await api.saveMyArLayout(
        {
          qr,
          video,
          contact,
          portfolio,
          social,
          huntsworld,
          model,
          modelRotationX,
          modelRotationY,
          modelRotationZ,
          modelScale,
          videoRotationX,
          videoRotationY,
          videoRotationZ,
          videoScaleX,
          videoScaleY,
          customElements,
        },
        selectedCardNumber
      );
      setLayout({ ...updated, ...(updated.customElements || {}) });
      // Mirrors into Magic Business Card's own QR position for THIS SAME
      // physical card -- the reverse direction of the mirror
      // MagicBusinessCard.jsx's own handleSaveQrPosition already does.
      // One QR placement, not two separately-set ones that can drift
      // apart: whichever page the AR video/image/effect gets projected
      // against, it needs to line up with wherever the QR is actually
      // printed, and that's a single shared fact, not a per-page one.
      // Best-effort, same reasoning as the other direction -- Magic
      // Business Card isn't necessarily available for every plan, so a
      // failure here shouldn't block the AR Layout save that already
      // succeeded above.
      if (qr) api.saveMyMagicCardQrPosition(qr.x, qr.y, selectedCardNumber).catch(() => {});
      setSaveStatus('Saved -- this is how your card will look in HuntsAR World.');
    } catch (err) {
      setError(err.message);
      setSaveStatus('');
    }
  }


  // Small pill row -- "Card 1 · Front desk (Apex · Horizontal)" -- same
  // idea as Track.jsx/Settings.jsx's own per-card lists, just picking
  // which card's AR Layout is being edited rather than showing status.
  function CardPicker() {
    if (!cards || cards.length < 2) return null; // nothing to pick between with 0-1 cards
    return (
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', margin: '0 0 20px' }}>
        {cards.map((c) => (
          <button
            key={c.cardNumber}
            type="button"
            className={c.cardNumber === selectedCardNumber ? undefined : 'secondary'}
            style={{ width: 'auto', fontSize: 13, padding: '8px 14px' }}
            onClick={() => setSelectedCardNumber(c.cardNumber)}
          >
            Card {c.cardNumber}
            {c.label ? ` · ${c.label}` : c.variantName ? ` · ${c.variantName}` : ''}
          </button>
        ))}
      </div>
    );
  }

  if (error && !profile) {
    return <div className="error-banner">{error}</div>;
  }
  if (!profile || !cards) {
    return <p className="subtitle">Loading…</p>;
  }

  if (cards.length === 0) {
    return (
      <div>
        <h1 className="page-title">AR Layout</h1>
        <p className="subtitle">You don't have a card yet -- pick a plan to get started.</p>
        <a href="/shop">
          <button style={{ width: 'auto' }}>See plans</button>
        </a>
      </div>
    );
  }

  if (!selectedCard?.arEnabled) {
    return (
      <div>
        <h1 className="page-title">AR Layout</h1>
        <CardPicker />
        <div
          style={{
            border: '1px solid var(--border)',
            borderRadius: 'var(--radius)',
            padding: '40px 24px',
            textAlign: 'center',
          }}
        >
          <p style={{ fontSize: 15, marginBottom: 8 }}>
            {selectedCard?.planName
              ? <>AR isn't included in this card's plan (<strong>{selectedCard.planName}</strong>).</>
              : "AR isn't included until you've got a card plan."}
          </p>
          <p className="subtitle" style={{ marginBottom: 24 }}>
            Upgrade to a plan with AR to get your own AR QR code and control how your video, contact info,
            and links float around it in HuntsAR World.
          </p>
          <a href="/shop">
            <button style={{ width: 'auto' }}>See plans with AR</button>
          </a>
        </div>
      </div>
    );
  }

  if (!layout) {
    return (
      <div>
        <h1 className="page-title">AR Layout</h1>
        <CardPicker />
        <p className="subtitle">Loading…</p>
      </div>
    );
  }

  // No &engine=mindar -- this deliberately opens ArView.jsx (QR-corner/
  // POSIT tracking) on scan, not the whole-card mind-ar engine, so only
  // the printed QR itself needs to be recognizable; the card's own
  // design/color is free to be anything. &transparent=1 -- no opaque
  // white box behind the QR modules, so it sits cleanly on whatever the
  // card design actually is.
  // card=N -- which PHYSICAL card this QR resolves to when scanned (see
  // backend's GET /api/public/qr/:clientId). Without this every card
  // would encode the identical QR, always landing on card #1 no matter
  // which physical card was actually tapped.
  const qrUrl = `${API_URL}/api/public/qr/${profile.clientId}?type=ar&transparent=1&card=${selectedCardNumber}`;
  // ArScanPreview reads profile.cardShape to size its 3D card mockup --
  // that field on the raw profile is really just Client.cardVariantId's
  // shape (card #1's, per the legacy mirror), so it's overridden here
  // with the SELECTED card's own locked shape instead of always showing
  // card #1's regardless of which card is actually being edited.
  //
  // Same story for the card's backdrop image: ArScanPreview reads
  // profile.cardDesignUrl (see public.js's GET /profile/:clientId, which
  // the real live scan resolves the same way) -- never profile.bannerUrl,
  // the client's own unrelated cover-photo upload. selectedCard.cardDesignUrl
  // is already THIS card's fully resolved image (its own Magic Business
  // Card override if it has one, else the checkout design, else -- for
  // every other plan -- the purchased variant's own image), same
  // resolution GET /cards worked out. Reading it straight from the
  // selected card (not re-deriving it here) is what makes two Custom
  // Cards with different Magic Business Card images actually show
  // differently in AR Layout too, instead of both falling back to the
  // one shared checkout design.
  const previewProfile = {
    ...profile,
    // The AR video / photo panel is hidden on this page: no video in either preview, no video handle, no video controls.
    arBannerUrl: null,
    arBannerType: null,
    arVideoUrl: null,
    cardShape: selectedCard.shape,
    cardDesignUrl: selectedCard.cardDesignUrl,
    cardQrSide: selectedCard.qrSide,
    // So ArScanPreview's own QR texture (cosmetic mockup only, see that
    // file's comment) matches the SELECTED card too, not whatever
    // profile.cardNumber happened to be on the raw account-level profile.
    cardNumber: selectedCardNumber,
  };

  // Icons that actually exist for this client (same "no value, no icon" rule as the scan).
  const iconList = [
    (profile?.phone || profile?.publicEmail) && { key: 'contact', label: 'Call' },
    profile?.portfolioUrl && { key: 'portfolio', label: 'Portfolio' },
    (profile?.instagramUrl || profile?.twitterUrl || profile?.whatsapp || profile?.phone) && { key: 'social', label: 'Social' },
    profile?.huntsworldUrl && { key: 'huntsworld', label: 'Huntsworld' },
    ...arComponents.filter((c) => arLinkValue(profile, c.key)).map((c) => ({ key: c.key, label: c.label || c.key })),
  ].filter(Boolean);

  const panelBtnStyle = {
    width: 26,
    height: 26,
    borderRadius: '50%',
    border: 'none',
    background: 'var(--panel-border, #333)',
    color: '#fff',
    fontSize: 12,
    lineHeight: 1,
    cursor: 'pointer',
  };


  const hasVideoContent = false; // AR video / photo is hidden on this page (see previewProfile above)
  const hasModel = Boolean(profile?.arModelUrl);

  return (
    <div>
      <h1 className="page-title">AR Layout</h1>
      <CardPicker />
      <p className="subtitle">
        Showing the <strong>{selectedCard.qrSide === 'back' ? 'back' : 'front'}</strong> side where this card's QR is printed.
        {' '}The QR code is the anchor a phone locks onto when scanning -- its position is fixed, not something
        you can move here. Drag anything else, in either preview below, to where you want it to float relative
        to that QR; orbit either preview (drag empty space) to check the arrangement from any angle.
      </p>

      <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap', alignItems: 'flex-start', marginTop: 20 }}>
        <div style={{ flex: '1 1 320px', minWidth: 260, maxWidth: 420 }}>
          <h3 style={{ fontSize: 14, margin: '0 0 6px' }}>Layout</h3>
          <p className="hint" style={{ margin: '0 0 10px' }}>
            Drag empty space to rotate the view -- drag an icon or handle to reposition it.
          </p>
          <ArScanPreview
            profile={previewProfile}
            layout={layout}
            arComponents={arComponents}
            editable
            onDragPosition={(key, pos) => setLayout((prev) => ({ ...prev, [key]: { ...prev[key], ...pos } }))}
            onSelect={focusControls}
          />
        </div>

        {/* Same real AR renderer as the panel on the left, a second
            independent view -- both stay in sync with the same `layout`
            state either way, so this is genuinely two simultaneous
            angles on one arrangement, not two separate configs. */}
        <div style={{ flex: '1 1 320px', minWidth: 260, maxWidth: 420 }}>
          <h3 style={{ fontSize: 14, margin: '0 0 6px' }}>Scan preview</h3>
          <p className="hint" style={{ margin: '0 0 10px' }}>
            What a phone actually sees when it scans this card -- the real AR renderer. Drag things directly
            here too -- both panels stay in sync either way.
          </p>
          <ArScanPreview
            profile={previewProfile}
            layout={layout}
            arComponents={arComponents}
            editable
            onDragPosition={(key, pos) => setLayout((prev) => ({ ...prev, [key]: { ...prev[key], ...pos } }))}
            onSelect={focusControls}
          />
        </div>
      </div>

      <ul className="subtitle" style={{ marginTop: 12, paddingLeft: 18 }}>
        <li>Scroll -- pans the view left/right.</li>
        <li>
          <strong>Shift</strong> + scroll -- pans up/down.
        </li>
        <li>
          <strong>Ctrl</strong> + scroll (or pinch on a trackpad) -- zooms in/out.
        </li>
        <li>Drag -- still rotates, unchanged.</li>
      </ul>

      {iconList.length > 0 && (
        <div className="card mbc-ctrl-panel" style={{ marginTop: 20 }}>
          <div className="mbc-ctrl-section">
            <h4 className="mbc-ctrl-title">Icon controls <small style={{ fontWeight: 400, color: 'var(--text-dim)' }}>click an icon in a preview to jump here</small></h4>
            {iconList.map(({ key, label }) => (
              <div key={key} id={'ar-ctrl-' + key} className={`mbc-ctrl-icon-row${selectedControls === key ? ' mbc-ctrl-section-selected' : ''}`}>
                <ControlRow
                  label={`${label} -- height off card`}
                  current={layout[key]?.z ?? 0}
                  suffix="%"
                  step={HEIGHT_STEP}
                  onAdjust={(d) => adjustIconHeight(key, d)}
                  decrementDisabled={(layout[key]?.z ?? 0) <= 0}
                  incrementDisabled={(layout[key]?.z ?? 0) >= 100}
                />
                <ControlRow
                  label={`${label} -- size`}
                  current={layout[key]?.scale ?? 1}
                  decimals={1}
                  step={SCALE_STEP}
                  resetTo={1}
                  onAdjust={(d) => adjustIconScale(key, d)}
                  decrementDisabled={(layout[key]?.scale ?? 1) <= 0.5}
                  incrementDisabled={(layout[key]?.scale ?? 1) >= 3}
                />
              </div>
            ))}
          </div>
        </div>
      )}

      {(hasModel || hasVideoContent) && (
        <div className="card mbc-ctrl-panel" style={{ marginTop: 20 }}>
          {hasModel && (
            <div id="ar-ctrl-model" className={`mbc-ctrl-section${selectedControls === 'model' ? ' mbc-ctrl-section-selected' : ''}`}>
              <h4 className="mbc-ctrl-title"><Box size={16} /> 3D Model controls</h4>
              <ControlRow
                label="Rotate left/right"
                current={Math.round(layout.modelRotationY ?? 0)}
                suffix="°"
                step={ROTATE_STEP}
                onAdjust={(d) => adjustModelRotation('y', d)}
              />
              <ControlRow
                label="Rotate up/down"
                current={Math.round(layout.modelRotationX ?? 0)}
                suffix="°"
                step={ROTATE_STEP}
                onAdjust={(d) => adjustModelRotation('x', d)}
                decrementDisabled={(layout.modelRotationX ?? 0) <= -90}
                incrementDisabled={(layout.modelRotationX ?? 0) >= 90}
              />
              <ControlRow
                label="Roll"
                current={Math.round(layout.modelRotationZ ?? 0)}
                suffix="°"
                step={ROTATE_STEP}
                onAdjust={(d) => adjustModelRotation('z', d)}
              />
              <ControlRow
                label="Height off card"
                current={layout.model?.z ?? 0}
                suffix="%"
                step={HEIGHT_STEP}
                onAdjust={(d) => adjustModelHeight(d)}
                decrementDisabled={(layout.model?.z ?? 0) <= 0}
                incrementDisabled={(layout.model?.z ?? 0) >= 100}
              />
              <ControlRow
                label="Size"
                current={layout.modelScale ?? 1}
                decimals={1}
                step={SCALE_STEP}
                resetTo={1}
                onAdjust={(d) => adjustModelScale(d)}
                decrementDisabled={(layout.modelScale ?? 1) <= MODEL_SCALE_MIN}
                incrementDisabled={(layout.modelScale ?? 1) >= MODEL_SCALE_MAX}
              />
            </div>
          )}

          {hasVideoContent && (
            <div id="ar-ctrl-video" className={`mbc-ctrl-section${selectedControls === 'video' ? ' mbc-ctrl-section-selected' : ''}`}>
              <h4 className="mbc-ctrl-title"><Film size={16} /> AR Video / Photo controls</h4>
              <ControlRow
                label="Rotate left/right"
                current={Math.round(layout.videoRotationY ?? 0)}
                suffix="°"
                step={ROTATE_STEP}
                onAdjust={(d) => adjustVideoRotation('y', d)}
              />
              <ControlRow
                label="Rotate up/down"
                current={Math.round(layout.videoRotationX ?? 0)}
                suffix="°"
                step={ROTATE_STEP}
                onAdjust={(d) => adjustVideoRotation('x', d)}
                decrementDisabled={(layout.videoRotationX ?? 0) <= -90}
                incrementDisabled={(layout.videoRotationX ?? 0) >= 90}
              />
              <ControlRow
                label="Roll"
                current={Math.round(layout.videoRotationZ ?? 0)}
                suffix="°"
                step={ROTATE_STEP}
                onAdjust={(d) => adjustVideoRotation('z', d)}
              />
              <ControlRow
                label="Height off card"
                current={layout.video?.z ?? 0}
                suffix="%"
                step={HEIGHT_STEP}
                onAdjust={(d) => adjustVideoHeight(d)}
                decrementDisabled={(layout.video?.z ?? 0) <= 0}
                incrementDisabled={(layout.video?.z ?? 0) >= 100}
              />
              <ControlRow
                label="Width"
                current={layout.videoScaleX ?? 1}
                decimals={1}
                step={SCALE_STEP}
                resetTo={1}
                onAdjust={(d) => adjustVideoScale('x', d)}
                decrementDisabled={(layout.videoScaleX ?? 1) <= VIDEO_SCALE_MIN}
                incrementDisabled={(layout.videoScaleX ?? 1) >= VIDEO_SCALE_MAX}
              />
              <ControlRow
                label="Height"
                current={layout.videoScaleY ?? 1}
                decimals={1}
                step={SCALE_STEP}
                resetTo={1}
                onAdjust={(d) => adjustVideoScale('y', d)}
                decrementDisabled={(layout.videoScaleY ?? 1) <= VIDEO_SCALE_MIN}
                incrementDisabled={(layout.videoScaleY ?? 1) >= VIDEO_SCALE_MAX}
              />
            </div>
          )}
        </div>
      )}

      {hasModel && profile?.arModelType !== 'image' && (
        <div className="card" style={{ marginTop: 16, padding: '16px 18px' }}>
          <h3 style={{ fontSize: 14, margin: '0 0 10px' }}>3D Model preview</h3>
          <ArModelPreview
            modelUrl={profile.arModelUrl}
            modelType={profile.arModelType}
            rotationX={layout.modelRotationX ?? 0}
            rotationY={layout.modelRotationY ?? 0}
            rotationZ={layout.modelRotationZ ?? 0}
            scale={layout.modelScale ?? 1}
            height={220}
          />
          <p className="hint" style={{ marginTop: 6 }}>
            Freely orbit-able here (unlike the Layout/Scan preview panels) since this is just for checking
            the model itself, not editing its position on the card.
          </p>
        </div>
      )}

      <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginTop: 24, marginBottom: 24 }}>
        <button type="button" className="mbc-save-btn" onClick={handleSave}>
          <Save size={15} /> Save layout
        </button>
        {saveStatus && <span style={{ color: 'var(--holo-cyan)', fontSize: 13 }}>{saveStatus}</span>}
        {error && <span style={{ color: 'var(--danger)', fontSize: 13 }}>{error}</span>}
      </div>

      <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
        <a href={qrUrl} download={`huntsTAG-ar-qr-${profile.clientId}.png`}>
          <button className="secondary" style={{ width: 'auto' }}>
            Download AR QR
          </button>
        </a>
        <span style={{ color: 'var(--text-dim)', fontSize: 13 }}>
          To print or share separately from your NFC tap card -- your card's own design/color can be
          anything, since scanning only needs to recognize this QR, not the whole card.
        </span>
      </div>

      <p className="hint" style={{ marginTop: 16 }}>
        Positions are percentages of the card area (0-100 on each axis), not pixels -- this keeps the
        arrangement consistent across different phone screen sizes in the AR app.
      </p>
    </div>
  );
}
