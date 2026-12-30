const express = require('express');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const bcrypt = require('bcryptjs');
const { nanoid } = require('nanoid');
const Razorpay = require('razorpay');
const Client = require('../models/Client');
const { tapIncrement, tapLogEntry } = require('../utils/tapSource');
const TapLog = require('../models/TapLog');
const CardPlan = require('../models/CardPlan');
const CatalogEntry = require('../models/CatalogEntry');
const CardRequest = require('../models/CardRequest');
const ContactMessage = require('../models/ContactMessage');
const Contact = require('../models/Contact');
const Notification = require('../models/Notification');
const Card = require('../models/Card');
const CardTicket = require('../models/CardTicket');
const { sendPushToClient } = require('../utils/push');
const { stringEq } = require('../utils/indexedQuery');
const ArLayout = require('../models/ArLayout');
const ArIcon = require('../models/ArIcon');
const MagicArt = require('../models/MagicArt');
const StreetArt = require('../models/StreetArt');
const VideoShort = require('../models/VideoShort');
const MagicBusinessCard = require('../models/MagicBusinessCard');
const AttributeDefinition = require('../models/AttributeDefinition');
const SiteSetting = require('../models/SiteSetting');
const FaqEntry = require('../models/FaqEntry');
const { getChargeAmount, getMagicArtChargeAmount } = require('../utils/pricing');
const { serializePack } = require('../utils/packInfo');
const { attachAutoBadges, recordEvent, setLike, likedIds } = require('../utils/posterStats');
const PosterLike = require('../models/PosterLike');
const { publicPageContent, DEFAULT_FAQS } = require('../utils/magicPosterPage');
const { publicTopRibbon } = require('../utils/topRibbon');
const { safeExt, str, limiter } = require('../utils/upload');

// Unauthenticated writes (orders, contact form, leads): bounded per IP so they can't be used to spam or fill the DB.
const publicWriteLimiter = limiter(40, 15);
const { Country, State, City } = require('country-state-city');
const { localitiesFor } = require('../utils/localities');
const { getGlobalMagicLayoutDefault, mergeMagicLayout } = require('../utils/magicLayout');
const { buildVariantMap, resolveCardVariant } = require('../utils/cardVariant');

const { getDistricts: getIndiaDistricts } = require('india-state-district');
const router = express.Router();

function getRazorpay() {
  if (!process.env.RAZORPAY_KEY_ID || !process.env.RAZORPAY_KEY_SECRET) return null;
  return require('../utils/outbound').withRazorpayTimeout(new Razorpay({ key_id: process.env.RAZORPAY_KEY_ID, key_secret: process.env.RAZORPAY_KEY_SECRET }));
}

function generateTempPassword() {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  return Array.from(crypto.randomFillSync(new Uint8Array(12)))
    .map((b) => alphabet[b % alphabet.length])
    .join('');
}

// Three independent ways a tap can be blocked, returned as a reason string
// (or null if it's fine) so the frontend can show wording specific to
// which one actually happened, instead of one generic message for all of
// them:
//   'owner'       -- Client.cardActive is off (see Settings.jsx's "Card
//                     status") -- the profile owner paused everything
//                     themselves, reversible by them.
//   'deactivated' -- this ONE physical card's own Card.active is off (see
//                     models/Card.js) -- admin turned it off, reversible by
//                     admin (Reactivate).
//   'deleted'     -- a ?card=N was given but no Card record exists for it
//                     anymore -- admin PERMANENTLY deleted it (see DELETE
//                     /api/admin/cards/:cardId); this can never be undone,
//                     that card number is gone for good.
// Cards written before individual card tracking existed have no ?card= in
// their URL at all, so they can only ever hit 'owner' -- there's no way to
// target just one of them individually.
async function cardBlockReason(client, cardNumberParam) {
  if (!client.cardActive || client.withdrawalRequestedAt) return 'owner'; // a closed (consent withdrawn) account's card stops too
  const cardNumber = Number(cardNumberParam);
  if (!cardNumberParam || !Number.isFinite(cardNumber)) return null;
  const card = await Card.findOne({ clientId: client.clientId, cardNumber }).select('active');
  if (!card) return 'deleted';
  if (!card.active) return 'deactivated';
  return null;
}

// GET /api/public/plans
// Active card plans, for the client dashboard's "upgrade" picker. Plan
// names/prices aren't sensitive -- same info a public pricing page would
// show -- so this is deliberately unauthenticated.
router.get('/plans', async (req, res) => {
  const plans = await CardPlan.find({ active: true })
    .select(
      'name key price priceAmount description images variants requiresDesignUpload arEnabled zingEnabled magicEnabled isSpecialEdition'
    )
    .sort({ createdAt: 1 });
  // chargeAmount is what checkout actually uses -- priceAmount if admin set
  // it, else a plain-number `price` (e.g. "499") parsed as a fallback. Sent
  // as its own field so the frontend doesn't have to duplicate that parsing.
  res.json(plans.map((p) => ({ ...p.toObject(), chargeAmount: getChargeAmount(p) })));
});

