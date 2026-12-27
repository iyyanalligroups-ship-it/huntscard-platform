const express = require('express');
const mongoose = require('mongoose');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const multer = require('multer');
const { safeExt } = require('../utils/upload');
const { stringEq } = require('../utils/indexedQuery');
const { checkLink, checkLinkFields } = require('../utils/safeUrl');
const bcrypt = require('bcryptjs');
const { nanoid } = require('nanoid');
const Razorpay = require('razorpay');
const { requireAuth } = require('../middleware/auth');
const { diffFields, noteChanges } = require('../utils/activityLog');
const Client = require('../models/Client');
const TapLog = require('../models/TapLog');
const { isMagicButtonTheme } = require('../utils/magicThemes');
const MagicBusinessCard = require('../models/MagicBusinessCard');
const CardRequest = require('../models/CardRequest');
const CardPlan = require('../models/CardPlan');
const Card = require('../models/Card');
const createCardsForPurchase = require('../utils/createCardsForPurchase');
const AttributeDefinition = require('../models/AttributeDefinition');
const MagicArt = require('../models/MagicArt');
const StreetArt = require('../models/StreetArt');
const MagicPosterOrder = require('../models/MagicPosterOrder');
const ClientAddress = require('../models/ClientAddress');
const SiteSetting = require('../models/SiteSetting');
const DeliveryLaneRate = require('../models/DeliveryLaneRate');
const { laneForState, DEFAULT_LANE_RATES, computeDeliveryAmount, DEFAULT_POSTER_WEIGHT_GRAMS } = require('../utils/deliveryRates');
const { MAX_MAGIC_POSTER_ITEM_QUANTITY, pieceWeightGrams, resolveDeliveryFee, loadPosterPieces } = require('../utils/deliveryQuote');
const { getChargeAmount, getMagicArtChargeAmount, computeMagicPosterTotals } = require('../utils/pricing');
const { buildInvoicePdf, normalizeCardInvoiceOrder } = require('../utils/invoice');
const { sendEmail } = require('../utils/email');
const { publicEmailVerificationEmail } = require('../utils/emailTemplates');
const { getGlobalMagicLayoutDefault, mergeMagicLayout } = require('../utils/magicLayout');
const { buildVariantMap, resolveCardVariant } = require('../utils/cardVariant');
const { nextOrderNumber } = require('../utils/orderNumber');

const router = express.Router();
const PUBLIC_EMAIL_OTP_TTL_MS = 10 * 60 * 1000;
const PUBLIC_EMAIL_OTP_MAX_ATTEMPTS = 5;
const PUBLIC_EMAIL_OTP_RESEND_COOLDOWN_MS = 45 * 1000;

// Only construct the Razorpay client if keys are actually set -- lets the
// rest of the app run fine before you've configured payments, and gives a
// clear error (not a crash) if someone hits the payment routes too early.
function getRazorpay() {
  if (!process.env.RAZORPAY_KEY_ID || !process.env.RAZORPAY_KEY_SECRET) {
    return null;
  }
  return require('../utils/outbound').withRazorpayTimeout(new Razorpay({
    key_id: process.env.RAZORPAY_KEY_ID,
    key_secret: process.env.RAZORPAY_KEY_SECRET,
  }));
}

// Multiple cards per purchase = multiple PHYSICAL copies of the same
// profile (spare cards), not separate accounts -- so this only ever
// multiplies the amount charged and the count admin needs to encode, it
// never changes how many Client documents get created. Capped well below
// anything a real bulk order would need, just to keep a typo (or an
// abusive request) from creating a runaway Razorpay order.
const MAX_CARD_QUANTITY = 20;
function parseQuantity(raw) {
  const n = parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.min(n, MAX_CARD_QUANTITY);
}

// Multiple variants of the SAME plan in one order (e.g. 1x "White Night"
// + 1x "Revenge Red") -- only used for plans that actually have variants;
// a plan with none keeps using the plain `quantity` field above
// unchanged. Each entry's own quantity is clamped the same way a single
// order's quantity already is, and the SUM is capped too (two entries of
// 15 each would each individually pass parseQuantity's own cap but still
// total 30). Returns null on anything invalid -- an unknown variantId, no
// entries at all, or a total over the cap -- so the caller can reject the
// whole order rather than silently drop/clamp it into something the
// buyer didn't actually ask for.
function parseVariantBreakdown(raw, plan) {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const validIds = new Set(plan.variants.map((v) => v._id.toString()));
  const breakdown = [];
  let total = 0;
  for (const entry of raw) {
    const variantId = String(entry?.variantId || '');
    if (!validIds.has(variantId)) return null;
    const qty = parseQuantity(entry?.quantity);
    breakdown.push({ variantId, quantity: qty });
    total += qty;
  }
  if (total > MAX_CARD_QUANTITY) return null;
  return { breakdown, total };
}

// Creates one Card doc per physical unit actually paid for -- expands
// variantBreakdown (one entry per style, each with its own quantity) into
// individual cards, or falls back to `quantity` cards with no variant for a
// plan that doesn't have any. cardNumber continues from whatever's already
// highest for this client, so a repeat purchase appends new numbers rather
// than colliding with cards an earlier purchase already created.
// Moved to utils/createCardsForPurchase.js so routes/coupon.js's free-claim
// path can create the same kind of Card record -- see that file's comment.

// ---------------------------------------------------------------------
// Photo upload -- stored on local disk under backend/uploads/photos,
// served statically (see server.js). This is the actual "upload a file"
// version photoUrl was designed to be swapped out for -- clients no
// longer need to paste a link to an already-hosted image.
// ---------------------------------------------------------------------

const ALLOWED_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

const PHOTOS_DIR = path.join(__dirname, '..', 'uploads', 'photos');
const BANNERS_DIR = path.join(__dirname, '..', 'uploads', 'banners');
const AR_MODELS_DIR = path.join(__dirname, '..', 'uploads', 'ar-models');
const AR_BANNERS_DIR = path.join(__dirname, '..', 'uploads', 'ar-banners');
const LOGOS_DIR = path.join(__dirname, '..', 'uploads', 'logos');
// multer does NOT create destination directories -- make sure both exist
// so a fresh clone doesn't 500 on first upload. Note: uploads/ar-videos/
// (legacy) isn't created here anymore since nothing writes to it, but any
// files already there keep being served fine by server.js's static
// /uploads mount regardless.
fs.mkdirSync(PHOTOS_DIR, { recursive: true });
fs.mkdirSync(BANNERS_DIR, { recursive: true });
fs.mkdirSync(AR_MODELS_DIR, { recursive: true });
fs.mkdirSync(AR_BANNERS_DIR, { recursive: true });
fs.mkdirSync(LOGOS_DIR, { recursive: true });

function makeStorage(dir) {
  return multer.diskStorage({
    destination: dir,
    filename: (req, file, cb) => {
      // Unique filename per upload -- clientId + random suffix, so a
      // re-upload doesn't collide with (or silently overwrite in a way
      // that could race with) an in-flight request for the old one.
      const ext = safeExt(file);
      const unique = crypto.randomBytes(6).toString('hex');
      cb(null, `${req.user.clientId}-${unique}${ext}`);
    },
  });
}

const imageFileFilter = (req, file, cb) => {
  if (!ALLOWED_MIME_TYPES.includes(file.mimetype)) {
    return cb(new Error('Only JPEG, PNG, or WEBP images are allowed'));
  }
  cb(null, true);
};

const upload = multer({
  storage: makeStorage(PHOTOS_DIR),
  limits: { fileSize: 5 * 1024 * 1024 }, // 5MB
  fileFilter: imageFileFilter,
});

const bannerUpload = multer({
  storage: makeStorage(BANNERS_DIR),
  limits: { fileSize: 5 * 1024 * 1024 }, // 5MB
  fileFilter: imageFileFilter,
});

const logoUpload = multer({
  storage: makeStorage(LOGOS_DIR),
  limits: { fileSize: 5 * 1024 * 1024 }, // 5MB
  fileFilter: imageFileFilter,
});

// Green-screen AR video mimetypes -- much larger than the image limits
// above (even a short 10-15s clip easily runs 20-50MB), reused below by
// the combined banner filter since it accepts video as one of two options.
const ALLOWED_VIDEO_MIME_TYPES = ['video/mp4', 'video/quicktime']; // .mp4, .mov -- matches ViroVideo's supported formats

// "HuntsAR World Banner" -- one upload slot accepting EITHER a video or a
// still image (client picks whichever they have); arBannerType records
// which one this actually was, set from the file's own mimetype below.
// Ceiling matches the video limit -- an image is always well under that
// anyway, no need for two separate size limits.
const arBannerFileFilter = (req, file, cb) => {
  if (!ALLOWED_MIME_TYPES.includes(file.mimetype) && !ALLOWED_VIDEO_MIME_TYPES.includes(file.mimetype)) {
    return cb(new Error('Only JPEG, PNG, WEBP images or MP4/MOV videos are allowed'));
  }
  cb(null, true);
};
const arBannerUpload = multer({
  storage: makeStorage(AR_BANNERS_DIR),
  limits: { fileSize: 80 * 1024 * 1024 }, // 80MB
  fileFilter: arBannerFileFilter,
});

// "3D Model" slot -- a real .glb or .fbx model OR a flat cutout image
// (arModelType records which, set below from whichever check matched).
// .glb/.fbx are gated on file EXTENSION, not mimetype -- unlike images,
// browsers/OSes are inconsistent about what (if any) MIME type they
// report for 3D model files, so mimetype sniffing here would reject
// legitimate files as often as it'd catch bad ones. Images use the
// normal mimetype check, same as every other image upload in this file.
const MODEL_EXTENSIONS = ['.glb', '.fbx'];
const glbOrImageFileFilter = (req, file, cb) => {
  const isModel = MODEL_EXTENSIONS.includes(path.extname(file.originalname).toLowerCase());
  const isImage = ALLOWED_MIME_TYPES.includes(file.mimetype);
  if (!isModel && !isImage) {
    return cb(new Error('Only .glb/.fbx 3D model files or JPEG/PNG/WEBP images are allowed'));
  }
  cb(null, true);
};
const arModelUpload = multer({
  storage: makeStorage(AR_MODELS_DIR),
  limits: { fileSize: 50 * 1024 * 1024 }, // 50MB -- GLBs/FBXs vary a lot with texture complexity
  fileFilter: glbOrImageFileFilter,
});

// Multer's own message for an oversize file is just "File too large" --
// no mention of what the actual limit was, which isn't actionable for the
// person hitting it. Swap in the real limit for that one case; every other
// multer/fileFilter error (bad mimetype, etc.) already carries a clear
// message of its own, so those pass through unchanged.
function uploadErrorMessage(err, maxSizeLabel) {
  if (err.code === 'LIMIT_FILE_SIZE') return `File is too large -- max ${maxSizeLabel}.`;
  return err.message;
}

// Used as route middleware: turns a multer error (oversize / wrong type) into a clear 400
// instead of letting it fall through to the global handler's "Internal server error".
function uploadGuard(middleware, maxSizeLabel) {
  return (req, res, next) =>
    middleware(req, res, (err) => {
      if (err) return res.status(400).json({ error: uploadErrorMessage(err, maxSizeLabel) });
      next();
    });
}

// Every mutation route below returns the updated client so the dashboard
// can setProfile(updated) straight from the response instead of refetching
// -- but a raw Client document doesn't carry arEnabled/zingEnabled (those
// are computed from the client's CardPlan, not stored on Client itself).
// Without this, any UI gated on profile.arEnabled (e.g. the 3D model
// section) would flash into its "not included in your plan" state right
// after a successful upload, since the fresh response has arEnabled
// missing/falsy even though the plan really does include it. Mirrors GET
// /me's own computation exactly, including the customAttributes Map fix
// (see that route for why).
async function withPlanFlags(client) {
  const plan = await CardPlan.findOne({ key: client.cardType }).select('name arEnabled zingEnabled variants requiresDesignUpload');
  const clientObj = client.toObject();
  clientObj.arEnabled = !!plan?.arEnabled;
  // cardType is the plan's internal key (it keeps its old value if the plan is renamed); planName is what to show.
  clientObj.planName = plan?.name || null;
  // Zing is allowed when ANY of the client's cards is on a plan that includes it. Client.cardType only mirrors the first card
  // bought, so a client whose Zing card is not their first card (for example a Custom Card bought later) was told Zing was not in their plan.
  clientObj.zingEnabled = !!plan?.zingEnabled;
  if (!clientObj.zingEnabled) {
    const ownCards = await Card.find({ clientId: client.clientId }).select('cardType');
    const keys = [...new Set(ownCards.map((c) => c.cardType).filter(Boolean))];
    if (keys.length) clientObj.zingEnabled = Boolean(await CardPlan.exists({ key: { $in: keys }, zingEnabled: true }));
  }

  // Client.cardType/cardVariantId are a legacy mirror of whichever card
  // was purchased FIRST -- for a client whose real (only, or primary)
  // physical Card since changed variant, or who has no card numbered 1,
  // that mirror silently goes stale (see plan file at
  // C:\Users\NANDHU\.claude\plans\snoopy-baking-oasis.md). Resolve off the
  // actual Card doc instead, so cardShape/cardFrontImageUrl reflect what
  // was really purchased. Falls back to the Client-level fields only for
  // very old accounts predating the Card collection.
  const primaryCard = await Card.findOne({ clientId: client.clientId }).sort({ cardNumber: 1 });
  const resolved = primaryCard ? await resolveCardVariant(primaryCard) : null;

  // The physical card's actual shape -- picked at purchase time (see
  // CardPlanVariantSchema.shape) and needed by the AR layout system to
  // size/orient itself to match instead of always assuming landscape. See
  // the matching computation in public.js's GET /profile/:clientId.
  const legacyVariant = plan?.variants?.find((v) => v._id.toString() === String(client.cardVariantId));
  clientObj.cardShape = resolved ? resolved.shape : legacyVariant?.shape || 'horizontal';

  // Real card design image, for previews like the dashboard hero's mini
  // card. Same source priority serializeMyMagicCard uses below: for
  // Custom Card, an admin/client-set MagicBusinessCard.imageUrl override
  // wins (it's the most recently confirmed art for this exact card) over
  // the raw checkout upload; every other plan shows the purchased
  // variant's own print image.
  if (resolved?.requiresDesignUpload) {
    const mbc = await MagicBusinessCard.findOne({ clientId: client.clientId, cardNumber: primaryCard.cardNumber }).select('imageUrl');
    // Falls all the way back to the purchased variant's own catalog
    // image (resolved.frontImageUrl) when NEITHER a per-card override nor
    // a checkout upload exists yet -- e.g. a Custom Card client onboarded
    // without going through real checkout. Better than a blank/placeholder
    // card; still overridden the moment they actually upload their own art.
    clientObj.cardFrontImageUrl = mbc?.imageUrl || client.customDesignFrontUrl || resolved.frontImageUrl || null;
  } else if (resolved?.hasVariant) {
    clientObj.cardFrontImageUrl = resolved.frontImageUrl || null;
  } else {
    clientObj.cardFrontImageUrl = plan?.requiresDesignUpload
      ? client.customDesignFrontUrl || null
      : legacyVariant?.frontImageUrl || null;
  }
  // Which physical card cardFrontImageUrl/cardShape above actually came
  // from -- the dashboard needs this to fetch that SAME card's Magic
  // Business Card QR position (api.getMyMagicCard(primaryCardNumber)) for
  // the "Download card (with QR)" composite preview. Without it the
  // frontend would default to card #1, which 404s for any client whose
  // lowest-numbered card isn't 1 (e.g. card #1 was replaced/removed).
  clientObj.primaryCardNumber = primaryCard?.cardNumber || null;
  clientObj.customAttributes = Object.fromEntries(client.customAttributes || []);
  return clientObj;
}

