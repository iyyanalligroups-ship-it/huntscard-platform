import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import { Compiler } from 'mind-ar/src/image-target/compiler.js';
import { Controller } from 'mind-ar/src/image-target/controller.js';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { VIDEO_BASE_FRACTION, MODEL_IMAGE_BASE_FRACTION, cardAspectFor } from '../lib/arProjection.js';
import { buildArTargetImageEl } from '../lib/arTargetImage.js';
import { arLinkValue } from '../lib/arLink.js';
import { resolveLookAlikeCardNumber, lookAlikeDroppedNumbers } from '../lib/lookAlikeCards.js';
import { buildCacheKey, getCachedBuffer, setCachedBuffer } from '../lib/mindCache.js';

// A short fingerprint of what a tracking target image looks like (its size plus a 96x96 thumbnail's pixels), so the compiled tracking
// data can be kept on the phone and re-used the next time the same card is opened. Any change to the card's picture or layout changes it.
// null when the image cannot be read (then the data is simply compiled every time, as before).
function imageFingerprint(img) {
  try {
    const c = document.createElement('canvas');
    c.width = 96; c.height = 96;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, 96, 96);
    const px = ctx.getImageData(0, 0, 96, 96).data;
    let h = 2166136261;
    for (let i = 0; i < px.length; i++) { h ^= px[i]; h = Math.imul(h, 16777619); }
    return `${img.naturalWidth || img.width}x${img.naturalHeight || img.height}:${(h >>> 0).toString(36)}`;
  } catch {
    return null;
  }
}
import { ThemedPill, ThemedSocial } from '../components/ThemedArPill.jsx';
import { isIconTheme, themeOf } from '../lib/magicThemes.js';

// Real, public-facing alternative to ArView.jsx's QR-corner (POSIT)
// tracking -- tracks the whole card design (banner + QR composited
// together) instead of just the QR, using mind-ar. Reached ONLY via
// `/c/:clientId?ar=1&engine=mindar` (see PublicProfile.jsx) -- every
// existing tap/scan link (`?ar=1` alone) is completely untouched and
// keeps using ArView.jsx exactly as before. This is deliberately a
// parallel, opt-in path, not a replacement, so it can be tested against
// real traffic with zero risk to what's already working.
//
// This is the production port of `HuntsEngineTest.jsx` ("Mark 1"), which
// validated the approach end to end: no black-frame camera bug, stable
// tracking across angles on-screen AND on a real printed card, correct
// content positioning. The tracking/rendering logic below is carried
// over from there largely unchanged -- see that file's own comments for
// the deeper "why" behind the coordinate math and the mind-ar integration
// choices (Controller instead of the MindARThree wrapper, the Vite
// optimizeDeps config needed for mind-ar's own dependencies, etc.).
//
// NOT YET DECIDED / OUT OF SCOPE FOR THIS PASS: the tracking target is
// compiled fresh in the visitor's browser on every visit, same as Mark 1
// did -- there's a real multi-second delay before tracking can start.
// Pre-compiling this server-side (or caching it) whenever a banner photo
// changes is real follow-up work, deliberately deferred until this proves
// out on real traffic first.

function buildPostMatrix(markerWidth, markerHeight) {
  const position = new THREE.Vector3(markerWidth / 2, markerWidth / 2 + (markerHeight - markerWidth) / 2, 0);
  const quaternion = new THREE.Quaternion();
  const scale = new THREE.Vector3(markerWidth, markerWidth, markerWidth);
  const m = new THREE.Matrix4();
  m.compose(position, quaternion, scale);
  return m;
}

// See HuntsEngineTest.jsx's file-level comment for why this exists
// instead of arProjection.js's toLocalOffset (different tracking
// reference frame -- whole-card vs. QR-corner).
function layoutPctToLocal(pos, markerWidth, markerHeight) {
  const lx = (pos?.x ?? 50) / 100 - 0.5;
  const ly = (0.5 - (pos?.y ?? 50) / 100) * (markerHeight / markerWidth);
  const lz = ((pos?.z ?? 0) / 100) * 0.3;
  return [lx, ly, lz];
}

const ELEMENTS = [
  { key: 'contact', label: 'Contact Info', color: '#14b8a6' },
  { key: 'portfolio', label: 'Portfolio', color: '#4f8ef7' },
  { key: 'social', label: 'Social Icons', color: '#ec4899' },
  { key: 'huntsworld', label: 'Huntsworld Link', color: '#f5a524' },
];

// ---- Real 3D tiles for the AR buttons ----
// A glossy rounded tile with thickness, lying on the card's plane and floating at the saved height: it tilts, turns and shrinks with the
// card like a real object (the page's flat buttons could not). Marker space is 1 = the card's width.
function roundedRectShape(w, h, r) {
  const x = -w / 2; const y = -h / 2;
  const sh = new THREE.Shape();
  sh.moveTo(x + r, y);
  sh.lineTo(x + w - r, y); sh.quadraticCurveTo(x + w, y, x + w, y + r);
  sh.lineTo(x + w, y + h - r); sh.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  sh.lineTo(x + r, y + h); sh.quadraticCurveTo(x, y + h, x, y + h - r);
  sh.lineTo(x, y + r); sh.quadraticCurveTo(x, y, x + r, y);
  return sh;
}