// GET /api/public/catalog -- every ACTIVE Video Short (see
// admin.js/VideoShort.js) with a videoUrl actually set, for the public
// Catalog page's "See it in motion" section. Not tied to card plans --
// see VideoShort.js's own comment for why that coupling was removed.
router.get('/catalog', async (req, res) => {
  try {
    const docs = await VideoShort.find({ active: true }).sort({ createdAt: 1 });
    res.json(
      docs
        .filter((d) => d.videoUrl) // a freshly-created, still-blank clip shouldn't appear
        .map((d) => ({ _id: d._id, title: d.title, videoUrl: d.videoUrl }))
    );
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});


// GET /api/public/catalog-entries -- active card variants (see
// models/CatalogEntry.js) for the public Catalog page's tier grid
// (image gallery, price, features). Distinct from GET /catalog above,
// which is just the tap-demo video showcase -- both feed the same
// Catalog.jsx page, in separate sections.
router.get('/catalog-entries', async (req, res) => {
  try {
    const entries = await CatalogEntry.find({ active: true }).sort({ sortOrder: 1, createdAt: 1 });
    res.json(entries);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/public/themes removed -- Card Designs feature retired.

// -----------------------------------------------------------------------
// Shop -- self-service purchase for someone who doesn't have an account
// yet. Same real Razorpay verification as the logged-in "Buy New Card"
// flow (backend/routes/profile.js), just without requireAuth, since
// there's no existing account to authenticate. Payment verification IS
// the trust boundary here, same as any public checkout.
// -----------------------------------------------------------------------

// POST /api/public/shop-order
router.post('/shop-order', publicWriteLimiter, async (req, res) => {
  try {
    const razorpay = getRazorpay();
    if (!razorpay) return res.status(503).json({ error: 'Payments are not configured yet.' });

    const requestedPlan = str(req.body.requestedPlan);
    const fullName = str(req.body.fullName);
    const loginEmail = str(req.body.loginEmail);
    if (!requestedPlan || !fullName || !loginEmail) {
      return res.status(400).json({ error: 'requestedPlan, fullName, and loginEmail are required' });
    }

    const plan = await CardPlan.findOne({ key: requestedPlan.toLowerCase(), active: true });
    if (!plan) return res.status(400).json({ error: 'requestedPlan must match an active card plan' });
    const chargeAmount = getChargeAmount(plan);
    if (!chargeAmount) {
      return res.status(400).json({ error: 'This plan has no price set yet -- contact us to order it manually.' });
    }

    const existing = await Client.findOne(Client.byLoginEmail(loginEmail.toLowerCase()));
    if (existing) {
      return res.status(409).json({ error: 'An account with this email already exists. Try logging in instead.' });
    }

    const order = await razorpay.orders.create({
      amount: Math.round(chargeAmount * 100),
      currency: 'INR',
      receipt: `shop_${Date.now()}`,
      notes: { fullName, loginEmail: loginEmail.toLowerCase(), requestedPlan: plan.key },
    });

    res.json({
      orderId: order.id,
      amount: order.amount,
      currency: order.currency,
      keyId: process.env.RAZORPAY_KEY_ID,
      planName: plan.name,
    });
  } catch (err) {
    console.error('[public/shop-order POST]', err);
    res.status(500).json({ error: 'Failed to start payment' });
  }
});

// POST /api/public/shop-confirm
router.post('/shop-confirm', publicWriteLimiter, async (req, res) => {
  try {
    if (!process.env.RAZORPAY_KEY_SECRET) return res.status(503).json({ error: 'Payments are not configured yet.' });

    const { cardVariantId, designFrontUrl, designBackUrl } = req.body;
    const requestedPlan = str(req.body.requestedPlan);
    const fullName = str(req.body.fullName);
    const loginEmail = str(req.body.loginEmail);
    const razorpay_order_id = str(req.body.razorpay_order_id);
    const razorpay_payment_id = str(req.body.razorpay_payment_id);
    const razorpay_signature = str(req.body.razorpay_signature);
    if (!requestedPlan || !fullName || !loginEmail || !razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
      return res.status(400).json({ error: 'Missing required fields' });
    }

    const expectedSignature = crypto
      .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
      .update(`${razorpay_order_id}|${razorpay_payment_id}`)
      .digest('hex');

    if (expectedSignature !== razorpay_signature) {
      return res.status(400).json({ error: 'Payment verification failed -- signature mismatch.' });
    }

    // One payment buys one account. Without this a single paid order could be replayed for any number of emails.
    if (await CardRequest.findOne({ razorpayPaymentId: stringEq(razorpay_payment_id) })) {
      return res.status(409).json({ error: 'This payment has already been used.' });
    }

    const plan = await CardPlan.findOne({ key: requestedPlan.toLowerCase() });
    if (!plan) return res.status(400).json({ error: 'requestedPlan must match an existing card plan' });

    // The signature only proves an order was paid, not which plan it was for. Check the order we created.
    const razorpay = getRazorpay();
    if (!razorpay) return res.status(503).json({ error: 'Payments are not configured yet.' });
    const order = await razorpay.orders.fetch(razorpay_order_id);
    if (order?.notes?.requestedPlan !== plan.key || order?.notes?.loginEmail !== loginEmail.toLowerCase()) {
      return res.status(400).json({ error: 'Payment order does not match this purchase.' });
    }
    if (plan.variants.length > 0) {
      if (!cardVariantId || !plan.variants.some((v) => v._id.toString() === cardVariantId)) {
        return res.status(400).json({ error: 'A valid card variant must be selected for this plan.' });
      }
    }
    if (plan.requiresDesignUpload && (!designFrontUrl || !designBackUrl)) {
      return res.status(400).json({ error: 'Front and back design uploads are required for this plan.' });
    }

    const existing = await Client.findOne(Client.byLoginEmail(loginEmail.toLowerCase()));
    if (existing) {
      // Payment already succeeded -- don't lose track of it even though
      // we can't create the account. Surface the payment ID so support
      // can resolve it manually.
      return res.status(409).json({
        error: 'Payment succeeded, but an account with this email already exists. Contact support with your payment ID: ' + razorpay_payment_id,
      });
    }

    const tempPassword = generateTempPassword();
    const passwordHash = await bcrypt.hash(tempPassword, 12);
    const clientId = nanoid(10);

    const newClient = await Client.create({
      clientId,
      loginEmail: loginEmail.toLowerCase(),
      passwordHash,
      fullName,
      cardType: requestedPlan.toLowerCase(),
      cardVariantId: plan.variants.length > 0 ? cardVariantId : null,
      customDesignFrontUrl: plan.requiresDesignUpload ? designFrontUrl : null,
      customDesignBackUrl: plan.requiresDesignUpload ? designBackUrl : null,
      paid: true,
      mustChangePassword: true,
    });

    await CardRequest.create({
      clientId: newClient.clientId,
      type: 'new_card',
      note: 'Self-service purchase via Shop',
      status: 'fulfilled',
      paymentStatus: 'paid',
      razorpayOrderId: razorpay_order_id,
      razorpayPaymentId: razorpay_payment_id,
    });

    res.status(201).json({
      clientId: newClient.clientId,
      loginEmail: newClient.loginEmail,
      tempPassword,
      cardType: newClient.cardType,
      publicUrl: `${process.env.PUBLIC_BASE_URL}/c/${newClient.clientId}`,
    });
  } catch (err) {
    console.error('[public/shop-confirm POST]', err);
    res.status(500).json({ error: 'Failed to confirm payment' });
  }
});

// -----------------------------------------------------------------------
// Custom plan design upload -- front/back artwork the customer supplies
// at Shop checkout, printed as-is on their card. Public (no auth), same
// trust model as shop-order/shop-confirm above -- an unauthenticated
// buyer has no token to gate behind at this point in the flow. Upload
// happens immediately on file-select (mirroring the AR upload pattern in
// profile.js): this returns just a URL, which the frontend holds in
// React state and includes in shop-confirm / upgrade-confirm /
// new-card-confirm once payment actually completes.
// -----------------------------------------------------------------------

const DESIGN_UPLOADS_DIR = path.join(__dirname, '..', 'uploads', 'designs');
fs.mkdirSync(DESIGN_UPLOADS_DIR, { recursive: true });
const DESIGN_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const designStorage = multer.diskStorage({
  destination: DESIGN_UPLOADS_DIR,
  filename: (req, file, cb) => {
    cb(null, `design-${crypto.randomBytes(8).toString('hex')}${safeExt(file)}`);
  },
});
const uploadDesign = multer({
  storage: designStorage,
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB -- print artwork runs larger than a profile photo
  fileFilter: (req, file, cb) => {
    if (!DESIGN_MIME_TYPES.includes(file.mimetype)) {
      return cb(new Error('Only JPEG, PNG, or WEBP images are allowed'));
    }
    cb(null, true);
  },
});

// POST /api/public/design-upload -- multipart/form-data, field "design"
// Anonymous visitors are limited per address; an admin uploading a design on a client's behalf (signed-in admin token) is not -- an office
// shares one address and was being blocked by the shared counter.
const designUploadLimiter = limiter(30, 60, 'Too many uploads. Try again later.');
function designUploadGate(req, res, next) {
  try {
    const header = req.headers.authorization || '';
    if (header.startsWith('Bearer ')) {
      const payload = require('jsonwebtoken').verify(header.slice(7), process.env.JWT_SECRET);
      if (payload.type === 'admin') return next();
    }
  } catch { /* not a valid admin token: treated like any visitor */ }
  return designUploadLimiter(req, res, next);
}
router.post('/design-upload', designUploadGate, (req, res) => {
  uploadDesign.single('design')(req, res, (err) => {
    if (err) {
      return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'File is too large -- max 10MB.' : err.message });
    }
    if (!req.file) return res.status(400).json({ error: 'No file received' });
    res.json({ url: `${process.env.BACKEND_URL}/uploads/designs/${req.file.filename}` });
  });
});

// -----------------------------------------------------------------------
// Contact Us -- no email sending is configured, so this genuinely just
// saves the message for admin to review (see GET /api/admin/contact-
// messages). Honest about what it does rather than pretending an email
// gets sent somewhere.
// -----------------------------------------------------------------------

// POST /api/public/contact
router.post('/contact', publicWriteLimiter, async (req, res) => {
  try {
    const { name, phone, email, message } = req.body;
    if (!name || !phone || !email || !message) {
      return res.status(400).json({ error: 'name, phone, email, and message are required' });
    }
    await ContactMessage.create({ name, phone, email: email.toLowerCase(), message });
    res.status(201).json({ ok: true });
  } catch (err) {
    console.error('[public/contact POST]', err);
    res.status(500).json({ error: 'Failed to send message' });
  }
});

// GET /api/public/profile/:clientId
// This is what the NFC chip's URL (huntstag.com/c/{clientId}) ultimately
// resolves to, and what your React public-page frontend will call to
// render the tap page. No auth -- it's meant to be open to anyone who
// taps or scans the card.
router.get('/profile/:clientId', async (req, res) => {
  const client = await Client.findOneAndUpdate(
    { clientId: req.params.clientId },
    req.query.quiet === '1' ? {} : { $inc: tapIncrement(req.query) }, // ?quiet=1: a background read (AR multi-card scan) that is not a real visit -- tap analytics: the total plus how it was opened (card tap / QR / link) -- kept even while paused, harmless
    { new: true }
  ).select(
    'fullName jobTitle designation headline bio highlights addressMode addressLine1 addressLine2 addressCountry addressState addressCity addressPincode googleMapsUrl photoUrl bannerUrl arVideoUrl arBannerUrl arBannerType arModelUrl arModelType phone whatsapp publicEmail publicEmailVerified instagramUrl twitterUrl portfolioUrl huntsworldUrl customAttributes cardType cardVariantId clientId cardActive withdrawalRequestedAt customDesignFrontUrl customDesignBackUrl'
  );

  if (!client) {
    return res.status(404).json({ error: 'Profile not found' });
  }

  // History row for the dashboard's "Tap history" page. Never blocks or fails the page.
  if (req.query.quiet !== '1') TapLog.create(tapLogEntry(client.clientId, req.query, req.get('user-agent'))).catch(() => {});

  // Blocked (any reason -- see cardBlockReason's own comment) -- a
  // distinct signal, not a 404, since the card genuinely exists and
  // whoever's looking may be debugging their own link. No profile fields
  // are sent at all.
  const blockReason = await cardBlockReason(client, req.query.card);
  if (blockReason) {
    return res.json({ paused: true, reason: blockReason });
  }

  const clientObj = client.toObject();
  // Never publish an email until the owner has proved access to it using
  // Profile Settings' OTP flow. Login email is private and is not a public
  // fallback.
  if (!clientObj.publicEmailVerified) delete clientObj.publicEmail;
  // The physical card's actual shape -- picked at purchase time (see
  // CardPlanVariantSchema.shape) and needed by the AR layout system to
  // size/orient itself to match instead of always assuming landscape.
  // Resolved from the SPECIFIC card that was tapped (?card=N) when
  // present -- a client can own several physical cards on different
  // plans/variants (see models/Card.js), so Client.cardType/cardVariantId
  // (which really just mirrors card #1) would silently show the wrong
  // shape/AR-enabled flag for any other card. No ?card= at all (a legacy
  // tap URL predating per-card tracking) falls back to the old
  // Client-level fields unchanged.
  const cardNumberParam = Number(req.query.card);
  const tappedCard = Number.isFinite(cardNumberParam)
    ? await Card.findOne({ clientId: client.clientId, cardNumber: cardNumberParam }).select('cardType cardVariantId')
    : null;
  const resolved = await resolveCardVariant(tappedCard || client);
  clientObj.arEnabled = resolved.arEnabled;
  clientObj.cardShape = resolved.shape;
  // The actual purchased design for the tapped card -- deliberately its
  // OWN field, not a repurposed clientObj.bannerUrl, since bannerUrl is a
  // genuine separate cover-photo upload shown elsewhere on this same
  // profile (see PublicProfile.jsx). Most plans (Apex included) don't let
  // the client upload their own card image at all, so the AR tracking
  // target (see arTargetImage.js) needs to come from here instead: the
  // checkout-uploaded design for Custom Card, or the purchased variant's
  // own image for every other plan -- same resolution Magic Business
  // Card's derived image already uses (see GET /magic-card below).
  const frontDesignUrl = resolved.requiresDesignUpload
    ? client.customDesignFrontUrl || resolved.frontImageUrl
    : resolved.frontImageUrl;
  const backDesignUrl = resolved.requiresDesignUpload
    ? client.customDesignBackUrl || resolved.backImageUrl
    : resolved.backImageUrl;
  const magicDesign = resolved.magicEnabled && tappedCard
    ? await MagicBusinessCard.findOne({ clientId: client.clientId, cardNumber: cardNumberParam }).select('imageUrl')
    : null;
  clientObj.cardDesignUrl = resolved.qrSide === 'front'
    ? magicDesign?.imageUrl || frontDesignUrl || backDesignUrl || null
    : backDesignUrl || frontDesignUrl || null;
  clientObj.cardQrSide = resolved.qrSide;
  // client.toObject() does NOT flatten Map-type fields the way a Mongoose
  // document's own toJSON() would -- left as-is, customAttributes would
  // silently serialize as {} below, since a plain Map instance nested in a
  // plain object has no JSON.stringify-visible keys.
  clientObj.customAttributes = Object.fromEntries(client.customAttributes || []);

  res.json(clientObj);
});

// GET /api/public/vcard/:clientId
// Fallback save-to-contacts flow for any receiver, app installed or not --
// this is the path that always works regardless of MyNetwork adoption.
router.get('/vcard/:clientId', async (req, res) => {
  const client = await Client.findOne({ clientId: req.params.clientId });
  if (!client) {
    return res.status(404).json({ error: 'Profile not found' });
  }
  const vcardBlockReason = await cardBlockReason(client, req.query.card);
  if (vcardBlockReason) {
    return res.status(403).json({ error: 'This card has been deactivated', reason: vcardBlockReason });
  }

  // vCard text values: no line breaks (they would let a value add its own lines) and \ ; , escaped as the format requires
  const vc = (v) => String(v ?? '').replace(/[\r\n]+/g, ' ').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,');
  const vcard = [
    'BEGIN:VCARD',
    'VERSION:3.0',
    `FN:${vc(client.fullName)}`,
    client.designation ? `TITLE:${vc(client.designation)}` : '',
    client.jobTitle ? `ORG:${vc(client.jobTitle)}` : '',
    client.phone ? `TEL;TYPE=CELL:${vc(client.phone)}` : '',
    client.publicEmailVerified && client.publicEmail ? `EMAIL:${vc(client.publicEmail)}` : '',
    client.portfolioUrl ? `URL:${String(client.portfolioUrl).replace(/[\r\n]+/g, '')}` : '',
    client.photoUrl ? `PHOTO;VALUE=URI:${String(client.photoUrl).replace(/[\r\n]+/g, '')}` : '',
    'END:VCARD',
  ]
    .filter(Boolean)
    .join('\r\n');

  res.setHeader('Content-Type', 'text/vcard');
  res.setHeader('Content-Disposition', `attachment; filename="${client.fullName || 'contact'}.vcf"`);
  res.send(vcard);
});

// POST /api/public/leads/:clientId -- the reverse direction of the vCard
// route above: a visitor leaving THEIR OWN info for the card owner (see
// PublicProfile.jsx's "Exchange Contact" flow), landing in that owner's
// existing Contacts list (routes/contacts.js), tagged source: 'tap' so
// it's distinguishable from contacts the owner added/imported themselves.
// No auth -- same trust level as every other public tap-page route here.
router.post('/leads/:clientId', publicWriteLimiter, async (req, res) => {
  try {
    const client = await Client.findOne({ clientId: req.params.clientId }).select('clientId cardActive withdrawalRequestedAt');
    if (!client) return res.status(404).json({ error: 'Profile not found' });
    const leadsBlockReason = await cardBlockReason(client, req.query.card);
    if (leadsBlockReason) {
      return res.status(403).json({ error: 'This card has been deactivated', reason: leadsBlockReason });
    }

    const { name, phone, email, org } = req.body || {};
    const trimmedName = (name || '').toString().trim();
    const trimmedPhone = (phone || '').toString().trim();
    if (!trimmedName) return res.status(400).json({ error: 'Name is required' });
    if (!trimmedPhone) return res.status(400).json({ error: 'Phone number is required' });
    if (!/^\d{10}$/.test(trimmedPhone)) return res.status(400).json({ error: 'Phone number must be exactly 10 digits.' });

    // Upsert, not create -- a repeat scan by the same visitor (same phone,
    // same owner) refreshes their info instead of hitting the {clientId,
    // phone} unique index as a hard conflict the way contacts.js's own
    // owner-facing create route deliberately does (that's a single
    // deliberate action; this is a passive, repeatable tap).
    const contact = await Contact.findOneAndUpdate(
      { clientId: client.clientId, phone: trimmedPhone },
      {
        $set: {
          name: trimmedName,
          email: (email || '').toString().trim(),
          org: (org || '').toString().trim(),
          source: 'tap',
        },
        $setOnInsert: { clientId: client.clientId, phone: trimmedPhone },
      },
      { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true }
    );

    // Notify the owner -- in-app bell + mobile push, both best-effort and
    // fire-and-forget (never block this response on a side-channel alert),
    // same "don't await" rule appointments.js already follows for its own
    // email/SMS notifications.
    const message = `${trimmedName} shared their contact with you`;
    Notification.create({ clientId: client.clientId, message, contactId: contact._id, link: '/dashboard/contacts' }).catch((err) =>
      console.error('[public/leads] notification create failed:', err.message)
    );
    sendPushToClient(client.clientId, { title: 'New contact shared', body: message }).catch((err) =>
      console.error('[public/leads] push send failed:', err.message)
    );

    res.status(201).json({ ok: true });
  } catch (err) {
    console.error('[public/leads POST]', err);
    res.status(500).json({ error: 'Failed to share contact' });
  }
});

// POST /api/public/card-tickets/:clientId
// "Raise a ticket" -- shown on the tap page in place of a raw phone/email
// when a card is temporarily deactivated (see PublicProfile.jsx's
// 'deactivated' branch), so whoever tapped it has an actual way to reach
// support instead of just being told to call/email somewhere. Deliberately
// does NOT gate on cardBlockReason the way leads/vcard/ar-layout do --
// this route's whole purpose is to still work while the card is blocked,
// not despite it.
router.post('/card-tickets/:clientId', publicWriteLimiter, async (req, res) => {
  try {
    const client = await Client.findOne({ clientId: req.params.clientId }).select('clientId');
    if (!client) return res.status(404).json({ error: 'Profile not found' });

    const { name, contactNumber, issue, email } = req.body || {};
    const trimmedName = (name || '').toString().trim();
    const trimmedContactNumber = (contactNumber || '').toString().trim();
    const trimmedIssue = (issue || '').toString().trim();
    if (!trimmedName) return res.status(400).json({ error: 'Name is required' });
    if (!trimmedContactNumber) return res.status(400).json({ error: 'Contact number is required' });
    if (!trimmedIssue) return res.status(400).json({ error: 'Please describe the issue' });

    const cardNumber = Number(req.query.card);
    const ticket = await CardTicket.create({
      clientId: client.clientId,
      cardNumber: Number.isFinite(cardNumber) ? cardNumber : null,
      name: trimmedName,
      contactNumber: trimmedContactNumber,
      email: (email || '').toString().trim() || null,
      issue: trimmedIssue,
    });

    res.status(201).json({ ok: true, ticketId: ticket._id });
  } catch (err) {
    console.error('[public/card-tickets POST]', err);
    res.status(500).json({ error: 'Failed to submit ticket' });
  }
});

// GET /api/public/ar-targets
// Feeds the MyNetwork app's AR image recognition -- each client's own
// profile photo doubles as the AR marker image, since it's naturally
// unique per person and already collected.
//
// MVP SCOPE, NOT THE FINAL DESIGN: this currently returns the most
// recently active encoded clients, bounded to a small count, as a
// stand-in until a real "contacts/network" feature exists (saved when
// you scan someone, not everyone globally). Recognizing every client
// ever encoded would hurt AR performance and battery on-device, and
// makes no product sense once there are thousands of cards -- this
// endpoint's shape will need to change to "clients in MY network" once
// that data model exists.
router.get('/ar-targets', async (req, res) => {
  const LIMIT = 50; // keep the on-device target set small -- see note above
  const clients = await Client.find({ chipEncoded: true, photoUrl: { $exists: true, $ne: null } })
    .sort({ encodedAt: -1 })
    .limit(LIMIT)
    .select('clientId fullName jobTitle designation photoUrl');

  res.json(clients);
});

// GET /api/public/ar-cards/:clientId -- the card numbers of this client's cards that have AR and are not blocked. The whole-card AR scan
// tracks all of them at once so it can tell which card is in front of the camera (and use that card's own layout).
router.get('/ar-cards/:clientId', async (req, res) => {
  try {
    const client = await Client.findOne({ clientId: req.params.clientId }).select('clientId cardActive withdrawalRequestedAt');
    if (!client) return res.json([]);
    const cards = await Card.find({ clientId: client.clientId }).sort({ cardNumber: 1 }).limit(8).select('cardNumber cardType cardVariantId');
    const out = [];
    for (const card of cards) {
      if (await cardBlockReason(client, card.cardNumber)) continue;
      const resolved = await resolveCardVariant(card);
      if (resolved.arEnabled) out.push(card.cardNumber);
    }
    res.set('Cache-Control', 'no-store');
    res.json(out);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/public/ar-layout/:clientId -- read-only, no auth. Feeds
// HuntsAR World's positioning of the video/photo, contact panel,
// portfolio, social icons, and Huntsworld link for THIS specific client.
// Falls back to the admin's global default template if the client hasn't
// customized their own layout yet, so the AR app never gets a 404 here.
router.get('/ar-layout/:clientId', async (req, res) => {
  try {
    const client = await Client.findOne({ clientId: req.params.clientId }).select('clientId cardActive withdrawalRequestedAt');
    const arBlockReason = client ? await cardBlockReason(client, req.query.card) : null;
    if (arBlockReason) {
      // Surfaces verbatim in ArView.jsx's existing loadError UI (see
      // Promise.all([getPublicProfile, getPublicArLayout]).catch(...)) --
      // wording is user-facing as-is, not just a log message.
      return res.status(403).json({ error: 'This card has been deactivated', reason: arBlockReason });
    }
    // Which of this client's physical cards was actually tapped -- each
    // can have its own saved arrangement (see models/ArLayout.js's own
    // cardNumber comment). No ?card= at all (a legacy tap URL predating
    // this feature) defaults to card #1, same convention cardBlockReason
    // already uses.
    const cardNumber = Number(req.query.card) || 1;
    const card = await Card.findOne({ clientId: req.params.clientId, cardNumber }).select('cardType cardVariantId');
    if (!card) return res.status(404).json({ error: 'Card not found' });
    const resolved = await resolveCardVariant(card);
    let layout = await ArLayout.findOne({ clientId: req.params.clientId, cardNumber });
    const fallback = (await ArLayout.findOne({ key: 'global' })) || new ArLayout({ key: 'global' });
    const magicCard = resolved.magicEnabled
      ? await MagicBusinessCard.findOne({ clientId: req.params.clientId, cardNumber }).select('qrX qrY')
      : null;
    const qr = magicCard
      ? { x: magicCard.qrX, y: magicCard.qrY, z: fallback.qr?.z ?? 0 }
      : { ...resolved.defaultQrPosition, z: fallback.qr?.z ?? 0 };
    if (!layout) {
      layout = { ...fallback.toObject({ flattenMaps: true }), qr };
    } else {
      layout = { ...layout.toObject({ flattenMaps: true }), qr };
    }
    // HuntsAR World re-fetches this on every scan -- a stale cached copy
    // after the client just edited their layout would look exactly like a
    // "my save didn't apply" bug, so make sure it never gets one.
    res.set('Cache-Control', 'no-store');
    res.json(layout);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Every upload writes into sectionIcons now (works for any key, including
// custom sections added via the Attributes page); the five named fields
// are read only as a fallback for icons uploaded before sectionIcons
// existed, so nothing already live gets lost. Mirrors admin.js's own copy.
function mergeArIcons(doc) {
  if (!doc) return {};
  return {
    video: doc.video,
    contact: doc.contact,
    portfolio: doc.portfolio,
    social: doc.social,
    huntsworld: doc.huntsworld,
    ...Object.fromEntries(doc.sectionIcons || []),
  };
}

// GET /api/public/ar-icons -- the admin-managed logo set, shared across
// every client's card (see backend/models/ArIcon.js). Read-only, no auth.
router.get('/ar-icons', async (req, res) => {
  try {
    const icons = await ArIcon.findOne({ key: 'global' });
    res.set('Cache-Control', 'no-store');
    res.json(mergeArIcons(icons));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// -----------------------------------------------------------------------
// Country/state/city reference data -- powers the cascading dropdowns on
// the Magic Poster checkout's address form (see client-app's
// MagicPosterCart.jsx). Backed by the `country-state-city` package's own
// bundled dataset (no network call out, no API key), just re-served here
// as small JSON lists rather than shipping the whole dataset to the
// browser. Indian PIN codes are resolved separately through the public
// postal lookup proxy below.
// -----------------------------------------------------------------------

// GET /api/public/geo/countries
router.get('/geo/countries', (req, res) => {
  res.set('Cache-Control', 'public, max-age=86400');
  res.json(Country.getAllCountries().map((c) => ({ name: c.name, isoCode: c.isoCode })));
});

// GET /api/public/geo/states?country=IN
router.get('/geo/states', (req, res) => {
  const { country } = req.query;
  if (!country) return res.status(400).json({ error: 'country is required' });
  res.set('Cache-Control', 'public, max-age=86400');
  res.json(State.getStatesOfCountry(country).map((s) => ({ name: s.name, isoCode: s.isoCode })));
});

// GET /api/public/geo/districts?state=TN -- the districts of an Indian state (state = its ISO code, as in /geo/states).
router.get('/geo/districts', (req, res) => {
  const state = String(req.query.state || '').trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(state)) return res.status(400).json({ error: 'state is required' });
  res.set('Cache-Control', 'public, max-age=86400');
  const list = getIndiaDistricts(state);
  res.json((Array.isArray(list) ? [...list] : []).sort((a, b) => a.localeCompare(b)));
});

// GET /api/public/geo/cities?country=IN&state=TN[&district=Cuddalore]
// With a district (India), the list is the towns and areas of THAT district (India Post office directory). A
// district the directory does not know (for example one created recently) falls back to the whole state's cities.
router.get('/geo/cities', (req, res) => {
  const { country, state, district } = req.query;
  if (!country || !state) return res.status(400).json({ error: 'country and state are required' });
  res.set('Cache-Control', 'public, max-age=86400');
  if (district && String(country).toUpperCase() === 'IN') {
    const stateInfo = State.getStateByCodeAndCountry(String(state).toUpperCase(), 'IN');
    const areas = stateInfo ? localitiesFor(stateInfo.name, String(district)) : [];
    if (areas.length > 0) return res.json(areas);
  }
  res.json(City.getCitiesOfState(country, state).map((c) => c.name));
});

// GET /api/public/geo/pincode/600001
// Proxied server-side so the client has one stable API surface and never
// depends on a third-party CORS policy. This lookup is India-specific.
router.get('/geo/pincode/:pincode', async (req, res) => {
  const pincode = String(req.params.pincode || '').replace(/\D/g, '');
  if (!/^\d{6}$/.test(pincode)) {
    return res.status(400).json({ error: 'A valid 6-digit Indian PIN code is required.' });
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(`https://api.postalpincode.in/pincode/${pincode}`, { signal: controller.signal });
    if (!response.ok) throw new Error(`Postal service returned ${response.status}`);
    const payload = await response.json();
    const result = Array.isArray(payload) ? payload[0] : null;
    const offices = result?.Status === 'Success' && Array.isArray(result.PostOffice) ? result.PostOffice : [];
    if (!offices.length) return res.status(404).json({ error: 'No location found for this PIN code.' });

    const first = offices[0];
    res.set('Cache-Control', 'public, max-age=86400');
    res.json({
      pincode,
      country: first.Country || 'India',
      countryCode: 'IN',
      state: first.State || '',
      city: first.District || first.Block || first.Name || '',
      postOffices: [...new Set(offices.map((office) => office.Name?.trim()).filter(Boolean))],
    });
  } catch (err) {
    console.error('[public/geo/pincode]', err.message);
    res.status(502).json({ error: 'PIN code lookup is temporarily unavailable. You can still choose the location manually.' });
  } finally {
    clearTimeout(timeout);
  }
});

// GET /api/public/magic-art -- every COMPLETE admin-managed Magic Art
// pack (see backend/models/MagicArt.js), oldest first. Read-only, no
// auth. Filtered to packs with an image and at least one overlay clip
// that has its own video -- an in-progress pack the admin hasn't
// finished shouldn't be publicly visible or scannable. Returns [] (not a
// 404) when none exist yet.
router.get('/magic-art', async (req, res) => {
  try {
    const docs = await MagicArt.find({ imageUrl: { $ne: null } }).sort({ createdAt: 1 });
    res.set('Cache-Control', 'no-store');
    const list = docs
        .map((doc) => ({
          _id: doc._id,
          name: doc.name,
          description: doc.description,
          imageUrl: doc.imageUrl,
          imageWidth: doc.imageWidth,
          imageHeight: doc.imageHeight,
          priceAmount: doc.priceAmount,
          discountPriceAmount: doc.discountPriceAmount,
          chargeAmount: getMagicArtChargeAmount(doc),
          // Optional 3D model shown anchored above the tracked image --
          // client-app's MagicCamera.jsx already renders any target's
          // modelUrl generically (see its own targets.forEach loop).
          modelUrl: doc.modelUrl,
          modelType: doc.modelType,
          ...serializePack(doc),
          // One positioned box per clip (see StreetArt.js's identical
          // shape) -- consumed by client-app's MagicCamera.jsx
          // (getTargetOverlays), which renders each as its own video
          // plane instead of one video stretched across the whole image.
          overlays: (doc.overlays || [])
            .filter((o) => o.videoUrl)
            .map((o) => ({
              videoUrl: o.videoUrl,
              videoCrop: {
                x: o.videoCropX ?? 0,
                y: o.videoCropY ?? 0,
                width: o.videoCropWidth ?? 1,
                height: o.videoCropHeight ?? 1,
              },
              x: o.x,
              y: o.y,
              width: o.width,
              height: o.height,
            })),
          active: doc.active,
        }))
        .filter((piece) => piece.overlays.length > 0);
    res.json(await attachAutoBadges(list));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/public/street-art/shop -- the Street Art pieces that are for
// sale on the Magic Poster page: active, complete (image + at least one
// overlay video) and with a price set. Same field shape as /magic-art above
// so the page can treat both the same way. The scan-only list above
// (/street-art) is unchanged and still carries no names or prices.
router.get('/street-art/shop', async (req, res) => {
  try {
    const docs = await StreetArt.find({ active: true, imageUrl: { $ne: null } }).sort({ createdAt: 1 });
    const results = docs
      .map((doc) => ({
        _id: doc._id,
        name: doc.name,
        description: doc.description,
        location: doc.location,
        mapUrl: doc.mapUrl || '',
        imageUrl: doc.imageUrl,
        imageWidth: doc.imageWidth,
        imageHeight: doc.imageHeight,
        // Street Art is not sold: no price, so no cart button anywhere. It shows its name, location and map link.
        priceAmount: null,
        discountPriceAmount: null,
        chargeAmount: null,
        ...serializePack(doc),
        overlays: (doc.overlays || [])
          .filter((o) => o.videoUrl)
          .map((o) => ({
            videoUrl: o.videoUrl,
            videoCrop: {
              x: o.videoCropX ?? 0,
              y: o.videoCropY ?? 0,
              width: o.videoCropWidth ?? 1,
              height: o.videoCropHeight ?? 1,
            },
            x: o.x,
            y: o.y,
            width: o.width,
            height: o.height,
          })),
        active: doc.active,
      }))
      .filter((piece) => piece.overlays.length > 0);
    res.set('Cache-Control', 'no-store');
    res.json(await attachAutoBadges(results));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/public/poster-events { pieceId, type: 'view' | 'cart' } -- counts a page open / an "Add to cart" press
// for the automatic badges (utils/posterStats.js). Same piece + same kind of event from the same IP is counted once
// per 10 minutes, so refreshing or clicking repeatedly cannot inflate a poster's numbers.
const recentPosterEvents = new Map();
router.post('/poster-events', publicWriteLimiter, async (req, res) => {
  try {
    const pieceId = String(req.body?.pieceId || '');
    const type = req.body?.type;
    const key = `${req.ip}|${pieceId}|${type}`;
    const now = Date.now();
    if (recentPosterEvents.size > 5000) for (const [k, t] of recentPosterEvents) if (now - t > 600000) recentPosterEvents.delete(k);
    if (now - (recentPosterEvents.get(key) || 0) < 600000) return res.json({ counted: false });
    const known = (await MagicArt.exists({ _id: pieceId })) || (await StreetArt.exists({ _id: pieceId }));
    if (!known || !(await recordEvent(pieceId, type))) return res.status(400).json({ error: 'Unknown poster or event' });
    recentPosterEvents.set(key, now);
    res.json({ counted: true });
  } catch (err) {
    res.status(400).json({ error: 'Unknown poster or event' });
  }
});

// Hearts. A visitor id is a random string the browser keeps (no account needed); one visitor can like a piece once.
const VISITOR_ID = /^[A-Za-z0-9_-]{8,64}$/;
const likeLimiter = limiter(120, 15);
// Optional login: when a valid client token is sent the like belongs to that account too. Anything wrong with the
// token just means "not logged in" -- hearts still work for anonymous visitors.
function optionalClientId(req) {
  try {
    const header = req.headers.authorization || '';
    if (!header.startsWith('Bearer ')) return null;
    const payload = require('jsonwebtoken').verify(header.slice(7), process.env.JWT_SECRET);
    return payload.type === 'client' && payload.clientId ? String(payload.clientId) : null;
  } catch {
    return null;
  }
}
// POST /api/public/poster-likes { pieceId, visitorId, liked } -> { liked, likes }
router.post('/poster-likes', likeLimiter, async (req, res) => {
  try {
    const { pieceId, visitorId, liked } = req.body || {};
    if (!VISITOR_ID.test(String(visitorId || ''))) return res.status(400).json({ error: 'Invalid visitor' });
    const known = (await MagicArt.exists({ _id: pieceId })) || (await StreetArt.exists({ _id: pieceId }));
    if (!known) return res.status(404).json({ error: 'Unknown poster' });
    res.json(await setLike(pieceId, String(visitorId), Boolean(liked), optionalClientId(req)));
  } catch (err) {
    res.status(400).json({ error: 'Could not save the like' });
  }
});
// GET /api/public/poster-likes?visitorId=... -> { ids: [pieceId, ...] } the pieces this visitor has liked
router.get('/poster-likes', likeLimiter, async (req, res) => {
  try {
    const raw = String(req.query.visitorId || '');
    const visitorId = VISITOR_ID.test(raw) ? raw : null;
    const clientId = optionalClientId(req);
    res.set('Cache-Control', 'no-store');
    if (!visitorId && !clientId) return res.json({ ids: [] });
    res.json({ ids: await likedIds(visitorId, clientId) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/public/magic-cards -- every ACTIVE Magic Business Card (see
// backend/models/MagicBusinessCard.js) with both a resolvable image and a
// video. Read-only, no auth. Scanned by client-app's MagicCamera.jsx
// alongside Magic Art, both merged into one target list there. clientId
// IS included (unlike most other fields here) -- already public via
// /c/:clientId and /magic-camera/:clientId profile URLs, and
// MagicCamera.jsx needs it client-side to tell a logged-in client's own
// card apart from someone else's in this shared gallery list.
//
// Same image-sourcing rule as the singular /magic-card/:clientId route
// (see its own comment) -- resolved per (clientId, cardNumber) pair in
// one batch rather than looped, so this stays a handful of queries
// regardless of how many active cards exist.
router.get('/magic-cards', async (req, res) => {
  try {
    // No videoUrl filter here anymore -- a plan variant's own shared
    // video (see CardPlan.js) can satisfy this card even when doc.videoUrl
    // itself is null, so filtering at the query level would wrongly drop
    // every client relying on that shared video before ever resolving it.
    // Filtered on the EFFECTIVE video instead, inside the loop below.
    const docs = await MagicBusinessCard.find({ active: true });
    if (docs.length === 0) {
      res.set('Cache-Control', 'no-store');
      return res.json([]);
    }

    const cards = await Card.find({ $or: docs.map((d) => ({ clientId: d.clientId, cardNumber: d.cardNumber })) })
      .select('clientId cardNumber cardType cardVariantId');
    const cardByKey = Object.fromEntries(cards.map((c) => [`${c.clientId}:${c.cardNumber}`, c]));
    const maps = await buildVariantMap(cards);

    const customDesignClientIds = [...new Set(
      cards.filter((c) => maps.planByKey[c.cardType]?.requiresDesignUpload).map((c) => c.clientId)
    )];
    const customDesignClients = customDesignClientIds.length
      ? await Client.find({ clientId: { $in: customDesignClientIds } }).select('clientId customDesignFrontUrl')
      : [];
    const customDesignByClientId = Object.fromEntries(customDesignClients.map((c) => [c.clientId, c.customDesignFrontUrl]));

    const results = [];
    for (const doc of docs) {
      const card = cardByKey[`${doc.clientId}:${doc.cardNumber}`];
      if (!card) continue;
      const resolved = await resolveCardVariant(card, maps);
      const isSpecialEdition = Boolean(maps.planByKey[card.cardType]?.isSpecialEdition);
      // Same priority order as the singular GET /magic-card/:clientId
      // route -- this card's own client-set override (doc.imageUrl)
      // wins over the checkout design for Custom Card, since that design
      // is shared across ALL of an account's Custom Card purchases and
      // would otherwise show the wrong one once a client owns more than one.
      const imageUrl = resolved.requiresDesignUpload
        ? doc.imageUrl || customDesignByClientId[card.clientId] || null
        : resolved.hasVariant
          ? resolved.frontImageUrl || doc.imageUrl || null
          : doc.imageUrl || null; // admin-set fallback escape hatch
      if (!imageUrl) continue; // nothing resolvable -- not shown, same as "no active card" today

      // Effective video/model -- this card's own upload wins when set,
      // falling back to its plan variant's shared one otherwise (see
      // CardPlan.js's own comment on these fields).
      const videoUrl = doc.videoUrl || resolved.videoUrl || null;
      if (!videoUrl) continue; // nothing to scan for -- same as the old query-level filter, just resolved instead of raw

      results.push({
        clientId: doc.clientId,
        cardNumber: doc.cardNumber,
        layoutCustomized: Boolean(doc.layoutCustomized),
        arModel: doc.magicModelEnabled && (doc.modelUrl || resolved.modelUrl)
          ? { url: doc.modelUrl || resolved.modelUrl, type: (doc.modelUrl ? doc.modelType : resolved.modelType) || 'glb', layout: { x: doc.mmX ?? 50, y: doc.mmY ?? 50, z: doc.mmZ ?? 20, scale: doc.mmScale ?? 1, rotX: doc.mmRotX ?? 0, rotY: doc.mmRotY ?? 0, rotZ: doc.mmRotZ ?? 0 } }
          : null,
        imageUrl,
        imageWidth: doc.imageWidth,
        imageHeight: doc.imageHeight,
        videoUrl,
        modelUrl: doc.modelUrl || resolved.modelUrl || null,
        modelType: doc.modelUrl ? doc.modelType : resolved.modelType || null,
        isSpecialEdition,
        audioUrl: isSpecialEdition ? doc.audioUrl : null,
        videoCrop: doc.videoUrl
          ? { x: doc.videoCropX ?? 0, y: doc.videoCropY ?? 0, width: doc.videoCropWidth ?? 1, height: doc.videoCropHeight ?? 1 }
          : resolved.videoCrop || { x: 0, y: 0, width: 1, height: 1 },
        adVideoUrl: doc.adEnabled && doc.adVideoUrl ? doc.adVideoUrl : null,
        adLayout: { x: doc.adX ?? 102, y: doc.adY ?? 0, width: doc.adWidth ?? 90, height: doc.adHeight ?? null, rotation: doc.adRotation ?? 0 },
      });
    }

    res.set('Cache-Control', 'no-store');
    res.json(results);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/public/street-art -- every ACTIVE Street Art piece (see
// backend/models/StreetArt.js) with an image and at least one overlay clip
// that has its own video. Read-only, no auth -- same trust model as
// /magic-art and /magic-cards above (this data was always effectively
// public info, just never linked from a page). Deliberately NOT rendered
// as a browsable gallery anywhere in client-app, unlike Magic Art --
// scanned by MagicCamera.jsx purely as extra tracking targets, nothing
// links to this route or lists these pieces by name/location.
router.get('/street-art', async (req, res) => {
  try {
    const docs = await StreetArt.find({ active: true, imageUrl: { $ne: null } });
    const results = docs
      .map((doc) => ({
        imageUrl: doc.imageUrl,
        imageWidth: doc.imageWidth,
        imageHeight: doc.imageHeight,
        overlays: (doc.overlays || [])
          .filter((o) => o.videoUrl)
          .map((o) => ({
            videoUrl: o.videoUrl,
            videoCrop: {
              x: o.videoCropX ?? 0,
              y: o.videoCropY ?? 0,
              width: o.videoCropWidth ?? 1,
              height: o.videoCropHeight ?? 1,
            },
            x: o.x,
            y: o.y,
            width: o.width,
            height: o.height,
          })),
      }))
      .filter((piece) => piece.overlays.length > 0);

    res.set('Cache-Control', 'no-store');
    res.json(results);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/public/magic-card/:clientId?card=N -- ONE specific PHYSICAL
// card's ACTIVE Magic Business Card, same field shape as the plural
// /magic-cards above. Read-only, no auth. Feeds MagicCamera.jsx's
// client-scoped mode (reached via the "choose AR or Magic" screen off a
// specific card's own AR QR, see PublicProfile.jsx) -- compiling and
// tracking just this one image instead of every active client's card
// gallery-wide is both faster and less prone to false-matching against a
// similar-looking design. No ?card= (a legacy link) defaults to card #1.
//
// The image is no longer a Magic-Business-Card-specific upload for most
// plans -- see utils/cardVariant.js. Custom Card reuses the design
// uploaded at checkout (Client.customDesignFrontUrl); every other plan
// uses its purchased variant's own frontImageUrl. A card with neither
// (no variant resolvable, e.g. legacy data) simply has no Magic Business
// Card available -- same 404 as "not active" today, not a broken preview.
router.get('/magic-card/:clientId', async (req, res) => {
  try {
    const cardNumber = Number(req.query.card) || 1;
    // No videoUrl filter here anymore -- see the matching comment on
    // GET /magic-cards above; a plan variant's shared video can satisfy
    // this card even when doc.videoUrl is null, resolved further below.
    const doc = await MagicBusinessCard.findOne({
      clientId: req.params.clientId,
      cardNumber,
      active: true,
    });
    if (!doc) return res.status(404).json({ error: 'No active Magic Business Card for this card' });

    const card = await Card.findOne({ clientId: req.params.clientId, cardNumber }).select('cardType cardVariantId');
    const resolved = card ? await resolveCardVariant(card) : null;
    const plan = card ? await CardPlan.findOne({ key: card.cardType }) : null;
    const isSpecialEdition = Boolean(plan?.isSpecialEdition);

    const videoUrl = doc.videoUrl || resolved?.videoUrl || null;
    if (!videoUrl) return res.status(404).json({ error: 'No active Magic Business Card for this card' });

    let imageUrl = null;
    if (resolved?.requiresDesignUpload) {
      // Custom Card only -- this card's own client-set override (see
      // POST /api/profile/magic-card/image) takes priority over the
      // checkout design, same order profile.js's serializeMyMagicCard
      // uses, so what a live scan shows matches the client's own
      // dashboard exactly instead of always falling back to whichever
      // checkout most recently overwrote Client.customDesignFrontUrl.
      imageUrl = doc.imageUrl || null;
      if (!imageUrl) {
        const client = await Client.findOne({ clientId: req.params.clientId }).select('customDesignFrontUrl');
        imageUrl = client?.customDesignFrontUrl || null;
      }
    } else if (resolved?.hasVariant) {
      imageUrl = resolved.frontImageUrl || doc.imageUrl || null; // doc.imageUrl here is an admin-only escape hatch
    } else {
      imageUrl = doc.imageUrl || null; // no resolvable variant -- admin-set fallback escape hatch
    }
    if (!imageUrl) return res.status(404).json({ error: 'Magic Business Card is not available for this card yet' });

    res.set('Cache-Control', 'no-store');
    // Falls back to admin's global Magic Layout default for a card that
    // hasn't been customized yet -- see utils/magicLayout.js's
    // mergeMagicLayout for the precedence rule.
    const { componentPositions, magicElements } = mergeMagicLayout(doc, await getGlobalMagicLayoutDefault());
    res.json({
      imageUrl,
      imageWidth: doc.imageWidth,
      imageHeight: doc.imageHeight,
      videoUrl,
      modelUrl: doc.modelUrl || resolved?.modelUrl || null,
      modelType: doc.modelUrl ? doc.modelType : resolved?.modelType || null,
      isSpecialEdition,
      audioUrl: isSpecialEdition ? doc.audioUrl : null,
      videoCrop: doc.videoUrl
        ? { x: doc.videoCropX ?? 0, y: doc.videoCropY ?? 0, width: doc.videoCropWidth ?? 1, height: doc.videoCropHeight ?? 1 }
        : resolved?.videoCrop || { x: 0, y: 0, width: 1, height: 1 },
      // Only meaningful (and only sent) for this single-client route --
      // the gallery-wide /magic-cards above deliberately omits these,
      // see MagicCamera.jsx's own scoped-mode-only AR component bar.
      componentPositions,
      // Admin-defined custom components (see AttributeDefinition.magicComponent).
      magicElements,
      buttonTheme: doc.buttonTheme || 'classic',
      arModel: doc.magicModelEnabled && (doc.modelUrl || resolved?.modelUrl)
        ? { url: doc.modelUrl || resolved.modelUrl, type: (doc.modelUrl ? doc.modelType : resolved?.modelType) || 'glb', layout: { x: doc.mmX ?? 50, y: doc.mmY ?? 50, z: doc.mmZ ?? 20, scale: doc.mmScale ?? 1, rotX: doc.mmRotX ?? 0, rotY: doc.mmRotY ?? 0, rotZ: doc.mmRotZ ?? 0 } }
        : null,
      adVideoUrl: doc.adEnabled && doc.adVideoUrl ? doc.adVideoUrl : null,
        adLayout: { x: doc.adX ?? 102, y: doc.adY ?? 0, width: doc.adWidth ?? 90, height: doc.adHeight ?? null, rotation: doc.adRotation ?? 0 },
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// What the footer needs to offer the app downloads. Only fields that really exist are returned, so
// the footer never shows a button that leads nowhere.
function publicAppDownloads(doc) {
  const a = (doc && doc.appDownloads) || {};
  const base = process.env.BACKEND_URL || '';
  const out = {};
  if (a.androidFile) {
    out.android = {
      url: base + '/uploads/app-downloads/' + a.androidFile,
      version: a.androidVersion || '',
      sizeMb: a.androidSize ? Math.round((a.androidSize / 1048576) * 10) / 10 : null,
    };
  }
  if (a.androidStoreUrl) out.googlePlay = { url: a.androidStoreUrl };
  if (a.iosUrl) {
    out.ios = { url: a.iosUrl, version: a.iosVersion || '', type: 'link' };
  } else if (a.iosFile && a.iosBundleId) {
    out.ios = {
      url: 'itms-services://?action=download-manifest&url=' + encodeURIComponent(base + '/api/public/app/ios-manifest.plist'),
      version: a.iosVersion || '',
      type: 'ipa',
    };
  }
  return out;
}

// iOS over-the-air install manifest for an uploaded .ipa (iOS requires HTTPS for this in production).
router.get('/app/ios-manifest.plist', async (req, res) => {
  const doc = await SiteSetting.findOne({ key: 'global' });
  const a = (doc && doc.appDownloads) || {};
  if (!a.iosFile || !a.iosBundleId) return res.status(404).send('No iOS build uploaded');
  const base = process.env.BACKEND_URL || '';
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  res.type('application/xml').send(
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
    '<plist version="1.0"><dict><key>items</key><array><dict><key>assets</key><array><dict>' +
    '<key>kind</key><string>software-package</string><key>url</key><string>' + esc(base + '/uploads/app-downloads/' + a.iosFile) + '</string>' +
    '</dict></array><key>metadata</key><dict><key>bundle-identifier</key><string>' + esc(a.iosBundleId) + '</string>' +
    '<key>bundle-version</key><string>' + esc(a.iosVersion || '1.0') + '</string><key>kind</key><string>software</string>' +
    '<key>title</key><string>HuntsTAG</string></dict></dict></array></dict></plist>'
  );
});

// GET /api/public/site-settings -- currently just which homepage design
// to render (see App.jsx). No auth -- read on every client-app load,
// before we know if anyone's logged in. Defaults to 'default' if the
// admin has never touched the toggle yet (no doc created).
router.get('/site-settings', async (req, res) => {
  try {
    const doc = await SiteSetting.findOne({ key: 'global' });
    res.set('Cache-Control', 'no-store');
    res.json({ homeTheme: doc?.homeTheme || 'default', appDownloads: publicAppDownloads(doc), topRibbon: publicTopRibbon(doc?.topRibbon) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/public/magic-poster-page -- the admin-editable text for the poster detail page (only fields that have
// text; the page uses its own built-in text for the rest) plus the GST %, so the page can say what is added.
router.get('/magic-poster-page', async (req, res) => {
  try {
    const doc = await SiteSetting.findOne({ key: 'global' });
    res.set('Cache-Control', 'no-store');
    const content = publicPageContent(doc?.magicPosterPage);
    if (!Array.isArray(content.faqs)) content.faqs = DEFAULT_FAQS; // built-in questions until the admin saves a list
    res.json({ gstPercent: doc?.gstPercent ?? 0, content });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/public/faq -- active entries only, in admin's chosen order
// (see models/FaqEntry.js). Feeds client-app's Faq.jsx, which used to
// hardcode this list.
router.get('/faq', async (req, res) => {
  try {
    const entries = await FaqEntry.find({ active: true }).sort({ order: 1, createdAt: 1 }).select('question answer section');
    res.json(entries);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/public/attributes -- admin-defined extra profile fields (see
// AttributeDefinition), active ones only. Used by both Profile Settings
// (to know which extra inputs to render) and the public tap page (to know
// which extra rows to render, for whichever ones the client filled in).
router.get('/attributes', async (req, res) => {
  try {
    const docs = await AttributeDefinition.find({ active: true }).sort({ section: 1, order: 1 });
    // Any filled-in link / phone / email field shows as a button in HuntsAR World and in Magic as well as on the public
    // profile -- no per-field switch. (Plain-text fields have nothing to open, so they stay profile-only.)
    const attributes = docs.map((d) => {
      const a = d.toObject();
      if (['url', 'phone', 'email'].includes(a.fieldType)) {
        a.arComponent = true;
        a.magicComponent = true;
      }
      return a;
    });
    res.set('Cache-Control', 'no-store');
    res.json(attributes);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/public/qr/:clientId -- generates a QR code PNG on the fly, no
// auth, no storage needed. Two kinds, chosen with ?type=:
//   - type=profile (default) -- encodes the plain tap page URL
//     (PUBLIC_BASE_URL/c/:clientId). Any phone's stock camera scans this
//     straight into the normal profile page -- the fallback for phones
//     without NFC.
//   - type=ar -- encodes the same tap page URL with an ?ar=1 flag. Today
//     this just opens the same normal profile page (harmless), but is
//     reserved so the HuntsAR World app can recognize this flag and
//     launch straight into AR once that route is built, without needing
//     to reissue a new QR image later.
const QRCode = require('qrcode');

// ?fg=/?bg= let the admin match the QR's colors to a physical card design
// before printing (see admin Clients.jsx) -- plain 6-digit hex, no '#',
// so it's a clean query param. Validated rather than passed straight
// through, since this ends up inside a generated image, not user-facing
// text -- an invalid value just falls back to the standard black-on-white
// instead of erroring the whole download.
const HEX_COLOR_RE = /^[0-9a-fA-F]{6}$/;
function hexColorParam(value, fallback) {
  return HEX_COLOR_RE.test(value || '') ? `#${value}` : fallback;
}

// GET /api/public/qr/magic-camera -- a fixed QR (no dynamic input at all,
// unlike /qr/:clientId below) pointing at the now-public /magic-camera
// page. Registered BEFORE the /:clientId param route below so Express
// doesn't treat "magic-camera" as a clientId value. Used by the public
// Magic Art gallery's "scan to see the effect" popup (client-app's
// MagicArt.jsx), matching the real Artivive product's own QR-popup
// pattern -- except this one opens straight in the browser, no app
// install needed.
router.get('/qr/magic-camera', async (req, res) => {
  try {
    const base = process.env.PUBLIC_BASE_URL || 'http://localhost:4000';
    res.setHeader('Content-Type', 'image/png');
    QRCode.toFileStream(res, `${base}/magic-camera`, { width: 512, margin: 2 });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/qr/:clientId', async (req, res) => {
  try {
    const client = await Client.findOne({ clientId: req.params.clientId }).select('clientId');
    if (!client) return res.status(404).json({ error: 'Client not found' });

    const base = process.env.PUBLIC_BASE_URL || 'http://localhost:4000';
    const type = req.query.type === 'ar' ? 'ar' : 'profile';
    // Opt-in only, and only meaningful when type=ar -- lets a caller
    // (e.g. the mind-ar test pages' own composited target image) bake
    // `&engine=mindar` into the QR it embeds, without changing what a
    // real client's own `?type=ar` QR encodes by default. Only 'mindar'
    // is accepted; anything else is ignored rather than passed through
    // raw, so this can't be used to inject arbitrary query params into
    // the encoded URL.
    const engine = req.query.engine === 'mindar' ? '&engine=mindar' : '';
    // Which PHYSICAL card this QR is actually for -- a client can own
    // several (see models/Card.js), each needing its own printed QR so
    // scanning it resolves that specific card's shape/AR layout/Magic
    // Business Card instead of always landing on card #1's. Opt-in (a
    // legacy caller that never passes ?card= still gets the old
    // card-less URL, which PublicProfile.jsx already treats as "card #1,
    // pre-per-card-tracking" -- see its own comment).
    const cardParam = Number(req.query.card);
    const cardSuffix = Number.isFinite(cardParam) ? `card=${cardParam}` : '';
    const url =
      type === 'ar'
        ? `${base}/c/${client.clientId}?ar=1${engine}${cardSuffix ? `&${cardSuffix}` : ''}&src=qr`
        : `${base}/c/${client.clientId}?${cardSuffix ? `${cardSuffix}&` : ''}src=qr`; // src=qr: a scan counts as a QR scan, not a card tap

    const dark = hexColorParam(req.query.fg, '#000000');
    let light = hexColorParam(req.query.bg, '#ffffff');
    // ?transparent=1 -- no background at all, so the QR can sit directly
    // on a colored/printed card without a visible box behind it. The
    // qrcode library accepts an 8-digit RRGGBBAA hex (see its own
    // hex2rgba) -- appending a 00 alpha byte to whichever background hex
    // was already resolved (chosen or default) makes it fully transparent
    // while keeping the same dark/light validation path for both cases.
    if (req.query.transparent === '1' || req.query.transparent === 'true') {
      light += '00';
    }

    res.setHeader('Content-Type', 'image/png');
    QRCode.toFileStream(res, url, { width: 512, margin: 2, color: { dark, light } });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
