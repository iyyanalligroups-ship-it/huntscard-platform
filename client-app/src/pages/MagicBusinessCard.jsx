import { arLinkValue } from '../lib/arLink.js';
import StepValueInput from '../components/StepValueInput.jsx';
import MagicThemePicker from '../components/MagicThemePicker.jsx';
import { isIconTheme, pillClass, themeOf } from '../lib/magicThemes.js';
import { PillFace, pillVars, socialPlatformKey } from '../lib/brandIcons.jsx';
import { useEffect, useRef, useState } from 'react';
import { Layers, Minus, Move, Plus, RotateCw, Save } from 'lucide-react';
import { api, API_URL } from '../api.js';
import CropBox from '../components/CropBox.jsx';
import MagicHoverPreview from '../components/MagicHoverPreview.jsx';
import ArModelPreview from '../components/ArModelPreview.jsx';
import { composeCardWithQr } from '../lib/cardComposite.js';

const MAX_VIDEO_BYTES = 80 * 1024 * 1024;
const MAX_IMAGE_BYTES = 50 * 1024 * 1024;
const MAX_MODEL_BYTES = 50 * 1024 * 1024;

// Real physical business card, 85 x 55mm either way -- 'vertical' is the
// exact same card turned 90°, not an independent shape. Pixel target at
// 300dpi (85/25.4*300 ≈ 1004, 55/25.4*300 ≈ 650) for the actual upload
// crop; a smaller DISPLAY size (below) for what's shown on screen while
// editing. Mirrors admin-app's ClientDetail.jsx Magic Business Card
// section exactly (same numbers), since both apps can now edit the same
// card and should look/behave identically while doing it.
const CARD_MM = { width: 85, height: 55 };
const CARD_UPLOAD_SIZES = {
  horizontal: { width: 1004, height: 650 },
  vertical: { width: 650, height: 1004 },
};
const CARD_PREVIEW_LONG_SIDE = 280;

// AR component editor -- the 3 rectangular buttons MagicCamera.jsx shows
// 3D-anchored to this card (see that file's own pillLayoutRef). Their
// default positions float just BELOW the card (y > 100), matching the
// reference layout this was modeled on, so the preview box below needs
// extra vertical room past the card image itself to drag into -- 180
// means "0-100 is on the card, 100-180 is the floating space below it".
const COMPONENT_Y_MAX = 180;
// Room ABOVE the card too (buttons and the advertisement video can sit up there): -60..180, 0-100 still being the card itself.
const COMPONENT_Y_MIN = -60;
const COMPONENT_Y_RANGE = COMPONENT_Y_MAX - COMPONENT_Y_MIN;
// Same idea horizontally -- buttons can float beside the card too, not
// just on top of it or below it. 0-100 is still "across the card" (same
// convention MagicCamera.jsx's toLocal expects, and what's already saved
// for existing positions); this just widens the DRAG AREA so -50..150 is
// reachable, giving 50 percentage-points of float space on each side.
const COMPONENT_X_MIN = -50;
const COMPONENT_X_MAX = 200; // wide enough for the advertisement video, which opens beside the card (about 0.9 card widths)
const COMPONENT_X_RANGE = COMPONENT_X_MAX - COMPONENT_X_MIN;
// MagicCamera.jsx's live AR video plane is drawn slightly BIGGER than the
// card itself (OVERSCAN = 1.06 there, to hide a sliver of real card
// otherwise peeking past a slightly-off tracked edge) -- this flat 2D
// preview shows the card at its true 0-100 bounds with no such bleed, so
// a button placed just past the edge here can still end up overlapping
// the live video. Same 3-percentage-point margin, drawn as a guide line
// below, so "clear of the dashed line" here actually means "clear of the
// video" live too.
const COMPONENT_OVERSCAN_PCT = 3;
// A button dragged to somewhere between "on the card" and "clearly past
// the overscan line" (COMPONENT_OVERSCAN_PCT) still visually overlaps the
// live video, since the button itself has real on-screen width/height,
// not just a single point -- the dashed guide line alone still let this
// happen in practice (see the "Huntsworld"/"Call, Portfolio, Social"
// overlap reports). Snapping the drag straight past this whole margin
// the moment it crosses the card's own edge removes the judgment call
// entirely -- dragging onto the card (0-100) is unaffected and stays
// exactly where dropped, only the narrow just-past-the-edge strip is
// skipped.
const COMPONENT_SAFE_MARGIN_PCT = 12;
function snapPastCardEdge(value) {
  if (value > 100 && value < 100 + COMPONENT_SAFE_MARGIN_PCT) return 100 + COMPONENT_SAFE_MARGIN_PCT;
  if (value < 0 && value > -COMPONENT_SAFE_MARGIN_PCT) return -COMPONENT_SAFE_MARGIN_PCT;
  return value;
}
const COMPONENT_DEFS = [
  { key: 'contact', label: 'Call' },
  { key: 'portfolio', label: 'Portfolio' },
  { key: 'social', label: 'Social' },
  { key: 'huntsworld', label: 'Huntsworld' },
];

// `imageWidth`/`imageHeight` (the ACTUAL uploaded image's real pixel
// size, if one exists) take priority over the assumed 85x55mm shape --
// mind-ar tracks the real image's own real proportions, whatever they
// are, not what this card's design was "supposed" to be cropped to,
// so every position editor (QR, AR components) needs to match THAT
// real shape or percentages land in a different relative spot live
// than they appeared while dragging here. Falls back to the assumed
// card shape only when there's no image yet to measure.
function cardBoxSize(cardType, imageWidth, imageHeight) {
  const assumedRatio = cardType === 'vertical' ? CARD_MM.height / CARD_MM.width : CARD_MM.width / CARD_MM.height;
  const ratio = imageWidth && imageHeight ? imageWidth / imageHeight : assumedRatio;
  const width = ratio < 1 ? CARD_PREVIEW_LONG_SIDE * ratio : CARD_PREVIEW_LONG_SIDE;
  const height = ratio < 1 ? CARD_PREVIEW_LONG_SIDE : CARD_PREVIEW_LONG_SIDE / ratio;
  return { width, height, borderRadius: Math.round(width * (3.2 / CARD_MM.width)) };
}

// The card's design image is derived now (a purchased variant's own
// front image, or Custom Card's checkout design -- see
// backend/utils/cardVariant.js), never a client upload here, so there's
// no File to read natural dimensions from anymore. Loads them from the
// resolved URL instead -- needed for the preview box's true aspect ratio
// and for locking the video crop to match it (mind-ar tracks the real
// image's real proportions live, not an assumed card shape).
function loadImageDimsFromUrl(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => reject(new Error('Could not read the card image'));
    img.src = url;
  });
}

// Custom Card only (see card.requiresDesignUpload) -- every other plan's
// image is derived, never a client upload, see backend/utils/cardVariant.js.
function loadImageFromFile(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => resolve({ img, url, width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => reject(new Error('Could not read that image'));
    img.src = url;
  });
}

// Crops to the SAME print-resolution target CARD_UPLOAD_SIZES already
// defines for this card's shape, same idea as handleDownloadImage's own
// rounded-corner canvas redraw just without the rounding (that's applied
// on download, not on the stored upload).
function cropImageToBlob(img, crop, targetWidth, targetHeight) {
  return new Promise((resolve, reject) => {
    const canvas = document.createElement('canvas');
    canvas.width = targetWidth;
    canvas.height = targetHeight;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(
      img,
      crop.x * img.naturalWidth,
      crop.y * img.naturalHeight,
      crop.width * img.naturalWidth,
      crop.height * img.naturalHeight,
      0,
      0,
      targetWidth,
      targetHeight
    );
    canvas.toBlob((blob) => {
      if (!blob) return reject(new Error('Could not process that image'));
      resolve(blob);
    }, 'image/jpeg', 0.92);
  });
}

function loadVideoFromFile(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.muted = true;
    video.onloadedmetadata = () => resolve({ video, url, width: video.videoWidth, height: video.videoHeight });
    video.onerror = () => reject(new Error('Could not read that video'));
    video.src = url;
  });
}

function initialCropForAspect(naturalWidth, naturalHeight, aspectRatio) {
  const heightIfFullWidth = naturalWidth / (naturalHeight * aspectRatio);
  if (heightIfFullWidth <= 1) {
    return { x: 0, y: (1 - heightIfFullWidth) / 2, width: 1, height: heightIfFullWidth };
  }
  const widthIfFullHeight = (naturalHeight * aspectRatio) / naturalWidth;
  return { x: (1 - widthIfFullHeight) / 2, y: 0, width: widthIfFullHeight, height: 1 };
}