// POST /api/profile/photo -- multipart/form-data, field name "photo"
router.post('/photo', requireAuth, (req, res) => {
  upload.single('photo')(req, res, async (err) => {
    if (err) {
      return res.status(400).json({ error: uploadErrorMessage(err, '5MB') });
    }
    if (!req.file) {
      return res.status(400).json({ error: 'No photo file received' });
    }

    try {
      const photoUrl = `${process.env.BACKEND_URL}/uploads/photos/${req.file.filename}`;
      const client = await Client.findOneAndUpdate(
        { clientId: req.user.clientId },
        { $set: { photoUrl } },
        { new: true }
      ).select('-passwordHash -chipPasswordHash');

      res.json(await withPlanFlags(client));
    } catch (err2) {
      console.error('[profile/photo POST]', err2);
      res.status(500).json({ error: 'Failed to save photo' });
    }
  });
});

// ---------------------------------------------------------------------
// Banner upload -- cover image shown behind the profile photo on the tap
// page. Direct client upload, mirrors the photo flow exactly. This is
// NOT a rebuild of the removed "Card Designs" admin gallery.
// ---------------------------------------------------------------------

// POST /api/profile/banner -- multipart/form-data, field name "banner"
router.post('/banner', requireAuth, (req, res) => {
  bannerUpload.single('banner')(req, res, async (err) => {
    if (err) {
      return res.status(400).json({ error: uploadErrorMessage(err, '5MB') });
    }
    if (!req.file) {
      return res.status(400).json({ error: 'No banner file received' });
    }

    try {
      const bannerUrl = `${process.env.BACKEND_URL}/uploads/banners/${req.file.filename}`;
      const client = await Client.findOneAndUpdate(
        { clientId: req.user.clientId },
        { $set: { bannerUrl } },
        { new: true }
      ).select('-passwordHash -chipPasswordHash');

      res.json(await withPlanFlags(client));
    } catch (err2) {
      console.error('[profile/banner POST]', err2);
      res.status(500).json({ error: 'Failed to save banner' });
    }
  });
});

// DELETE /api/profile/banner -- go back to no banner
router.delete('/banner', requireAuth, async (req, res) => {
  try {
    const client = await Client.findOneAndUpdate(
      { clientId: req.user.clientId },
      { $set: { bannerUrl: null } },
      { new: true }
    ).select('-passwordHash -chipPasswordHash');
    if (!client) return res.status(404).json({ error: 'Client not found' });
    res.json(await withPlanFlags(client));
  } catch (err) {
    console.error('[profile/banner DELETE]', err);
    res.status(500).json({ error: 'Failed to remove banner' });
  }
});

// ---------------------------------------------------------------------
// Logo upload -- the client's own (e.g. company) logo, for print
// production on the physical card. Direct client upload, mirrors the
// photo/banner flow exactly -- admin downloads it from the Clients page.
// ---------------------------------------------------------------------

// POST /api/profile/logo -- multipart/form-data, field name "logo"
router.post('/logo', requireAuth, (req, res) => {
  logoUpload.single('logo')(req, res, async (err) => {
    if (err) {
      return res.status(400).json({ error: uploadErrorMessage(err, '5MB') });
    }
    if (!req.file) {
      return res.status(400).json({ error: 'No logo file received' });
    }

    try {
      const logoUrl = `${process.env.BACKEND_URL}/uploads/logos/${req.file.filename}`;
      const client = await Client.findOneAndUpdate(
        { clientId: req.user.clientId },
        { $set: { logoUrl } },
        { new: true }
      ).select('-passwordHash -chipPasswordHash');

      res.json(await withPlanFlags(client));
    } catch (err2) {
      console.error('[profile/logo POST]', err2);
      res.status(500).json({ error: 'Failed to save logo' });
    }
  });
});

// DELETE /api/profile/logo -- go back to no logo
router.delete('/logo', requireAuth, async (req, res) => {
  try {
    const client = await Client.findOneAndUpdate(
      { clientId: req.user.clientId },
      { $set: { logoUrl: null } },
      { new: true }
    ).select('-passwordHash -chipPasswordHash');
    if (!client) return res.status(404).json({ error: 'Client not found' });
    res.json(await withPlanFlags(client));
  } catch (err) {
    console.error('[profile/logo DELETE]', err);
    res.status(500).json({ error: 'Failed to remove logo' });
  }
});

// POST /api/profile/ar-banner -- "HuntsAR World Banner", one upload slot
// for EITHER a green-screen video or a still image (arBannerType records
// which). Replaces the old video-only /ar-video route; arVideoUrl stays
// on the schema as a read-only fallback for whatever was uploaded before
// this existed (see Client.js), but nothing writes to it anymore.
router.post('/ar-banner', requireAuth, (req, res) => {
  arBannerUpload.single('banner')(req, res, async (err) => {
    if (err) {
      return res.status(400).json({ error: uploadErrorMessage(err, '80MB') });
    }
    if (!req.file) {
      return res.status(400).json({ error: 'No file received' });
    }

    try {
      const arBannerUrl = `${process.env.BACKEND_URL}/uploads/ar-banners/${req.file.filename}`;
      const arBannerType = req.file.mimetype.startsWith('video/') ? 'video' : 'image';
      const client = await Client.findOneAndUpdate(
        { clientId: req.user.clientId },
        { $set: { arBannerUrl, arBannerType } },
        { new: true }
      ).select('-passwordHash -chipPasswordHash');

      res.json(await withPlanFlags(client));
    } catch (err2) {
      console.error('[profile/ar-banner POST]', err2);
      res.status(500).json({ error: 'Failed to save banner' });
    }
  });
});

// DELETE /api/profile/ar-banner -- go back to the plain photo/text panel
// in AR. Clears the legacy arVideoUrl too, so removing the banner really
// empties the slot regardless of which field it came from.
router.delete('/ar-banner', requireAuth, async (req, res) => {
  try {
    const client = await Client.findOneAndUpdate(
      { clientId: req.user.clientId },
      { $set: { arBannerUrl: null, arBannerType: null, arVideoUrl: null } },
      { new: true }
    ).select('-passwordHash -chipPasswordHash');
    if (!client) return res.status(404).json({ error: 'Client not found' });
    res.json(await withPlanFlags(client));
  } catch (err) {
    console.error('[profile/ar-banner DELETE]', err);
    res.status(500).json({ error: 'Failed to remove banner' });
  }
});

// POST /api/profile/ar-model -- real .glb 3D model for HuntsAR World.
// Same upload/store/update pattern as photo/banner/ar-video above.
// AR-plan-gated like /ar-layout -- no point uploading a model that never
// gets used by a client whose plan doesn't include AR at all.
router.post('/ar-model', requireAuth, (req, res) => {
  arModelUpload.single('model')(req, res, async (err) => {
    if (err) {
      return res.status(400).json({ error: uploadErrorMessage(err, '50MB') });
    }
    if (!req.file) {
      return res.status(400).json({ error: 'No model file received' });
    }

    try {
      const client0 = await Client.findOne({ clientId: req.user.clientId }).select('cardType');
      const plan = await CardPlan.findOne({ key: client0?.cardType }).select('arEnabled');
      if (!plan?.arEnabled) {
        return res.status(403).json({ error: 'The 3D model is not included in your current plan.' });
      }

      const arModelUrl = `${process.env.BACKEND_URL}/uploads/ar-models/${req.file.filename}`;
      const ext = path.extname(req.file.filename).toLowerCase();
      const arModelType = ext === '.glb' ? 'glb' : ext === '.fbx' ? 'fbx' : 'image';
      const client = await Client.findOneAndUpdate(
        { clientId: req.user.clientId },
        { $set: { arModelUrl, arModelType } },
        { new: true }
      ).select('-passwordHash -chipPasswordHash');

      res.json(await withPlanFlags(client));
    } catch (err2) {
      console.error('[profile/ar-model POST]', err2);
      res.status(500).json({ error: 'Failed to save model' });
    }
  });
});

// DELETE /api/profile/ar-model
router.delete('/ar-model', requireAuth, async (req, res) => {
  try {
    const client = await Client.findOneAndUpdate(
      { clientId: req.user.clientId },
      { $set: { arModelUrl: null, arModelType: null } },
      { new: true }
    ).select('-passwordHash -chipPasswordHash');
    if (!client) return res.status(404).json({ error: 'Client not found' });
    res.json(await withPlanFlags(client));
  } catch (err) {
    console.error('[profile/ar-model DELETE]', err);
    res.status(500).json({ error: 'Failed to remove model' });
  }
});


// Fields a client is allowed to edit themselves. Deliberately does NOT
// include clientId, loginEmail, passwordHash, cardType, paid,
// chipEncoded, chipPasswordHash, encodedAt, mustChangePassword -- those
// are admin/system-only. cardType in particular is set once by admin at
// account creation and shown read-only on the client dashboard.
const EDITABLE_FIELDS = [
  'fullName',
  'jobTitle',
  'designation',
  'headline',
  'bio',
  'addressMode',
  'addressLine1',
  'addressLine2',
  'addressCountry',
  'addressCountryCode',
  'addressState',
  'addressStateCode',
  'addressDistrict',
  'addressCity',
  'addressPincode',
  'googleMapsUrl',
  'highlights',
  'phone',
  'whatsapp',
  'instagramUrl',
  'twitterUrl',
  'portfolioUrl',
  'huntsworldUrl',
  // Admin-only fields -- editable here, but never returned by the public
  // profile route or rendered on the tap page (see Client.js comment).
  'gender',
  'dateOfBirth',
];

// Fields that hold a link: checked on save so a javascript: link can never be stored (utils/safeUrl.js)
const LINK_FIELDS = ['googleMapsUrl', 'instagramUrl', 'twitterUrl', 'portfolioUrl', 'huntsworldUrl'];
const LINK_LABELS = { googleMapsUrl: 'The Google Maps link', instagramUrl: 'The Instagram link', twitterUrl: 'The Twitter / X link', portfolioUrl: 'The portfolio link', huntsworldUrl: 'The Huntsworld link' };

// POST /api/profile/accept-privacy { confirmedAdult: true } -- an existing account accepts the Privacy Policy and confirms
// it is 18 or older (the banner shown on the dashboard to people who signed up before sign-up consent existed).
router.post('/accept-privacy', requireAuth, async (req, res) => {
  try {
    if (req.body && req.body.confirmedAdult !== true) {
      return res.status(400).json({ error: 'Please confirm that you are 18 years or older.' });
    }
    const client = await Client.findOneAndUpdate(
      { clientId: req.user.clientId },
      { $set: { consentAcceptedAt: new Date(), adultConfirmed: true, consentSource: 'banner' } },
      { new: true }
    ).select('clientId consentAcceptedAt');
    if (!client) return res.status(404).json({ error: 'Client not found' });
    res.json({ ok: true, consentAcceptedAt: client.consentAcceptedAt });
  } catch (err) {
    console.error('[accept-privacy]', err);
    res.status(500).json({ error: 'Could not save your choice. Please try again.' });
  }
});

// POST /api/profile/withdraw-consent { password } -- the person withdraws consent (DPDP Rule 3). The account is closed at
// once and, after a short cooling-off period (WITHDRAWAL_GRACE_DAYS, default 7, 0 = delete now), the data is deleted
// for good -- unless an admin restores it before then (DPDP Register > Withdrawals). Paid orders stay as accounting
// records (GST invoices), as the law requires. The current password is asked for so that a stolen login cannot do this.
router.post('/withdraw-consent', requireAuth, async (req, res) => {
  try {
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const client = await Client.findOne({ clientId: req.user.clientId });
    if (!client) return res.status(404).json({ error: 'Client not found' });
    if (!password || !(await bcrypt.compare(password, client.passwordHash))) {
      return res.status(400).json({ error: 'Enter your current password to confirm.' });
    }
    const { requestWithdrawal } = require('../utils/withdrawal');
    const { pending, purgeAt, withdrawal } = await requestWithdrawal(client);
    // Tell the support inbox and the person. Never blocks or fails the withdrawal.
    try {
      const mail = require('../utils/supportMail');
      mail.sendWithdrawalAlert({ withdrawal, purgeAt });
      if (pending) mail.sendWithdrawalConfirmation({ client, purgeAt });
    } catch (mailErr) {
      console.error('[withdraw-consent mail]', mailErr);
    }
    res.json({ ok: true, pending, purgeAt });
  } catch (err) {
    console.error('[withdraw-consent]', err);
    res.status(500).json({ error: 'Could not finish. Your data is safe: please try again or raise a support ticket.' });
  }
});

// GET /api/profile/tap-history?source=nfc|qr|link&days=7|30|365&page=1&pageSize=10
// The logged-in client's own opens, newest first, plus per-day counts for the chart.
router.get('/tap-history', requireAuth, async (req, res) => {
  const filter = { clientId: req.user.clientId };
  if (['nfc', 'qr', 'link'].includes(req.query.source)) filter.source = req.query.source;
  const days = Math.min(Math.max(parseInt(req.query.days, 10) || 30, 1), 365);
  const since = new Date(Date.now() - days * 86400000);
  filter.at = { $gte: since };
  const pageSize = Math.min(Math.max(parseInt(req.query.pageSize, 10) || 10, 1), 100);
  const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
  const rangeOnly = { clientId: req.user.clientId, at: { $gte: since } }; // the per-source tiles ignore the source filter
  const [items, perDay, total, bySourceRows] = await Promise.all([
    TapLog.find(filter).sort({ at: -1, _id: -1 }).skip((page - 1) * pageSize).limit(pageSize).select('source cardNumber device at -_id').lean(),
    TapLog.aggregate([
      { $match: filter },
      { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$at', timezone: 'Asia/Kolkata' } }, count: { $sum: 1 } } },
      { $sort: { _id: 1 } },
    ]),
    TapLog.countDocuments(filter),
    TapLog.aggregate([{ $match: rangeOnly }, { $group: { _id: '$source', count: { $sum: 1 } } }]),
  ]);
  const bySource = { nfc: 0, qr: 0, link: 0 };
  for (const r of bySourceRows) if (r._id in bySource) bySource[r._id] = r.count;
  res.json({ items, perDay: perDay.map((d) => ({ day: d._id, count: d.count })), total, bySource, days, page, pageSize, pages: Math.max(1, Math.ceil(total / pageSize)) });
});

// GET /api/profile/me -- return the logged-in client's own full profile
router.get('/me', requireAuth, async (req, res) => {
  const client = await Client.findOne({ clientId: req.user.clientId }).select('-passwordHash -chipPasswordHash');
  if (!client) return res.status(404).json({ error: 'Client not found' });

  const out = await withPlanFlags(client);
  // lets the apps ask people who signed up before sign-up consent existed to accept the Privacy Policy;
  // set SHOW_CONSENT_BANNER=false on the server to switch that banner off
  out.consentBanner = process.env.SHOW_CONSENT_BANNER !== 'false';
  out.withdrawalGraceDays = require('../utils/withdrawal').graceDays(); // how long a withdrawn account can still be restored (0 = deleted at once)
  res.json(out);
});

// Public contact emails are published only after ownership is proven by a
// short-lived OTP sent to that exact address. Normal PUT /me updates cannot
// change this field; successful verification below is the only write path.
router.post('/email-verification/request', requireAuth, async (req, res) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ error: 'Enter a valid email address.' });
    }

    const client = await Client.findOne({ clientId: req.user.clientId });
    if (!client) return res.status(404).json({ error: 'Client not found' });
    if (client.publicEmailVerified && client.publicEmail === email) {
      return res.json({ ok: true, verified: true, message: 'This email is already verified.' });
    }

    const withinCooldown =
      client.pendingPublicEmail === email &&
      client.publicEmailOtpLastSentAt &&
      Date.now() - client.publicEmailOtpLastSentAt.getTime() < PUBLIC_EMAIL_OTP_RESEND_COOLDOWN_MS;
    if (withinCooldown) {
      return res.status(429).json({ error: 'Please wait before requesting another verification code.' });
    }

    const otp = crypto.randomInt(100000, 1000000).toString();
    client.pendingPublicEmail = email;
    client.publicEmailOtpHash = await bcrypt.hash(otp, 10);
    client.publicEmailOtpExpiresAt = new Date(Date.now() + PUBLIC_EMAIL_OTP_TTL_MS);
    client.publicEmailOtpAttempts = 0;
    client.publicEmailOtpLastSentAt = new Date();
    await client.save();

    await sendEmail(email, 'Verify your HuntsTAG public email', publicEmailVerificationEmail(otp));
    res.json({ ok: true, message: 'Verification code sent.' });
  } catch (err) {
    console.error('[profile/email-verification/request]', err);
    res.status(500).json({ error: 'Failed to send verification code.' });
  }
});