function makeTile(label, color, iconUrl) {
  const hasIcon = Boolean(iconUrl);
  const W = hasIcon ? 0.13 : 0.3;
  const H = hasIcon ? 0.13 : 0.1;
  const T = 0.025; // thickness
  const group = new THREE.Group();
  const body = new THREE.Mesh(
    new THREE.ExtrudeGeometry(roundedRectShape(W, H, Math.min(W, H) * 0.24), { depth: T, bevelEnabled: false }),
    new THREE.MeshStandardMaterial({ color, roughness: 0.45, metalness: 0.1 })
  );
  body.position.z = -T;
  group.add(body);
  const canvas = document.createElement('canvas');
  canvas.width = hasIcon ? 256 : 512;
  canvas.height = hasIcon ? 256 : 170;
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  function paint(url) {
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = color;
    const r = Math.min(canvas.width, canvas.height) * 0.24;
    ctx.beginPath();
    ctx.roundRect ? ctx.roundRect(0, 0, canvas.width, canvas.height, r) : ctx.rect(0, 0, canvas.width, canvas.height);
    ctx.fill();
    if (url) {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        const box = canvas.height * 0.62;
        const k = Math.min(box / img.width, box / img.height);
        ctx.drawImage(img, (canvas.width - img.width * k) / 2, (canvas.height - img.height * k) / 2, img.width * k, img.height * k);
        tex.needsUpdate = true;
      };
      img.src = url;
    } else {
      ctx.fillStyle = '#ffffff';
      ctx.font = '700 64px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(label).toUpperCase(), canvas.width / 2, canvas.height / 2 + 4, canvas.width * 0.88);
    }
    tex.needsUpdate = true;
  }
  paint(iconUrl);
  const face = new THREE.Mesh(new THREE.PlaneGeometry(W, H), new THREE.MeshBasicMaterial({ map: tex, transparent: true }));
  face.position.z = 0.001;
  group.add(face);
  group.userData.repaint = (url) => paint(url); // the icons list can arrive after the scene starts
  return group;
}