// Self-service Magic Business Card editor -- design your own card image
// and AR video (see backend/models/MagicBusinessCard.js), choose when it
// goes live. Admin can ALSO edit the exact same card from the admin
// app's ClientDetail.jsx -- both write to the same doc/files, neither
// overrides the other, whoever touches it last wins (same as any shared
// record). Distinct from Magic Camera (now public at /magic-camera),
// which scans the shared, admin-curated Magic Art gallery, not this
// personal card.
export default function MagicBusinessCard() {
  // This client's own physical cards (see backend/models/Card.js) -- a
  // client can own several, each on a different plan/variant, so each
  // gets its OWN Magic Business Card (video + AR component layout).
  // null while loading; [] once loaded (even if empty).
  const [cards, setCards] = useState(null);
  const [selectedCardNumber, setSelectedCardNumber] = useState(null);
  const [card, setCard] = useState(null); // the selected card's MagicBusinessCard doc -- null while (re)loading
  // Natural pixel size of card.imageUrl, loaded client-side once it
  // resolves -- see loadImageDimsFromUrl's own comment for why this
  // replaced reading card.imageWidth/imageHeight directly.
  const [imageDims, setImageDims] = useState(null);
  const [clientId, setClientId] = useState(null); // this client's own id -- fetched, not read from localStorage, so it's never stale
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [cropSession, setCropSession] = useState(null); // { field: 'video', url, naturalWidth, naturalHeight, aspectRatio, crop, file }
  // Admin-defined custom Magic components (see AttributeDefinition.magicComponent)
  // -- same idea as ArLayout.jsx's own arComponents, filtered for this
  // separate system instead. Their VALUES are the client's own profile
  // fields (edited in Profile Settings, same place any custom attribute
  // is), only their positions are set here.
  const [magicComponents, setMagicComponents] = useState([]);
  const [themeSaving, setThemeSaving] = useState(false);
  const buttonTheme = themeOf(card?.buttonTheme); // the drag preview below shows the chosen look straight away
  const iconTheme = isIconTheme(buttonTheme);
  const [ownProfile, setOwnProfile] = useState(null); // used to list only the fields that actually have a value

  const videoInputRef = useRef(null);
  const imageInputRef = useRef(null);
  const modelInputRef = useRef(null);
  const previewBoxRef = useRef(null); // the card-preview container the QR is positioned relative to
  // QR print colors -- same idea as admin's ClientDetail.jsx color
  // pickers, needed here for a real reason, not just parity: a
  // transparent-background QR composited onto a busy multi-color design
  // (see the card preview) can end up unscannable, since a real QR
  // reader needs reliable contrast between its dark/light modules, not
  // whatever happens to be underneath. Defaults to a solid white
  // background (transparent OFF) for exactly that reason -- opting into
  // transparent is a deliberate choice now, not the default that broke
  // scanning.
  const [qrFg, setQrFg] = useState('#000000');
  const [qrBg, setQrBg] = useState('#ffffff');
  const [qrTransparentBg, setQrTransparentBg] = useState(false);

  // AR component (contact/portfolio/social) positions -- own preview box,
  // own drag state, own save action, entirely independent of the QR's
  // above (and of the main AR Layout system's positions -- see
  // handleSaveComponentPositions).
  const componentsBoxRef = useRef(null);
  const [draggingComponentKey, setDraggingComponentKey] = useState(null);
  const [selectedComponentKey, setSelectedComponentKey] = useState(null); // the icon last clicked -- its controls below are highlighted
  const dragStartPoint = useRef(null);
  const [componentSaveStatus, setComponentSaveStatus] = useState('');

  useEffect(() => {
    api
      .getMyCards()
      .then((list) => {
        setCards(list);
        if (list.length > 0) setSelectedCardNumber(list[0].cardNumber);
      })
      .catch((err) => setError(err.message));
    api
      .getProfile()
      .then((p) => {
        setClientId(p.clientId);
        setOwnProfile(p);
      })
      .catch(() => {});
    api
      .getAttributeDefinitions()
      .then((all) => setMagicComponents(all.filter((a) => a.magicComponent)))
      .catch(() => {});
  }, []);

  const selectedCard = cards?.find((c) => c.cardNumber === selectedCardNumber) || null;

  useEffect(() => {
    if (!selectedCardNumber) return;
    setCard(null);
    // Apex (and any other magicEnabled: false plan) doesn't get Magic
    // Business Card at all -- same gate ArLayout.jsx applies for its own
    // arEnabled, see the render-time check below. Skipping the fetch here
    // too avoids implicitly creating a MagicBusinessCard doc (see admin's
    // findOrCreateMagicCard) for a card that was never meant to have one.
    if (!selectedCard?.magicEnabled) return;
    api
      .getMyMagicCard(selectedCardNumber)
      .then(setCard)
      .catch((err) => setError(err.message));
  }, [selectedCardNumber, selectedCard?.magicEnabled]);

  // Loads the resolved design image's real pixel size once it's known --
  // needed both for the preview box's true aspect ratio and for locking
  // the video crop to match it. Re-runs whenever the selected card (and
  // therefore its image) changes.
  useEffect(() => {
    if (!card?.imageUrl) {
      setImageDims(null);
      return;
    }
    let cancelled = false;
    loadImageDimsFromUrl(card.imageUrl)
      .then((dims) => { if (!cancelled) setImageDims(dims); })
      .catch(() => { if (!cancelled) setImageDims(null); });
    return () => {
      cancelled = true;
    };
  }, [card?.imageUrl]);

  // The 3 built-in components have their own dedicated fields
  // (card.componentPositions); admin-defined custom ones (see
  // AttributeDefinition.magicComponent) live in card.magicElements
  // instead -- same "own fields + dynamic Map for the rest" split the
  // backend uses. These two helpers hide that split from the drag/save
  // logic below, which just wants "the position for this key."
  function isBuiltinComponent(key) {
    return COMPONENT_DEFS.some((d) => d.key === key);
  }
  function getComponentPosition(key) {
    return card?.componentPositions?.[key] || card?.magicElements?.[key] || { x: 50, y: 120, z: 0, rotation: 0 };
  }
  function setComponentPosition(key, patch) {
    setCard((prev) => {
      if (isBuiltinComponent(key)) {
        return { ...prev, componentPositions: { ...prev.componentPositions, [key]: { ...prev.componentPositions?.[key], ...patch } } };
      }
      return { ...prev, magicElements: { ...prev.magicElements, [key]: { ...prev.magicElements?.[key], ...patch } } };
    });
    setComponentSaveStatus('');
  }

  // Same plain 2D pointer-drag technique as the QR above, but over a
  // TALLER and WIDER box (see COMPONENT_Y_MAX / COMPONENT_X_MIN/MAX)
  // since these buttons can float beside or below the card, not just on
  // it -- x clamps to COMPONENT_X_MIN..COMPONENT_X_MAX and y clamps to
  // 0-COMPONENT_Y_MAX, both still expressed as "percent of the card's own
  // width/height" (0-100 = on the card), just allowed outside that range.
  function componentPercentFromEvent(e) {
    const rect = componentsBoxRef.current.getBoundingClientRect();
    const xFrac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const yFrac = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    return {
      x: Math.round(snapPastCardEdge(COMPONENT_X_MIN + xFrac * COMPONENT_X_RANGE)),
      y: Math.round(snapPastCardEdge(COMPONENT_Y_MIN + yFrac * COMPONENT_Y_RANGE)),
    };
  }
  function handleComponentDragStart(key, e) {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStartPoint.current = { x: e.clientX, y: e.clientY };
    setSelectedComponentKey(key);
    setAdSelected(false);
    setModelSelected(false);
    setDraggingComponentKey(key);
  }
  function handleComponentDragMove(e) {
    if (!draggingComponentKey) return;
    const pos = componentPercentFromEvent(e);
    setComponentPosition(draggingComponentKey, { x: pos.x, y: pos.y });
  }
  function handleComponentDragEnd(e) {
    const start = dragStartPoint.current;
    const key = draggingComponentKey;
    dragStartPoint.current = null;
    setDraggingComponentKey(null);
  }
  // Height (Z) -- how far the button floats off the card's own surface,
  // toward the viewer, same "-value+" button pattern the main AR Layout
  // system uses for the model/video panel's own height.
  function adjustComponentHeight(key, delta) {
    const current = getComponentPosition(key);
    const nextZ = Math.max(0, Math.min(100, (current.z ?? 0) + delta));
    setComponentPosition(key, { z: nextZ });
  }
  // In-plane tilt, degrees -- wraps around rather than clamping, since
  // there's no reason a full spin should ever be blocked.
  function adjustComponentRotation(key, delta) {
    const current = getComponentPosition(key);
    let nextRotation = (current.rotation ?? 0) + delta;
    if (nextRotation > 180) nextRotation -= 360;
    if (nextRotation < -180) nextRotation += 360;
    setComponentPosition(key, { rotation: nextRotation });
  }
  // One save action for all of them (built-in + custom) -- simpler than a
  // separate save per button, and they're usually adjusted together in
  // one pass anyway.
  async function handleSaveComponentPositions() {
    setComponentSaveStatus('Saving...');
    setError('');
    try {
      const allKeys = [...COMPONENT_DEFS.map((d) => d.key), ...magicComponents.map((c) => c.key)];
      await Promise.all(
        allKeys.map((key) => {
          const pos = getComponentPosition(key);
          return api.saveMyMagicCardComponentPosition(key, pos.x ?? 50, pos.y ?? 120, pos.z ?? 0, pos.rotation ?? 0, selectedCardNumber);
        })
      );
      setComponentSaveStatus('Saved.');
    } catch (err) {
      setComponentSaveStatus('');
      setError(err.message);
    }
  }

  async function handlePickImage(file) {
    if (!file) return;
    setError('');
    if (file.size > MAX_IMAGE_BYTES) {
      setError('That image is over 50MB -- pick a smaller one.');
      return;
    }
    try {
      const { img, url, width, height } = await loadImageFromFile(file);
      const targetSize = CARD_UPLOAD_SIZES[card?.cardType === 'vertical' ? 'vertical' : 'horizontal'];
      const aspectRatio = targetSize.width / targetSize.height;
      setCropSession({
        field: 'image',
        url,
        naturalWidth: width,
        naturalHeight: height,
        aspectRatio,
        crop: initialCropForAspect(width, height, aspectRatio),
        file,
        img,
      });
    } catch (err) {
      setError(err.message);
    }
  }

  async function handlePickVideo(file) {
    if (!file) return;
    setError('');
    if (file.size > MAX_VIDEO_BYTES) {
      setError('That video is over 80MB -- pick a smaller one.');
      return;
    }
    if (!imageDims) {
      setError('This card has no design image to match yet.');
      return;
    }
    try {
      const { url, width, height } = await loadVideoFromFile(file);
      const aspectRatio = imageDims.width / imageDims.height;
      setCropSession({
        field: 'video',
        url,
        naturalWidth: width,
        naturalHeight: height,
        aspectRatio,
        crop: initialCropForAspect(width, height, aspectRatio),
        file,
      });
    } catch (err) {
      setError(err.message);
    }
  }

  function closeCropSession() {
    if (cropSession) URL.revokeObjectURL(cropSession.url);
    setCropSession(null);
  }

  async function handleConfirmCrop() {
    const session = cropSession;
    if (!session) return;
    setBusy(true);
    setError('');
    try {
      let updated;
      if (session.field === 'image') {
        const targetSize = CARD_UPLOAD_SIZES[card?.cardType === 'vertical' ? 'vertical' : 'horizontal'];
        const blob = await cropImageToBlob(session.img, session.crop, targetSize.width, targetSize.height);
        updated = await api.uploadMyMagicCardImage(blob, targetSize.width, targetSize.height, selectedCardNumber);
      } else {
        updated = await api.uploadMyMagicCardVideo(session.file, session.crop, selectedCardNumber);
      }
      // Merge onto the existing state rather than replacing it wholesale
      // -- the server always returns the full current card, so this is
      // normally a no-op, but it means a response that's ever missing a
      // field it didn't actually touch (a stray/overlapping request, a
      // flaky connection) can't silently wipe already-known-good data
      // like `imageUrl`, which several OTHER sections on this page key
      // their visibility off of.
      setCard((prev) => ({ ...prev, ...updated }));
      closeCropSession();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleActive() {
    setBusy(true);
    setError('');
    try {
      const updated = card?.active
        ? await api.deactivateMyMagicCard(selectedCardNumber)
        : await api.activateMyMagicCard(selectedCardNumber);
      setCard((prev) => ({ ...prev, ...updated }));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  // Fetch-as-blob rather than a plain <a href download> -- the image is
  // served from the backend's own origin (:4000), not client-app's
  // (:5173), and browsers silently ignore the download attribute for
  // cross-origin links. Same pattern admin-app's ClientDetail.jsx uses
  // for its own "download to print and test-scan" button.
  //
  // The raw uploaded file is a plain rectangle -- the rounded corners in
  // the on-screen preview are just CSS border-radius on the container,
  // never baked into the pixels, so a direct download came out sharp-
  // cornered. Redrawn onto a canvas through a rounded-rect clip instead,
  // at the SAME physical corner radius cardBoxSize uses for the preview
  // (3.2mm, standard card-corner radius), scaled up to the full
  // print-resolution image -- then exported as PNG so the rounded
  // corners are real transparency, not just a display effect. Pixel
  // dimensions are already the true card size (CARD_UPLOAD_SIZES is
  // 85x55mm at 300dpi), this only changes the corners.
  async function handleDownloadImage() {
    if (!card?.imageUrl) return;
    setBusy(true);
    setError('');
    try {
      // Same compositing DashboardHome.jsx's hero card preview now uses
      // (see cardComposite.js), so both show literally the same image.
      const canvas = await composeCardWithQr({ imageUrl: card.imageUrl, qrUrl, qrPos });
      const roundedBlob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
      const url = URL.createObjectURL(roundedBlob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `huntsTAG-magic-business-card-${card.cardType || 'card'}.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  // The QR image comes from the backend's origin, so a plain <a download> link is ignored by the
  // browser and just opens the image in a new tab. Fetch it as a blob and save that instead.
  async function handleDownloadQr() {
    if (!qrUrl) return;
    setError('');
    try {
      const res = await fetch(qrUrl);
      if (!res.ok) throw new Error('Could not download the QR. Please try again.');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `huntsTAG-ar-qr-${clientId}.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err.message || 'Could not download the QR. Please try again.');
    }
  }

  const adInputRef = useRef(null);
  async function adAction(fn) {
    setBusy(true);
    setError('');
    try {
      const updated = await fn();
      setCard((prev) => ({ ...prev, ...updated }));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }
  const handlePickAdVideo = (file) => { if (file) adAction(() => api.uploadMyMagicCardAdVideo(file, selectedCardNumber)); };
  const handleRemoveAdVideo = () => adAction(() => api.removeMyMagicCardAdVideo(selectedCardNumber));
  const handleToggleAd = () => adAction(() => api.setMyMagicCardAdEnabled(!card?.adEnabled, selectedCardNumber));

  // ---- 3D model (the one from AR Layout) on this card: drag it in the preview, set height / size / turn / tilt / roll, then save ----
  const MODEL_DEFAULT = { x: 50, y: 50, z: 20, scale: 1, rotX: 0, rotY: 0, rotZ: 0 };
  const modelLayout = { ...MODEL_DEFAULT, ...(card?.modelLayout || {}) };
  const [modelSelected, setModelSelected] = useState(false);
  const [draggingModel, setDraggingModel] = useState(false);
  const [modelSaveStatus, setModelSaveStatus] = useState('');
  const modelGrab = useRef(null);
  function setModelLayout(patch) {
    setCard((prev) => ({ ...prev, modelLayout: { ...MODEL_DEFAULT, ...(prev?.modelLayout || {}), ...patch } }));
    setModelSaveStatus('');
  }
  function modelPercentFromEvent(e) {
    const rect = componentsBoxRef.current.getBoundingClientRect();
    return {
      x: COMPONENT_X_MIN + Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)) * COMPONENT_X_RANGE,
      y: COMPONENT_Y_MIN + Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height)) * COMPONENT_Y_RANGE,
    };
  }
  function handleModelDragStart(e) {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = modelPercentFromEvent(e);
    modelGrab.current = { dx: p.x - modelLayout.x, dy: p.y - modelLayout.y };
    setDraggingModel(true);
    setModelSelected(true);
    setAdSelected(false);
    setSelectedComponentKey(null);
  }
  function handleModelDragMove(e) {
    if (!draggingModel || !modelGrab.current) return;
    const p = modelPercentFromEvent(e);
    setModelLayout({ x: Math.round(p.x - modelGrab.current.dx), y: Math.round(p.y - modelGrab.current.dy) });
  }
  function handleModelDragEnd() { modelGrab.current = null; setDraggingModel(false); }
  const handleToggleModel = () => adAction(() => api.setMyMagicCardModelEnabled(!card?.modelEnabled, selectedCardNumber));
  const saveModelLayout = () => adAction(async () => {
    const updated = await api.saveMyMagicCardModelLayout({ x: modelLayout.x, y: modelLayout.y, z: modelLayout.z, scale: modelLayout.scale, rotX: modelLayout.rotX, rotY: modelLayout.rotY, rotZ: modelLayout.rotZ }, selectedCardNumber);
    setModelSaveStatus('Saved');
    return updated;
  });
  const resetModelLayout = () => adAction(async () => {
    const updated = await api.saveMyMagicCardModelLayout({ reset: true }, selectedCardNumber);
    setModelSaveStatus('Back to the default place');
    return updated;
  });
  useEffect(() => {
    if (!modelSelected) return undefined;
    const close = (e) => { if (!e.target.closest || !e.target.closest('[data-ad-keep]')) setModelSelected(false); };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [modelSelected]);

  // ---- Advertisement video placement: drag it in the preview, fine-tune with the boxes below, then save ----
  const AD_DEFAULT = { x: 102, y: 0, width: 90, height: null, rotation: 0 };
  const adLayout = { ...AD_DEFAULT, ...(card?.adLayout || {}) };
  const [draggingAd, setDraggingAd] = useState(false);
  const [adSelected, setAdSelected] = useState(false);
  // Opening a panel brings it into view and puts the cursor in its first value box, so the controls are right where you look.
  useEffect(() => {
    if (!adSelected && !selectedComponentKey && !modelSelected) return undefined;
    const t = setTimeout(() => {
      const panel = document.getElementById('mbc-float-panel');
      if (!panel) return;
      panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      panel.querySelector('input')?.focus({ preventScroll: true });
    }, 60);
    return () => clearTimeout(t);
  }, [adSelected, selectedComponentKey, modelSelected]);
  useEffect(() => {
    if (!selectedComponentKey) return undefined;
    const close = (e) => { if (!e.target.closest || !e.target.closest('[data-ad-keep]')) setSelectedComponentKey(null); };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [selectedComponentKey]); // the advertisement video's controls show only while it is selected
  useEffect(() => {
    if (!adSelected) return undefined;
    const close = (e) => { if (!e.target.closest || !e.target.closest('[data-ad-keep]')) setAdSelected(false); };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [adSelected]);
  const [adNatural, setAdNatural] = useState(null); // the video's own height/width, to show a starting height
  const [adSaveStatus, setAdSaveStatus] = useState('');
  const adGrab = useRef(null); // pointer offset (in percent) from the video's top-left corner at the moment it was picked up
  function setAdLayout(patch) {
    setCard((prev) => ({ ...prev, adLayout: { ...AD_DEFAULT, ...(prev?.adLayout || {}), ...patch } }));
    setAdSaveStatus('');
  }
  function adPercentFromEvent(e) {
    const rect = componentsBoxRef.current.getBoundingClientRect();
    return {
      x: COMPONENT_X_MIN + Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)) * COMPONENT_X_RANGE,
      y: COMPONENT_Y_MIN + Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height)) * COMPONENT_Y_RANGE,
    };
  }
  function handleAdDragStart(e) {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = adPercentFromEvent(e);
    adGrab.current = { dx: p.x - adLayout.x, dy: p.y - adLayout.y };
    setDraggingAd(true);
    setAdSelected(true);
    setSelectedComponentKey(null);
    setModelSelected(false);
  }
  function handleAdDragMove(e) {
    if (!draggingAd || !adGrab.current) return;
    const p = adPercentFromEvent(e);
    setAdLayout({ x: Math.round(p.x - adGrab.current.dx), y: Math.round(p.y - adGrab.current.dy) });
  }
  function handleAdDragEnd() { adGrab.current = null; setDraggingAd(false); }
  const saveAdLayout = () => adAction(async () => {
    const updated = await api.saveMyMagicCardAdLayout({ x: adLayout.x, y: adLayout.y, width: adLayout.width, height: adLayout.height, rotation: adLayout.rotation }, selectedCardNumber);
    setAdSaveStatus('Saved');
    return updated;
  });
  const resetAdLayout = () => adAction(async () => {
    const updated = await api.saveMyMagicCardAdLayout({ reset: true }, selectedCardNumber);
    setAdSaveStatus('Back to the default place');
    return updated;
  });

  async function handleRemoveVideo() {
    setBusy(true);
    setError('');
    try {
      const updated = await api.removeMyMagicCardVideo(selectedCardNumber);
      setCard((prev) => ({ ...prev, ...updated }));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  // Custom Card only -- clears this override, falling back to the
  // checkout design again (see backend/routes/profile.js's
  // serializeMyMagicCard), not to no image outright.
  async function handleRemoveImage() {
    setBusy(true);
    setError('');
    try {
      const updated = await api.removeMyMagicCardImage(selectedCardNumber);
      setCard((prev) => ({ ...prev, ...updated }));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  // Optional 3D model, additive to the video above (see this section's own
  // hint text below) -- no crop step, unlike image/video, since a 3D file
  // has no 2D crop concept.
  async function handlePickModel(file) {
    if (!file) return;
    setError('');
    if (file.size > MAX_MODEL_BYTES) {
      setError('That 3D model is over 50MB -- pick a smaller one.');
      return;
    }
    setBusy(true);
    try {
      const updated = await api.uploadMyMagicCardModel(file, selectedCardNumber);
      setCard((prev) => ({ ...prev, ...updated }));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleRemoveModel() {
    setBusy(true);
    setError('');
    try {
      const updated = await api.removeMyMagicCardModel(selectedCardNumber);
      setCard((prev) => ({ ...prev, ...updated }));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  // Small pill row -- "Card 1 · Front desk (Apex · Horizontal)" -- same
  // idea as ArLayout.jsx's own picker, just choosing which card's Magic
  // Business Card is being edited.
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

  if (!cards) return <p className="subtitle">Loading…</p>;

  if (cards.length === 0) {
    return (
      <div>
        <h1>Magic Business Card</h1>
        <p className="subtitle">You don't have a card yet -- pick a plan to get started.</p>
        <a href="/shop">
          <button style={{ width: 'auto' }}>See plans</button>
        </a>
      </div>
    );
  }

  if (!selectedCard?.magicEnabled) {
    return (
      <div>
        <h1>Magic Business Card</h1>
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
            {selectedCard?.planName ? (
              <>Magic Business Card isn't included in this card's plan (<strong>{selectedCard.planName}</strong>).</>
            ) : (
              "Magic Business Card isn't included until you've got a card plan."
            )}
          </p>
          <a href="/shop">
            <button style={{ width: 'auto' }}>See plans</button>
          </a>
        </div>
      </div>
    );
  }

  if (!card && !error) {
    return (
      <div>
        <h1>Magic Business Card</h1>
        <CardPicker />
        <p className="subtitle">Loading…</p>
      </div>
    );
  }

  // Picks a button look: shows it at once, saves it, and puts the old one back if saving fails.
  async function chooseTheme(id) {
    if (themeSaving || id === (card?.buttonTheme || 'classic')) return;
    const previous = card?.buttonTheme || 'classic';
    setThemeSaving(true);
    setError('');
    setCard((prev) => ({ ...prev, buttonTheme: id }));
    try {
      const updated = await api.saveMyMagicButtonTheme(id, selectedCardNumber);
      setCard((prev) => ({ ...prev, ...updated }));
    } catch (err) {
      setCard((prev) => ({ ...prev, buttonTheme: previous }));
      setError(err.message);
    } finally {
      setThemeSaving(false);
    }
  }

  const box = cardBoxSize(card?.cardType, imageDims?.width, imageDims?.height);
  // The height the video has right now when the height is left on "auto" (so switching to a typed height starts from what you see).
  const adAutoHeightPct = adNatural && box.height ? Math.round(((box.width * (adLayout.width / 100)) * adNatural / box.height) * 100) : 50;
  const canActivate = Boolean(card?.available && card?.videoUrl);
  // Built-in (Call/Portfolio/Social) + admin-defined custom Magic
  // components, merged into one list for the editor below.
  // Same rule as the live scan (MagicCamera.jsx): a button only exists when THIS client has a value for it.
  const hasValueFor = {
    contact: Boolean(ownProfile?.phone || ownProfile?.publicEmail),
    portfolio: Boolean(ownProfile?.portfolioUrl),
    social: Boolean(ownProfile?.instagramUrl || ownProfile?.twitterUrl || ownProfile?.whatsapp),
    huntsworld: Boolean(ownProfile?.huntsworldUrl),
  };
  const allComponentDefs = [...COMPONENT_DEFS.filter((d) => hasValueFor[d.key]), ...magicComponents.filter((c) => arLinkValue(ownProfile, c.key)).map((c) => ({ key: c.key, label: c.label }))];
  // Same clientId AR QR as the AR Layout page -- one QR now, not a
  // separate one per effect (see PublicProfile.jsx's "choose AR or
  // Magic" screen). fg/bg/transparent are the color pickers below --
  // solid by default (not transparent) so the QR stays scannable
  // regardless of how busy the card design underneath it is.
  const qrColorParams = `fg=${qrFg.slice(1)}&bg=${qrBg.slice(1)}${qrTransparentBg ? '&transparent=1' : ''}`;
  // card=N -- which PHYSICAL card this QR actually resolves to when
  // scanned (see backend's GET /api/public/qr/:clientId). Without this
  // every one of a client's cards would print/show the exact same QR,
  // which would always land on card #1 regardless of which physical
  // card was actually tapped -- the bug that made scanning Card 2/3 show
  // "no Magic effect set up" even after activating the right one.
  const qrUrl = clientId ? `${API_URL}/api/public/qr/${clientId}?type=ar&card=${selectedCardNumber}&${qrColorParams}` : null;
  // Fixed, not client-editable -- it has to line up with wherever the QR
  // is actually printed on the physical card, which is set once (admin/
  // AR Layout default) rather than something a client can drag around
  // here. { x: 78, y: 80 } is that fixed default; qrPosition only differs
  // from it for cards set up before this was locked down.
  const qrPos = card?.qrPosition || { x: 78, y: 80 };
  // ~21.2mm real QR size (see arTargetImage.js's own derivation), as a
  // fraction of THIS card's short side (55mm) -- same "N% of the card's
  // short side" convention used for the main AR system's tracking target,
  // so the QR reads as a consistent, familiar size across both.
  const qrBoxSize = Math.round(Math.min(box.width, box.height) * (21.2 / 55));

  return (
    <div>
      <h1>Magic Business Card</h1>
      <CardPicker />
      <p className="subtitle">
        {card?.available
          ? "Your card's design, an AR video that plays on it, and where the AR buttons float."
          : "Magic Business Card isn't available for this card yet."}
      </p>

      {error && <div className="error-banner">{error}</div>}

      {qrUrl && (
        <div className="card" style={{ marginBottom: 16 }}>
          <p style={{ margin: '0 0 8px', fontWeight: 700 }}>Scan QR</p>
          <p className="hint" style={{ margin: '0 0 12px' }}>
            The same QR as your AR Layout page -- scanning it lets people choose between this Magic effect
            and your HuntsAR World AR components.
          </p>

          {/* QR colors -- a transparent QR composited onto a busy design
              (see the card preview below) can lose the contrast a real
              scanner needs. Pick colors that actually stay readable
              against your specific card. */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap', marginBottom: 12 }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
              Foreground
              <input type="color" value={qrFg} onChange={(e) => setQrFg(e.target.value)} style={{ width: 32, height: 24, padding: 0, border: 'none' }} />
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
              Background
              <input
                type="color"
                value={qrBg}
                disabled={qrTransparentBg}
                onChange={(e) => setQrBg(e.target.value)}
                style={{ width: 32, height: 24, padding: 0, border: 'none', opacity: qrTransparentBg ? 0.4 : 1 }}
              />
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
              <input type="checkbox" checked={qrTransparentBg} onChange={(e) => setQrTransparentBg(e.target.checked)} />
              Transparent background
            </label>
          </div>

          <img
            src={qrUrl}
            alt="Your AR QR"
            style={{ width: 160, height: 160, border: '1px solid var(--border)', borderRadius: 8, background: '#fff' }}
          />
          <div style={{ marginTop: 10 }}>
            <button
              type="button"
              className="secondary"
              style={{ width: 'auto', fontSize: 12, padding: '6px 14px' }}
              onClick={handleDownloadQr}
              disabled={busy}
            >
              Download QR only
            </button>
          </div>
        </div>
      )}

      <div className="card" style={{ marginBottom: 16 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, marginBottom: 16 }}>
          {card?.active ? (
            <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--accent, #22c55e)', border: '1px solid var(--accent, #22c55e)', borderRadius: 999, padding: '2px 8px' }}>
              Live -- visible now
            </span>
          ) : (
            <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-dim)', border: '1px solid var(--panel-border)', borderRadius: 999, padding: '2px 8px' }}>
              Draft -- not live yet
            </span>
          )}
          {!card?.active && (
            <button
              type="button"
              className="secondary"
              disabled={busy || !canActivate}
              title={!canActivate ? 'Add both an image and a video first' : undefined}
              style={{ width: 'auto', fontSize: 12, padding: '6px 14px', marginLeft: 'auto' }}
              onClick={handleToggleActive}
            >
              Go live
            </button>
          )}
        </div>

        <p style={{ margin: '0 0 8px', fontWeight: 700 }}>Card type</p>
        <p className="hint" style={{ margin: '0 0 8px' }}>
          Real business card size either way (85 x 55mm) -- locked to whatever you actually purchased for this
          card, not something you choose here.
        </p>
        <p style={{ margin: '0 0 20px', fontSize: 13, fontWeight: 700, textTransform: 'capitalize' }}>
          {card?.cardType || '—'}
        </p>

        <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', marginBottom: cropSession ? 20 : 0 }}>
          <div style={{ width: box.width }}>
            <p className="hint" style={{ margin: '0 0 8px' }}>
              Card preview{card?.videoUrl ? ' -- hover to see the video' : ''}
            </p>
            {card?.imageUrl ? (
              <div ref={previewBoxRef} style={{ position: 'relative', width: box.width, height: box.height, overflow: 'hidden', borderRadius: box.borderRadius }}>
                <MagicHoverPreview
                  imageUrl={card.imageUrl}
                  // One full-bleed clip, same shape MagicArt.jsx's gallery
                  // passes for a piece with a single overlay covering the
                  // whole image -- this card has no positioning concept of
                  // its own, the video always covers it edge-to-edge.
                  overlays={card.videoUrl ? [{ videoUrl: card.videoUrl, videoCrop: card.videoCrop, x: 0, y: 0, width: 100, height: 100 }] : []}
                  // Same real dims already driving `box` above (see
                  // cardBoxSize) -- passing them here too means this
                  // component's own self-computed aspect-ratio box lands on
                  // EXACTLY box.width x box.height, no fighting the outer
                  // wrapper div's explicit size.
                  imageWidth={imageDims?.width}
                  imageHeight={imageDims?.height}
                  alt="Your Magic Business Card"
                  withSound
                  style={{ borderRadius: box.borderRadius, boxShadow: '0 10px 24px rgba(0,0,0,0.35)' }}
                />
                {/* Fixed QR placement -- position isn't client-editable
                    (see qrPos's own comment above), baked directly into
                    the printable download at this same spot (see
                    handleDownloadImage) instead of shipping as a separate
                    file the client has to place themselves. */}
                {qrUrl && (
                  <img
                    src={qrUrl}
                    alt="AR QR"
                    draggable={false}
                    style={{
                      position: 'absolute',
                      left: `${qrPos.x}%`,
                      top: `${qrPos.y}%`,
                      transform: 'translate(-50%, -50%)',
                      width: qrBoxSize,
                      height: qrBoxSize,
                      background: '#fff',
                      borderRadius: 4,
                      boxShadow: '0 2px 8px rgba(0,0,0,0.5)',
                      userSelect: 'none',
                    }}
                  />
                )}
              </div>
            ) : null}
            {card?.imageUrl && (
              <button
                type="button"
                className="secondary"
                disabled={busy}
                title="Download the card image, with the QR baked in where you placed it, at true business-card size/shape to print"
                style={{ width: 'auto', fontSize: 12, padding: '6px 14px', marginTop: 10 }}
                onClick={handleDownloadImage}
              >
                Download card (with QR)
              </button>
            )}
            {!card?.imageUrl && (
              <div style={{ position: 'relative', width: box.width, height: box.height, borderRadius: box.borderRadius, overflow: 'hidden', background: '#000' }}>
                <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', textAlign: 'center', padding: 12 }}>
                  <span className="hint" style={{ margin: 0 }}>
                    Magic Business Card isn't available for this card yet.
                  </span>
                </div>
              </div>
            )}
          </div>

          {/* Separate, additive box right next to the normal video preview
              above -- doesn't touch/replace it, only shown when this card
              actually has a 3D model set. */}
          {false && card?.modelUrl && (
            <div style={{ width: box.width }}>
              <p className="hint" style={{ margin: '0 0 8px' }}>3D model preview -- drag to rotate</p>
              <ArModelPreview modelUrl={card.modelUrl} modelType={card.modelType} width={box.width} height={box.height} />
              {/* "Test: open 3D Camera" link to /magic-camera-3d hidden for
                  now -- feature isn't ready yet, will come back once it's
                  finished. Route/page itself is untouched. */}
            </div>
          )}

          {cropSession && (
            <div style={{ border: '2px solid var(--holo-cyan)', borderRadius: 'var(--radius)', padding: 16 }}>
              <p style={{ margin: '0 0 10px', fontWeight: 700 }}>{cropSession.field === 'image' ? 'Crop the image' : 'Crop the video'}</p>
              <CropBox
                naturalWidth={cropSession.naturalWidth}
                naturalHeight={cropSession.naturalHeight}
                aspectRatio={cropSession.aspectRatio}
                crop={cropSession.crop}
                onCropChange={(crop) => setCropSession((s) => ({ ...s, crop }))}
              >
                {cropSession.field === 'image' ? (
                  <img src={cropSession.url} alt="" style={{ width: '100%', height: '100%', objectFit: 'fill', display: 'block' }} />
                ) : (
                  <video src={cropSession.url} muted style={{ width: '100%', height: '100%', objectFit: 'fill', display: 'block' }} />
                )}
              </CropBox>
              <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
                <button type="button" disabled={busy} style={{ width: 'auto' }} onClick={handleConfirmCrop}>
                  {busy ? 'Uploading…' : 'Confirm crop'}
                </button>
                <button type="button" className="secondary" style={{ width: 'auto' }} onClick={closeCropSession}>
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {card?.imageUrl && (
        <div className="card" style={{ marginBottom: 16 }}>
          <p style={{ margin: '0 0 8px', fontWeight: 700 }}>Button style</p>
          <p className="hint" style={{ margin: '0 0 12px' }}>
            Pick the look of the buttons that float with your card. It is saved the moment you tap one, and it shows
            on the preview below and when someone scans your card in Magic mode.
          </p>
          <MagicThemePicker value={card?.buttonTheme} onChoose={chooseTheme} disabled={themeSaving} />
        </div>
      )}

      {card?.imageUrl && (
        <div className="card" style={{ marginBottom: 16 }}>
          <p style={{ margin: '0 0 8px', fontWeight: 700 }}>AR components</p>
          <p className="hint" style={{ margin: '0 0 12px' }}>
            Call, Portfolio, Social, and any extra fields admin has marked for Magic -- shown as rectangular
            buttons that float with your card when someone scans it in Magic mode. Same underlying info as
            your AR Layout page, but this arrangement is its own, not shared with it. Drag to place anywhere
            around the card (left, right, above, below), use the height buttons to lift a button off the
            card toward the viewer (watch it grow closer as you do), then save. The dashed line marks where
            the live AR video actually extends to (slightly past the card's own edge) -- dragging a button
            past the card automatically clears that strip, so it can't end up overlapping the video live.
          </p>
        {card?.arModel && card?.modelEnabled && modelSelected ? (
          <div style={{ position: 'relative', height: 0, zIndex: 30 }}><div id="mbc-float-panel" data-ad-keep style={{ position: 'absolute', left: 0, right: 0, bottom: 8, padding: 12, borderRadius: 12, border: '1px solid #14b8a6', background: 'var(--panel-raised)', backdropFilter: 'blur(18px) saturate(1.2)', WebkitBackdropFilter: 'blur(18px) saturate(1.2)', boxShadow: '0 10px 30px rgba(0,0,0,0.35)' }}>
            <p style={{ margin: '0 0 6px', fontWeight: 700 }}>3D model <small style={{ fontWeight: 400, color: 'var(--text-dim)' }}>-- drag the round marker to place it; click outside to close</small></p>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10 }}>
              {[
                ['Left / right', 'x', -100, 250, 1, ''],
                ['Up / down', 'y', -100, 250, 1, ''],
                ['Height off card', 'z', 0, 100, 1, '%'],
                ['Size', 'scale', 0.2, 4, 0.1, 'x'],
                ['Turn', 'rotY', -180, 180, 1, 'degrees'],
                ['Tilt', 'rotX', -180, 180, 1, 'degrees'],
                ['Roll', 'rotZ', -180, 180, 1, 'degrees'],
              ].map(([label, key, lo, hi, step, unit]) => (
                <label key={key} style={{ display: 'grid', gap: 4, fontSize: 12 }}>
                  <span>{label} {unit ? <small style={{ color: 'var(--text-dim)' }}>({unit})</small> : null}</span>
                  <input type="number" min={lo} max={hi} step={step} value={modelLayout[key]}
                    onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v)) setModelLayout({ [key]: Math.max(lo, Math.min(hi, v)) }); }} />
                  <input type="range" min={lo} max={hi} step={step} value={modelLayout[key]} onChange={(e) => setModelLayout({ [key]: Number(e.target.value) })} />
                </label>
              ))}
            </div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 10, flexWrap: 'wrap' }}>
              <button type="button" disabled={busy} style={{ width: 'auto' }} onClick={saveModelLayout}>Save position</button>
              <button type="button" className="secondary" disabled={busy} style={{ width: 'auto' }} onClick={resetModelLayout}>Reset to default</button>
              {modelSaveStatus ? <span className="hint" style={{ margin: 0 }}>{modelSaveStatus}</span> : null}
            </div>
          </div></div>
        ) : null}
        {/* Floats above the preview without moving it, so picking up the video never shifts it under the pointer. */}
        {card?.adVideoUrl && adSelected ? (
          <div style={{ position: 'relative', height: 0, zIndex: 30 }}><div id="mbc-float-panel" data-ad-keep style={{ position: 'absolute', left: 0, right: 0, bottom: 8, padding: 12, borderRadius: 12, border: '1px solid #14b8a6', background: 'var(--panel-raised)', backdropFilter: 'blur(18px) saturate(1.2)', WebkitBackdropFilter: 'blur(18px) saturate(1.2)', boxShadow: '0 10px 30px rgba(0,0,0,0.35)' }}>
            <p style={{ margin: '0 0 6px', fontWeight: 700 }}>Advertisement video <small style={{ fontWeight: 400, color: 'var(--text-dim)' }}>-- click anywhere outside the video to close</small></p>
            <p className="hint" style={{ margin: '0 0 6px' }}>Drag the video in the preview to place it, or type the numbers. Then save.</p>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10 }}>
                    {[
                      ['Left / right', 'x', -100, 250, 1, ''],
                      ['Up / down', 'y', -100, 250, 1, ''],
                      ['Width', 'width', 10, 300, 1, '% of card'],
                      ['Rotate', 'rotation', -180, 180, 1, 'degrees'],
                    ].map(([label, key, lo, hi, step, unit]) => (
                      <label key={key} style={{ display: 'grid', gap: 4, fontSize: 12 }}>
                        <span>{label} {unit ? <small style={{ color: 'var(--text-dim)' }}>({unit})</small> : null}</span>
                        <input type="number" min={lo} max={hi} step={step} value={adLayout[key]}
                          onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v)) setAdLayout({ [key]: Math.max(lo, Math.min(hi, v)) }); }} />
                        <input type="range" min={lo} max={hi} step={step} value={adLayout[key]} onChange={(e) => setAdLayout({ [key]: Number(e.target.value) })} />
                      </label>
                    ))}
                    <label style={{ display: 'grid', gap: 4, fontSize: 12 }}>
                      <span>Height <small style={{ color: 'var(--text-dim)' }}>(% of card{adLayout.height == null ? ', auto' : ''})</small></span>
                      <input type="number" min={5} max={300} step={1} value={adLayout.height ?? adAutoHeightPct}
                        onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v)) setAdLayout({ height: Math.max(5, Math.min(300, v)) }); }} />
                      <input type="range" min={5} max={300} step={1} value={adLayout.height ?? adAutoHeightPct} onChange={(e) => setAdLayout({ height: Number(e.target.value) })} />
                      {adLayout.height != null ? <button type="button" className="secondary" style={{ width: 'auto' }} onClick={() => setAdLayout({ height: null })}>Auto height</button> : null}
                    </label>
                  </div>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 10, flexWrap: 'wrap' }}>
                    <button type="button" disabled={busy} style={{ width: 'auto' }} onClick={saveAdLayout}>Save position</button>
                    <button type="button" className="secondary" disabled={busy} style={{ width: 'auto' }} onClick={resetAdLayout}>Reset to default</button>
                    {adSaveStatus ? <span className="hint" style={{ margin: 0 }}>{adSaveStatus}</span> : null}
                  </div>
          </div></div>
        ) : null}
        {/* The selected icon's controls float above the preview without moving it; clicking elsewhere closes them. */}
        {selectedComponentKey && allComponentDefs.some((d) => d.key === selectedComponentKey) ? (
          <div style={{ position: 'relative', height: 0, zIndex: 30 }}><div id="mbc-float-panel" data-ad-keep style={{ position: 'absolute', left: 0, right: 0, bottom: 8, padding: 12, borderRadius: 12, border: '1px solid #14b8a6', background: 'var(--panel-raised)', backdropFilter: 'blur(18px) saturate(1.2)', WebkitBackdropFilter: 'blur(18px) saturate(1.2)', boxShadow: '0 10px 30px rgba(0,0,0,0.35)' }}>
            <p style={{ margin: '0 0 6px', fontWeight: 700 }}>{allComponentDefs.find((d) => d.key === selectedComponentKey)?.label} <small style={{ fontWeight: 400, color: 'var(--text-dim)' }}>-- drag it in the preview to move; click outside to close</small></p>
          <div className="mbc-controls" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))' }}>
            <section className="mbc-ctrl-group">
              <h4 className="mbc-ctrl-title">
                <Move size={16} /> Move <small>or drag it in the preview</small>
              </h4>
              <div className="mbc-ctrl-grid">
                {allComponentDefs.filter((d) => d.key === selectedComponentKey).map(({ key, label }) => {
                  const p = getComponentPosition(key);
                  const px = p?.x ?? 50;
                  const py = p?.y ?? 120;
                  const stepBtn = (name, disabled, onClick, Icon) => <button type="button" className="mbc-step-btn" disabled={disabled} aria-label={name} onClick={onClick}><Icon size={15} strokeWidth={2.5} /></button>;
                  return (
                    <div key={key} className="mbc-ctrl-card">
                      <span className="mbc-ctrl-label">Left / right</span>
                      <div className="mbc-stepper">
                        {stepBtn(`Move ${label} left`, px <= COMPONENT_X_MIN, () => setComponentPosition(key, { x: Math.max(COMPONENT_X_MIN, px - 5) }), Minus)}
                        <StepValueInput label={`${label} left / right`} value={px} suffix="%" onSet={(n) => setComponentPosition(key, { x: Math.max(COMPONENT_X_MIN, Math.min(COMPONENT_X_MAX, n)) })} />
                        {stepBtn(`Move ${label} right`, px >= COMPONENT_X_MAX, () => setComponentPosition(key, { x: Math.min(COMPONENT_X_MAX, px + 5) }), Plus)}
                      </div>
                      <span className="mbc-ctrl-label" style={{ marginTop: 6 }}>Up / down</span>
                      <div className="mbc-stepper">
                        {stepBtn(`Move ${label} up`, py <= COMPONENT_Y_MIN, () => setComponentPosition(key, { y: Math.max(COMPONENT_Y_MIN, py - 5) }), Minus)}
                        <StepValueInput label={`${label} up / down`} value={py} suffix="%" onSet={(n) => setComponentPosition(key, { y: Math.max(COMPONENT_Y_MIN, Math.min(COMPONENT_Y_MAX, n)) })} />
                        {stepBtn(`Move ${label} down`, py >= COMPONENT_Y_MAX, () => setComponentPosition(key, { y: Math.min(COMPONENT_Y_MAX, py + 5) }), Plus)}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            <section className="mbc-ctrl-group">
              <h4 className="mbc-ctrl-title">
                <Layers size={16} /> Height <small>toward the viewer</small>
              </h4>
              <div className="mbc-ctrl-grid">
                {allComponentDefs.filter((d) => d.key === selectedComponentKey).map(({ key, label }) => {
                  const z = getComponentPosition(key)?.z ?? 0;
                  return (
                    <div key={key} id={`mbc-ctrl-h-${key}`} className={`mbc-ctrl-card${selectedComponentKey === key ? ' mbc-ctrl-selected' : ''}`}>
                      <span className="mbc-ctrl-label" title={label}>{label}</span>
                      <div className="mbc-stepper">
                        <button
                          type="button"
                          className="mbc-step-btn"
                          disabled={z <= 0}
                          aria-label={`Lower ${label}`}
                          onClick={() => adjustComponentHeight(key, -5)}
                        >
                          <Minus size={15} strokeWidth={2.5} />
                        </button>
                        <StepValueInput label={label} value={z} suffix="%" onSet={(n) => adjustComponentHeight(key, n - z)} />
                        <button
                          type="button"
                          className="mbc-step-btn"
                          disabled={z >= 100}
                          aria-label={`Raise ${label}`}
                          onClick={() => adjustComponentHeight(key, 5)}
                        >
                          <Plus size={15} strokeWidth={2.5} />
                        </button>
                      </div>
                      <div className="mbc-meter" aria-hidden="true"><i style={{ width: `${Math.min(100, Math.max(0, z))}%` }} /></div>
                    </div>
                  );
                })}
              </div>
            </section>

            <section className="mbc-ctrl-group">
              <h4 className="mbc-ctrl-title">
                <RotateCw size={16} /> Rotation <small>15° per step</small>
              </h4>
              <div className="mbc-ctrl-grid">
                {allComponentDefs.filter((d) => d.key === selectedComponentKey).map(({ key, label }) => {
                  const rotation = getComponentPosition(key)?.rotation ?? 0;
                  return (
                    <div key={key} id={`mbc-ctrl-r-${key}`} className={`mbc-ctrl-card${selectedComponentKey === key ? ' mbc-ctrl-selected' : ''}`}>
                      <span className="mbc-ctrl-label" title={label}>{label}</span>
                      <div className="mbc-stepper">
                        <button
                          type="button"
                          className="mbc-step-btn"
                          aria-label={`Rotate ${label} left`}
                          onClick={() => adjustComponentRotation(key, -15)}
                        >
                          <Minus size={15} strokeWidth={2.5} />
                        </button>
                        <StepValueInput label={label} value={rotation} suffix="°" onSet={(n) => adjustComponentRotation(key, n - rotation)} />
                        <button
                          type="button"
                          className="mbc-step-btn"
                          aria-label={`Rotate ${label} right`}
                          onClick={() => adjustComponentRotation(key, 15)}
                        >
                          <Plus size={15} strokeWidth={2.5} />
                        </button>
                      </div>
                      <button type="button" className="mbc-step-btn mbc-reset" disabled={rotation === 0} title="Reset to 0°" aria-label={`Reset ${label} rotation`} onClick={() => adjustComponentRotation(key, -rotation)}>
                        <RotateCw size={14} strokeWidth={2.5} style={{ transform: `rotate(${rotation}deg)` }} />
                      </button>
                    </div>
                  );
                })}
              </div>
            </section>
          </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 10 }}>
              <button type="button" className="mbc-save-btn" disabled={busy} onClick={handleSaveComponentPositions}><Save size={15} /> Save component positions</button>
              {componentSaveStatus && <span className="hint" style={{ margin: 0 }}>{componentSaveStatus}</span>}
            </div>
          </div></div>
        ) : null}
          <div
            ref={componentsBoxRef}
            style={{
              position: 'relative',
              width: Math.round(box.width * (COMPONENT_X_RANGE / 100)),
              height: Math.round(box.height * (COMPONENT_Y_RANGE / 100)),
              margin: '0 auto',
            }}
          >
            <div
              style={{
                position: 'absolute',
                top: Math.round(box.height * (-COMPONENT_Y_MIN / 100)),
                left: Math.round(box.width * (-COMPONENT_X_MIN / 100)),
                width: box.width,
                height: box.height,
                borderRadius: box.borderRadius,
                overflow: 'hidden',
              }}
            >
              <img src={card.imageUrl} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />
            </div>
            {card?.adVideoUrl ? (
              // The advertisement video as it opens in the scan. Drag it anywhere around the card; width, height and rotation are
              // set in the "Advertisement video" box below. The inner box loops the opening animation (grows left to right).
              <div
                data-ad-keep
                onPointerDown={handleAdDragStart}
                onPointerMove={handleAdDragMove}
                onPointerUp={handleAdDragEnd}
                onPointerCancel={handleAdDragEnd}
                title="Drag to place the advertisement video"
                style={{
                  position: 'absolute',
                  left: `${((adLayout.x - COMPONENT_X_MIN) / COMPONENT_X_RANGE) * 100}%`,
                  top: `${((adLayout.y - COMPONENT_Y_MIN) / COMPONENT_Y_RANGE) * 100}%`,
                  width: Math.round(box.width * (adLayout.width / 100)),
                  height: adLayout.height != null ? Math.round(box.height * (adLayout.height / 100)) : undefined,
                  transform: `rotate(${adLayout.rotation}deg)`,
                  transformOrigin: 'center',
                  opacity: card.adEnabled ? 1 : 0.35,
                  zIndex: 1,
                  cursor: draggingAd ? 'grabbing' : 'grab',
                  touchAction: 'none',
                  userSelect: 'none',
                  outline: draggingAd ? '2px solid #14b8a6' : '1px dashed rgba(20,184,166,0.7)',
                }}
              >
                <div className="mbc-ad-preview" style={{ width: '100%', height: '100%', pointerEvents: 'none' }}>
                  <video src={card.adVideoUrl} crossOrigin="anonymous" muted loop autoPlay playsInline
                    onLoadedMetadata={(e) => setAdNatural(e.currentTarget.videoHeight / (e.currentTarget.videoWidth || 1))}
                    style={{ width: '100%', height: adLayout.height != null ? '100%' : undefined, objectFit: 'fill', display: 'block', borderRadius: 6, background: '#000' }} />
                  {!card.adEnabled ? <span style={{ position: 'absolute', left: 6, top: 6, fontSize: 11, color: '#fff', background: 'rgba(0,0,0,0.6)', borderRadius: 4, padding: '2px 6px' }}>Off</span> : null}
                </div>
              </div>
            ) : null}
            {card?.arModel && card?.modelEnabled ? (
              // The AR Layout 3D model on this card: drag to place its centre. A round stand-in (the real model shows in the scan);
              // size follows "Size" and the roll turns it.
              <div
                data-ad-keep
                onPointerDown={handleModelDragStart}
                onPointerMove={handleModelDragMove}
                onPointerUp={handleModelDragEnd}
                onPointerCancel={handleModelDragEnd}
                title="Drag to place the 3D model"
                style={{
                  position: 'absolute',
                  left: `${((modelLayout.x - COMPONENT_X_MIN) / COMPONENT_X_RANGE) * 100}%`,
                  top: `${((modelLayout.y - COMPONENT_Y_MIN) / COMPONENT_Y_RANGE) * 100}%`,
                  width: Math.round(box.width * 0.4),
                  aspectRatio: '1 / 1',
                  transform: `translate(-50%, -50%) scale(${modelLayout.scale})`, // Size scales the whole marker; the model inside carries the turn/tilt/roll
                  zIndex: 3 + Math.round(modelLayout.z / 20),
                  borderRadius: '50%',
                  border: '2px dashed rgba(255,255,255,0.95)',
                  background: 'rgba(20,184,166,0.12)',
                  boxShadow: modelSelected ? '0 0 0 3px #14b8a6' : '0 2px 8px rgba(0,0,0,0.35)',
                  display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff',
                  cursor: draggingModel ? 'grabbing' : 'grab', touchAction: 'none', userSelect: 'none',
                }}
              >
                {/* The real model, drawn live and turned by Turn / Tilt / Roll. Its canvas ignores the pointer so the marker can be dragged. */}
                <ArModelPreview
                  modelUrl={card.arModel.url}
                  modelType={card.arModel.type}
                  rotationX={modelLayout.rotX}
                  rotationY={modelLayout.rotY}
                  rotationZ={modelLayout.rotZ}
                  width={Math.round(box.width * 0.4)}
                  height={Math.round(box.width * 0.4)}
                  transparent
                  orbit={false}
                />
              </div>
            ) : null}
            {/* Guide only, matches MagicCamera.jsx's real video-plane
                overscan (see COMPONENT_OVERSCAN_PCT above) -- not itself
                draggable or saved. */}
            <div
              style={{
                position: 'absolute',
                left: `${((-COMPONENT_OVERSCAN_PCT - COMPONENT_X_MIN) / COMPONENT_X_RANGE) * 100}%`,
                top: `${((-COMPONENT_OVERSCAN_PCT - COMPONENT_Y_MIN) / COMPONENT_Y_RANGE) * 100}%`,
                width: `${((100 + 2 * COMPONENT_OVERSCAN_PCT) / COMPONENT_X_RANGE) * 100}%`,
                height: `${((100 + 2 * COMPONENT_OVERSCAN_PCT) / COMPONENT_Y_RANGE) * 100}%`,
                border: '1px dashed rgba(255,255,255,0.5)',
                borderRadius: box.borderRadius,
                pointerEvents: 'none',
              }}
            />
            {allComponentDefs.map(({ key, label }) => {
              const pos = getComponentPosition(key);
              const z = pos.z ?? 0;
              const rotation = pos.rotation ?? 0;
              // Height (Z) has no literal 3D perspective in this flat
              // preview, so it's simulated instead -- the button grows
              // and its shadow deepens as z increases, giving the same
              // "lifting toward you" feedback the live AR view gives,
              // right when the height buttons below are clicked.
              const scale = 1 + z / 150;
              // Position/drag (left/top/translate, the pointer handlers,
              // z-height's own grow-closer scale) stays on THIS outer div,
              // JS-driven from drag state -- the visual button look (icon,
              // color, hover/click animation) lives on the INNER
              // .magic-pill-btn instead. Same split MagicCamera.jsx's live
              // scan uses and for the same reason: an inline
              // `style.transform` here would permanently override any
              // hover/:active transform a CSS class tried to apply on the
              // same element.
              return (
                <div
                  key={key}
                  data-ad-keep
                  onPointerDown={(e) => handleComponentDragStart(key, e)}
                  onPointerMove={handleComponentDragMove}
                  onPointerUp={handleComponentDragEnd}
                  onPointerCancel={handleComponentDragEnd}
                  style={{
                    position: 'absolute',
                    left: `${((pos.x - COMPONENT_X_MIN) / COMPONENT_X_RANGE) * 100}%`,
                    top: `${((pos.y - COMPONENT_Y_MIN) / COMPONENT_Y_RANGE) * 100}%`,
                    transform: `translate(-50%, -50%) scale(${scale})`,
                    zIndex: draggingComponentKey === key ? 5 : Math.round(z),
                    filter: selectedComponentKey === key ? 'drop-shadow(0 0 0 #14b8a6) drop-shadow(0 0 6px #14b8a6)' : undefined,
                    cursor: draggingComponentKey === key ? 'grabbing' : 'grab',
                    touchAction: 'none',
                    userSelect: 'none',
                  }}
                >
                  {(() => {
                    const vars = { '--rot': `${rotation}deg`, '--z-shadow': `0 ${2 + z / 6}px ${8 + z / 3}px rgba(0,0,0,${0.3 + z / 250})` };
                    const kind = ['contact', 'portfolio', 'social', 'huntsworld'].includes(key) ? key : 'custom';
                    const href = kind === 'custom' ? arLinkValue(ownProfile, key) : '';
                    const socials = kind === 'social' && iconTheme
                      ? [['instagram', ownProfile?.instagramUrl], ['twitter', ownProfile?.twitterUrl], ['whatsapp', ownProfile?.whatsapp]].filter(([, v]) => v)
                      : [];
                    if (socials.length) {
                      return (
                        <div className="magic-pill-group">
                          {socials.map(([k]) => (
                            <div key={k} className={pillClass(buttonTheme)} style={{ ...vars, ...pillVars(socialPlatformKey(k)) }}>
                              <PillFace kind={socialPlatformKey(k)} label={k} />
                            </div>
                          ))}
                        </div>
                      );
                    }
                    return (
                      <div className={pillClass(buttonTheme)} style={{ ...vars, ...pillVars(kind, href) }}>
                        <PillFace kind={kind} label={label} href={href} classic={!iconTheme} />
                      </div>
                    );
                  })()}
                </div>
              );
            })}
          </div>


          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 16 }}>
            <button type="button" className="mbc-save-btn" disabled={busy} onClick={handleSaveComponentPositions}>
              <Save size={15} /> Save component positions
            </button>
            {componentSaveStatus && <span className="hint" style={{ margin: 0 }}>{componentSaveStatus}</span>}
          </div>
        </div>
      )}

      {card?.requiresDesignUpload && !card?.isSpecialEdition && (
        <div className="card" style={{ marginBottom: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
            <div style={{ flex: 1 }}>
              <p style={{ margin: 0, fontWeight: 700 }}>Card image <small style={{ fontWeight: 400, color: 'var(--text-dim)' }}>what the camera recognises</small></p>
              <p className="hint" style={{ margin: '2px 0 0' }}>
                Max 50MB. The picture of your card that the camera looks for when someone scans it. Replaces the design
                uploaded at checkout, just for this Magic effect -- cropped to the {card?.cardType || 'card'} shape.
              </p>
            </div>
            <input
              ref={imageInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              style={{ display: 'none' }}
              onChange={(e) => handlePickImage(e.target.files?.[0])}
            />
            <button type="button" className="secondary" disabled={busy} style={{ width: 'auto' }} onClick={() => imageInputRef.current?.click()}>
              {card?.imageUrl ? 'Replace' : 'Upload'}
            </button>
            {card?.imageUrl && (
              <button type="button" className="secondary" disabled={busy} style={{ width: 'auto' }} onClick={handleRemoveImage}>
                Remove
              </button>
            )}
          </div>
        </div>
      )}

      {card?.available && (
        <div className="card" style={{ marginBottom: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
            <div style={{ flex: 1, minWidth: 220 }}>
              <p style={{ margin: 0, fontWeight: 700 }}>Advertisement video <small style={{ fontWeight: 400, color: 'var(--text-dim)' }}>opens beside the card when scanned</small></p>
              <p className="hint" style={{ margin: '2px 0 0' }}>
                MP4/MOV, up to 80MB. When someone scans your card, this video slides out from the card's right edge (its width grows left to right) and plays on a loop. Switch it off any time without losing the upload.
              </p>
              {card?.adVideoUrl ? <p className="hint" style={{ margin: '8px 0 0' }}>To move, resize or rotate it, click the video in the preview under "AR components" below -- its controls appear above the preview.</p> : null}
            </div>
            <input ref={adInputRef} type="file" accept="video/mp4,video/quicktime" style={{ display: 'none' }} onChange={(e) => { handlePickAdVideo(e.target.files?.[0]); e.target.value = ''; }} />
            <button type="button" className="secondary" disabled={busy} style={{ width: 'auto' }} onClick={() => adInputRef.current?.click()}>
              {card?.adVideoUrl ? 'Replace' : 'Upload'}
            </button>
            {card?.adVideoUrl && (
              <>
                <button type="button" disabled={busy} style={{ width: 'auto' }} onClick={handleToggleAd} aria-pressed={Boolean(card?.adEnabled)}>
                  {card?.adEnabled ? '✓ Enabled -- turn off' : 'Turn on'}
                </button>
                <button type="button" className="secondary" disabled={busy} style={{ width: 'auto' }} onClick={handleRemoveAdVideo}>
                  Remove
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {card?.available && (
        <div className="card" style={{ marginBottom: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
            <div style={{ flex: 1, minWidth: 220 }}>
              <p style={{ margin: 0, fontWeight: 700 }}>3D model <small style={{ fontWeight: 400, color: 'var(--text-dim)' }}>shown standing on this card when scanned</small></p>
              <p className="hint" style={{ margin: '2px 0 0' }}>
                .glb or .fbx, up to 50MB, for this card only (separate from the AR Layout model). Once it is on, a round marker appears in the preview under "AR components": drag it, then click it to set its height, size, turn, tilt and roll.
              </p>
            </div>
            <input ref={modelInputRef} type="file" accept=".glb,.fbx,model/gltf-binary" style={{ display: 'none' }} onChange={(e) => { handlePickModel(e.target.files?.[0]); e.target.value = ''; }} />
            <button type="button" className="secondary" disabled={busy} style={{ width: 'auto' }} onClick={() => modelInputRef.current?.click()}>
              {card?.arModel ? 'Replace' : 'Upload'}
            </button>
            {card?.arModel && (
              <>
                <button type="button" disabled={busy} style={{ width: 'auto' }} onClick={handleToggleModel} aria-pressed={Boolean(card?.modelEnabled)}>
                  {card?.modelEnabled ? '✓ Showing -- turn off' : 'Show on this card'}
                </button>
                {!card?.modelInherited ? (
                  <button type="button" className="secondary" disabled={busy} style={{ width: 'auto' }} onClick={handleRemoveModel}>Remove</button>
                ) : null}
              </>
            )}
          </div>
        </div>
      )}

      {!card?.isSpecialEdition && (
        <div className="card" style={{ marginBottom: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
          <div style={{ flex: 1 }}>
            <p style={{ margin: 0, fontWeight: 700 }}>AR video <small style={{ fontWeight: 400, color: 'var(--text-dim)' }}>plays on the card when scanned</small></p>
            <p className="hint" style={{ margin: '2px 0 0' }}>
              {card?.available ? 'MP4/MOV, up to 80MB. This is what people see when they scan your card in Magic Camera. Crop is locked to the card image’s shape.' : 'This card has no design image to match yet.'}
            </p>
          </div>
          <input ref={videoInputRef} type="file" accept="video/mp4,video/quicktime" style={{ display: 'none' }} onChange={(e) => handlePickVideo(e.target.files?.[0])} />
          <button type="button" className="secondary" disabled={busy || !card?.available} style={{ width: 'auto' }} onClick={() => videoInputRef.current?.click()}>
            {card?.videoUrl ? 'Replace' : 'Upload'}
          </button>
          {card?.videoUrl && (
            <button type="button" className="secondary" disabled={busy} style={{ width: 'auto' }} onClick={handleRemoveVideo}>
              Remove
            </button>
          )}
        </div>
      </div>
      )}
    </div>
  );
}