router.post('/email-verification/verify', requireAuth, async (req, res) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    const otp = String(req.body.otp || '').trim();
    if (!email || !/^\d{6}$/.test(otp)) {
      return res.status(400).json({ error: 'Enter the email and 6-digit verification code.' });
    }

    const client = await Client.findOne({ clientId: req.user.clientId }).select('+publicEmailOtpHash');
    if (
      !client ||
      client.pendingPublicEmail !== email ||
      !client.publicEmailOtpHash ||
      !client.publicEmailOtpExpiresAt
    ) {
      return res.status(400).json({ error: 'Invalid or expired code. Request a new one.' });
    }
    if (client.publicEmailOtpExpiresAt < new Date()) {
      return res.status(400).json({ error: 'Code expired. Request a new one.' });
    }
    if (client.publicEmailOtpAttempts >= PUBLIC_EMAIL_OTP_MAX_ATTEMPTS) {
      return res.status(429).json({ error: 'Too many incorrect attempts. Request a new code.' });
    }

    const valid = await bcrypt.compare(otp, client.publicEmailOtpHash);
    if (!valid) {
      client.publicEmailOtpAttempts += 1;
      await client.save();
      return res.status(401).json({ error: 'Incorrect verification code.' });
    }

    client.publicEmail = email;
    client.publicEmailVerified = true;
    client.pendingPublicEmail = null;
    client.publicEmailOtpHash = null;
    client.publicEmailOtpExpiresAt = null;
    client.publicEmailOtpAttempts = 0;
    client.publicEmailOtpLastSentAt = null;
    await client.save();

    const verifiedClient = await Client.findOne({ clientId: req.user.clientId }).select('-passwordHash -chipPasswordHash');
    res.json(await withPlanFlags(verifiedClient));
  } catch (err) {
    console.error('[profile/email-verification/verify]', err);
    res.status(500).json({ error: 'Email verification failed.' });
  }
});

// Magic Business Card -- self-service now (client can edit their own,
// same as admin's ClientDetail.jsx can -- both operate on the exact same
// doc/files, scoped here by req.user.clientId instead of an admin-
// supplied :clientId param). Files land in the SAME uploads/magic-cards/
// dir admin's routes (backend/routes/admin.js) already use, via the
// SAME makeStorage() helper this file already uses for photo/banner/etc.
const MAGIC_CARDS_DIR = path.join(__dirname, '..', 'uploads', 'magic-cards');
fs.mkdirSync(MAGIC_CARDS_DIR, { recursive: true });
const magicCardVideoUpload = multer({
  storage: makeStorage(MAGIC_CARDS_DIR),
  limits: { fileSize: 80 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (!ALLOWED_VIDEO_MIME_TYPES.includes(file.mimetype)) {
      return cb(new Error('Only MP4 or MOV videos are allowed'));
    }
    cb(null, true);
  },
});
// Custom Card only (see the requiresDesignUpload gate on the route below)
// -- every other plan's design comes from the purchased variant, not a
// client upload, see utils/cardVariant.js.
const magicCardImageUpload = multer({
  storage: makeStorage(MAGIC_CARDS_DIR),
  limits: { fileSize: 50 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (!ALLOWED_MIME_TYPES.includes(file.mimetype)) {
      return cb(new Error('Only JPEG, PNG, or WEBP images are allowed'));
    }
    cb(null, true);
  },
});
// Optional 3D model shown ANCHORED to the tracked card in Magic Camera,
// additive to (not a replacement for) the video above -- same field/
// convention as models/MagicBusinessCard.js's modelUrl/modelType, and the
// same admin-side upload (routes/admin.js's magicCardModelUpload) this
// mirrors so the client can now set their own instead of only admin.
const magicCardModelUpload = multer({
  storage: makeStorage(MAGIC_CARDS_DIR),
  limits: { fileSize: 50 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (!MODEL_EXTENSIONS.includes(path.extname(file.originalname).toLowerCase())) {
      return cb(new Error('Only .glb or .fbx 3D model files are allowed'));
    }
    cb(null, true);
  },
});
// Async because it needs admin's global Magic Layout default to fall back
// to for a card that hasn't been customized yet (see utils/magicLayout.js's
// mergeMagicLayout), AND the derived image source -- neither Custom
// Card's checkout design nor a purchased variant's own front image is a
// plain doc field anymore, see utils/cardVariant.js. `card` is the
// resolved Card doc (cardType/cardVariantId) this MagicBusinessCard doc
// belongs to; null only for the rare case its own physical card was
// since deleted.
async function serializeMyMagicCard(doc, card) {
  const globalDefault = await getGlobalMagicLayoutDefault();
  const { componentPositions, magicElements } = mergeMagicLayout(doc, globalDefault);
  const resolved = card ? await resolveCardVariant(card) : null;
  const plan = card ? await CardPlan.findOne({ key: card.cardType }).select('isSpecialEdition') : null;

  let imageUrl = null;
  if (resolved?.requiresDesignUpload) {
    // Custom Card only -- a client-set image here (see POST
    // /magic-card/image below) takes priority over the checkout design,
    // so they can use something different for the Magic Camera effect
    // without touching the design used elsewhere (e.g. the printed card).
    imageUrl = doc.imageUrl || null;
    if (!imageUrl) {
      const client = await Client.findOne({ clientId: doc.clientId }).select('customDesignFrontUrl');
      imageUrl = client?.customDesignFrontUrl || null;
    }
    // Deliberately NOT falling back further to the variant's own catalog
    // image here, unlike withPlanFlags/GET '/cards' -- this `imageUrl`
    // directly gates the "Download card (with QR)" button below (and the
    // same field the admin panel offers for print testing). Showing the
    // generic stock example there would make it just as downloadable/
    // printable as a real design, silently -- a client could end up
    // printing a photo that isn't even the one on their physical card.
    // Purely-visual surfaces (the dashboard hero, the card picker) are
    // the right place for that fallback; an actionable "print this" file
    // is not.
  } else if (resolved?.hasVariant) {
    imageUrl = resolved.frontImageUrl || doc.imageUrl || null; // doc.imageUrl here is an admin-only escape hatch -- clients on this plan can't upload their own
  } else {
    imageUrl = doc.imageUrl || null; // no resolvable variant -- admin-set fallback escape hatch
  }

  // Same override-escape-hatch priority as imageUrl above -- a plan
  // variant's shared video (see CardPlan.js's own comment) shows here too
  // when this card has no video of its own, so a Limited-Edition-style
  // client sees the real AR video in their own preview/hover-to-play
  // instead of "no video yet" just because nothing was uploaded to THEIR
  // specific doc.
  const effectiveVideoUrl = doc.videoUrl || resolved?.videoUrl || null;
  const effectiveVideoCrop = doc.videoUrl
    ? { x: doc.videoCropX ?? 0, y: doc.videoCropY ?? 0, width: doc.videoCropWidth ?? 1, height: doc.videoCropHeight ?? 1 }
    : resolved?.videoCrop || { x: 0, y: 0, width: 1, height: 1 };
  // Same override-escape-hatch priority as imageUrl/videoUrl above -- see
  // routes/admin.js's serializeMagicCard, which this mirrors.
  const modelInherited = !doc.modelUrl && Boolean(resolved?.modelUrl);

  return {
    cardNumber: doc.cardNumber,
    // Derived from the card's own purchased variant, never client-set --
    // see models/MagicBusinessCard.js's own cardType comment.
    cardType: resolved?.shape || doc.cardType || null,
    // False when there's genuinely no design to track yet (no resolvable
    // variant/checkout design and no admin-set fallback) -- the frontend
    // hides the whole Magic Business Card section for this card rather
    // than showing a broken/blank preview.
    available: Boolean(imageUrl),
    // Custom Card only -- lets the frontend show the Image upload control
    // (POST /magic-card/image) just for this plan, matching the 403 the
    // route itself enforces.
    requiresDesignUpload: Boolean(resolved?.requiresDesignUpload),
    isSpecialEdition: Boolean(plan?.isSpecialEdition),
    imageUrl,
    imageWidth: doc.imageWidth,
    imageHeight: doc.imageHeight,
    videoUrl: effectiveVideoUrl,
    videoInherited: !doc.videoUrl && Boolean(resolved?.videoUrl),
    modelUrl: doc.modelUrl || resolved?.modelUrl || null,
    modelType: doc.modelUrl ? doc.modelType : resolved?.modelType || null,
    modelInherited,
    audioUrl: plan?.isSpecialEdition ? (doc.audioUrl || null) : null,
    videoCrop: effectiveVideoCrop,
    adVideoUrl: doc.adVideoUrl || null,
    adEnabled: Boolean(doc.adEnabled),
    adLayout: adLayoutOf(doc),
    // The AR Layout 3D model, which a Magic Business Card can show too (placed below). Not a model uploaded to this card.
    // This card's own 3D model (uploaded here, not the AR Layout one) -- own upload, else its plan variant's shared model.
    arModel: (doc.modelUrl || resolved?.modelUrl) ? { url: doc.modelUrl || resolved.modelUrl, type: (doc.modelUrl ? doc.modelType : resolved?.modelType) || 'glb' } : null,
    modelEnabled: Boolean(doc.magicModelEnabled),
    modelLayout: magicModelLayoutOf(doc),
    active: Boolean(doc.active),
    qrPosition: { x: doc.qrX ?? 82, y: doc.qrY ?? 82 },
    componentPositions,
    // Admin-defined custom components (see AttributeDefinition.magicComponent).
    magicElements,
    buttonTheme: doc.buttonTheme || 'classic',
  };
}

async function findOrCreateMyMagicCard(clientId, cardNumber) {
  return MagicBusinessCard.findOneAndUpdate(
    { clientId, cardNumber },
    { $setOnInsert: { clientId, cardNumber } },
    { upsert: true, new: true }
  );
}

// Shared by every /magic-card* route below -- resolves which of the
// client's own physical cards is being edited (query param for GET, body
// field for POST/DELETE, including multipart bodies since multer parses
// non-file fields into req.body too) and loads the actual Card doc it
// refers to. Writes the 404 itself and returns null when that card
// doesn't exist, so callers just need `const loaded = await loadMyCard(req, res); if (!loaded) return;`.
async function loadMyCard(req, res) {
  const cardNumber = Number(req.query.card ?? req.body?.cardNumber) || 1;
  const card = await Card.findOne({ clientId: req.user.clientId, cardNumber }).select('cardType cardVariantId');
  if (!card) {
    res.status(404).json({ error: 'Card not found' });
    return null;
  }
  return { cardNumber, card };
}

// GET /api/profile/magic-card?card=N -- the logged-in client's own Magic
// Business Card for THAT specific physical card (see
// backend/models/MagicBusinessCard.js). Returns the CURRENT state
// regardless of active/draft status -- this used to filter to active-only
// back when only admin could edit (hiding an in-progress admin draft from
// a client who had no way to affect it), but now the client is an editor
// of their own card too, so hiding their own draft from themselves makes
// no sense. `active` in the response drives the dashboard's
// publish/unpublish control instead.
router.get('/magic-card', requireAuth, async (req, res) => {
  const loaded = await loadMyCard(req, res);
  if (!loaded) return;
  const doc = await findOrCreateMyMagicCard(req.user.clientId, loaded.cardNumber);
  res.json(await serializeMyMagicCard(doc, loaded.card));
});

// POST /magic-card/card-type removed -- shape is derived from the card's
// own purchased variant now (see utils/cardVariant.js), never
// client-settable.