export default function ArViewMindAR({ clientId, cardNumber: _ignoredLinkCardNumber }) {
  // Same as the Magic Camera: the card number in the link (printed on existing cards) is ignored; every card of this person is looked for.
  const linkCardNumber = undefined;
  // Same rule as the Magic Camera: a link for one card that is a look-alike of a better-ranked card of the same person opens that card.
  const [cardNumber, setCardNumber] = useState(undefined);
  const [cardResolved, setCardResolved] = useState(false);
  useEffect(() => {
    let live = true;
    setCardResolved(false);
    if (!linkCardNumber) { setCardNumber(undefined); setCardResolved(true); return undefined; }
    api.getPublicMagicCards()
      .then((all) => resolveLookAlikeCardNumber(clientId, linkCardNumber, all))
      .catch(() => linkCardNumber)
      .then((n) => { if (live) { setCardNumber(String(n)); setCardResolved(true); } });
    return () => { live = false; };
  }, [clientId, linkCardNumber]);

  const [profile, setProfile] = useState(null);
  const [layout, setLayout] = useState(null);
  const [icons, setIcons] = useState({});
  const [arComponents, setArComponents] = useState([]);
  const [loadError, setLoadError] = useState('');
  const [cameraError, setCameraError] = useState('');
  const [modelError, setModelError] = useState('');
  const [visible, setVisible] = useState(false);
  const [socialMenuOpen, setSocialMenuOpen] = useState(false);
  const [pillScreens, setPillScreens] = useState([]);
  const [prepText, setPrepText] = useState('Starting camera...'); // what the loading overlay says; '' once tracking is running

  const containerRef = useRef(null);
  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const controllerRef = useRef(null);
  const rafRef = useRef(null);
  const streamRef = useRef(null);
  const arContentVideoRef = useRef(null);
  const modelScreenRef = useRef(null);
  const pillLayoutRef = useRef([]);
  const iconsRef = useRef({});
  const tilesRef = useRef([]); // [{ key, group }] -- the 3D tiles, repainted when the icon images arrive
  const mixerRef = useRef(null); // AnimationMixer for the loaded model, if it has any clips
  const startedRef = useRef(false); // guards against double-start under StrictMode
  const gestureCleanupRef = useRef(null); // removes the drag-to-rotate listeners

  useEffect(() => {
    if (!cardResolved) return;
    Promise.all([api.getPublicProfile(clientId, cardNumber), api.getPublicArLayout(clientId, cardNumber)])
      .then(([p, l]) => {
        setProfile(p);
        setLayout(l);
      })
      .catch((err) => setLoadError(err.message));
    api
      .getPublicArIcons()
      .then(setIcons)
      .catch(() => setIcons({}));
    api
      .getAttributeDefinitions()
      .then((all) => setArComponents(all.filter((a) => a.arComponent)))
      .catch(() => {});
  }, [clientId, cardNumber, cardResolved]);

  iconsRef.current = icons; // the scene starts once and reads the latest icon list from here
  useEffect(() => {
    tilesRef.current.forEach(({ key, group }) => group.userData.repaint?.(icons?.[key] || null));
  }, [icons]);

  useEffect(() => {
    return () => cleanup();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function cleanup() {
    cancelAnimationFrame(rafRef.current);
    gestureCleanupRef.current?.();
    gestureCleanupRef.current = null;
    mixerRef.current?.stopAllAction();
    mixerRef.current = null;
    controllerRef.current?.stopProcessVideo();
    controllerRef.current?.dispose?.();
    streamRef.current?.getTracks().forEach((t) => t.stop());
    if (arContentVideoRef.current) {
      arContentVideoRef.current.pause();
      arContentVideoRef.current.src = '';
      arContentVideoRef.current = null;
    }
    controllerRef.current = null;
    streamRef.current = null;
  }

  const contactRows = [
    profile?.phone && { href: `tel:${profile.phone}` },
    profile?.publicEmail && { href: `mailto:${profile.publicEmail}` },
  ].filter(Boolean);
  const socialLinks = [
    profile?.instagramUrl && { key: 'instagram', label: 'Instagram', href: profile.instagramUrl },
    profile?.twitterUrl && { key: 'twitter', label: 'Twitter / X', href: profile.twitterUrl },
    profile?.whatsapp && { key: 'whatsapp', label: 'WhatsApp', href: `https://wa.me/${profile.whatsapp.replace(/\D/g, '')}` },
  ].filter(Boolean);
  // No Instagram/Twitter/WhatsApp set -- fall back to WhatsApp via the
  // registration phone number rather than leaving the Social icon a dead
  // end for a scanner (see ArView.jsx's own copy of this same fallback).
  if (socialLinks.length === 0 && profile?.phone) {
    socialLinks.push({ key: 'whatsapp', label: 'WhatsApp', href: `https://wa.me/${profile.phone.replace(/\D/g, '')}` });
  }
  const linkFor = {
    portfolio: profile?.portfolioUrl,
    // Falls back to the general Huntsworld site when this client hasn't
    // set their own listing link -- see ArView.jsx's own copy of this.
    huntsworld: profile?.huntsworldUrl || 'https://huntsworld.com/',
  };

  // Auto-starts as soon as profile+layout are loaded -- matches ArView.jsx's
  // own real behavior (no button, the camera just comes on), rather than
  // Mark 1's manual "Start test" button, which only existed for controlled
  // repeat testing.
  useEffect(() => {
    if (!profile || !layout || startedRef.current) return;
    startedRef.current = true;
    start().catch((err) => setLoadError(err.message || 'Could not start AR'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile, layout]);

  async function start() {
    // The camera comes on FIRST so the person sees themselves straight away, with a progress line over it while the tracking data is
    // prepared (this used to be a black screen for as long as that took).
    setPrepText('Starting camera...');
    let stream;
    try {
      // width/height `ideal` (not `exact`/`min`) -- still falls back
      // gracefully on a device that can't hit exactly 720p. Uncapped
      // before this, the browser was free to hand back its own default
      // -- often the camera's full native resolution -- which mind-ar's
      // Controller.processVideo then has to run full feature-tracking
      // against on EVERY frame, real per-frame CPU work that scales with
      // pixel count. A bigger frame directly means fewer tracking
      // updates per second, independent of any smoothing/threshold
      // tuning -- this is the actual lever for tracking UPDATE RATE, not
      // just render speed. 720p is still plenty of detail for feature
      // tracking at normal handheld distance.
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } },
      });
    } catch (err) {
      setCameraError(err.message);
      return;
    }
    streamRef.current = stream;
    const video = videoRef.current;
    video.srcObject = stream;
    await new Promise((resolve) => {
      video.onloadedmetadata = () => {
        video.setAttribute('width', video.videoWidth);
        video.setAttribute('height', video.videoHeight);
        resolve();
      };
    });
    await video.play();
    setPrepText('Preparing tracking data...');

    // Every card this client has gets its own tracking target, so the scan can tell WHICH card is in front of the camera and use that card's
    // own saved layout -- no ?card= needed in the link. A link that names a card (?card=N) keeps tracking just that one.
    const cardsData = [{ n: Number(cardNumber) || 1, qrCard: cardNumber, profile, layout }];
    if (!cardNumber) {
      try {
        const nums = await api.getPublicArCards(clientId);
        const others = (Array.isArray(nums) ? nums : []).filter((n) => n !== 1);
        const extra = await Promise.all(
          others.map((n) =>
            Promise.all([api.getPublicProfile(clientId, n, undefined, true), api.getPublicArLayout(clientId, n)])
              .then(([p, l]) => ({ n, qrCard: n, profile: p, layout: l }))
              .catch(() => null)
          )
        );
        extra.forEach((e) => { if (e && !e.profile?.paused) cardsData.push(e); });
        // Cards whose picture is the same as a better-ranked card of this person are not tracked separately (same rule as the Magic Camera).
        const dropped = await lookAlikeDroppedNumbers(clientId, await api.getPublicMagicCards().catch(() => []));
        if (dropped.size) {
          const keep = cardsData.filter((c) => !dropped.has(String(c.n)));
          if (keep.length) cardsData.splice(0, cardsData.length, ...keep);
        }
      } catch {
        // just the one card, as before
      }
    }
    const targetImgs = [];
    for (const c of cardsData) targetImgs.push(await buildArTargetImageEl(c.profile, c.layout, c.qrCard));

    // Compiling is the slowest step (seconds on a phone). The result only depends on the target pictures, so keep it and skip the work
    // next time the same card is opened.
    const prints = targetImgs.map(imageFingerprint);
    const cacheKey = prints.every(Boolean) ? buildCacheKey(prints, 'ar-view-v1') : null;
    let buffer = cacheKey ? await getCachedBuffer(cacheKey) : null;
    if (buffer) {
      setPrepText('Loading tracking data...');
    } else {
      const compiler = new Compiler();
      setPrepText('Compiling tracking data... 0%');
      await compiler.compileImageTargets(targetImgs, (percent) => setPrepText(`Compiling tracking data... ${Math.round(percent)}%`));
      buffer = compiler.exportData();
      if (cacheKey) setCachedBuffer(cacheKey, buffer).catch(() => {});
    }


    const canvas = canvasRef.current;
    // The canvas must have the CAMERA FRAME's own shape: the tracker's projection matrix is built for that frame, and the page shows the
    // video and this canvas both with object-fit: cover (crop to fill the screen). A screen-shaped canvas squeezed/stretched everything
    // that was drawn, which is why icons and the model landed away from where they were placed.
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
    // Capped at 2 -- uncapped, a phone reporting devicePixelRatio 3
    // rendered the WebGL buffer at 3x for no real visual gain, just extra
    // GPU fill-rate cost every frame competing with mind-ar's own
    // per-frame tracking work on the same device. 2 is the standard
    // "diminishing returns past here" cap.
    renderer.setPixelRatio(1);
    renderer.setSize(canvas.width, canvas.height, false);

    const scene = new THREE.Scene();
    scene.add(new THREE.AmbientLight(0xffffff, 1));
    const keyLight = new THREE.DirectionalLight(0xffffff, 1.4); // shading for the 3D model (flat image/video planes ignore it)
    keyLight.position.set(0.5, 1, 1);
    scene.add(keyLight);
    const camera = new THREE.PerspectiveCamera();
    camera.matrixAutoUpdate = false;

    const anchorGroup = new THREE.Group();
    anchorGroup.visible = false;
    anchorGroup.matrixAutoUpdate = false;
    scene.add(anchorGroup);

    const modelGroup = new THREE.Group();
    const videoGroup = new THREE.Group();
    anchorGroup.add(modelGroup, videoGroup);

    let postMatrix = new THREE.Matrix4();
    // buildPostMatrix scales local space by the tracked target's own real
    // pixel width (see its own comment + mind-ar's Controller.
    // addImageTargetsFromBuffer, which reports `dimensions` as the
    // compiled target image's real width/height in PIXELS -- hundreds of
    // units, e.g. 260-512, NOT a normalized 0-1 range). So a decomposed
    // world-space position here is ALSO in units of hundreds, not
    // fractions of 1 -- despite every threshold below being written and
    // documented as if 1.0 == the card's own width. Confirmed by logging
    // raw tracked positions on a real device: mind-ar was tracking
    // correctly the whole time, but a MAX_PLAUSIBLE_JUMP of ~0.15-0.35
    // is effectively ~0 next to real deltas of that magnitude, so every
    // update after the first lock got rejected as "implausible" forever
    // -- the actual bug behind both the "frozen in place" and "jumps
    // between a few fixed spots" reports. Fix: keep the threshold
    // constants as the FRACTIONS they were always meant to be, and scale
    // them by this (set once markerWidth is known, below) at the point
    // they're actually compared against a real position delta.
    let markerScale = 1;
    let activeIdx = 0; // which of the tracked cards is currently on screen (index into cardsData)
    const clock = new THREE.Clock();

    // ---- Pose smoothing --------------------------------------------------
    // mind-ar's own filterMinCF/filterBeta below already smooth the raw
    // homography, but what's left over after that (marginal viewing
    // angles, motion blur, brief partial occlusion of the card) still
    // showed up as visible shake/"hanging" once turned into a world
    // matrix and copied straight onto anchorGroup every update, since
    // there was previously no smoothing at all at that layer.
    //
    // ArView.jsx (the older QR-corner/POSIT tracking engine) already
    // solved exactly this problem for its own tracker: adaptive
    // blend-in (barely-moved deltas are almost certainly detection
    // noise and get damped hard; large deltas are real motion and get
    // tracked quickly), outlier rejection (an implausible one-frame
    // jump is more likely a bad read than the phone teleporting -- freeze
    // on the last good pose and give the next frame a chance to confirm),
    // and a short coast window so a single dropped frame doesn't flicker
    // content on/off. This ports that same proven strategy onto mind-ar's
    // decomposed world matrix (position/quaternion/scale) instead of
    // POSIT's rotation-matrix/translation-vector pair.
    const COAST_MS = 600; // keep the last-known pose rendered this long after tracking drops out, instead of flickering
    const POSE_SMOOTHING_MIN = 0.12; // blend-in per update when the pose barely moved (treat as noise, damp hard)
    // 0.95 -- nearly instant. Each tracker update closes 95% of the
    // remaining gap, so real card movement is resolved in 1-2 updates
    // (~33-66ms at mind-ar's ~30fps) -- below the threshold of human
    // motion perception. The earlier 0.75 left a visible multi-frame
    // "catching up" lag when moving the card.
    const POSE_SMOOTHING_MAX = 0.95; // blend-in per update when the pose moved a lot (treat as real motion, track it)
    // 0.015 -- narrowed from 0.0375. The previous value was wide enough
    // that small but REAL card movements still landed inside the heavy-
    // damping zone. 0.015 catches only genuine sub-pixel detection noise.
    const JITTER_TRANSLATION_THRESHOLD = 0.015; // below this frame-to-frame move = sub-pixel detection noise
    // 0.8 -- raised from 0.5. At normal handheld distance, even moderate
    // card movement between consecutive ~33ms tracker updates can exceed
    // 0.5, getting incorrectly rejected as "implausible" and freezing
    // the display. 0.8 accommodates brisk real-world movement.
    const MAX_PLAUSIBLE_JUMP = 0.8; // above this in one update = a bad read (motion blur/occlusion), not real movement
    const MIN_PLAUSIBLE_ROTATION_SIMILARITY = 0.5; // |quat dot| below this = a >~120 degree flip in one update -- also a bad read
    // 2 (was 3) -- at ~30fps that's only ~66ms of freeze before
    // self-healing, fast enough to be imperceptible.
    const MAX_CONSECUTIVE_REJECTS = 2;

    let smoothedPos = null; // THREE.Vector3 | null -- null means "no confirmed pose yet"
    let smoothedQuat = null;
    let smoothedScale = null;
    let dispPos = null; // the pose actually drawn, gliding toward smoothedPos every frame
    let dispQuat = null;
    let dispScale = null;
    let lastSeenAt = 0;
    let consecutiveRejects = 0;
    const rawMatrix = new THREE.Matrix4();
    const rawPos = new THREE.Vector3();
    const rawQuat = new THREE.Quaternion();
    const rawScale = new THREE.Vector3();

    const controller = new Controller({
      inputWidth: video.videoWidth,
      inputHeight: video.videoHeight,
      // mind-ar's own stock defaults (filterMinCF: 0.001, filterBeta:
      // 1000) produced a visible, persistent shake in earlier testing.
      // Mark 1's initial fix went aggressive on smoothing (0.0001/100),
      // which cured raw jitter but trades real responsiveness for it --
      // pushed too far, that reads as content "catching up" to the
      // correct orientation after a beat rather than staying glued,
      // which can look like drift depending on viewing angle even though
      // nothing is actually wrong with the underlying tracking. This is
      // a middle ground between stock and that aggressive tuning --
      // still meaningfully smoother than default, less laggy than
      // Mark 1's value. The pose-smoothing pass above is the second,
      // independent layer that further stabilizes whatever noise this
      // first layer still lets through.
      filterMinCF: 0.001,
      filterBeta: 1000,
      onUpdate: (data) => {
        if (data.type !== 'updateMatrix') return;
        const { worldMatrix } = data;
        if (worldMatrix === null) return; // no detection this update -- coast/expire is handled in renderLoop below, don't touch the smoothed pose
        if (data.targetIndex !== activeIdx && cardsData[data.targetIndex]) switchTo(data.targetIndex); // a different card came into view
        rawMatrix.fromArray(worldMatrix).multiply(postMatrix);
        rawMatrix.decompose(rawPos, rawQuat, rawScale);

        if (smoothedPos) {
          const jumpDist = smoothedPos.distanceTo(rawPos);
          const rotationSimilarity = Math.abs(smoothedQuat.dot(rawQuat));
          // Threshold constants are fractions of card width -- scale by
          // markerScale to compare against a real (hundreds-of-units)
          // position delta. See markerScale's own comment above.
          const implausible = jumpDist > MAX_PLAUSIBLE_JUMP * markerScale || rotationSimilarity < MIN_PLAUSIBLE_ROTATION_SIMILARITY;
          if (implausible && consecutiveRejects < MAX_CONSECUTIVE_REJECTS) {
            // Implausible one-update jump -- freeze on the last good
            // pose rather than snap to a probably-bad reading; the next
            // update gets another chance to confirm before anything moves.
            // Only up to MAX_CONSECUTIVE_REJECTS times in a row, though --
            // see that constant's own comment for why this can't just
            // keep rejecting forever.
            consecutiveRejects++;
            lastSeenAt = performance.now();
            return;
          }
          consecutiveRejects = 0;
          const t = Math.min(1, jumpDist / (JITTER_TRANSLATION_THRESHOLD * markerScale));
          const alpha = POSE_SMOOTHING_MIN + (POSE_SMOOTHING_MAX - POSE_SMOOTHING_MIN) * t;
          smoothedPos.lerp(rawPos, alpha);
          smoothedQuat.slerp(rawQuat, alpha);
          smoothedScale.lerp(rawScale, alpha);
        } else {
          // First confirmed pose (or the first one after a real loss,
          // see the expiry branch in renderLoop) -- snap straight to it
          // instead of blending in from nothing.
          smoothedPos = rawPos.clone();
          smoothedQuat = rawQuat.clone();
          smoothedScale = rawScale.clone();
        }
        // The tracker reports ~30 times a second. The pose it settles on is only a TARGET here; renderLoop glides the shown pose toward it
        // every frame (60fps), which hides the small stepping that read as shaking.
        lastSeenAt = performance.now();
      },
    });
    controllerRef.current = controller;

    const { dimensions } = controller.addImageTargetsFromBuffer(buffer);
    postMatrix = buildPostMatrix(dimensions[0][0], dimensions[0][1]);
    markerScale = dimensions[0][0];

    camera.projectionMatrix.fromArray(controller.getProjectionMatrix());
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();

    // Builds everything that sits on the card (3D model, ad video, tiles) from ONE card's own profile + saved layout. Called for the first
    // card at start and again whenever the scan recognises a different card.
    let contentToken = 0;
    const buildContent = (idx) => {
      const token = ++contentToken;
      const { profile, layout } = cardsData[idx];
      const [markerWidth, markerHeight] = dimensions[idx];
      modelGroup.clear();
      modelGroup.rotation.set(0, 0, 0); // drop the previous card's hand-turned view
      modelGroup.scale.set(1, 1, 1);
      videoGroup.clear();
      tilesRef.current.forEach(({ group }) => anchorGroup.remove(group));
      mixerRef.current?.stopAllAction();
      mixerRef.current = null;
      if (arContentVideoRef.current) {
        arContentVideoRef.current.pause();
        arContentVideoRef.current.src = '';
        arContentVideoRef.current = null;
      }
    const [mlx, mly, mlz] = layoutPctToLocal(layout.model || { x: 50, y: 50 }, markerWidth, markerHeight);
    modelGroup.position.set(mlx, mly, mlz);
    const [vlx, vly, vlz] = layoutPctToLocal(layout.video || { x: 50, y: -42 }, markerWidth, markerHeight);
    videoGroup.position.set(vlx, vly, vlz);

    // Fractions of the card's own width -- shared with arProjection.js
    // (used by ArScanPreview.jsx, the editor's live "Scan preview") so a
    // saved layout renders at the same relative size here as it did while
    // editing. This engine tracks the whole card rather than the QR
    // corner, so it can't reuse that file's position math (layoutPctToLocal
    // above is the whole-card equivalent), but "how wide is the banner
    // relative to the card" is true regardless of coordinate frame -- these
    // used to be separately hardcoded here (at 0.25, vs. the true 0.15 for
    // the banner), which is exactly why the banner rendered visibly larger
    // on a real scan than the editor's own preview showed it.
    const MODEL_BASE_W = MODEL_IMAGE_BASE_FRACTION;
    if (profile.arModelUrl) {
      if (profile.arModelType === 'image') {
        new THREE.TextureLoader().load(
          profile.arModelUrl,
          (tex) => {
            if (token !== contentToken) return;
            const aspect = tex.image.width / tex.image.height;
            const mesh = new THREE.Mesh(
              new THREE.PlaneGeometry(MODEL_BASE_W, MODEL_BASE_W / aspect),
              new THREE.MeshBasicMaterial({ map: tex, transparent: true, side: THREE.DoubleSide })
            );
            applyTransform(mesh, layout.modelRotationX, layout.modelRotationY, layout.modelRotationZ, layout.modelScale);
            modelGroup.add(mesh);
          },
          undefined,
          (err) => setModelError(`Could not load the 3D model image: ${err.message || err}`)
        );
      } else {
        const onModelLoaded = (scene, animations) => {
          if (token !== contentToken) return;
          const box = new THREE.Box3().setFromObject(scene);
          const size = new THREE.Vector3();
          box.getSize(size);
          const maxDim = Math.max(size.x, size.y, size.z) || 1;
          const autoFit = MODEL_BASE_W / maxDim;
          scene.scale.setScalar(autoFit * (layout.modelScale ?? 1));
          applyTransform(scene, layout.modelRotationX, layout.modelRotationY, layout.modelRotationZ, null);
          modelGroup.add(scene);
          // Play any baked-in animation -- driven every frame from
          // renderLoop below via the shared clock.
          if (animations?.length) {
            const mixer = new THREE.AnimationMixer(scene);
            mixer.clipAction(animations[0]).play();
            mixerRef.current = mixer;
          }
        };
        const onModelError = (err) => setModelError(`Could not load the 3D model: ${err.message || err}`);

        if (profile.arModelType === 'fbx') {
          new FBXLoader().load(profile.arModelUrl, (fbx) => onModelLoaded(fbx, fbx.animations), undefined, onModelError);
        } else {
          new GLTFLoader().load(profile.arModelUrl, (gltf) => onModelLoaded(gltf.scene, gltf.animations), undefined, onModelError);
        }
      }
    }

    // No profile-photo fallback here -- see the matching note in ArView.jsx.
    const bannerUrl = profile.arBannerUrl || profile.arVideoUrl;
    const bannerType = profile.arBannerUrl ? profile.arBannerType : profile.arVideoUrl ? 'video' : null;
    const resolvedBannerUrl = bannerUrl;
    const VIDEO_BASE_W = VIDEO_BASE_FRACTION; // see the MODEL_BASE_W comment above -- shared with arProjection.js, not hardcoded
    const VIDEO_BASE_H = VIDEO_BASE_W / cardAspectFor(profile.cardShape); // shaped like the client's actual purchased card, not always landscape
    if (resolvedBannerUrl) {
      const addPlane = (texture) => {
      if (token !== contentToken) return;
        const geometry = new THREE.PlaneGeometry(VIDEO_BASE_W, VIDEO_BASE_H);
        const material = new THREE.MeshBasicMaterial({ map: texture, transparent: true, side: THREE.DoubleSide });
        const mesh = new THREE.Mesh(geometry, material);
        mesh.scale.set(layout.videoScaleX ?? 1, layout.videoScaleY ?? 1, 1);
        applyTransform(mesh, layout.videoRotationX, layout.videoRotationY, layout.videoRotationZ, null);
        videoGroup.add(mesh);
      };
      if (bannerType === 'video') {
        const v = document.createElement('video');
        v.crossOrigin = 'anonymous';
        v.muted = true;
        v.loop = true;
        v.playsInline = true;
        v.src = resolvedBannerUrl;
        arContentVideoRef.current = v;
        v.play()
          .then(() => addPlane(new THREE.VideoTexture(v)))
          .catch((err) => {
            if (token !== contentToken) return; // replaced by another card's content meanwhile -- not a real failure
            setModelError(`Could not play the AR video: ${err.message}`);
          });
      } else {
        new THREE.TextureLoader().load(resolvedBannerUrl, addPlane, undefined, (err) =>
          setModelError(`Could not load the AR banner image: ${err.message || err}`)
        );
      }
    }

    const pillDefs = [
      ...ELEMENTS.map((el) => ({ id: el.key, pos: layout[el.key] })),
      ...arComponents.map((c) => ({ id: `custom:${c.key}`, pos: layout.customElements?.[c.key] || { x: 50, y: 50, z: 0, scale: 1 } })), // a new icon nobody has moved yet sits where the editor shows it: the middle
    ].filter((p) => p.pos);
    pillLayoutRef.current = pillDefs.map((p) => ({
      id: p.id,
      local: new THREE.Vector3(...layoutPctToLocal(p.pos, markerWidth, markerHeight)),
    }));

    // One 3D tile per button this client actually has a value for (same rule as the tap targets below).
    tilesRef.current = [];
    pillDefs.forEach((p) => {
      let key = p.id;
      let label;
      let color;
      if (p.id.startsWith('custom:')) {
        key = p.id.slice('custom:'.length);
        const def = arComponents.find((c) => c.key === key);
        if (!def || !arLinkValue(profile, key)) return;
        label = def.label || key;
        color = '#22d3ee';
      } else {
        const el = ELEMENTS.find((e) => e.key === p.id);
        if (!el) return;
        const has = p.id === 'social' ? socialLinks.length > 0 : p.id === 'contact' ? Boolean(contactRows[0]?.href) : Boolean(linkFor[p.id]);
        if (!has) return;
        label = el.label;
        color = el.color;
      }
      const tile = makeTile(label, color, iconsRef.current?.[key] || null);
      const [tx, ty, tz] = layoutPctToLocal(p.pos, markerWidth, markerHeight);
      tile.position.set(tx, ty, tz + 0.03);
      tile.scale.setScalar(p.pos.scale ?? 1);
      anchorGroup.add(tile);
      tilesRef.current.push({ key, group: tile });
    });

    };
    const switchTo = (idx) => {
      activeIdx = idx;
      postMatrix = buildPostMatrix(dimensions[idx][0], dimensions[idx][1]);
      markerScale = dimensions[idx][0];
      smoothedPos = null; smoothedQuat = null; smoothedScale = null;
      dispPos = null; dispQuat = null; dispScale = null;
      consecutiveRejects = 0;
      buildContent(idx);
      setProfile(cardsData[idx].profile);
      setLayout(cardsData[idx].layout);
    };
    buildContent(0);

    // ---- Touch / mouse interaction with the 3D model ----
    // Drag on (or near) the model to turn it, pinch with two fingers to resize it. Taps on the icon tiles are left alone, and so is
    // everything that is not near the model, so the camera view is not hijacked.
    const modelScreen = { x: -9999, y: -9999 };
    modelScreenRef.current = modelScreen;
    const pts = new Map();
    const host = containerRef.current;
    const onDown = (e) => {
      if (e.target.closest?.('a,button')) return;
      if (!anchorGroup.visible) return;
      if (pts.size === 0 && Math.hypot(e.clientX - modelScreen.x, e.clientY - modelScreen.y) > 120) return;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      host.setPointerCapture?.(e.pointerId);
    };
    const onMove = (e) => {
      const p = pts.get(e.pointerId);
      if (!p) return;
      if (pts.size === 1) {
        modelGroup.rotation.y += (e.clientX - p.x) * 0.012;
        modelGroup.rotation.x += (e.clientY - p.y) * 0.012;
      } else if (pts.size === 2) {
        const other = [...pts.entries()].find(([id]) => id !== e.pointerId)?.[1];
        if (other) {
          const before = Math.hypot(p.x - other.x, p.y - other.y) || 1;
          const after = Math.hypot(e.clientX - other.x, e.clientY - other.y) || 1;
          const next = Math.min(4, Math.max(0.3, modelGroup.scale.x * (after / before)));
          modelGroup.scale.setScalar(next);
        }
      }
      p.x = e.clientX;
      p.y = e.clientY;
    };
    const onUp = (e) => { pts.delete(e.pointerId); };
    host.addEventListener('pointerdown', onDown);
    host.addEventListener('pointermove', onMove);
    host.addEventListener('pointerup', onUp);
    host.addEventListener('pointercancel', onUp);
    gestureCleanupRef.current = () => {
      host.removeEventListener('pointerdown', onDown);
      host.removeEventListener('pointermove', onMove);
      host.removeEventListener('pointerup', onUp);
      host.removeEventListener('pointercancel', onUp);
    };

    controller.dummyRun(video);
    controller.processVideo(video);

    const ndcHelper = new THREE.Vector3();
    const worldHelper = new THREE.Vector3();
    const centerHelper = new THREE.Vector3();
    function renderLoop() {
      // Coast through brief tracking dropouts (a frame or two of noise/
      // occlusion) instead of hiding content the instant one update comes
      // back empty -- same COAST_MS affordance as ArView.jsx's own coast
      // timer, just driven from the render loop's real clock instead of a
      // separate setInterval, since this loop already runs continuously.
      const tracked = Boolean(smoothedPos) && performance.now() - lastSeenAt <= COAST_MS;
      if (smoothedPos) {
        if (!dispPos) {
          // First lock (or the first after a real loss): show the pose at once rather than sliding in from nowhere.
          dispPos = smoothedPos.clone(); dispQuat = smoothedQuat.clone(); dispScale = smoothedScale.clone();
        } else {
          const gap = dispPos.distanceTo(smoothedPos) / (markerScale || 1);
          const a = Math.min(0.85, 0.25 + gap * 4); // small gaps glide gently, big moves are followed quickly
          dispPos.lerp(smoothedPos, a); dispQuat.slerp(smoothedQuat, a); dispScale.lerp(smoothedScale, a);
        }
        anchorGroup.matrix.compose(dispPos, dispQuat, dispScale);
      }
      if (tracked !== anchorGroup.visible) {
        anchorGroup.visible = tracked;
        setVisible(tracked);
      }
      if (!tracked && smoothedPos) {
        // Actually lost (past the coast window), not just a brief gap --
        // drop the smoothed pose too, so re-acquiring later snaps to the
        // fresh reading instead of slowly blending in from a stale one.
        smoothedPos = null;
        smoothedQuat = null;
        smoothedScale = null;
        dispPos = null; dispQuat = null; dispScale = null;
        consecutiveRejects = 0;
      }

      mixerRef.current?.update(clock.getDelta());
      renderer.render(scene, camera);
      if (anchorGroup.visible) {
        const cw = window.innerWidth;
        const ch = window.innerHeight;
        // NDC covers the whole camera frame; the screen shows it cropped (object-fit: cover), so map through the same crop.
        const vw = canvas.width || cw;
        const vh = canvas.height || ch;
        const cover = Math.max(cw / vw, ch / vh);
        centerHelper.set(0, 0, 0).applyMatrix4(anchorGroup.matrix);
        const centerDist = centerHelper.length();
        const project = (v) => {
          worldHelper.copy(v).applyMatrix4(anchorGroup.matrix);
          const depthScale = Math.max(0.4, Math.min(2.5, centerDist / (worldHelper.length() || 1))); // nearer = bigger, like a real 3D object
          ndcHelper.copy(worldHelper).project(camera);
          const px = ((ndcHelper.x + 1) / 2) * vw;
          const py = ((1 - ndcHelper.y) / 2) * vh;
          return { x: cw / 2 + (px - vw / 2) * cover, y: ch / 2 + (py - vh / 2) * cover, z: ndcHelper.z, depthScale };
        };
        const next = pillLayoutRef.current.map(({ id, local }) => {
          const p = project(local);
          return { id, x: p.x, y: p.y, visible: p.z <= 1, depth: p.depthScale };
        });
        setPillScreens(next);
        const m = project(modelGroup.position);
        modelScreen.x = m.x;
        modelScreen.y = m.y;
      }
      rafRef.current = requestAnimationFrame(renderLoop);
    }
    renderLoop();
    setPrepText('');
  }

  function applyTransform(obj, rotX, rotY, rotZ, scaleOverride) {
    if (scaleOverride != null) obj.scale.setScalar(scaleOverride);
    obj.rotation.order = 'YXZ';
    obj.rotation.set(THREE.MathUtils.degToRad(rotX ?? 0), THREE.MathUtils.degToRad(rotY ?? 0), THREE.MathUtils.degToRad(rotZ ?? 0));
  }

  const buttonTheme = themeOf('classic');
  const iconTheme = isIconTheme(buttonTheme);

  function pillContent(el, iconUrl, kind, href) {
    if (iconTheme) return <ThemedPill theme={buttonTheme} kind={kind || el.key} label={el.label} href={href} scale={1.4} />;
    return (
      <div
        style={
          iconUrl
            ? { width: 64, height: 64, borderRadius: '50%', background: el.color, display: 'flex', alignItems: 'center', justifyContent: 'center', boxShadow: '0 4px 14px rgba(0,0,0,0.4)' }
            : { background: el.color, color: '#fff', padding: '12px 18px', borderRadius: 999, fontSize: 14, fontWeight: 700, whiteSpace: 'nowrap', boxShadow: '0 4px 14px rgba(0,0,0,0.4)' }
        }
      >
        {iconUrl ? <img src={iconUrl} alt={el.label} style={{ width: '60%', height: '60%', objectFit: 'contain' }} /> : el.label}
      </div>
    );
  }

  return (
    <div ref={containerRef} style={{ position: 'fixed', inset: 0, background: '#000', overflow: 'hidden', touchAction: 'none' }}>
      {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
      <video ref={videoRef} muted playsInline style={{ position: 'fixed', inset: 0, width: '100%', height: '100%', objectFit: 'cover' }} />
      <canvas
        ref={canvasRef}
        style={{ position: 'fixed', inset: 0, width: '100%', height: '100%', objectFit: 'cover', pointerEvents: 'none', transition: 'opacity 150ms', opacity: visible ? 1 : 0 }}
      />

      {loadError && (
        <div style={{ position: 'fixed', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24, color: '#fff', textAlign: 'center', zIndex: 30 }}>
          <p style={{ maxWidth: 320 }}>{loadError}</p>
          <button onClick={() => window.location.reload()} style={{ width: 'auto' }}>
            Try again
          </button>
          <Link to={`/c/${clientId}`} style={{ color: 'var(--holo-cyan, #5eead4)' }}>
            View the normal profile instead
          </Link>
        </div>
      )}

      {cameraError && !loadError && (
        <div style={{ position: 'fixed', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24, color: '#fff', textAlign: 'center', zIndex: 30 }}>
          <p style={{ maxWidth: 320 }}>Camera access is needed for AR: {cameraError}</p>
          <button onClick={() => window.location.reload()} style={{ width: 'auto' }}>
            Try again
          </button>
          <Link to={`/c/${clientId}`} style={{ color: 'var(--holo-cyan, #5eead4)' }}>
            View the normal profile instead
          </Link>
        </div>
      )}

      {modelError && (
        <div style={{ position: 'fixed', top: 16, left: '50%', transform: 'translateX(-50%)', background: 'rgba(180,30,30,0.85)', color: '#fff', padding: '8px 14px', borderRadius: 8, fontSize: 12, maxWidth: '85vw', zIndex: 15 }}>
          {modelError}
        </div>
      )}

      {prepText && !cameraError && !loadError && (
        <div style={{ position: 'fixed', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 14, background: 'rgba(0,0,0,0.35)', color: '#fff', zIndex: 12, pointerEvents: 'none' }}>
          <style>{'@keyframes arSpin { to { transform: rotate(360deg); } }'}</style>
          <div style={{ width: 64, height: 64, borderRadius: '50%', border: '4px solid rgba(255,255,255,0.25)', borderTopColor: '#fff', animation: 'arSpin 0.9s linear infinite' }} />
          <div style={{ fontSize: 14, fontWeight: 600, textShadow: '0 1px 4px rgba(0,0,0,0.7)' }}>{prepText}</div>
        </div>
      )}

      {!prepText && !visible && !cameraError && !loadError && (
        <div style={{ position: 'fixed', bottom: 40, left: '50%', transform: 'translateX(-50%)', background: 'rgba(0,0,0,0.6)', color: '#fff', padding: '10px 18px', borderRadius: 999, fontSize: 13, fontWeight: 600, textAlign: 'center', zIndex: 10 }}>
          Point your camera at the HuntsTAG QR code
        </div>
      )}

      {visible &&
        pillScreens.map((s) => {
          if (!s.visible) return null;
          const pillPos = s.id.startsWith('custom:') ? layout.customElements?.[s.id.slice('custom:'.length)] || { scale: 1 } : layout[s.id];
          const style = { position: 'fixed', left: 0, top: 0, transform: `translate3d(${s.x}px, ${s.y}px, 0) translate(-50%, -50%) scale(${(pillPos?.scale ?? 1) * (s.depth ?? 1)})`, willChange: 'transform' };
          if (s.id.startsWith('custom:')) {
            const key = s.id.slice('custom:'.length);
            const def = arComponents.find((c) => c.key === key);
            if (!def) return null;
            const href = arLinkValue(profile, key);
            // No value filled in for this admin-defined AR link -- don't
            // show a dead pill for it.
            if (!href) return null;
            const el = { label: def.label || key, color: '#22d3ee' };
            const content = <div style={{ opacity: 0 }}>{pillContent(el, icons?.[key], 'custom', href)}</div>; // the 3D tile is what you see; this is its tap target
            return (
              <div key={s.id} style={style}>
                {href ? (
                  <a href={href} target="_blank" rel="noopener noreferrer" style={{ display: 'block' }}>
                    {content}
                  </a>
                ) : (
                  content
                )}
              </div>
            );
          }

          const el = ELEMENTS.find((e) => e.key === s.id);
          if (!el) return null;
          const iconUrl = icons?.[el.key];
          const isSocial = el.key === 'social';
          const href = el.key === 'contact' ? contactRows[0]?.href : linkFor[el.key] || undefined;
          // Nothing filled in for this built-in slot -- skip the dead
          // pill entirely (same rule as the custom: branch above).
          if (isSocial ? !socialLinks.length : !href) return null;
          const content = <div style={{ opacity: 0 }}>{pillContent(el, iconUrl)}</div>; // the 3D tile is what you see; this is its tap target

          return (
            <div key={s.id} style={style}>
              {isSocial && iconTheme ? (
                <ThemedSocial theme={buttonTheme} socialLinks={socialLinks} scale={1.4} />
              ) : isSocial ? (
                <div style={{ position: 'relative' }}>
                  <button onClick={() => setSocialMenuOpen((v) => !v)} disabled={!socialLinks.length} style={{ display: 'block', width: 'auto', padding: 0, border: 'none', background: 'transparent' }}>
                    {content}
                  </button>
                  {socialMenuOpen && socialLinks.length > 0 && (
                    <div style={{ position: 'absolute', top: '100%', left: '50%', transform: 'translateX(-50%)', marginTop: 6, background: '#171717', borderRadius: 10, overflow: 'hidden', boxShadow: '0 6px 20px rgba(0,0,0,0.5)', minWidth: 140, zIndex: 5 }}>
                      {socialLinks.map((soc) => (
                        <a key={soc.key} href={soc.href} target="_blank" rel="noopener noreferrer" onClick={() => setSocialMenuOpen(false)} style={{ display: 'block', padding: '10px 14px', color: '#fff', fontSize: 12, fontWeight: 600, textDecoration: 'none', whiteSpace: 'nowrap' }}>
                          {soc.label}
                        </a>
                      ))}
                    </div>
                  )}
                </div>
              ) : href ? (
                <a href={href} target="_blank" rel="noopener noreferrer" style={{ display: 'block' }}>
                  {content}
                </a>
              ) : (
                content
              )}
            </div>
          );
        })}

      {visible && profile?.arModelUrl && (
        <div style={{ position: 'fixed', bottom: 24, left: '50%', transform: 'translateX(-50%)', background: 'rgba(0,0,0,0.55)', color: '#fff', padding: '6px 14px', borderRadius: 999, fontSize: 12, zIndex: 10, pointerEvents: 'none' }}>
          Drag the 3D model to turn it · pinch to resize
        </div>
      )}

      <Link
        to={`/c/${clientId}`}
        style={{ position: 'fixed', top: 16, left: 16, zIndex: 20, width: 36, height: 36, borderRadius: '50%', background: 'rgba(0,0,0,0.55)', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 18, textDecoration: 'none' }}
        aria-label="Close AR view"
      >
        ✕
      </Link>
    </div>
  );
}