// POST /api/profile/magic-card/qr-position -- where the client dragged
// the AR QR onto their own card design (see MagicBusinessCard.jsx),
// percentages 0-100 on each axis. Composited into the printable download
// at this spot, so this can be saved/changed independently of (and more
// often than) the video itself.
router.post('/magic-card/qr-position', requireAuth, async (req, res) => {
  try {
    const loaded = await loadMyCard(req, res);
    if (!loaded) return;
    const { x, y } = req.body;
    if (typeof x !== 'number' || typeof y !== 'number' || x < 0 || x > 100 || y < 0 || y > 100) {
      return res.status(400).json({ error: 'x and y must be numbers between 0 and 100' });
    }
    const doc = await findOrCreateMyMagicCard(req.user.clientId, loaded.cardNumber);
    doc.qrX = x;
    doc.qrY = y;
    await doc.save();
    res.json(await serializeMyMagicCard(doc, loaded.card));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// The advertisement video's saved placement, with the built-in default filling anything not set yet.
function magicModelLayoutOf(doc) {
  return { x: doc.mmX ?? 50, y: doc.mmY ?? 50, z: doc.mmZ ?? 20, scale: doc.mmScale ?? 1, rotX: doc.mmRotX ?? 0, rotY: doc.mmRotY ?? 0, rotZ: doc.mmRotZ ?? 0 };
}

function adLayoutOf(doc) {
  return { x: doc.adX ?? 102, y: doc.adY ?? 0, width: doc.adWidth ?? 90, height: doc.adHeight ?? null, rotation: doc.adRotation ?? 0 };
}

const MAGIC_CARD_BUILTIN_COMPONENT_KEYS = ['contact', 'portfolio', 'social', 'huntsworld'];
// POST /api/profile/magic-card/component-position -- where the client
// placed one AR component relative to their tracked card, in
// MagicCamera.jsx's own 3D scene -- completely separate from the main AR
// Layout system's positions (only the underlying link values are shared,
// see that system's own `layout.contact` etc.). `key` is either one of
// the 3 built-ins (own dedicated x/y/z fields) or an admin-defined
// custom component's key (see AttributeDefinition.magicComponent),
// stored in the magicElements Map instead -- same "built-in fields +
// dynamic Map for the rest" split the main AR Layout system already uses
// between its own named fields and ArLayout.customElements.
router.post('/magic-card/component-position', requireAuth, async (req, res) => {
  try {
    const loaded = await loadMyCard(req, res);
    if (!loaded) return;
    const { key, x, y, z, rotation } = req.body;
    if (typeof x !== 'number' || typeof y !== 'number') {
      return res.status(400).json({ error: 'x and y must be numbers' });
    }
    if (z !== undefined && (typeof z !== 'number' || z < 0 || z > 100)) {
      return res.status(400).json({ error: 'z must be a number between 0 and 100' });
    }
    if (rotation !== undefined && (typeof rotation !== 'number' || rotation < -180 || rotation > 180)) {
      return res.status(400).json({ error: 'rotation must be a number between -180 and 180' });
    }
    const doc = await findOrCreateMyMagicCard(req.user.clientId, loaded.cardNumber);
    if (MAGIC_CARD_BUILTIN_COMPONENT_KEYS.includes(key)) {
      doc[`${key}X`] = x;
      doc[`${key}Y`] = y;
      if (z !== undefined) doc[`${key}Z`] = z;
      if (rotation !== undefined) doc[`${key}Rotation`] = rotation;
    } else {
      const validKey = await AttributeDefinition.exists({ key, active: true, fieldType: { $in: ['url', 'phone', 'email'] } });
      if (!validKey) return res.status(400).json({ error: 'Unknown or inactive Magic component key' });
      if (!doc.magicElements) doc.magicElements = new Map();
      const existing = doc.magicElements.get(key);
      doc.magicElements.set(key, {
        x,
        y,
        z: z ?? existing?.z ?? 0,
        rotation: rotation ?? existing?.rotation ?? 0,
      });
    }
    // From this point on, this client's OWN saved positions win over
    // admin's global default -- see utils/magicLayout.js's mergeMagicLayout.
    doc.layoutCustomized = true;
    await doc.save();
    res.json(await serializeMyMagicCard(doc, loaded.card));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/profile/magic-card/button-theme -- which look the floating buttons use on this card.
router.post('/magic-card/button-theme', requireAuth, async (req, res) => {
  try {
    const { theme } = req.body || {};
    if (!isMagicButtonTheme(theme)) return res.status(400).json({ error: 'Unknown button theme' });
    const loaded = await loadMyCard(req, res);
    if (!loaded) return;
    const doc = await findOrCreateMyMagicCard(req.user.clientId, loaded.cardNumber);
    doc.buttonTheme = theme;
    await doc.save();
    res.json(await serializeMyMagicCard(doc, loaded.card));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/profile/magic-card/activate -- requires a video AND a
// resolvable image (variant/checkout design/admin fallback -- see
// serializeMyMagicCard), not a raw doc.imageUrl check anymore, since most
// cards never have their own uploaded image field populated at all now.
router.post('/magic-card/activate', requireAuth, async (req, res) => {
  try {
    const loaded = await loadMyCard(req, res);
    if (!loaded) return;
    const doc = await findOrCreateMyMagicCard(req.user.clientId, loaded.cardNumber);
    const serialized = await serializeMyMagicCard(doc, loaded.card);
    if (!serialized.available || !doc.videoUrl) {
      return res.status(400).json({ error: 'This card needs a video (and a resolvable design) before activating.' });
    }
    doc.active = true;
    await doc.save();
    res.json(await serializeMyMagicCard(doc, loaded.card));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/magic-card/deactivate', requireAuth, async (req, res) => {
  try {
    const loaded = await loadMyCard(req, res);
    if (!loaded) return;
    const doc = await findOrCreateMyMagicCard(req.user.clientId, loaded.cardNumber);
    doc.active = false;
    await doc.save();
    res.json(await serializeMyMagicCard(doc, loaded.card));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/profile/magic-card/image?card=N -- Custom Card only. Every
// other plan's design comes from the purchased variant (see
// utils/cardVariant.js) and isn't client-uploadable; this route 403s for
// those instead of silently accepting a file nothing will ever show.
router.post('/magic-card/image', requireAuth, uploadGuard(magicCardImageUpload.single('image'), '50MB'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
    const loaded = await loadMyCard(req, res);
    if (!loaded) return;
    const resolved = await resolveCardVariant(loaded.card);
    if (!resolved.requiresDesignUpload) {
      fs.unlink(req.file.path, () => {});
      return res.status(403).json({ error: 'Only Custom Card can upload an image here.' });
    }
    const doc = await findOrCreateMyMagicCard(req.user.clientId, loaded.cardNumber);
    const previousUrl = doc.imageUrl;
    doc.imageUrl = `${process.env.BACKEND_URL}/uploads/magic-cards/${req.file.filename}`;
    doc.imageWidth = Number(req.body.width) || undefined;
    doc.imageHeight = Number(req.body.height) || undefined;
    await doc.save();
    if (previousUrl) fs.unlink(path.join(MAGIC_CARDS_DIR, path.basename(previousUrl)), () => {});
    res.json(await serializeMyMagicCard(doc, loaded.card));
  } catch (err) {
    const message = err.code === 'LIMIT_FILE_SIZE' ? 'File is too large -- max 50MB.' : err.message;
    res.status(400).json({ error: message });
  }
});

// DELETE /api/profile/magic-card/image?card=N -- clears the client's own
// override, falling back to the checkout design again (see
// serializeMyMagicCard above), not to "no image" outright.
router.delete('/magic-card/image', requireAuth, async (req, res) => {
  try {
    const loaded = await loadMyCard(req, res);
    if (!loaded) return;
    const doc = await findOrCreateMyMagicCard(req.user.clientId, loaded.cardNumber);
    if (doc.imageUrl) fs.unlink(path.join(MAGIC_CARDS_DIR, path.basename(doc.imageUrl)), () => {});
    doc.imageUrl = undefined;
    doc.imageWidth = undefined;
    doc.imageHeight = undefined;
    await doc.save();
    res.json(await serializeMyMagicCard(doc, loaded.card));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/magic-card/video', requireAuth, uploadGuard(magicCardVideoUpload.single('video'), '80MB'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
    const loaded = await loadMyCard(req, res);
    if (!loaded) return;
    const doc = await findOrCreateMyMagicCard(req.user.clientId, loaded.cardNumber);
    const previousUrl = doc.videoUrl;
    doc.videoUrl = `${process.env.BACKEND_URL}/uploads/magic-cards/${req.file.filename}`;
    doc.videoCropX = Number(req.body.cropX) || 0;
    doc.videoCropY = Number(req.body.cropY) || 0;
    doc.videoCropWidth = Number(req.body.cropWidth) || 1;
    doc.videoCropHeight = Number(req.body.cropHeight) || 1;
    await doc.save();
    if (previousUrl) fs.unlink(path.join(MAGIC_CARDS_DIR, path.basename(previousUrl)), () => {});
    res.json(await serializeMyMagicCard(doc, loaded.card));
  } catch (err) {
    const message = err.code === 'LIMIT_FILE_SIZE' ? 'File is too large -- max 80MB.' : err.message;
    res.status(400).json({ error: message });
  }
});

// Advertisement video -- shown beside the card in the Magic scan, only while switched on.
router.post('/magic-card/ad-video', requireAuth, uploadGuard(magicCardVideoUpload.single('video'), '80MB'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
    const loaded = await loadMyCard(req, res);
    if (!loaded) return;
    const doc = await findOrCreateMyMagicCard(req.user.clientId, loaded.cardNumber);
    const previousUrl = doc.adVideoUrl;
    doc.adVideoUrl = `${process.env.BACKEND_URL}/uploads/magic-cards/${req.file.filename}`;
    doc.adEnabled = true; // uploading one means the client wants it on; it can be switched off below
    await doc.save();
    if (previousUrl) fs.unlink(path.join(MAGIC_CARDS_DIR, path.basename(previousUrl)), () => {});
    res.json(await serializeMyMagicCard(doc, loaded.card));
  } catch (err) {
    const message = err.code === 'LIMIT_FILE_SIZE' ? 'File is too large -- max 80MB.' : err.message;
    res.status(400).json({ error: message });
  }
});

router.delete('/magic-card/ad-video', requireAuth, async (req, res) => {
  try {
    const loaded = await loadMyCard(req, res);
    if (!loaded) return;
    const doc = await findOrCreateMyMagicCard(req.user.clientId, loaded.cardNumber);
    if (doc.adVideoUrl) fs.unlink(path.join(MAGIC_CARDS_DIR, path.basename(doc.adVideoUrl)), () => {});
    doc.adVideoUrl = null;
    doc.adEnabled = false;
    await doc.save();
    res.json(await serializeMyMagicCard(doc, loaded.card));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/profile/magic-card/ad-layout -- where/how big/how turned the advertisement video is. { reset: true } restores the default.
router.post('/magic-card/ad-layout', requireAuth, async (req, res) => {
  try {
    const loaded = await loadMyCard(req, res);
    if (!loaded) return;
    const doc = await findOrCreateMyMagicCard(req.user.clientId, loaded.cardNumber);
    const b = req.body || {};
    if (b.reset) {
      doc.adX = doc.adY = doc.adWidth = doc.adHeight = doc.adRotation = null;
    } else {
      const num = (v, lo, hi, name, nullable) => {
        if (v === null || v === undefined) { if (nullable) return null; throw new Error(name + ' is required'); }
        if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) throw new Error(name + ' must be a number between ' + lo + ' and ' + hi);
        return v;
      };
      try {
        doc.adX = num(b.x, -150, 300, 'x');
        doc.adY = num(b.y, -150, 300, 'y');
        doc.adWidth = num(b.width, 10, 300, 'width');
        doc.adHeight = num(b.height, 5, 300, 'height', true);
        doc.adRotation = num(b.rotation ?? 0, -180, 180, 'rotation');
      } catch (e) { return res.status(400).json({ error: e.message }); }
    }
    await doc.save();
    res.json(await serializeMyMagicCard(doc, loaded.card));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/magic-card/model-layout', requireAuth, async (req, res) => {
  try {
    const loaded = await loadMyCard(req, res);
    if (!loaded) return;
    const doc = await findOrCreateMyMagicCard(req.user.clientId, loaded.cardNumber);
    const b = req.body || {};
    if (b.reset) {
      doc.mmX = doc.mmY = doc.mmZ = doc.mmScale = doc.mmRotX = doc.mmRotY = doc.mmRotZ = null;
    } else {
      const num = (v, lo, hi, name) => {
        if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) throw new Error(name + ' must be a number between ' + lo + ' and ' + hi);
        return v;
      };
      try {
        doc.mmX = num(b.x, -150, 300, 'x');
        doc.mmY = num(b.y, -150, 300, 'y');
        doc.mmZ = num(b.z ?? 20, 0, 100, 'height');
        doc.mmScale = num(b.scale ?? 1, 0.2, 4, 'size');
        doc.mmRotX = num(b.rotX ?? 0, -180, 180, 'tilt');
        doc.mmRotY = num(b.rotY ?? 0, -180, 180, 'turn');
        doc.mmRotZ = num(b.rotZ ?? 0, -180, 180, 'roll');
      } catch (e) { return res.status(400).json({ error: e.message }); }
    }
    await doc.save();
    res.json(await serializeMyMagicCard(doc, loaded.card));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/magic-card/model-enabled', requireAuth, async (req, res) => {
  try {
    const loaded = await loadMyCard(req, res);
    if (!loaded) return;
    const doc = await findOrCreateMyMagicCard(req.user.clientId, loaded.cardNumber);
    const enabled = req.body?.enabled === true || req.body?.enabled === 'true';
    if (enabled && !doc.modelUrl) {
      const resolved = loaded.card ? await resolveCardVariant(loaded.card) : null;
      if (!resolved?.modelUrl) return res.status(400).json({ error: 'Upload a 3D model for this card first.' });
    }
    doc.magicModelEnabled = enabled;
    await doc.save();
    res.json(await serializeMyMagicCard(doc, loaded.card));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/magic-card/ad-enabled', requireAuth, async (req, res) => {
  try {
    const loaded = await loadMyCard(req, res);
    if (!loaded) return;
    const doc = await findOrCreateMyMagicCard(req.user.clientId, loaded.cardNumber);
    const enabled = req.body?.enabled === true || req.body?.enabled === 'true';
    if (enabled && !doc.adVideoUrl) return res.status(400).json({ error: 'Upload an advertisement video first.' });
    doc.adEnabled = enabled;
    await doc.save();
    res.json(await serializeMyMagicCard(doc, loaded.card));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/profile/magic-card/video?card=N
router.delete('/magic-card/video', requireAuth, async (req, res) => {
  try {
    const loaded = await loadMyCard(req, res);
    if (!loaded) return;
    const doc = await findOrCreateMyMagicCard(req.user.clientId, loaded.cardNumber);
    if (doc.videoUrl) fs.unlink(path.join(MAGIC_CARDS_DIR, path.basename(doc.videoUrl)), () => {});
    doc.videoUrl = undefined;
    doc.videoCropX = undefined;
    doc.videoCropY = undefined;
    doc.videoCropWidth = undefined;
    doc.videoCropHeight = undefined;
    await doc.save();
    res.json(await serializeMyMagicCard(doc, loaded.card));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/profile/magic-card/model?card=N -- optional 3D model, additive
// to (not a replacement for) the video above -- see serializeMyMagicCard's
// own comment. Mirrors routes/admin.js's admin-only equivalent, now
// exposed here too so the client can set/replace their own without
// needing admin to do it for them.
router.post('/magic-card/model', requireAuth, uploadGuard(magicCardModelUpload.single('model'), '50MB'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
    const loaded = await loadMyCard(req, res);
    if (!loaded) return;
    const doc = await findOrCreateMyMagicCard(req.user.clientId, loaded.cardNumber);
    const previousUrl = doc.modelUrl;
    doc.modelUrl = `${process.env.BACKEND_URL}/uploads/magic-cards/${req.file.filename}`;
    doc.modelType = path.extname(req.file.originalname).toLowerCase() === '.fbx' ? 'fbx' : 'glb';
    doc.magicModelEnabled = true; // uploading one means it should show; it can be switched off
    await doc.save();
    if (previousUrl) fs.unlink(path.join(MAGIC_CARDS_DIR, path.basename(previousUrl)), () => {});
    res.json(await serializeMyMagicCard(doc, loaded.card));
  } catch (err) {
    const message = err.code === 'LIMIT_FILE_SIZE' ? 'File is too large -- max 50MB.' : err.message;
    res.status(400).json({ error: message });
  }
});

// DELETE /api/profile/magic-card/model?card=N -- clears the client's own
// override, falling back to the plan variant's shared model again (see
// serializeMyMagicCard above), not to "no model" outright.
router.delete('/magic-card/model', requireAuth, async (req, res) => {
  try {
    const loaded = await loadMyCard(req, res);
    if (!loaded) return;
    const doc = await findOrCreateMyMagicCard(req.user.clientId, loaded.cardNumber);
    if (doc.modelUrl) fs.unlink(path.join(MAGIC_CARDS_DIR, path.basename(doc.modelUrl)), () => {});
    doc.modelUrl = undefined;
    doc.modelType = undefined;
    await doc.save();
    res.json(await serializeMyMagicCard(doc, loaded.card));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/profile/me -- update the logged-in client's own profile.
// Note: clientId comes from req.user (the verified JWT), never from the
// request body or URL. This is the ownership check that prevents one
// client from editing another client's data.
router.put('/me', requireAuth, async (req, res) => {
  try {
    if (req.body.gender && !['male', 'female', 'other'].includes(req.body.gender)) {
      return res.status(400).json({ error: 'gender must be male, female, or other' });
    }

    const updates = {};
    for (const field of EDITABLE_FIELDS) {
      if (field in req.body) updates[field] = req.body[field];
    }
    // Empty string means "cleared" from the Profile Settings form -- for
    // dateOfBirth Mongoose would otherwise try to cast '' to a Date and
    // throw; for gender, '' isn't one of the enum's allowed values
    // (only 'male'/'female'/'other'/null are) and would fail validation.
    // Links shown to strangers on the public page: only http/https (see utils/safeUrl.js). "instagram.com/x" is saved as "https://instagram.com/x".
    const links = checkLinkFields(updates, LINK_FIELDS, LINK_LABELS);
    if (links.error) return res.status(400).json({ error: links.error });
    Object.assign(updates, links.values);
    if (updates.dateOfBirth === '') updates.dateOfBirth = null;
    if (updates.gender === '') updates.gender = null;

    // Admin-defined extra fields (see AttributeDefinition) -- only keys
    // that are currently a real, active definition get saved; anything
    // else in the submitted object is silently dropped rather than
    // trusted, same spirit as EDITABLE_FIELDS above. Merged onto the
    // EXISTING map (not replaced outright) so a value saved for an
    // attribute the admin later deactivates isn't wiped out just because
    // Profile Settings -- which only ever shows active attributes -- can't
    // round-trip a key it was never shown in the first place.
    if (req.body.customAttributes && typeof req.body.customAttributes === 'object') {
      const activeDefs = await AttributeDefinition.find({ active: true }).select('key type');
      const activeKeys = new Set(activeDefs.map((a) => a.key));
      const urlKeys = new Set(activeDefs.filter((a) => a.type === 'url').map((a) => a.key));
      const current = await Client.findOne({ clientId: req.user.clientId }).select('customAttributes');
      const merged = Object.fromEntries(current?.customAttributes || []);
      for (const [key, value] of Object.entries(req.body.customAttributes)) {
        if (!activeKeys.has(key)) continue;
        if (urlKeys.has(key)) {
          const r = checkLink(value);
          if (!r.ok) return res.status(400).json({ error: `That link ${r.reason}.` });
          merged[key] = r.value;
        } else {
          merged[key] = value;
        }
      }
      updates.customAttributes = merged;
    }

    // For the activity log only: what these fields were before. A failure here never affects the save.
    let beforeEdit = null;
    try {
      beforeEdit = await Client.findOne({ clientId: req.user.clientId }).select(Object.keys(updates).join(' ')).lean();
    } catch { /* activity log only */ }

    const client = await Client.findOneAndUpdate(
      { clientId: req.user.clientId },
      { $set: updates },
      { new: true, runValidators: true }
    ).select('-passwordHash -chipPasswordHash');

    if (!client) return res.status(404).json({ error: 'Client not found' });
    try {
      const keys = Object.keys(updates).filter((k) => k !== 'customAttributes');
      noteChanges(req, diffFields(beforeEdit, client.toObject(), keys));
    } catch { /* activity log only */ }
    // Sync profile address to ClientAddress so it is automatically available
    // on the Shop and Magic Poster checkout pages
    if (client.addressLine1 && client.addressCity && client.addressPincode) {
      try {
        const addressData = {
          name: client.fullName || req.user.fullName || 'Valued Customer',
          phone: client.phone || req.user.phone || '0000000000',
          line1: client.addressLine1,
          line2: client.addressLine2 || '',
          country: client.addressCountry || 'India',
          state: client.addressState || '',
          city: client.addressCity || '',
          district: client.addressDistrict || '',
          pincode: client.addressPincode,
        };
        const existingProfileAddr = await ClientAddress.findOne({ clientId: req.user.clientId, label: 'Profile Address' });
        if (existingProfileAddr) {
          await ClientAddress.updateOne({ _id: existingProfileAddr._id }, { $set: addressData });
        } else {
          const hasAny = await ClientAddress.exists({ clientId: req.user.clientId });
          await ClientAddress.create({
            clientId: req.user.clientId,
            label: 'Profile Address',
            ...addressData,
            isDefault: !hasAny,
          });
        }
      } catch (addrErr) {
        console.error('[profile/me sync address]', addrErr);
      }
    }

    res.json(await withPlanFlags(client));
  } catch (err) {
    console.error('[profile/me PUT]', err);
    // Surface validation problems (e.g. a required field failing) as a
    // 400 with the real message, so the client UI can show the user what
    // to fix instead of a generic "Update failed".
    if (err.name === 'ValidationError') {
      return res.status(400).json({ error: err.message });
    }
    res.status(500).json({ error: 'Update failed' });
  }
});

// -----------------------------------------------------------------------
// Deactivate/pause card -- hides the public profile/vCard/AR experience
// from anyone who taps or scans it (see routes/public.js's cardActive
// checks), e.g. because the physical card was lost or stolen. Two
// dedicated routes rather than folding into PUT /me's EDITABLE_FIELDS --
// a security-sensitive on/off switch is safer as an explicit action than
// a field a client could flip by sending the wrong boolean.
// -----------------------------------------------------------------------

router.post('/pause-card', requireAuth, async (req, res) => {
  try {
    const client = await Client.findOneAndUpdate(
      { clientId: req.user.clientId },
      { $set: { cardActive: false } },
      { new: true }
    ).select('loginEmail');
    if (client?.loginEmail) {
      sendEmail(
        client.loginEmail,
        'Your huntsTAG card has been frozen',
        "Your card has just been frozen -- nobody can tap or scan it to see your profile until you turn it back on. If this wasn't you, log in and reactivate it from your dashboard right away."
      ).catch((err) => console.error('[pause-card] confirmation email failed:', err.message));
    }
    res.json({ ok: true });
  } catch (err) {
    console.error('[pause-card POST]', err);
    res.status(500).json({ error: 'Failed to pause card' });
  }
});

router.post('/unpause-card', requireAuth, async (req, res) => {
  try {
    const client = await Client.findOneAndUpdate(
      { clientId: req.user.clientId },
      { $set: { cardActive: true } },
      { new: true }
    ).select('loginEmail');
    if (client?.loginEmail) {
      sendEmail(
        client.loginEmail,
        'Your huntsTAG card is active again',
        'Your card is active again -- tapping or scanning it now shows your live profile as normal.'
      ).catch((err) => console.error('[unpause-card] confirmation email failed:', err.message));
    }
    res.json({ ok: true });
  } catch (err) {
    console.error('[unpause-card POST]', err);
    res.status(500).json({ error: 'Failed to reactivate card' });
  }
});

// -----------------------------------------------------------------------
// Per-card records (see models/Card.js) -- the whole-profile pause above
// is the overall kill switch; these let a client see/deactivate their
// OWN individual physical cards. Never exposes the password (that's
// admin-only, see routes/admin.js's dedicated reveal route) -- these
// routes don't even select passwordEncrypted, so it can't leak here.
// -----------------------------------------------------------------------

router.get('/cards', requireAuth, async (req, res) => {
  try {
    const cards = await Card.find({ clientId: req.user.clientId })
      .select('cardNumber cardType active encoded label cardVariantId')
      .sort({ cardNumber: 1 });
    // Resolved variant name/shape so the AR Layout/Magic Business Card
    // dashboard pages' card pickers can show "Card 1 · Front desk ·
    // Apex · Horizontal" without doing their own plan lookup.
    const maps = await buildVariantMap(cards);
    // Custom Card's own image can now differ PER CARD (a client-set
    // override on that card's own MagicBusinessCard doc, see
    // POST /magic-card/image), not just once per account -- batched here
    // so AR Layout's card backdrop resolves the exact same image Magic
    // Business Card actually shows for each card, instead of always
    // falling back to the one shared Client.customDesignFrontUrl.
    const magicDocs = await MagicBusinessCard.find({ clientId: req.user.clientId }).select('cardNumber imageUrl');
    const magicImageByCardNumber = Object.fromEntries(magicDocs.map((d) => [d.cardNumber, d.imageUrl || null]));
    const client = await Client.findOne({ clientId: req.user.clientId }).select('customDesignFrontUrl customDesignBackUrl');
    const withVariant = await Promise.all(
      cards.map(async (c) => {
        const resolved = await resolveCardVariant(c, maps);
        // Two independent overrides, each gated on its OWN flag -- not on
        // each other, and not on one standing in for the other:
        //   1. A Magic Business Card image -- only for a magicEnabled card
        //      (today that's Limited Edition and Custom Card). Using
        //      requiresDesignUpload here instead would be wrong: it's a
        //      checkout-artwork flag that happens to coincide with
        //      magicEnabled for Custom Card today, but isn't the same
        //      thing -- a future plan with one flag and not the other
        //      would leak (or wrongly withhold) the Magic photo.
        //   2. The client's own checkout-uploaded design -- only for a
        //      requiresDesignUpload card (Custom Card).
        // Falls through to the purchased variant's own catalog image as
        // the last resort either way.
        const frontDesignUrl =
          (resolved.magicEnabled && magicImageByCardNumber[c.cardNumber]) ||
          (resolved.requiresDesignUpload && client?.customDesignFrontUrl) ||
          resolved.frontImageUrl ||
          null;
        const backDesignUrl =
          (resolved.requiresDesignUpload && client?.customDesignBackUrl) ||
          resolved.backImageUrl ||
          null;
        const cardDesignUrl = resolved.qrSide === 'front'
          ? frontDesignUrl || backDesignUrl
          : backDesignUrl || frontDesignUrl;
        return {
          cardNumber: c.cardNumber,
          cardType: c.cardType,
          active: c.active,
          encoded: c.encoded,
          label: c.label,
          variantName: resolved.variantName,
          shape: resolved.shape,
          planName: resolved.planName,
          // So the AR Layout/Magic Business Card pages can gate per
          // SELECTED card instead of the account-level Client.cardType,
          // without a second round trip per card.
          arEnabled: resolved.arEnabled,
          zingEnabled: resolved.zingEnabled,
          magicEnabled: resolved.magicEnabled,
          qrSide: resolved.qrSide,
          qrPosition: resolved.defaultQrPosition,
          // The actual purchased/uploaded design for THIS specific card --
          // most plans (e.g. Apex) don't let the client upload their own
          // image at all, so the AR Layout editor's card backdrop needs
          // to come from here, not the client's own (unrelated) profile
          // banner.
          cardDesignUrl,
        };
      })
    );
    res.json(withVariant);
  } catch (err) {
    console.error('[cards GET]', err);
    res.status(500).json({ error: 'Failed to load cards' });
  }
});

router.post('/cards/:cardNumber/pause', requireAuth, async (req, res) => {
  try {
    const card = await Card.findOneAndUpdate(
      { clientId: req.user.clientId, cardNumber: Number(req.params.cardNumber) },
      { $set: { active: false } },
      { new: true }
    ).select('cardNumber cardType active encoded');
    if (!card) return res.status(404).json({ error: 'Card not found' });
    const client = await Client.findOne({ clientId: req.user.clientId }).select('loginEmail');
    if (client?.loginEmail) {
      sendEmail(
        client.loginEmail,
        `Card #${card.cardNumber} has been frozen`,
        `Card #${card.cardNumber} has just been frozen -- nobody can tap or scan THIS specific card until you turn it back on. Your other cards, if any, are unaffected. If this wasn't you, log in and reactivate it from your dashboard right away.`
      ).catch((err) => console.error('[card pause] confirmation email failed:', err.message));
    }
    res.json(card);
  } catch (err) {
    console.error('[card pause POST]', err);
    res.status(500).json({ error: 'Failed to deactivate card' });
  }
});

router.post('/cards/:cardNumber/unpause', requireAuth, async (req, res) => {
  try {
    const card = await Card.findOneAndUpdate(
      { clientId: req.user.clientId, cardNumber: Number(req.params.cardNumber) },
      { $set: { active: true } },
      { new: true }
    ).select('cardNumber cardType active encoded');
    if (!card) return res.status(404).json({ error: 'Card not found' });
    const client = await Client.findOne({ clientId: req.user.clientId }).select('loginEmail');
    if (client?.loginEmail) {
      sendEmail(
        client.loginEmail,
        `Card #${card.cardNumber} is active again`,
        `Card #${card.cardNumber} is active again -- tapping or scanning it now shows your live profile as normal.`
      ).catch((err) => console.error('[card unpause] confirmation email failed:', err.message));
    }
    res.json(card);
  } catch (err) {
    console.error('[card unpause POST]', err);
    res.status(500).json({ error: 'Failed to reactivate card' });
  }
});

// -----------------------------------------------------------------------
// Razorpay upgrade payment flow -- separate from the plain POST /requests
// below on purpose. Only used when the target plan has a real priceAmount
// set; plans without pricing configured still go through the manual
// "we'll contact you" flow via POST /requests directly.
// -----------------------------------------------------------------------

// POST /api/profile/card-checkout/pricing
// Preview the same destination-aware delivery charge and GST percentage
// that upgrade-order snapshots below. A card shipment is a lightweight
// parcel, so it uses the courier table's <=250g tier. The final amount is
// always recomputed by upgrade-order; this response is display-only.
router.post('/card-checkout/pricing', requireAuth, async (req, res) => {
  const settings = await SiteSetting.findOne({ key: 'global' });
  const stateFee = await resolveDeliveryFee(String(req.body.state || '').trim(), DEFAULT_POSTER_WEIGHT_GRAMS);
  res.json({ deliveryFee: stateFee ?? (settings?.deliveryFee ?? 0), gstPercent: settings?.gstPercent ?? 0 });
});

// POST /api/profile/upgrade-order
// Creates a Razorpay order for the requested plan. Does NOT create a
// CardRequest yet -- that only happens after payment is verified, so a
// cancelled/failed checkout never leaves an orphaned pending request.
router.post('/upgrade-order', requireAuth, async (req, res) => {
  try {
    const razorpay = getRazorpay();
    if (!razorpay) {
      return res.status(503).json({ error: 'Payments are not configured yet.' });
    }

    const { requestedPlan, deliveryAddressId } = req.body;
    if (!requestedPlan) return res.status(400).json({ error: 'requestedPlan is required' });
    if (!deliveryAddressId) return res.status(400).json({ error: 'Choose a delivery address before payment.' });

    const plan = await CardPlan.findOne({ key: requestedPlan.toLowerCase(), active: true });
    if (!plan) return res.status(400).json({ error: 'requestedPlan must match an active card plan' });
    const chargeAmount = getChargeAmount(plan);
    if (!chargeAmount) {
      return res.status(400).json({ error: 'This plan has no price set yet -- ask admin to set one, or use the request-only flow.' });
    }

    // A plan with variants requires picking one or more styles + a
    // quantity for each (e.g. 1x "White Night" + 1x "Revenge Red"); a
    // plan with none keeps the plain single quantity it always had.
    let quantity;
    let variantBreakdown = null;
    if (plan.variants.length > 0) {
      const parsed = parseVariantBreakdown(req.body.variants, plan);
      if (!parsed) return res.status(400).json({ error: 'Choose at least one card style and quantity.' });
      quantity = parsed.total;
      variantBreakdown = parsed.breakdown;
    } else {
      quantity = parseQuantity(req.body.quantity);
    }

    let deliveryAddress = null;
    if (deliveryAddressId === 'profile') {
      const client = await Client.findOne({ clientId: req.user.clientId })
        .select('fullName phone addressLine1 addressLine2 addressCountry addressState addressCity addressPincode');
      if (client && client.addressLine1 && client.addressCity && client.addressPincode) {
        deliveryAddress = {
          name: client.fullName || 'Valued Customer',
          phone: client.phone || '',
          line1: client.addressLine1,
          line2: client.addressLine2 || '',
          country: client.addressCountry || 'India',
          state: client.addressState || '',
          city: client.addressCity || '',
          district: client.addressDistrict || '',
          pincode: client.addressPincode,
        };
      }
    } else if (mongoose.isValidObjectId(deliveryAddressId)) {
      deliveryAddress = await ClientAddress.findOne({ _id: deliveryAddressId, clientId: req.user.clientId });
    }
    if (!deliveryAddress) {
      // Fallback check if client profile matches
      const client = await Client.findOne({ clientId: req.user.clientId })
        .select('fullName phone addressLine1 addressLine2 addressCountry addressState addressCity addressPincode');
      if (client && client.addressLine1 && client.addressCity && client.addressPincode) {
        deliveryAddress = {
          name: client.fullName || 'Valued Customer',
          phone: client.phone || '',
          line1: client.addressLine1,
          line2: client.addressLine2 || '',
          country: client.addressCountry || 'India',
          state: client.addressState || '',
          city: client.addressCity || '',
          district: client.addressDistrict || '',
          pincode: client.addressPincode,
        };
      }
    }
    if (!deliveryAddress) return res.status(400).json({ error: 'The selected delivery address was not found.' });

    const subtotal = chargeAmount * quantity;
    const settings = await SiteSetting.findOne({ key: 'global' });
    const deliveryFee =
      (await resolveDeliveryFee(deliveryAddress.state, DEFAULT_POSTER_WEIGHT_GRAMS)) ?? (settings?.deliveryFee ?? 0);
    const totals = computeMagicPosterTotals(subtotal, deliveryFee, settings?.gstPercent ?? 0);

    const variantById = Object.fromEntries(plan.variants.map((variant) => [variant._id.toString(), variant]));
    const invoiceItems = variantBreakdown
      ? variantBreakdown.map((entry) => ({
          name: `${plan.name} - ${variantById[String(entry.variantId)]?.name || 'Card'}`,
          unitPrice: chargeAmount,
          quantity: entry.quantity,
        }))
      : [{ name: plan.name, unitPrice: chargeAmount, quantity }];

    const order = await razorpay.orders.create({
      amount: Math.round(totals.amount * 100), // Razorpay wants paise, the smallest unit
      currency: 'INR',
      receipt: `upg_${req.user.clientId}_${Date.now()}`,
      // Razorpay notes are flat string values -- the breakdown array is
      // stringified, parsed back out in upgrade-confirm below.
      notes: {
        clientId: req.user.clientId,
        requestedPlan: plan.key,
        quantity,
        variantBreakdown: variantBreakdown ? JSON.stringify(variantBreakdown) : '',
      },
    });

    // Store an unpaid checkout record up front, just like Magic Poster
    // orders do. It carries the immutable address/pricing snapshot across
    // the Razorpay round trip. Abandoned rows are hidden from both request
    // history endpoints; confirmation promotes this same row to paid.
    const checkoutRequest = await CardRequest.create({
      clientId: req.user.clientId,
      type: 'upgrade',
      requestedPlan: plan.key,
      status: 'pending',
      paymentStatus: 'unpaid',
      placedByAdmin: req.user.impersonatedBy || null,
      razorpayOrderId: order.id,
      orderNumber: await nextOrderNumber(),
      quantity,
      variantBreakdown: variantBreakdown || [],
      invoiceItems,
      subtotal: totals.subtotal,
      deliveryFee: totals.deliveryFee,
      gstPercent: totals.gstPercent,
      gstAmount: totals.gstAmount,
      amount: totals.amount,
      delivery: {
        name: deliveryAddress.name,
        phone: deliveryAddress.phone,
        line1: deliveryAddress.line1,
        line2: deliveryAddress.line2 || '',
        country: deliveryAddress.country,
        state: deliveryAddress.state,
        city: deliveryAddress.city,
        district: deliveryAddress.district || '',
        pincode: deliveryAddress.pincode,
      },
    });

    res.json({
      orderId: order.id,
      amount: order.amount,
      currency: order.currency,
      keyId: process.env.RAZORPAY_KEY_ID,
      planName: plan.name,
      quantity,
      mongoRequestId: checkoutRequest._id,
      orderNumber: checkoutRequest.orderNumber,
      breakdown: totals,
    });
  } catch (err) {
    console.error('[profile/upgrade-order POST]', err);
    res.status(500).json({ error: 'Failed to start payment' });
  }
});

// POST /api/profile/upgrade-confirm
// Verifies the payment signature Razorpay's checkout returns, and only
// creates the CardRequest once that verification passes. This is the step
// that actually proves the payment is real -- never trust the frontend's
// word alone that a payment succeeded.
router.post('/upgrade-confirm', requireAuth, async (req, res) => {
  try {
    if (!process.env.RAZORPAY_KEY_SECRET) {
      return res.status(503).json({ error: 'Payments are not configured yet.' });
    }

    const {
      requestedPlan, razorpay_order_id, razorpay_payment_id, razorpay_signature,
      designFrontUrl, designBackUrl,
    } = req.body;
    if (!requestedPlan || !razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
      return res.status(400).json({ error: 'Missing payment verification fields' });
    }

    const expectedSignature = crypto
      .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
      .update(`${razorpay_order_id}|${razorpay_payment_id}`)
      .digest('hex');

    if (expectedSignature !== razorpay_signature) {
      return res.status(400).json({ error: 'Payment verification failed -- signature mismatch.' });
    }

    // A retried/duplicate confirm for a payment already recorded -- return
    // the existing request instead of re-running any of the writes below.
    // Matters more now than it used to: this route also mints physical
    // Card placeholders (see below), and a duplicate confirm would mint
    // duplicates nobody actually paid for.
    const existingRequest = await CardRequest.findOne({ razorpayPaymentId: stringEq(razorpay_payment_id) });
    if (existingRequest) return res.status(200).json(existingRequest);

    const checkoutRequest = await CardRequest.findOne({
      clientId: req.user.clientId,
      razorpayOrderId: razorpay_order_id,
      paymentStatus: 'unpaid',
    });
    if (checkoutRequest && checkoutRequest.requestedPlan !== requestedPlan.toLowerCase()) {
      return res.status(400).json({ error: 'Payment order does not match the selected card plan.' });
    }

    // Design fields don't affect the charge amount, so there's no
    // tampering risk in trusting them straight from this request body --
    // same trust level requestedPlan itself already has here (no
    // order.notes cross-check exists for it either). The variant
    // breakdown DOES determine how the charge amount was computed, so
    // (like quantity below) it's read from the order's own notes, never
    // trusted from this request body directly.
    const plan = await CardPlan.findOne({ key: requestedPlan.toLowerCase() });
    if (!plan) return res.status(400).json({ error: 'requestedPlan must match an existing card plan' });
    if (plan.requiresDesignUpload && (!designFrontUrl || !designBackUrl)) {
      return res.status(400).json({ error: 'Front and back design uploads are required for this plan.' });
    }

    // Quantity AND the variant breakdown both come from the ORDER we
    // created (server-controlled at create-order time), never from this
    // request's body -- otherwise someone could pay for 1 card and just
    // claim a bigger quantity/breakdown here to get free spare cards. The
    // order's notes are the source of truth for what was actually paid for.
    const order = await getRazorpay().orders.fetch(razorpay_order_id);
    // The signature only proves *an* order was paid. Make sure it was THIS client's order for THIS plan.
    if (order?.notes?.clientId !== req.user.clientId || order?.notes?.requestedPlan !== plan.key) {
      return res.status(400).json({ error: 'Payment order does not match the selected card plan.' });
    }
    const quantity = parseQuantity(order?.notes?.quantity);
    let variantBreakdown = [];
    if (order?.notes?.variantBreakdown) {
      try {
        variantBreakdown = JSON.parse(order.notes.variantBreakdown);
      } catch {
        variantBreakdown = [];
      }
    }
    if (plan.variants.length > 0 && variantBreakdown.length === 0) {
      return res.status(400).json({ error: 'A valid card variant must be selected for this plan.' });
    }
    // The client's own profile/card record only carries ONE variant
    // (Client.cardVariantId) -- the first style they picked, same
    // convention a single-variant order already had (there was only ever
    // one to pick from before). Any additional styles/quantities from the
    // breakdown are for admin to encode as extra physical copies (see
    // CardRequest.variantBreakdown), not reflected on the account itself.
    const primaryVariantId = variantBreakdown[0]?.variantId || null;

    // A client can now own cards across several DIFFERENT plans at once
    // (e.g. 2 Custom + 3 Limited Edition) -- a purchase here always ADDS
    // cards, same as a repeat purchase of the same plan already did,
    // rather than replacing whatever plan they were on before. Whether
    // this is their very first card ever decides how the legacy
    // Client.cardType/cardVariantId mirror below gets touched.
    const hadAnyCardsBefore = (await Card.countDocuments({ clientId: req.user.clientId })) > 0;

    // Payment is verified above -- that IS the trust step now, so this
    // applies immediately rather than sitting in the admin queue waiting
    // for a manual Approve. The old manual flow (no price set) still goes
    // through admin review, since nothing has actually proven payment
    // there. Also sets paid: true unconditionally -- this same endpoint
    // now doubles as "get your first card" for a freshly self-registered
    // client with no cardType yet, not just later upgrades.
    const clientUpdates = { paid: true };
    // Client.cardType/cardVariantId are a legacy mirror of "Card #1" (see
    // Card.js's own comment) -- only meaningful to update here when this
    // purchase actually IS creating card #1. Once a client already has at
    // least one card, a later purchase of a DIFFERENT plan adds a new
    // card without touching that mirror, so it doesn't get silently
    // overwritten by whatever plan they happened to buy most recently.
    if (!hadAnyCardsBefore) {
      clientUpdates.cardType = requestedPlan.toLowerCase();
      clientUpdates.cardVariantId = plan.variants.length > 0 ? primaryVariantId : null;
    }
    // Client-level design images are shared across every Custom-plan card
    // on the account (there's no per-card design field) -- only ever SET
    // here when this purchase's own plan actually needs one. Leaving them
    // out of the update entirely (not nulling them) when it doesn't is
    // what stops, e.g., buying a Basic card from wiping out the design
    // already in use by an existing Custom card on the same account.
    if (plan.requiresDesignUpload) {
      clientUpdates.customDesignFrontUrl = designFrontUrl;
      clientUpdates.customDesignBackUrl = designBackUrl;
    }
    await Client.findOneAndUpdate({ clientId: req.user.clientId }, { $set: clientUpdates });

    let request;
    if (checkoutRequest) {
      checkoutRequest.status = 'approved';
      checkoutRequest.paymentStatus = 'paid';
      checkoutRequest.razorpayPaymentId = razorpay_payment_id;
      checkoutRequest.amountPaid = order.amount / 100;
      request = await checkoutRequest.save();
    } else {
      // Compatibility for a payment order created just before this checkout
      // snapshot feature was deployed. It remains a valid paid request, but
      // cannot expose an invoice because no historical address/tax snapshot
      // exists for it.
      request = await CardRequest.create({
        clientId: req.user.clientId,
        type: 'upgrade',
        requestedPlan: requestedPlan.toLowerCase(),
        status: 'approved',
        paymentStatus: 'paid',
        razorpayOrderId: razorpay_order_id,
        razorpayPaymentId: razorpay_payment_id,
        amountPaid: order.amount / 100,
        quantity,
        variantBreakdown,
      });
    }

    // One trackable physical card per unit paid for -- a repeat purchase
    // against a client who already has a (possibly already-delivered) card
    // used to leave no way to fulfill the new one; this gives it its own
    // Card record instead of silently reusing the existing fulfillment state.
    await createCardsForPurchase({
      clientId: req.user.clientId,
      cardType: requestedPlan.toLowerCase(),
      quantity,
      variantBreakdown,
      purchaseRequestId: request._id,
      orderNumber: request.orderNumber,
    });

    res.status(201).json(request);
  } catch (err) {
    console.error('[profile/upgrade-confirm POST]', err);
    res.status(500).json({ error: 'Failed to confirm payment' });
  }
});

// -----------------------------------------------------------------------
// Saved delivery addresses -- an address book a client builds up, picked
// from at Magic Poster checkout (see client-app's MagicPosterCart.jsx)
// instead of retyping the same address every order.
// -----------------------------------------------------------------------

// GET /api/profile/addresses
router.get('/addresses', requireAuth, async (req, res) => {
  const addresses = await ClientAddress.find({ clientId: req.user.clientId }).sort({ isDefault: -1, createdAt: -1 });

  // If specific shop delivery addresses exist, return them
  if (addresses.length > 0) {
    return res.json(addresses);
  }

  // Else fallback: if no shop delivery address exists, show the profile settings address (public profile address)
  const client = await Client.findOne({ clientId: req.user.clientId })
    .select('fullName phone addressLine1 addressLine2 addressCountry addressState addressCity addressPincode');

  if (client && client.addressLine1 && client.addressCity && client.addressPincode) {
    return res.json([
      {
        _id: 'profile',
        label: 'Profile Address',
        name: client.fullName || 'Valued Customer',
        phone: client.phone || '',
        line1: client.addressLine1,
        line2: client.addressLine2 || '',
        country: client.addressCountry || 'India',
        state: client.addressState || '',
        city: client.addressCity || '',
        district: client.addressDistrict || '',
        pincode: client.addressPincode,
        isDefault: true,
        isFromProfile: true,
      },
    ]);
  }

  res.json([]);
});

// POST /api/profile/addresses
router.post('/addresses', requireAuth, async (req, res) => {
  try {
    const { label, name, phone, line1, line2, country, state, district, city, pincode, isDefault } = req.body;
    if (!name || !phone || !line1 || !country || !state || !city || !pincode) {
      return res.status(400).json({ error: 'Name, phone, address line 1, country, state, city and pincode are required.' });
    }
    if (isDefault) {
      await ClientAddress.updateMany({ clientId: req.user.clientId }, { $set: { isDefault: false } });
    }
    const address = await ClientAddress.create({
      clientId: req.user.clientId,
      label,
      name,
      phone,
      line1,
      line2,
      country,
      state,
      district: district || '',
      city,
      pincode,
      isDefault: Boolean(isDefault),
    });
    res.status(201).json(address);
  } catch (err) {
    console.error('[profile/addresses POST]', err);
    res.status(500).json({ error: 'Failed to save address' });
  }
});

// PATCH /api/profile/addresses/:id
router.patch('/addresses/:id', requireAuth, async (req, res) => {
  try {
    const address = await ClientAddress.findOne({ _id: req.params.id, clientId: req.user.clientId });
    if (!address) return res.status(404).json({ error: 'Address not found' });
    const addressBefore = address.toObject();
    for (const field of ['label', 'name', 'phone', 'line1', 'line2', 'country', 'state', 'district', 'city', 'pincode']) {
      if (req.body[field] !== undefined) address[field] = req.body[field];
    }
    if (req.body.isDefault === true) {
      await ClientAddress.updateMany({ clientId: req.user.clientId, _id: { $ne: address._id } }, { $set: { isDefault: false } });
      address.isDefault = true;
    } else if (req.body.isDefault === false) {
      address.isDefault = false;
    }
    await address.save();
    try {
      noteChanges(req, diffFields(addressBefore, address.toObject(), ['label', 'name', 'phone', 'line1', 'line2', 'country', 'state', 'district', 'city', 'pincode', 'isDefault']));
    } catch { /* activity log only */ }
    res.json(address);
  } catch (err) {
    console.error('[profile/addresses PATCH]', err);
    res.status(500).json({ error: 'Failed to update address' });
  }
});

// DELETE /api/profile/addresses/:id
router.delete('/addresses/:id', requireAuth, async (req, res) => {
  const address = await ClientAddress.findOneAndDelete({ _id: req.params.id, clientId: req.user.clientId });
  if (!address) return res.status(404).json({ error: 'Address not found' });
  res.json({ ok: true });
});

// -----------------------------------------------------------------------
// Magic Poster cart checkout -- unlike upgrade-order above, the
// MagicPosterOrder doc is created up front (paymentStatus 'unpaid'), not
// only after payment confirms. A cart's items + delivery address don't
// fit safely in Razorpay's own small `notes` fields the way a single
// plan/quantity does, so there's nowhere else to carry them across the
// create-order -> confirm gap. An abandoned/unpaid doc is harmless --
// admin's order list only ever shows paymentStatus 'paid' rows.
// -----------------------------------------------------------------------

// Per-piece weight, delivery-fee lookup and cart piece loading are shared with the public delivery estimate on the
// poster page -- see utils/deliveryQuote.js.

// POST /api/profile/magic-poster/pricing -- body { items: [{magicArtId,
// quantity}], state }. Delivery fee depends on BOTH the destination lane
// and the whole cart's combined weight (see utils/deliveryRates.js), so
// this needs the same item list checkout has, not just a state name --
// hence POST instead of a plain GET. `state` is optional (no address
// chosen yet shows the site's generic flat SiteSetting.deliveryFee as a
// placeholder instead). Display-only: the actual charged amount is always
// recomputed + snapshotted server-side in POST /magic-poster/order below,
// never trusted from what this endpoint returns or from anything the
// client sends.
router.post('/magic-poster/pricing', requireAuth, async (req, res) => {
  const { items, state } = req.body;
  const settings = await SiteSetting.findOne({ key: 'global' });

  let totalWeightGrams = 0;
  if (Array.isArray(items) && items.length) {
    const artIds = [...new Set(items.map((i) => i.magicArtId))];
    const pieceById = await loadPosterPieces(artIds);
    for (const raw of items) {
      const piece = pieceById[raw.magicArtId]?.piece;
      if (!piece) continue;
      const quantity = Math.min(MAX_MAGIC_POSTER_ITEM_QUANTITY, Math.max(1, parseInt(raw.quantity, 10) || 1));
      totalWeightGrams += pieceWeightGrams(piece) * quantity;
    }
  }

  const stateFee = await resolveDeliveryFee((state || '').trim(), totalWeightGrams);
  res.json({ deliveryFee: stateFee ?? (settings?.deliveryFee ?? 0), gstPercent: settings?.gstPercent ?? 0 });
});

// POST /api/profile/magic-poster/order
router.post('/magic-poster/order', requireAuth, async (req, res) => {
  try {
    const razorpay = getRazorpay();
    if (!razorpay) {
      return res.status(503).json({ error: 'Payments are not configured yet.' });
    }

    const { items, delivery } = req.body;
    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: 'Your cart is empty.' });
    }
    const d = delivery || {};
    if (!d.name || !d.phone || !d.line1 || !d.country || !d.state || !d.city || !d.pincode) {
      return res.status(400).json({ error: 'Full delivery details are required.' });
    }

    // Resolve + price every item server-side -- never trust a unitPrice
    // from the request body, same principle as upgrade-order trusting
    // only the plan record's own price, not anything the client sends.
    const artIds = [...new Set(items.map((i) => i.magicArtId))];
    const pieceById = await loadPosterPieces(artIds);

    const resolvedItems = [];
    let totalWeightGrams = 0;
    for (const raw of items) {
      const found = pieceById[raw.magicArtId];
      const piece = found?.piece;
      if (!piece) return res.status(400).json({ error: 'One of the posters in your cart no longer exists.' });
      if (!piece.active) return res.status(400).json({ error: `"${piece.name || 'This poster'}" is not available right now. Please remove it from your cart.` });
      const unitPrice = getMagicArtChargeAmount(piece);
      if (!unitPrice) return res.status(400).json({ error: `"${piece.name || 'This poster'}" isn't available for purchase yet.` });
      const quantity = Math.min(MAX_MAGIC_POSTER_ITEM_QUANTITY, Math.max(1, parseInt(raw.quantity, 10) || 1));
      resolvedItems.push({ magicArtId: piece._id, kind: found.kind, name: piece.name || '', unitPrice, quantity });
      totalWeightGrams += pieceWeightGrams(piece) * quantity;
    }

    const subtotal = resolvedItems.reduce((sum, i) => sum + i.unitPrice * i.quantity, 0);

    // Delivery fee is resolved from the order's OWN delivery state + the
    // cart's combined weight (never trusted from the client), GST from the
    // global admin setting -- both snapshotted onto this order now so a
    // later rate/GST change never rewrites what this order actually
    // charged (same principle as resolvedItems' unitPrice above).
    const settings = await SiteSetting.findOne({ key: 'global' });
    const deliveryFee = (await resolveDeliveryFee(d.state, totalWeightGrams)) ?? (settings?.deliveryFee ?? 0);
    const totals = computeMagicPosterTotals(subtotal, deliveryFee, settings?.gstPercent ?? 0);

    const order = await razorpay.orders.create({
      amount: Math.round(totals.amount * 100), // paise
      currency: 'INR',
      receipt: `mpo_${req.user.clientId}_${Date.now()}`,
      notes: { clientId: req.user.clientId, kind: 'magic-poster' },
    });

    // orderNumber is assigned here (not just once paid) so an order can be
    // looked up from the moment it's placed -- trackingId doesn't exist
    // until it ships, so it's useless for a brand-new order.
    const orderNumber = await nextOrderNumber();

    const doc = await MagicPosterOrder.create({
      clientId: req.user.clientId,
      orderNumber,
      items: resolvedItems,
      subtotal: totals.subtotal,
      deliveryFee: totals.deliveryFee,
      gstPercent: totals.gstPercent,
      gstAmount: totals.gstAmount,
      amount: totals.amount,
      razorpayOrderId: order.id,
      delivery: {
        name: d.name, phone: d.phone, line1: d.line1, line2: d.line2 || '', country: d.country, state: d.state, district: d.district || '', city: d.city, pincode: d.pincode,
      },
    });

    res.json({
      orderId: order.id,
      amount: order.amount,
      currency: order.currency,
      keyId: process.env.RAZORPAY_KEY_ID,
      mongoOrderId: doc._id,
      orderNumber: doc.orderNumber,
      breakdown: totals,
    });
  } catch (err) {
    console.error('[profile/magic-poster/order POST]', err);
    res.status(500).json({ error: 'Failed to start payment' });
  }
});

// POST /api/profile/magic-poster/confirm
router.post('/magic-poster/confirm', requireAuth, async (req, res) => {
  try {
    if (!process.env.RAZORPAY_KEY_SECRET) {
      return res.status(503).json({ error: 'Payments are not configured yet.' });
    }

    const { mongoOrderId, razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body;
    if (!mongoOrderId || !razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
      return res.status(400).json({ error: 'Missing payment verification fields' });
    }

    const expectedSignature = crypto
      .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
      .update(`${razorpay_order_id}|${razorpay_payment_id}`)
      .digest('hex');
    if (expectedSignature !== razorpay_signature) {
      return res.status(400).json({ error: 'Payment verification failed -- signature mismatch.' });
    }

    // A retried/duplicate confirm for a payment already recorded -- return
    // the existing order instead of re-running the write below.
    const existing = await MagicPosterOrder.findOne({ razorpayPaymentId: stringEq(razorpay_payment_id) });
    if (existing) return res.status(200).json(existing);

    // Must be the SAME order this client created at checkout-start -- stops
    // someone confirming a payment against an order that isn't theirs.
    const doc = await MagicPosterOrder.findOne({
      _id: mongoOrderId,
      clientId: req.user.clientId,
      razorpayOrderId: razorpay_order_id,
    });
    if (!doc) return res.status(404).json({ error: 'Order not found' });

    doc.paymentStatus = 'paid';
    doc.amountPaid = doc.amount;
    doc.razorpayPaymentId = razorpay_payment_id;
    await doc.save();

    res.status(201).json(doc);
  } catch (err) {
    console.error('[profile/magic-poster/confirm POST]', err);
    res.status(500).json({ error: 'Failed to confirm payment' });
  }
});

// GET /api/profile/magic-poster/orders -- this client's own paid Magic
// Poster orders, for the dashboard's own order-tracking view (mirrors
// admin's GET /api/admin/magic-poster-orders, scoped to just this client
// and with no need to join in a client name).
//
// Two modes: a plain `?q=` lookup (the dashboard's search box -- a
// case-insensitive partial match against either orderNumber or trackingId,
// still scoped to this client's own orders only -- orderNumber exists from
// the moment an order is placed, trackingId only once it ships), or the
// default paginated browse (`?skip=&limit=`, "Load more" style -- fetches
// one extra row past `limit` to cheaply know `hasMore` without a separate
// count query).
router.get('/magic-poster/orders', requireAuth, async (req, res) => {
  const filter = { clientId: req.user.clientId, paymentStatus: 'paid' };

  if (req.query.q) {
    const escaped = String(req.query.q).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rx = new RegExp(escaped, 'i');
    filter.$or = [{ orderNumber: rx }, { trackingId: rx }];
    const orders = await MagicPosterOrder.find(filter).sort({ createdAt: -1 });
    return res.json({ orders, hasMore: false });
  }

  const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 10));
  const skip = Math.max(0, parseInt(req.query.skip, 10) || 0);
  const orders = await MagicPosterOrder.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit + 1);
  res.json({ orders: orders.slice(0, limit), hasMore: orders.length > limit });
});

// GET /api/profile/magic-poster/orders/:id/invoice -- GST invoice PDF for
// one of this client's own PAID orders. Ownership-checked (clientId must
// match) and paymentStatus-checked (no invoice for an unpaid/abandoned
// cart), same scoping as every other client-scoped route in this file.
router.get('/magic-poster/orders/:id/invoice', requireAuth, async (req, res) => {
  const order = await MagicPosterOrder.findOne({ _id: req.params.id, clientId: req.user.clientId, paymentStatus: 'paid' });
  if (!order) return res.status(404).json({ error: 'Order not found' });
  const client = await Client.findOne({ clientId: req.user.clientId }).select('fullName');
  res.set({
    'Content-Type': 'application/pdf',
    'Content-Disposition': `attachment; filename="invoice-${order.orderNumber}.pdf"`,
  });
  const invoiceSettings = await SiteSetting.findOne({ key: 'global' }).select('homeTheme');
  buildInvoicePdf(order, client, res, { theme: invoiceSettings?.homeTheme });
});

// -----------------------------------------------------------------------
// New card purchase -- real purchase, same pattern as upgrade above.
// Since a new physical card means a brand new account (its own clientId,
// its own login), payment confirmation here actually creates that
// account automatically -- generates login credentials the same way the
// admin's "create client" flow does, and hands them back to whoever paid
// so they can pass them along (to themselves, or to whoever the card is
// actually for).
// -----------------------------------------------------------------------

function generateTempPassword() {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  return Array.from(crypto.randomFillSync(new Uint8Array(12)))
    .map((b) => alphabet[b % alphabet.length])
    .join('');
}

// POST /api/profile/new-card-order
router.post('/new-card-order', requireAuth, async (req, res) => {
  try {
    const razorpay = getRazorpay();
    if (!razorpay) {
      return res.status(503).json({ error: 'Payments are not configured yet.' });
    }

    const { requestedPlan, recipientName, recipientEmail } = req.body;
    if (!requestedPlan || !recipientName || !recipientEmail) {
      return res.status(400).json({ error: 'requestedPlan, recipientName, and recipientEmail are required' });
    }

    const plan = await CardPlan.findOne({ key: requestedPlan.toLowerCase(), active: true });
    if (!plan) return res.status(400).json({ error: 'requestedPlan must match an active card plan' });
    const chargeAmount = getChargeAmount(plan);
    if (!chargeAmount) {
      return res.status(400).json({ error: 'This plan has no price set yet -- ask admin to set one.' });
    }

    const existing = await Client.findOne(Client.byLoginEmail(recipientEmail.toLowerCase()));
    if (existing) {
      return res.status(409).json({ error: 'An account with this email already exists.' });
    }

    // Same "one or more styles + a quantity each" shape as upgrade-order
    // above -- see that route's own comment.
    let quantity;
    let variantBreakdown = null;
    if (plan.variants.length > 0) {
      const parsed = parseVariantBreakdown(req.body.variants, plan);
      if (!parsed) return res.status(400).json({ error: 'Choose at least one card style and quantity.' });
      quantity = parsed.total;
      variantBreakdown = parsed.breakdown;
    } else {
      quantity = parseQuantity(req.body.quantity);
    }

    const order = await razorpay.orders.create({
      amount: Math.round(chargeAmount * quantity * 100),
      currency: 'INR',
      receipt: `new_${req.user.clientId}_${Date.now()}`,
      notes: {
        purchasedBy: req.user.clientId,
        requestedPlan: plan.key,
        recipientEmail: recipientEmail.toLowerCase(),
        quantity,
        variantBreakdown: variantBreakdown ? JSON.stringify(variantBreakdown) : '',
      },
    });

    res.json({
      orderId: order.id,
      amount: order.amount,
      currency: order.currency,
      keyId: process.env.RAZORPAY_KEY_ID,
      planName: plan.name,
      quantity,
    });
  } catch (err) {
    console.error('[profile/new-card-order POST]', err);
    res.status(500).json({ error: 'Failed to start payment' });
  }
});

// POST /api/profile/new-card-confirm
router.post('/new-card-confirm', requireAuth, async (req, res) => {
  try {
    if (!process.env.RAZORPAY_KEY_SECRET) {
      return res.status(503).json({ error: 'Payments are not configured yet.' });
    }

    const {
      requestedPlan,
      recipientName,
      recipientEmail,
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature,
      designFrontUrl,
      designBackUrl,
    } = req.body;
    if (!requestedPlan || !recipientName || !recipientEmail || !razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
      return res.status(400).json({ error: 'Missing required fields' });
    }

    const expectedSignature = crypto
      .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
      .update(`${razorpay_order_id}|${razorpay_payment_id}`)
      .digest('hex');

    if (expectedSignature !== razorpay_signature) {
      return res.status(400).json({ error: 'Payment verification failed -- signature mismatch.' });
    }

    // Same reasoning as upgrade-confirm above -- a retried/duplicate confirm
    // shouldn't re-run the writes below (which now includes minting real
    // Card placeholders, not just the CardRequest audit row). The recipient-
    // email check further down already catches most duplicate calls too,
    // but this fires first and avoids relying on that as the only guard.
    const existingRequest = await CardRequest.findOne({ razorpayPaymentId: stringEq(razorpay_payment_id) });
    if (existingRequest) return res.status(200).json(existingRequest);

    // Same reasoning as upgrade-confirm above: design fields don't affect
    // the charge amount, so trusting them from this request body carries
    // no tampering risk -- the variant breakdown DOES, so it's read from
    // the order's own notes below instead.
    const plan = await CardPlan.findOne({ key: requestedPlan.toLowerCase() });
    if (!plan) return res.status(400).json({ error: 'requestedPlan must match an existing card plan' });
    if (plan.requiresDesignUpload && (!designFrontUrl || !designBackUrl)) {
      return res.status(400).json({ error: 'Front and back design uploads are required for this plan.' });
    }

    // Same as upgrade-confirm above: quantity AND the variant breakdown
    // both come from the order WE created, never trusted from this
    // request body directly.
    const order = await getRazorpay().orders.fetch(razorpay_order_id);
    if (
      order?.notes?.purchasedBy !== req.user.clientId ||
      order?.notes?.requestedPlan !== plan.key ||
      order?.notes?.recipientEmail !== recipientEmail.toLowerCase()
    ) {
      return res.status(400).json({ error: 'Payment order does not match this purchase.' });
    }
    const quantity = parseQuantity(order?.notes?.quantity);
    let variantBreakdown = [];
    if (order?.notes?.variantBreakdown) {
      try {
        variantBreakdown = JSON.parse(order.notes.variantBreakdown);
      } catch {
        variantBreakdown = [];
      }
    }
    if (plan.variants.length > 0 && variantBreakdown.length === 0) {
      return res.status(400).json({ error: 'A valid card variant must be selected for this plan.' });
    }
    const primaryVariantId = variantBreakdown[0]?.variantId || null;

    const existing = await Client.findOne(Client.byLoginEmail(recipientEmail.toLowerCase()));
    if (existing) {
      // Payment already succeeded at this point -- can't silently drop it.
      // Surface this clearly so admin can sort it out manually rather than
      // losing track of a paid-for card with nowhere to go.
      return res.status(409).json({
        error: 'Payment succeeded, but an account with this email already exists. Contact admin with your payment ID: ' + razorpay_payment_id,
      });
    }

    const tempPassword = generateTempPassword();
    const passwordHash = await bcrypt.hash(tempPassword, 12);
    const clientId = nanoid(10);

    const newClient = await Client.create({
      clientId,
      loginEmail: recipientEmail.toLowerCase(),
      passwordHash,
      fullName: recipientName,
      cardType: requestedPlan.toLowerCase(),
      cardVariantId: plan.variants.length > 0 ? primaryVariantId : null,
      customDesignFrontUrl: plan.requiresDesignUpload ? designFrontUrl : null,
      customDesignBackUrl: plan.requiresDesignUpload ? designBackUrl : null,
      paid: true, // verified above -- real payment already happened
      mustChangePassword: true,
    });

    const purchaseRequest = await CardRequest.create({
      clientId: req.user.clientId, // who paid, for audit -- not the new account
      type: 'new_card',
      requestedPlan: requestedPlan.toLowerCase(), // needed to resolve variantBreakdown's variantId for admin display (see admin.js's GET /requests)
      note: `Purchased for ${recipientName} <${recipientEmail}> -- new clientId ${clientId}${quantity > 1 ? ` -- ${quantity} physical cards for this one profile` : ''}`,
      status: 'fulfilled', // account already exists, nothing left for admin to do but encode the physical card(s)
      paymentStatus: 'paid',
      razorpayOrderId: razorpay_order_id,
      razorpayPaymentId: razorpay_payment_id,
      quantity,
      variantBreakdown,
    });

    // Cards belong to the new recipient's account, not the purchaser who
    // paid for them (CardRequest above is attributed to the purchaser for
    // audit purposes only).
    await createCardsForPurchase({
      clientId: newClient.clientId,
      cardType: requestedPlan.toLowerCase(),
      quantity,
      variantBreakdown,
      purchaseRequestId: purchaseRequest._id,
      orderNumber: purchaseRequest.orderNumber,
    });

    res.status(201).json({
      clientId: newClient.clientId,
      loginEmail: newClient.loginEmail,
      tempPassword, // shown once -- pass this along to whoever the card is for
      cardType: newClient.cardType,
      publicUrl: `${process.env.PUBLIC_BASE_URL}/c/${newClient.clientId}`,
      quantity,
    });
  } catch (err) {
    console.error('[profile/new-card-confirm POST]', err);
    res.status(500).json({ error: 'Failed to confirm payment' });
  }
});

// POST /api/profile/requests
router.post('/requests', requireAuth, async (req, res) => {
  try {
    const { type, requestedPlan, note } = req.body;
    if (!['upgrade', 'new_card'].includes(type)) {
      return res.status(400).json({ error: "type must be 'upgrade' or 'new_card'" });
    }

    if (type === 'upgrade') {
      if (!requestedPlan) return res.status(400).json({ error: 'requestedPlan is required for an upgrade request' });
      const plan = await CardPlan.findOne({ key: requestedPlan.toLowerCase(), active: true });
      if (!plan) return res.status(400).json({ error: 'requestedPlan must match an active card plan' });
    }

    const request = await CardRequest.create({
      clientId: req.user.clientId,
      type,
      requestedPlan: type === 'upgrade' ? requestedPlan.toLowerCase() : null,
      note: note || '',
    });

    res.status(201).json(request);
  } catch (err) {
    console.error('[profile/requests POST]', err);
    res.status(500).json({ error: 'Failed to submit request' });
  }
});

// GET /api/profile/requests -- the client's own request history, so a
// submitted request doesn't just disappear from their view.
router.get('/requests', requireAuth, async (req, res) => {
  const requests = await CardRequest.find({
    clientId: req.user.clientId,
    $or: [{ paymentStatus: 'paid' }, { razorpayOrderId: null }],
  }).sort({ createdAt: -1 });

  // Fulfillment is stored per physical Card, while this endpoint returns
  // the purchase-level CardRequest history. Join them here so tracking set
  // from the Fulfillment screen also appears in /dashboard/upgrade. New
  // cards have an exact purchaseRequestId/orderNumber link; the timestamp
  // fallback covers purchases created before those fields were introduced.
  const cards = await Card.find({ clientId: req.user.clientId })
    .select('cardType purchaseRequestId orderNumber trackingId dispatchedAt deliveredAt createdAt')
    .sort({ createdAt: -1 });
  const usedLegacyCardIds = new Set();
  // Plan names for the orders (a plan's key is internal -- e.g. the "Premium" plan's key is "basic").
  const planNameDocs = await CardPlan.find({ key: { $in: [...new Set(requests.map((r) => r.requestedPlan).filter(Boolean))] } }).select('key name').lean();
  const planNameByKey = Object.fromEntries(planNameDocs.map((p) => [p.key, p.name]));

  const result = requests.map((request) => {
    const obj = request.toObject();
    let linkedCards = cards.filter((card) =>
      (card.purchaseRequestId && String(card.purchaseRequestId) === String(request._id))
      || (card.orderNumber && obj.orderNumber && card.orderNumber === obj.orderNumber),
    );

    if (linkedCards.length === 0 && obj.type === 'upgrade' && obj.paymentStatus === 'paid') {
      const requestTime = new Date(obj.createdAt).getTime();
      const samePlanCards = cards
        .filter((card) => !usedLegacyCardIds.has(String(card._id)) && card.cardType === obj.requestedPlan)
        .map((card) => {
          const offset = new Date(card.createdAt).getTime() - requestTime;
          return { card, offset, distance: Math.abs(offset) };
        })
        .filter(({ distance }) => Number.isFinite(distance));
      // Checkout confirmation can happen well after the request snapshot
      // was created, so don't impose a short time window. Prefer cards
      // created after this order, then choose the nearest unmatched ones.
      const afterRequest = samePlanCards.filter(({ offset }) => offset >= -60 * 1000);
      const candidates = (afterRequest.length > 0 ? afterRequest : samePlanCards)
        .sort((a, b) => a.distance - b.distance)
        .slice(0, Math.max(1, Number(obj.quantity) || 1));
      linkedCards = candidates.map(({ card }) => card);
      linkedCards.forEach((card) => usedLegacyCardIds.add(String(card._id)));
    }

    const shipmentCards = linkedCards.filter((card) => card.trackingId || card.dispatchedAt || card.deliveredAt);
    const primaryShipment = shipmentCards.find((card) => card.trackingId) || shipmentCards[0];
    return {
      ...obj,
      planName: planNameByKey[obj.requestedPlan] || null,
      trackingId: obj.trackingId || primaryShipment?.trackingId || null,
      dispatchedAt: obj.dispatchedAt || primaryShipment?.dispatchedAt || null,
      deliveredAt: obj.deliveredAt || primaryShipment?.deliveredAt || null,
      shipments: linkedCards.map((card) => ({
        cardId: card._id,
        trackingId: card.trackingId || null,
        dispatchedAt: card.dispatchedAt || null,
        deliveredAt: card.deliveredAt || null,
      })),
    };
  });

  res.json(result);
});

// GET /api/profile/requests/:id/invoice -- GST invoice for this client's
// own paid card checkout. Manual and legacy requests have no immutable
// delivery/tax snapshot, so they deliberately do not qualify.
router.get('/requests/:id/invoice', requireAuth, async (req, res) => {
  const request = await CardRequest.findOne({
    _id: req.params.id,
    clientId: req.user.clientId,
    paymentStatus: 'paid',
  });
  if (!request) {
    return res.status(404).json({ error: 'Invoice is not available for this card purchase.' });
  }
  const [client, savedAddress] = await Promise.all([
    Client.findOne({ clientId: request.clientId }).select('fullName phone cardType'),
    ClientAddress.findOne({ clientId: request.clientId }).sort({ isDefault: -1, createdAt: -1 }),
  ]);
  const planKey = request.requestedPlan || client?.cardType;
  const plan = planKey ? await CardPlan.findOne({ key: planKey }) : null;
  const invoiceOrder = normalizeCardInvoiceOrder(
    request,
    client,
    plan,
    savedAddress,
    plan ? getChargeAmount(plan) : 0
  );
  res.set({
    'Content-Type': 'application/pdf',
    'Content-Disposition': `attachment; filename="invoice-${invoiceOrder.orderNumber}.pdf"`,
  });
  const invoiceSettings = await SiteSetting.findOne({ key: 'global' }).select('homeTheme');
  buildInvoicePdf(invoiceOrder, client, res, { theme: invoiceSettings?.homeTheme });
});

// ---------------------------------------------------------------------
// AR Layout -- lets a client position their own AR elements (video,
// contact, portfolio, social, huntsworld), instead of only admins being
// able to set one shared arrangement for everyone. If the client hasn't
// customized their own yet, the admin's global default doc is returned
// as a starting point (not saved until the client actually hits Save).
// ---------------------------------------------------------------------

const ArLayout = require('../models/ArLayout');

router.get('/ar-layout', requireAuth, async (req, res) => {
  try {
    const clientId = req.user.clientId;
    // Which of this client's own physical cards -- each can have its own
    // arrangement (see models/ArLayout.js's own cardNumber comment).
    // Defaults to card #1 when omitted, same convention every other
    // per-card route in this file uses.
    const cardNumber = Number(req.query.card) || 1;
    const card = await Card.findOne({ clientId, cardNumber }).select('cardType cardVariantId');
    if (!card) return res.status(404).json({ error: 'Card not found' });
    const resolved = await resolveCardVariant(card);
    let layout = await ArLayout.findOne({ clientId, cardNumber });
    const fallback = (await ArLayout.findOne({ key: 'global' })) || new ArLayout({ key: 'global' });
    const magicCard = resolved.magicEnabled
      ? await MagicBusinessCard.findOne({ clientId, cardNumber }).select('qrX qrY')
      : null;
    const qr = magicCard
      ? { x: magicCard.qrX, y: magicCard.qrY, z: fallback.qr?.z ?? 0 }
      : { ...resolved.defaultQrPosition, z: fallback.qr?.z ?? 0 };
    if (!layout) {
      layout = new ArLayout({
        clientId,
        cardNumber,
        qr,
        video: fallback.video,
        contact: fallback.contact,
        portfolio: fallback.portfolio,
        social: fallback.social,
        huntsworld: fallback.huntsworld,
        model: fallback.model,
        modelRotationX: fallback.modelRotationX,
        modelRotationY: fallback.modelRotationY,
        modelRotationZ: fallback.modelRotationZ,
        modelScale: fallback.modelScale,
        videoRotationX: fallback.videoRotationX,
        videoRotationY: fallback.videoRotationY,
        videoRotationZ: fallback.videoRotationZ,
        videoScaleX: fallback.videoScaleX,
        videoScaleY: fallback.videoScaleY,
        customElements: fallback.customElements,
        buttonTheme: fallback.buttonTheme,
      });
    } else {
      // QR is a physical print position, not a client-editable layout
      // preference. Correct legacy layouts when the selected card changes.
      layout = { ...layout.toObject({ flattenMaps: true }), qr };
    }
    res.json(layout);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/ar-layout', requireAuth, async (req, res) => {
  try {
    const clientId = req.user.clientId;
    const cardNumber = Number(req.body.cardNumber) || 1;

    // Gate on THIS specific card's own plan, not Client.cardType -- a
    // client's card #2 can legitimately be on a different plan than their
    // account-level field (each Card gets its own cardType at purchase,
    // see createCardsForPurchase above).
    const card = await Card.findOne({ clientId, cardNumber }).select('cardType cardVariantId');
    if (!card) return res.status(404).json({ error: 'Card not found' });
    const resolved = await resolveCardVariant(card);
    if (!resolved.arEnabled) {
      return res.status(403).json({ error: 'AR Layout is not included in this card\'s plan.' });
    }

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
      customElements,
      buttonTheme,
    } = req.body || {};
    if (buttonTheme !== undefined && !isMagicButtonTheme(buttonTheme)) return res.status(400).json({ error: 'Unknown button style' });
    const updates = { clientId, cardNumber, updatedBy: req.user.loginEmail || clientId };
    if (buttonTheme !== undefined) updates.buttonTheme = buttonTheme;
    if (qr) updates.qr = qr;
    if (video) updates.video = video;
    if (contact) updates.contact = contact;
    if (portfolio) updates.portfolio = portfolio;
    if (social) updates.social = social;
    if (huntsworld) updates.huntsworld = huntsworld;
    if (model) updates.model = model;
    // Rotation can legitimately BE 0 (reset to default) -- unlike the
    // truthy checks above, that has to still count as "provided".
    if (modelRotationX !== undefined) updates.modelRotationX = modelRotationX;
    if (modelRotationY !== undefined) updates.modelRotationY = modelRotationY;
    if (modelRotationZ !== undefined) updates.modelRotationZ = modelRotationZ;
    if (modelScale !== undefined) updates.modelScale = modelScale;
    if (videoRotationX !== undefined) updates.videoRotationX = videoRotationX;
    if (videoRotationY !== undefined) updates.videoRotationY = videoRotationY;
    if (videoRotationZ !== undefined) updates.videoRotationZ = videoRotationZ;
    if (videoScaleX !== undefined) updates.videoScaleX = videoScaleX;
    if (videoScaleY !== undefined) updates.videoScaleY = videoScaleY;
    // Positions for AR-flagged attributes (see AttributeDefinition.arComponent)
    // -- a whole-map replace, same as every other field here.
    if (customElements && typeof customElements === 'object') updates.customElements = customElements;

    const layout = await ArLayout.findOneAndUpdate(
      { clientId, cardNumber },
      { $set: updates },
      { new: true, upsert: true }
    );
    res.json(layout);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
