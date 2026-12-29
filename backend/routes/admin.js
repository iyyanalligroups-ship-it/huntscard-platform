const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const ExcelJS = require('exceljs'); // required up front (not inside the backup job) so `node --watch` doesn't restart mid-backup when it first sees these files
const { ZipArchive } = require('archiver'); // archiver v8 exports classes, not a factory function
const { PassThrough } = require('stream');
const { nanoid } = require('nanoid');
const { requireAdmin, requireSeniorAdmin, requireEncodeAccess, requireAdminPrime, requireTeamManager } = require('../middleware/auth');
const Client = require('../models/Client');
const Admin = require('../models/Admin');
const CardPlan = require('../models/CardPlan');
const CatalogEntry = require('../models/CatalogEntry');
const ArLayout = require('../models/ArLayout');
const ArIcon = require('../models/ArIcon');
const MagicArt = require('../models/MagicArt');
const MagicPosterOrder = require('../models/MagicPosterOrder');
const { buildInvoicePdf, normalizeCardInvoiceOrder } = require('../utils/invoice');
const ClientAddress = require('../models/ClientAddress');
const StreetArt = require('../models/StreetArt');
const { applyPackFields, serializePack } = require('../utils/packInfo');
const { cleanTopRibbon, publicTopRibbon } = require('../utils/topRibbon');
const { cleanPageContent, publicPageContent, DEFAULT_FAQS } = require('../utils/magicPosterPage');
const MagicBusinessCard = require('../models/MagicBusinessCard');
const AttributeDefinition = require('../models/AttributeDefinition');
const CardRequest = require('../models/CardRequest');
const ContactMessage = require('../models/ContactMessage');
const Contact = require('../models/Contact');
const VideoShort = require('../models/VideoShort');
const Card = require('../models/Card');
const CardTicket = require('../models/CardTicket');
const SupportTicket = require('../models/SupportTicket');
const PrivacyWithdrawal = require('../models/PrivacyWithdrawal');
// "Raise a ticket" from Privacy & consent files a ticket whose subject starts like this (website and app alike)
const DATA_REQUEST_SUBJECT = /^Data request:/;
const Notification = require('../models/Notification');
const { deleteClientData } = require('../utils/clientCascade');
const ClientVerificationOtp = require('../models/ClientVerificationOtp');
const { sendSms } = require('../utils/sms');
const { sendEmail } = require('../utils/email');
const { limiter: makeLimiter } = require('../utils/upload');
const { sendTicketReply, sendTicketResolved } = require('../utils/supportMail');
const mongoose = require('mongoose');
const ChatMessage = require('../models/ChatMessage');
const CardInventory = require('../models/CardInventory');
const MagicLayoutDefault = require('../models/MagicLayoutDefault');
const { getGlobalMagicLayoutDefault } = require('../utils/magicLayout');
const { buildVariantMap, resolveCardVariant } = require('../utils/cardVariant');
const SiteSetting = require('../models/SiteSetting');
const DeliveryLaneRate = require('../models/DeliveryLaneRate');
const { LANES, LANE_LABELS, STATE_LANE, DEFAULT_LANE_RATES } = require('../utils/deliveryRates');

// Default Magic Business Card QR position (percent, see
// MagicBusinessCard.js's qrX/qrY) -- ONE universal spot for every client
// on every plan (verified against real working cards), not per-plan --
// a per-plan lookup here previously left any client on a plan with no
// entry (or with cardType still null, before a plan's even assigned)
// stuck on the schema's old generic default, which is exactly the bug
// this replaced. Used both by POST /clients below and by the manual
// image-upload route further down (see its own comment for why a
// Custom Card client needs it applied THERE too, not just at creation).
// MagicBusinessCard.js's own schema default matches this -- kept
// explicit here anyway so an EXISTING doc still at the old default gets
// corrected on its next image (re-)upload too, not just brand new docs.
const DEFAULT_QR_POSITION = { x: 71, y: 80 };
const FaqEntry = require('../models/FaqEntry');
const cardCrypto = require('../utils/crypto'); // named apart from the built-in `crypto` above (line 4)
const { getChargeAmount, getMagicArtChargeAmount } = require('../utils/pricing');
const createCardsForPurchase = require('../utils/createCardsForPurchase');
const { nextOrderNumber } = require('../utils/orderNumber');

const router = express.Router();

// ---------------------------------------------------------------------
// Plan product photo upload -- up to 6 images per plan, shown on Shop so
// clients see the physical card before buying.
// ---------------------------------------------------------------------
const THEME_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp']; // name kept generic, used for plan images too
const planImageStorage = multer.diskStorage({
  destination: path.join(__dirname, '..', 'uploads', 'plans'),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname) || '.jpg';
    cb(null, `plan-${crypto.randomBytes(8).toString('hex')}${ext}`);
  },
});
const uploadPlanImages = multer({
  storage: planImageStorage,
  limits: { fileSize: 5 * 1024 * 1024, files: 6 },
  fileFilter: (req, file, cb) => {
    if (!THEME_MIME_TYPES.includes(file.mimetype)) {
      return cb(new Error('Only JPEG, PNG, or WEBP images are allowed'));
    }
    cb(null, true);
  },
});

// ---------------------------------------------------------------------
// Catalog entry (card variant) photo upload -- up to 6 images per entry,
// shown on the public Catalog page (client-app's Catalog.jsx). Same
// shape as plan images above, own directory since these are a distinct
// concept from CardPlan (see models/CatalogEntry.js's own comment).
// ---------------------------------------------------------------------
const CATALOG_ENTRY_IMAGES_DIR = path.join(__dirname, '..', 'uploads', 'catalog-entries');
fs.mkdirSync(CATALOG_ENTRY_IMAGES_DIR, { recursive: true });
const catalogEntryImageStorage = multer.diskStorage({
  destination: CATALOG_ENTRY_IMAGES_DIR,
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname) || '.jpg';
    cb(null, `catalog-entry-${crypto.randomBytes(8).toString('hex')}${ext}`);
  },
});
const uploadCatalogEntryImages = multer({
  storage: catalogEntryImageStorage,
  limits: { fileSize: 5 * 1024 * 1024, files: 6 },
  fileFilter: (req, file, cb) => {
    if (!THEME_MIME_TYPES.includes(file.mimetype)) {
      return cb(new Error('Only JPEG, PNG, or WEBP images are allowed'));
    }
    cb(null, true);
  },
});

// ---------------------------------------------------------------------
// AR Logo -- a small icon per attribute (Contact Info, Portfolio, Social
// Icons, Huntsworld Link, AR Video/Photo), shown instead of the plain
// colored text pill in HuntsAR World once uploaded. Same singleton-doc
// pattern as the AR Layout default template above.
// ---------------------------------------------------------------------
// Not a fixed list anymore -- the four built-ins are always valid, any
// section an admin has created via the Attributes page becomes valid too
// the moment an attribute exists in it (same discovery the Attributes page
// itself uses), and any individual attribute flagged arComponent gets its
// OWN icon slot too (a section groups multiple tab fields together, but
// an AR panel component is its own single draggable element, so it needs
// a per-attribute-key slot, not just a per-section one).
async function getValidArIconKeys() {
  const customSections = await AttributeDefinition.distinct('section');
  const arComponentKeys = await AttributeDefinition.distinct('key', { active: true, fieldType: { $in: ['url', 'phone', 'email'] } });
  return new Set(['video', 'contact', 'portfolio', 'social', 'huntsworld', ...customSections, ...arComponentKeys]);
}

// Every upload writes into sectionIcons now (works for any key); the five
// named fields below are read only as a fallback for icons uploaded before
// sectionIcons existed, so nothing already live gets lost.
function mergeArIcons(doc) {
  if (!doc) return {};
  return {
    video: doc.video,
    contact: doc.contact,
    portfolio: doc.portfolio,
    social: doc.social,
    huntsworld: doc.huntsworld,
    ...Object.fromEntries(doc.sectionIcons || []),
    updatedBy: doc.updatedBy,
  };
}

const AR_ICONS_DIR = path.join(__dirname, '..', 'uploads', 'ar-icons');
fs.mkdirSync(AR_ICONS_DIR, { recursive: true });
const arIconStorage = multer.diskStorage({
  destination: AR_ICONS_DIR,
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname) || '.png';
    cb(null, `${req.params.key}-${crypto.randomBytes(8).toString('hex')}${ext}`);
  },
});
const uploadArIcon = multer({
  storage: arIconStorage,
  limits: { fileSize: 2 * 1024 * 1024 }, // 2MB -- these are small badge/icon images, not photos
  fileFilter: (req, file, cb) => {
    if (!THEME_MIME_TYPES.includes(file.mimetype)) {
      return cb(new Error('Only JPEG, PNG, or WEBP images are allowed'));
    }
    cb(null, true);
  },
});

// Generates a readable-but-random temporary password -- avoids visually
// ambiguous characters (0/O, 1/l/I) since this gets read off a screen and
// typed back in by whoever receives it (client or invited admin).
function generateTempPassword() {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  return Array.from(crypto.randomFillSync(new Uint8Array(12)))
    .map((b) => alphabet[b % alphabet.length])
    .join('');
}

function slugify(name) {
  return name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
}

// -----------------------------------------------------------------------
// Site settings (currently just the homepage theme toggle)
// -----------------------------------------------------------------------

// GET /api/admin/site-settings -- so the admin toggle can show which
// theme is actually live right now, not just optimistically assume.
router.get('/site-settings', requireAdmin, async (req, res) => {
  try {
    const doc = await SiteSetting.findOne({ key: 'global' });
    res.json({
      homeTheme: doc?.homeTheme || 'default',
      deliveryFee: doc?.deliveryFee ?? 0,
      gstPercent: doc?.gstPercent ?? 0,
      topRibbon: publicTopRibbon(doc?.topRibbon),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PATCH /api/admin/site-settings -- upserts the singleton doc, since
// nobody's touched this setting yet the first time it's ever changed.
// Each field is independently optional in the request body, so the
// homepage-theme toggle and the Magic Poster Settings page (deliveryFee/
// gstPercent) can each PATCH just their own field without clobbering
// whatever the other one last set.
router.patch('/site-settings', requireAdmin, async (req, res) => {
  const update = { updatedBy: req.admin?.email || 'unknown' };

  if (req.body.homeTheme !== undefined) {
    if (!['default', 'orange', 'cyber'].includes(req.body.homeTheme)) {
      return res.status(400).json({ error: 'homeTheme must be "default", "orange", or "cyber"' });
    }
    update.homeTheme = req.body.homeTheme;
  }
  if (req.body.deliveryFee !== undefined) {
    const fee = Number(req.body.deliveryFee);
    if (!Number.isFinite(fee) || fee < 0) {
      return res.status(400).json({ error: 'deliveryFee must be a non-negative number' });
    }
    update.deliveryFee = fee;
  }
  if (req.body.gstPercent !== undefined) {
    const pct = Number(req.body.gstPercent);
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
      return res.status(400).json({ error: 'gstPercent must be a number between 0 and 100' });
    }
    update.gstPercent = pct;
  }

  const unset = {};
  if (req.body.topRibbon !== undefined) {
    const { value, error } = cleanTopRibbon(req.body.topRibbon);
    if (error) return res.status(400).json({ error });
    for (const [key, v] of Object.entries(value)) {
      if (v === null) unset[`topRibbon.${key}`] = '';
      else update[`topRibbon.${key}`] = v;
    }
  }

  try {
    const op = Object.keys(unset).length ? { $set: update, $unset: unset } : update;
    const doc = await SiteSetting.findOneAndUpdate({ key: 'global' }, op, { upsert: true, new: true });
    res.json({ homeTheme: doc.homeTheme, deliveryFee: doc.deliveryFee ?? 0, gstPercent: doc.gstPercent ?? 0, topRibbon: publicTopRibbon(doc.topRibbon) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/admin/poster-stats -- per poster over the last WINDOW_DAYS days: page opens, "Add to cart" presses and units
// sold (paid orders), plus the popularity score the automatic badges use. Keyed by poster id.
router.get('/poster-stats', requireAdmin, async (req, res) => {
  try {
    const { WINDOW_DAYS, WEIGHTS, loadStats, score } = require('../utils/posterStats');
    const stats = await loadStats({ fresh: true });
    const out = {};
    for (const [id, s] of stats) out[id] = { ...s, score: score(s) };
    res.json({ windowDays: WINDOW_DAYS, weights: WEIGHTS, stats: out });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET/PUT /api/admin/magic-poster-page -- the admin-editable text on the Magic Poster / Street Art detail page
// (see utils/magicPosterPage.js). PUT replaces only the fields sent; an empty text falls back to the built-in text.
router.get('/magic-poster-page', requireAdmin, async (req, res) => {
  try {
    const doc = await SiteSetting.findOne({ key: 'global' });
    // faqs: the saved list, or null while the built-in questions are in use; defaultFaqs: what to start editing from
    res.json({ ...publicPageContent(doc?.magicPosterPage), faqs: Array.isArray(doc?.magicPosterPage?.faqs) ? publicPageContent(doc.magicPosterPage).faqs : null, defaultFaqs: DEFAULT_FAQS });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/magic-poster-page', requireAdmin, async (req, res) => {
  const { value, error } = cleanPageContent(req.body);
  if (error) return res.status(400).json({ error });
  try {
    const update = { updatedBy: req.admin?.email || 'unknown' };
    const unset = {};
    for (const [k, v] of Object.entries(value)) {
      if (v === null) unset[`magicPosterPage.${k}`] = '';
      else update[`magicPosterPage.${k}`] = v;
    }
    const ops = { $set: update };
    if (Object.keys(unset).length) ops.$unset = unset;
    const doc = await SiteSetting.findOneAndUpdate({ key: 'global' }, ops, { upsert: true, new: true });
    res.json({ ...publicPageContent(doc.magicPosterPage), faqs: Array.isArray(doc.magicPosterPage?.faqs) ? publicPageContent(doc.magicPosterPage).faqs : null, defaultFaqs: DEFAULT_FAQS });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// -----------------------------------------------------------------------
// Magic Poster delivery rates -- weight-tiered, per DTDC "lane" (see
// models/DeliveryLaneRate.js and utils/deliveryRates.js), replacing the
// old single flat SiteSetting.deliveryFee for Magic Poster checkout
// (routes/profile.js's POST /magic-poster/order now resolves a lane's
// rate + the order's own total cart weight instead of using that flat
// number). GST stays a single global SiteSetting field above -- it isn't
// destination/weight-dependent.
// -----------------------------------------------------------------------

// GET /api/admin/delivery-rates -- every lane's current rates, seeding any
// lane that doesn't have its own row yet from the DTDC-derived defaults
// (utils/deliveryRates.js). Each row also carries its label and which
// states/UTs map to it (STATE_LANE), read-only reference info so the
// settings page can show admin what "Zonal" or "Spl Dest" actually covers
// while editing.
router.get('/delivery-rates', requireAdmin, async (req, res) => {
  try {
    const existing = await DeliveryLaneRate.find({ lane: { $in: LANES } });
    const known = new Set(existing.map((d) => d.lane));
    const missing = LANES.filter((l) => !known.has(l));
    if (missing.length) {
      // ordered: false + swallowed error -- a concurrent request seeding
      // the same missing rows at the same time would otherwise 11000-
      // duplicate-key here; either request's insert winning is fine, the
      // full list is re-read fresh right after regardless.
      await DeliveryLaneRate.insertMany(
        missing.map((lane) => ({ lane, ...DEFAULT_LANE_RATES[lane] })),
        { ordered: false }
      ).catch(() => {});
    }
    const rows = await DeliveryLaneRate.find({ lane: { $in: LANES } }).sort({ lane: 1 });
    const statesByLane = {};
    for (const [state, lane] of Object.entries(STATE_LANE)) {
      (statesByLane[lane] ||= []).push(state);
    }
    res.json(
      rows.map((r) => ({
        lane: r.lane,
        label: LANE_LABELS[r.lane] || r.lane,
        states: (statesByLane[r.lane] || []).sort(),
        under250: r.under250,
        under500: r.under500,
        under3000: r.under3000,
        perKgAbove3kg: r.perKgAbove3kg,
      }))
    );
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PATCH /api/admin/delivery-rates -- bulk save, body { rates: [{lane,
// under250, under500, under3000, perKgAbove3kg}] } -- the settings page
// edits all 6 lanes locally and saves them in one request.
router.patch('/delivery-rates', requireAdmin, async (req, res) => {
  const { rates } = req.body;
  if (!Array.isArray(rates) || rates.length === 0) {
    return res.status(400).json({ error: 'rates must be a non-empty array' });
  }
  const ops = [];
  for (const r of rates) {
    if (!LANES.includes(r.lane)) {
      return res.status(400).json({ error: `Unknown lane "${r.lane}"` });
    }
    const values = {};
    for (const field of ['under250', 'under500', 'under3000', 'perKgAbove3kg']) {
      const n = Number(r[field]);
      if (!Number.isFinite(n) || n < 0) {
        return res.status(400).json({ error: `Invalid ${field} for lane "${r.lane}"` });
      }
      values[field] = n;
    }
    ops.push({ updateOne: { filter: { lane: r.lane }, update: { $set: values }, upsert: true } });
  }
  try {
    await DeliveryLaneRate.bulkWrite(ops);
    const rows = await DeliveryLaneRate.find({}).sort({ lane: 1 });
    res.json(
      rows.map((r) => ({
        lane: r.lane,
        label: LANE_LABELS[r.lane] || r.lane,
        under250: r.under250,
        under500: r.under500,
        under3000: r.under3000,
        perKgAbove3kg: r.perKgAbove3kg,
      }))
    );
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// -----------------------------------------------------------------------
// FAQ (see models/FaqEntry.js) -- feeds the public FAQ page
// (client-app's Faq.jsx), previously a hardcoded array there.
// -----------------------------------------------------------------------

// GET /api/admin/faq -- every entry, including inactive ones, sorted for
// editing (not just the public-facing subset GET /api/public/faq returns).
router.get('/faq', requireAdmin, async (req, res) => {
  try {
    const entries = await FaqEntry.find({}).sort({ order: 1, createdAt: 1 });
    res.json(entries);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/admin/faq -- appended to the end of the current order by
// default (highest existing order + 1), so a new question shows up last
// rather than jumping to the top.
router.post('/faq', requireAdmin, async (req, res) => {
  try {
    const { question, answer, section } = req.body || {};
    if (!question?.trim() || !answer?.trim()) {
      return res.status(400).json({ error: 'question and answer are both required' });
    }
    const last = await FaqEntry.findOne({}).sort({ order: -1 }).select('order');
    const entry = await FaqEntry.create({
      question: question.trim(),
      answer: answer.trim(),
      section: typeof section === 'string' ? section.trim().slice(0, 80) : '',
      order: (last?.order ?? -1) + 1,
    });
    res.status(201).json(entry);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/admin/faq/:id -- edit question/answer text and/or active flag.
router.put('/faq/:id', requireAdmin, async (req, res) => {
  try {
    const { question, answer, active, section } = req.body || {};
    const updates = {};
    if (section !== undefined) updates.section = String(section || '').trim().slice(0, 80);
    if (question !== undefined) {
      if (!question.trim()) return res.status(400).json({ error: 'question cannot be empty' });
      updates.question = question.trim();
    }
    if (answer !== undefined) {
      if (!answer.trim()) return res.status(400).json({ error: 'answer cannot be empty' });
      updates.answer = answer.trim();
    }
    if (active !== undefined) updates.active = Boolean(active);
    const entry = await FaqEntry.findByIdAndUpdate(req.params.id, { $set: updates }, { new: true });
    if (!entry) return res.status(404).json({ error: 'FAQ entry not found' });
    res.json(entry);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/admin/faq/:id/move -- swaps this entry's order with its
// immediate neighbor (direction 'up' or 'down'), the simplest reordering
// scheme that doesn't need a full drag-and-drop editor.
router.post('/faq/:id/move', requireAdmin, async (req, res) => {
  try {
    const { direction } = req.body || {};
    if (!['up', 'down'].includes(direction)) {
      return res.status(400).json({ error: 'direction must be "up" or "down"' });
    }
    const entry = await FaqEntry.findById(req.params.id);
    if (!entry) return res.status(404).json({ error: 'FAQ entry not found' });
    const neighbor = await FaqEntry.findOne({
      order: direction === 'up' ? { $lt: entry.order } : { $gt: entry.order },
    }).sort({ order: direction === 'up' ? -1 : 1 });
    if (!neighbor) return res.json(await FaqEntry.find({}).sort({ order: 1, createdAt: 1 })); // already at that end -- no-op
    const entryOrder = entry.order;
    entry.order = neighbor.order;
    neighbor.order = entryOrder;
    await Promise.all([entry.save(), neighbor.save()]);
    res.json(await FaqEntry.find({}).sort({ order: 1, createdAt: 1 }));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/admin/faq/:id
router.delete('/faq/:id', requireAdmin, async (req, res) => {
  try {
    const entry = await FaqEntry.findByIdAndDelete(req.params.id);
    if (!entry) return res.status(404).json({ error: 'FAQ entry not found' });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// -----------------------------------------------------------------------
// Dashboard stats
// -----------------------------------------------------------------------

// GET /api/admin/stats
router.get('/stats', requireAdmin, async (req, res) => {
  const now = new Date();
  const monthWindowStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 5, 1));
  const [totalClients, paid, encoded, adminCount, planCount, latestClient, monthlyAgg, pendingRequests, cardsByPlanAgg, recentClients, unclaimedOrders, unreadMessages, openCardTickets, unreadChats, pendingMagicPosterOrders, openSupportTickets, openDataRequests, unseenWithdrawals] = await Promise.all([
    // (declared last so the order of the counts above is unchanged)
    Client.countDocuments({}),
    Client.countDocuments({ paid: true }),
    Client.countDocuments({ chipEncoded: true }),
    Admin.countDocuments({}),
    CardPlan.countDocuments({ active: true }),
    Client.findOne({}).sort({ createdAt: -1 }).select('fullName clientId cardType createdAt'),
    // Real client counts per month, last 6 months -- not fabricated
    // demo data, this is an actual aggregation over createdAt.
    Client.aggregate([
      { $match: { createdAt: { $gte: monthWindowStart } } },
      {
        $group: {
          _id: { year: { $year: '$createdAt' }, month: { $month: '$createdAt' } },
          count: { $sum: 1 },
        },
      },
      { $sort: { '_id.year': 1, '_id.month': 1 } },
    ]),
    // Same visibility rule as GET /requests below: an abandoned Razorpay
    // checkout (unpaid, razorpayOrderId set) never surfaces on the
    // Requests page, so it must not inflate this badge either -- otherwise
    // the sidebar count can never reach 0 through anything admin can
    // actually see or action.
    CardRequest.countDocuments({ status: 'pending', $or: [{ paymentStatus: 'paid' }, { razorpayOrderId: null }] }),
    // Real count of clients per plan -- a client with a cardType assigned
    // represents a card sale, so this is a genuine sales-by-tier breakdown.
    Client.aggregate([
      { $match: { cardType: { $type: 'string', $nin: [''] } } },
      { $group: { _id: '$cardType', count: { $sum: 1 } } },
    ]),
    Client.find({})
      .select('fullName clientId cardType paid chipEncoded createdAt')
      .sort({ createdAt: -1 })
      .limit(8),
    // Match Fulfillment.jsx's visible "Unclaimed" stage exactly. This is
    // card-level (not the legacy client-level paid/claimedBy fields), so
    // the sidebar badge and the table always describe the same records.
    Card.countDocuments({
      delivered: { $ne: true },
      dispatched: { $ne: true },
      encoded: { $ne: true },
      assignedTo: { $in: [null, ''] },
      claimedBy: { $in: [null, ''] },
    }),
    ContactMessage.countDocuments({ read: false }),
    CardTicket.countDocuments({ status: 'open' }),
    // Distinct clients with at least one unread client->admin chat
    // message -- a badge count of conversations needing a reply, not a
    // raw message count (one chatty client shouldn't inflate this past
    // "1 conversation waiting").
    ChatMessage.distinct('clientId', { sender: 'client', read: false }).then((ids) => ids.length),
    MagicPosterOrder.countDocuments({ paymentStatus: 'paid', status: 'ordered' }),
    SupportTicket.countDocuments({ status: { $ne: 'resolved' } }),
    // DPDP: data requests still open, and consent withdrawals no admin has looked at yet
    SupportTicket.countDocuments({ subject: DATA_REQUEST_SUBJECT, status: { $ne: 'resolved' } }),
    PrivacyWithdrawal.countDocuments({ seenByAdmin: false }),
  ]);

  const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const monthlyCountByKey = new Map(monthlyAgg.map((month) => [
    `${month._id.year}-${month._id.month}`,
    month.count,
  ]));
  // Always return the same six consecutive calendar months. Filling
  // months with no clients keeps the chart timeline accurate and avoids
  // stretching two distant months next to each other as if adjacent.
  const clientsByMonth = Array.from({ length: 6 }, (_, index) => {
    const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 5 + index, 1));
    const year = date.getUTCFullYear();
    const month = date.getUTCMonth() + 1;
    return {
      label: MONTH_NAMES[month - 1],
      fullLabel: `${MONTH_NAMES[month - 1]} ${year}`,
      count: monthlyCountByKey.get(`${year}-${month}`) || 0,
    };
  });

  // Attach plan display names to the raw key-based aggregation.
  const allPlans = await CardPlan.find({}).select('key name price priceAmount');
  const planByKey = Object.fromEntries(allPlans.map((p) => [p.key, p]));
  const planNameByKey = Object.fromEntries(allPlans.map((p) => [p.key, p.name]));
  const cardsByPlan = cardsByPlanAgg.map((c) => ({
    key: c._id,
    name: planNameByKey[c._id] || c._id,
    count: c.count,
  }));

  const stats = {
    totalClients,
    paid,
    unpaid: totalClients - paid,
    encoded,
    pendingEncode: paid - encoded,
    adminCount,
    activePlanCount: planCount,
    latestClient: latestClient || null,
    clientsByMonth,
    pendingRequests,
    cardsByPlan,
    recentClients,
    unclaimedOrders,
    unreadMessages,
    openCardTickets,
    unreadChats,
    pendingMagicPosterOrders,
    openSupportTickets,
    openDataRequests,
    unseenWithdrawals,
    dpdpAttention: openDataRequests + unseenWithdrawals, // the sidebar badge on DPDP
  };

  // Revenue -- Admin Prime only (see models/Admin.js's role comment).
  // Computed from real sales data (cardsByPlanAgg counts x each plan's
  // actual charge amount), not a placeholder -- everyone else's response
  // is unchanged from before this field existed.
  if (req.admin.role === 'primeadmin') {
    stats.revenue = cardsByPlanAgg.reduce((sum, c) => {
      const plan = planByKey[c._id];
      const amount = plan ? getChargeAmount(plan) : null;
      return sum + (amount || 0) * c.count;
    }, 0);
  }

  res.json(stats);
});

// -----------------------------------------------------------------------
// Card plans
// -----------------------------------------------------------------------

// GET /api/admin/plans?active=true
router.get('/plans', requireAdmin, async (req, res) => {
  const filter = {};
  if (req.query.active === 'true') filter.active = true;
  const plans = await CardPlan.find(filter).sort({ createdAt: 1 });
  res.json(plans);
});

// Shared validation for a plan's `variants` array -- used by both create
// and edit below. Each entry needs a non-empty name and a real shape;
// anything else means the request is malformed, not just "some fields
// missing" (there's no partial-variant concept).
function validateVariants(variants) {
  if (!Array.isArray(variants)) return 'variants must be an array';
  for (const v of variants) {
    if (!v || typeof v.name !== 'string' || !v.name.trim()) {
      return 'Each variant needs a non-empty name';
    }
    if (!['horizontal', 'vertical'].includes(v.shape)) {
      return 'Each variant needs a shape of "horizontal" or "vertical"';
    }
  }
  return null;
}

// POST /api/admin/plans
router.post('/plans', requireAdmin, (req, res) => {
  uploadPlanImages.array('images', 6)(req, res, async (err) => {
    if (err) return res.status(400).json({ error: err.message });

    try {
      const { name, price, priceAmount, description, arEnabled, zingEnabled, magicEnabled, isSpecialEdition, requiresDesignUpload, variants } = req.body;
      if (!name) return res.status(400).json({ error: 'name is required' });

      // multipart/form-data can't carry a real nested array -- the
      // frontend sends `variants` as a JSON string, parsed here.
      let parsedVariants = [];
      if (variants) {
        try {
          parsedVariants = JSON.parse(variants);
        } catch {
          return res.status(400).json({ error: 'variants must be valid JSON' });
        }
        const variantError = validateVariants(parsedVariants);
        if (variantError) return res.status(400).json({ error: variantError });
      }

      let key = slugify(name);
      // Handle a name that collapses to an existing key (e.g. "Elite" and
      // "elite!!" both slugify to "elite") by appending a short suffix.
      const existing = await CardPlan.findOne({ key });
      if (existing) key = `${key}-${crypto.randomBytes(2).toString('hex')}`;

      const images = (req.files || []).map((f) => `${process.env.BACKEND_URL}/uploads/plans/${f.filename}`);

      const plan = await CardPlan.create({
        name,
        key,
        price,
        priceAmount: priceAmount !== undefined && priceAmount !== '' ? Number(priceAmount) : null,
        description,
        images,
        arEnabled: arEnabled === 'true' || arEnabled === true,
        zingEnabled: zingEnabled === 'true' || zingEnabled === true,
        magicEnabled: magicEnabled === 'true' || magicEnabled === true,
        isSpecialEdition: isSpecialEdition === 'true' || isSpecialEdition === true,
        variants: parsedVariants,
        requiresDesignUpload: requiresDesignUpload === 'true' || requiresDesignUpload === true,
      });
      res.status(201).json(plan);
    } catch (err2) {
      console.error('[admin/plans POST]', err2);
      res.status(500).json({ error: 'Failed to create plan' });
    }
  });
});

// PATCH /api/admin/plans/:id -- edit details or toggle active/inactive.
// Deliberately no DELETE: retiring a plan (active: false) keeps it valid
// for clients already assigned to it, just removes it from the "create
// client" dropdown going forward.
//
// `variants` is a WHOLE-ARRAY REPLACE, not a merge -- the admin frontend
// must send back the existing `_id` for every variant row it isn't newly
// adding. Mongoose only keeps a subdocument's `_id` stable if the object
// sent still carries that `_id`; omitting it mints a brand new one on
// save, which silently orphans any Client.cardVariantId already pointing
// at the old one. This is enforced client-side (Plans.jsx always
// round-trips loaded variant `_id`s), not re-validated here -- there's no
// way to distinguish "intentionally re-created variant" from "frontend
// bug that dropped the id" from the server side alone.
router.patch('/plans/:id', requireAdmin, async (req, res) => {
  try {
    const { name, price, priceAmount, description, active, arEnabled, zingEnabled, magicEnabled, isSpecialEdition, requiresDesignUpload, variants } = req.body;
    const updates = {};
    if (name !== undefined) updates.name = name;
    if (price !== undefined) updates.price = price;
    if (priceAmount !== undefined) updates.priceAmount = priceAmount === '' ? null : Number(priceAmount);
    if (description !== undefined) updates.description = description;
    if (active !== undefined) updates.active = active;
    if (arEnabled !== undefined) updates.arEnabled = arEnabled === 'true' || arEnabled === true;
    if (zingEnabled !== undefined) updates.zingEnabled = zingEnabled === 'true' || zingEnabled === true;
    if (magicEnabled !== undefined) updates.magicEnabled = magicEnabled === 'true' || magicEnabled === true;
    if (isSpecialEdition !== undefined) updates.isSpecialEdition = isSpecialEdition === 'true' || isSpecialEdition === true;
    if (requiresDesignUpload !== undefined) updates.requiresDesignUpload = requiresDesignUpload === 'true' || requiresDesignUpload === true;
    if (variants !== undefined) {
      const variantError = validateVariants(variants);
      if (variantError) return res.status(400).json({ error: variantError });
      updates.variants = variants;
    }

    const plan = await CardPlan.findByIdAndUpdate(req.params.id, { $set: updates }, { new: true });
    if (!plan) return res.status(404).json({ error: 'Plan not found' });
    res.json(plan);
  } catch (err) {
    console.error('[admin/plans PATCH]', err);
    res.status(500).json({ error: 'Failed to update plan' });
  }
});

// DELETE /api/admin/plans/:id
// Real delete, unlike Retire -- blocked if any client is currently on
// this plan, since deleting out from under them would leave their
// cardType pointing at nothing. Retire (active: false) is the safe
// option for a plan you're phasing out; Delete is for cleaning up a
// mistake (wrong name, duplicate, never actually used).
router.delete('/plans/:id', requireAdmin, async (req, res) => {
  try {
    const plan = await CardPlan.findById(req.params.id);
    if (!plan) return res.status(404).json({ error: 'Plan not found' });

    // Named list, not just a count -- so the admin UI can show exactly
    // who's on this plan (and link straight to them) instead of a bare
    // "N client(s)" that leaves reassigning them a separate lookup.
    // Capped at 20: plenty to act on individually; a plan with more than
    // that blocked from deletion is a bulk-reassignment job anyway, not
    // something this list is meant to drive one by one.
    const clientsOnPlan = await Client.find({ cardType: plan.key }).select('clientId fullName loginEmail').limit(20);
    if (clientsOnPlan.length > 0) {
      const totalCount = await Client.countDocuments({ cardType: plan.key });
      return res.status(409).json({
        error: `${totalCount} client(s) are currently on this plan. Reassign them first, or use Retire instead of Delete.`,
        clients: clientsOnPlan.map((c) => ({ clientId: c.clientId, fullName: c.fullName, loginEmail: c.loginEmail })),
        totalCount,
      });
    }

    await CardPlan.findByIdAndDelete(req.params.id);
    res.json({ ok: true });
  } catch (err) {
    console.error('[admin/plans DELETE]', err);
    res.status(500).json({ error: 'Failed to delete plan' });
  }
});

// POST /api/admin/plans/:id/images -- multipart/form-data, field "images" (multiple)
// Appends to whatever images the plan already has, capped at 6 total.
router.post('/plans/:id/images', requireAdmin, (req, res) => {
  uploadPlanImages.array('images', 6)(req, res, async (err) => {
    if (err) return res.status(400).json({ error: err.message });
    if (!req.files || req.files.length === 0) {
      return res.status(400).json({ error: 'No image files received' });
    }

    try {
      const plan = await CardPlan.findById(req.params.id);
      if (!plan) return res.status(404).json({ error: 'Plan not found' });

      const newUrls = req.files.map((f) => `${process.env.BACKEND_URL}/uploads/plans/${f.filename}`);
      const combined = [...plan.images, ...newUrls];
      if (combined.length > 6) {
        return res.status(400).json({ error: `This plan already has ${plan.images.length} image(s) -- max 6 total. Remove some first.` });
      }

      plan.images = combined;
      await plan.save();
      res.status(201).json(plan);
    } catch (err2) {
      console.error('[admin/plans images POST]', err2);
      res.status(500).json({ error: 'Failed to save images' });
    }
  });
});

// DELETE /api/admin/plans/:id/images -- body: { url } removes one specific image
router.delete('/plans/:id/images', requireAdmin, async (req, res) => {
  const { url } = req.body;
  if (!url) return res.status(400).json({ error: 'url is required' });

  const plan = await CardPlan.findById(req.params.id);
  if (!plan) return res.status(404).json({ error: 'Plan not found' });

  plan.images = plan.images.filter((img) => img !== url);
  await plan.save();
  res.json(plan);
});

// ---------------------------------------------------------------------
// Card Plan VARIANT front/back photo -- a single variant's own product
// shot (e.g. the "White night" vs "Black sun" finish of a plan looking
// visibly different), distinct from the plan-level `images` above (which
// show the plan generally, not any one specific variant). Two fixed
// slots per variant, same pattern as CatalogEntry's own front/back
// routes -- just addressed by both the plan's id AND the variant
// subdocument's own id, since a variant lives inside CardPlan.variants
// rather than being its own top-level document. Only works for a variant
// that's already been saved (has a real _id) -- a brand-new row the
// admin just added client-side has nothing to upload against yet.
// ---------------------------------------------------------------------
const CARD_PLAN_VARIANTS_DIR = path.join(__dirname, '..', 'uploads', 'plan-variants');
fs.mkdirSync(CARD_PLAN_VARIANTS_DIR, { recursive: true });
const cardPlanVariantImageStorage = multer.diskStorage({
  destination: CARD_PLAN_VARIANTS_DIR,
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname) || '.jpg';
    cb(null, `plan-variant-${crypto.randomBytes(8).toString('hex')}${ext}`);
  },
});
const uploadCardPlanVariantImage = multer({
  storage: cardPlanVariantImageStorage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (!THEME_MIME_TYPES.includes(file.mimetype)) {
      return cb(new Error('Only JPEG, PNG, or WEBP images are allowed'));
    }
    cb(null, true);
  },
});

function cardPlanVariantImageSlotRoutes(slot, field) {
  router.post(`/plans/:planId/variants/:variantId/${slot}-image`, requireAdmin, (req, res) => {
    uploadCardPlanVariantImage.single('image')(req, res, async (err) => {
      if (err) return res.status(400).json({ error: err.message });
      if (!req.file) return res.status(400).json({ error: 'No image file received' });

      try {
        const plan = await CardPlan.findById(req.params.planId);
        if (!plan) return res.status(404).json({ error: 'Plan not found' });
        const variant = plan.variants.id(req.params.variantId);
        if (!variant) return res.status(404).json({ error: 'Variant not found' });

        const previousUrl = variant[field];
        variant[field] = `${process.env.BACKEND_URL}/uploads/plan-variants/${req.file.filename}`;
        await plan.save();
        if (previousUrl) {
          fs.unlink(path.join(CARD_PLAN_VARIANTS_DIR, path.basename(previousUrl)), () => {});
        }
        res.status(201).json(plan);
      } catch (err2) {
        console.error(`[admin/plans variant ${slot}-image POST]`, err2);
        res.status(500).json({ error: 'Failed to save image' });
      }
    });
  });

  router.delete(`/plans/:planId/variants/:variantId/${slot}-image`, requireAdmin, async (req, res) => {
    try {
      const plan = await CardPlan.findById(req.params.planId);
      if (!plan) return res.status(404).json({ error: 'Plan not found' });
      const variant = plan.variants.id(req.params.variantId);
      if (!variant) return res.status(404).json({ error: 'Variant not found' });

      const previousUrl = variant[field];
      variant[field] = null;
      await plan.save();
      if (previousUrl) {
        fs.unlink(path.join(CARD_PLAN_VARIANTS_DIR, path.basename(previousUrl)), () => {});
      }
      res.json(plan);
    } catch (err2) {
      console.error(`[admin/plans variant ${slot}-image DELETE]`, err2);
      res.status(500).json({ error: 'Failed to remove image' });
    }
  });
}
cardPlanVariantImageSlotRoutes('front', 'frontImageUrl');
cardPlanVariantImageSlotRoutes('back', 'backImageUrl');

// ---------------------------------------------------------------------
// Card Plan VARIANT shared Magic Business Card video/model (see
// CardPlan.js's own comment on these fields) -- ONE upload per variant,
// inherited by every client on it whose own MagicBusinessCard doc has no
// video/model of its own (see utils/cardVariant.js's resolveCardVariant
// and admin.js's serializeMagicCard). Same upload-dir/mime-type shape as
// the per-client magicCardVideoUpload/magicCardModelUpload further down
// this file, just duplicated locally (same pattern as
// MAGIC_ART_VIDEO_MIME_TYPES/STREET_ART_VIDEO_MIME_TYPES elsewhere in this
// file) rather than forward-referencing consts defined later in the module.
// ---------------------------------------------------------------------
const cardPlanVariantVideoUpload = multer({
  storage: cardPlanVariantImageStorage,
  limits: { fileSize: 80 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (!['video/mp4', 'video/quicktime'].includes(file.mimetype)) {
      return cb(new Error('Only MP4 or MOV videos are allowed'));
    }
    cb(null, true);
  },
});
// .glb/.fbx gated on file EXTENSION, not mimetype -- same reasoning as
// routes/profile.js's own MODEL_EXTENSIONS-gated arModelUpload.
const CARD_PLAN_VARIANT_MODEL_EXTENSIONS = ['.glb', '.fbx'];
const cardPlanVariantModelUpload = multer({
  storage: cardPlanVariantImageStorage,
  limits: { fileSize: 50 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (!CARD_PLAN_VARIANT_MODEL_EXTENSIONS.includes(path.extname(file.originalname).toLowerCase())) {
      return cb(new Error('Only .glb or .fbx 3D model files are allowed'));
    }
    cb(null, true);
  },
});

router.post(`/plans/:planId/variants/:variantId/video`, requireAdmin, (req, res) => {
  cardPlanVariantVideoUpload.single('video')(req, res, async (err) => {
    if (err) return res.status(400).json({ error: err.message });
    if (!req.file) return res.status(400).json({ error: 'No video file received' });
    try {
      const plan = await CardPlan.findById(req.params.planId);
      if (!plan) return res.status(404).json({ error: 'Plan not found' });
      const variant = plan.variants.id(req.params.variantId);
      if (!variant) return res.status(404).json({ error: 'Variant not found' });

      const previousUrl = variant.videoUrl;
      variant.videoUrl = `${process.env.BACKEND_URL}/uploads/plan-variants/${req.file.filename}`;
      variant.videoCropX = Number(req.body.cropX) || 0;
      variant.videoCropY = Number(req.body.cropY) || 0;
      variant.videoCropWidth = Number(req.body.cropWidth) || 1;
      variant.videoCropHeight = Number(req.body.cropHeight) || 1;
      await plan.save();
      if (previousUrl) {
        fs.unlink(path.join(CARD_PLAN_VARIANTS_DIR, path.basename(previousUrl)), () => {});
      }
      res.status(201).json(plan);
    } catch (err2) {
      console.error('[admin/plans variant video POST]', err2);
      res.status(500).json({ error: 'Failed to save video' });
    }
  });
});

router.delete('/plans/:planId/variants/:variantId/video', requireAdmin, async (req, res) => {
  try {
    const plan = await CardPlan.findById(req.params.planId);
    if (!plan) return res.status(404).json({ error: 'Plan not found' });
    const variant = plan.variants.id(req.params.variantId);
    if (!variant) return res.status(404).json({ error: 'Variant not found' });

    const previousUrl = variant.videoUrl;
    variant.videoUrl = null;
    variant.videoCropX = undefined;
    variant.videoCropY = undefined;
    variant.videoCropWidth = undefined;
    variant.videoCropHeight = undefined;
    await plan.save();
    if (previousUrl) {
      fs.unlink(path.join(CARD_PLAN_VARIANTS_DIR, path.basename(previousUrl)), () => {});
    }
    res.json(plan);
  } catch (err2) {
    console.error('[admin/plans variant video DELETE]', err2);
    res.status(500).json({ error: 'Failed to remove video' });
  }
});

router.post(`/plans/:planId/variants/:variantId/model`, requireAdmin, (req, res) => {
  cardPlanVariantModelUpload.single('model')(req, res, async (err) => {
    if (err) return res.status(400).json({ error: err.message });
    if (!req.file) return res.status(400).json({ error: 'No model file received' });
    try {
      const plan = await CardPlan.findById(req.params.planId);
      if (!plan) return res.status(404).json({ error: 'Plan not found' });
      const variant = plan.variants.id(req.params.variantId);
      if (!variant) return res.status(404).json({ error: 'Variant not found' });

      const previousUrl = variant.modelUrl;
      variant.modelUrl = `${process.env.BACKEND_URL}/uploads/plan-variants/${req.file.filename}`;
      variant.modelType = path.extname(req.file.originalname).toLowerCase() === '.fbx' ? 'fbx' : 'glb';
      await plan.save();
      if (previousUrl) {
        fs.unlink(path.join(CARD_PLAN_VARIANTS_DIR, path.basename(previousUrl)), () => {});
      }
      res.status(201).json(plan);
    } catch (err2) {
      console.error('[admin/plans variant model POST]', err2);
      res.status(500).json({ error: 'Failed to save model' });
    }
  });
});

router.delete('/plans/:planId/variants/:variantId/model', requireAdmin, async (req, res) => {
  try {
    const plan = await CardPlan.findById(req.params.planId);
    if (!plan) return res.status(404).json({ error: 'Plan not found' });
    const variant = plan.variants.id(req.params.variantId);
    if (!variant) return res.status(404).json({ error: 'Variant not found' });

    const previousUrl = variant.modelUrl;
    variant.modelUrl = null;
    variant.modelType = null;
    await plan.save();
    if (previousUrl) {
      fs.unlink(path.join(CARD_PLAN_VARIANTS_DIR, path.basename(previousUrl)), () => {});
    }
    res.json(plan);
  } catch (err2) {
    console.error('[admin/plans variant model DELETE]', err2);
    res.status(500).json({ error: 'Failed to remove model' });
  }
});

// -----------------------------------------------------------------------
// Catalog entries (card variant showcase, see models/CatalogEntry.js)
// -----------------------------------------------------------------------

// GET /api/admin/catalog-entries
router.get('/catalog-entries', requireAdmin, async (req, res) => {
  const entries = await CatalogEntry.find().sort({ sortOrder: 1, createdAt: 1 });
  res.json(entries);
});

// POST /api/admin/catalog-entries -- multipart/form-data (fields "front"
// and "back", each a single optional file) + JSON-ish text fields.
// `features` arrives as a JSON string (same reason CardPlan's `variants`
// does, see POST /plans above).
router.post('/catalog-entries', requireAdmin, (req, res) => {
  uploadCatalogEntryImages.fields([{ name: 'front', maxCount: 1 }, { name: 'back', maxCount: 1 }])(req, res, async (err) => {
    if (err) return res.status(400).json({ error: err.message });

    try {
      const { name, price, printingType, material, nfcChipSize, engravedTextColor, durability, colorCount, linkedPlanKey, features, active, sortOrder, viewLayout, videoUrl } = req.body;
      if (!name) return res.status(400).json({ error: 'name is required' });

      let parsedFeatures = [];
      if (features) {
        try {
          parsedFeatures = JSON.parse(features);
        } catch {
          return res.status(400).json({ error: 'features must be valid JSON' });
        }
        if (!Array.isArray(parsedFeatures) || parsedFeatures.some((f) => typeof f !== 'string')) {
          return res.status(400).json({ error: 'features must be an array of strings' });
        }
      }

      let key = slugify(name);
      const existing = await CatalogEntry.findOne({ key });
      if (existing) key = `${key}-${crypto.randomBytes(2).toString('hex')}`;

      const frontFile = req.files?.front?.[0];
      const backFile = req.files?.back?.[0];

      const entry = await CatalogEntry.create({
        key,
        name,
        price: price !== undefined && price !== '' ? Number(price) : null,
        printingType,
        material,
        nfcChipSize,
        engravedTextColor,
        durability,
        colorCount: colorCount !== undefined && colorCount !== '' ? Number(colorCount) : null,
        features: parsedFeatures,
        frontImageUrl: frontFile ? `${process.env.BACKEND_URL}/uploads/catalog-entries/${frontFile.filename}` : null,
        backImageUrl: backFile ? `${process.env.BACKEND_URL}/uploads/catalog-entries/${backFile.filename}` : null,
        linkedPlanKey: linkedPlanKey || null,
        active: active === 'true' || active === true || active === undefined,
        sortOrder: sortOrder !== undefined && sortOrder !== '' ? Number(sortOrder) : 0,
        viewLayout: viewLayout === 'horizontal' ? 'horizontal' : 'vertical',
        videoUrl: videoUrl || null,
        updatedBy: req.admin?.email || 'unknown',
      });
      res.status(201).json(entry);
    } catch (err2) {
      console.error('[admin/catalog-entries POST]', err2);
      res.status(500).json({ error: 'Failed to create catalog entry' });
    }
  });
});

// PATCH /api/admin/catalog-entries/:id -- edit details, no images (see the
// dedicated images routes below for that).
router.patch('/catalog-entries/:id', requireAdmin, async (req, res) => {
  try {
    const { name, price, printingType, material, nfcChipSize, engravedTextColor, durability, colorCount, linkedPlanKey, features, active, sortOrder, viewLayout, videoUrl } = req.body;
    const updates = { updatedBy: req.admin?.email || 'unknown' };
    if (name !== undefined) updates.name = name;
    if (price !== undefined) updates.price = price === '' ? null : Number(price);
    if (printingType !== undefined) updates.printingType = printingType;
    if (material !== undefined) updates.material = material;
    if (nfcChipSize !== undefined) updates.nfcChipSize = nfcChipSize;
    if (engravedTextColor !== undefined) updates.engravedTextColor = engravedTextColor;
    if (durability !== undefined) updates.durability = durability;
    if (colorCount !== undefined) updates.colorCount = colorCount === '' ? null : Number(colorCount);
    if (linkedPlanKey !== undefined) updates.linkedPlanKey = linkedPlanKey || null;
    if (active !== undefined) updates.active = active === 'true' || active === true;
    if (sortOrder !== undefined) updates.sortOrder = Number(sortOrder) || 0;
    if (viewLayout !== undefined) updates.viewLayout = viewLayout === 'horizontal' ? 'horizontal' : 'vertical';
    if (videoUrl !== undefined) updates.videoUrl = videoUrl || null;
    if (features !== undefined) {
      if (!Array.isArray(features) || features.some((f) => typeof f !== 'string')) {
        return res.status(400).json({ error: 'features must be an array of strings' });
      }
      updates.features = features;
    }

    const entry = await CatalogEntry.findByIdAndUpdate(req.params.id, { $set: updates }, { new: true });
    if (!entry) return res.status(404).json({ error: 'Catalog entry not found' });
    res.json(entry);
  } catch (err) {
    console.error('[admin/catalog-entries PATCH]', err);
    res.status(500).json({ error: 'Failed to update catalog entry' });
  }
});

// DELETE /api/admin/catalog-entries/:id
router.delete('/catalog-entries/:id', requireAdmin, async (req, res) => {
  try {
    const entry = await CatalogEntry.findByIdAndDelete(req.params.id);
    if (!entry) return res.status(404).json({ error: 'Catalog entry not found' });
    res.json({ ok: true });
  } catch (err) {
    console.error('[admin/catalog-entries DELETE]', err);
    res.status(500).json({ error: 'Failed to delete catalog entry' });
  }
});

// Front/back are two fixed, named slots (not a growable list) -- each of
// these four routes sets or clears exactly one of them, deleting the
// previous file from disk on replace/clear (same pattern as the Magic
// Business Card image/video routes above).
function catalogEntryImageSlotRoutes(slot, field) {
  router.post(`/catalog-entries/:id/${slot}-image`, requireAdmin, (req, res) => {
    uploadCatalogEntryImages.single('image')(req, res, async (err) => {
      if (err) return res.status(400).json({ error: err.message });
      if (!req.file) return res.status(400).json({ error: 'No image file received' });

      try {
        const entry = await CatalogEntry.findById(req.params.id);
        if (!entry) return res.status(404).json({ error: 'Catalog entry not found' });

        const previousUrl = entry[field];
        entry[field] = `${process.env.BACKEND_URL}/uploads/catalog-entries/${req.file.filename}`;
        entry.updatedBy = req.admin?.email || 'unknown';
        await entry.save();
        if (previousUrl) {
          fs.unlink(path.join(CATALOG_ENTRY_IMAGES_DIR, path.basename(previousUrl)), () => {});
        }
        res.status(201).json(entry);
      } catch (err2) {
        console.error(`[admin/catalog-entries ${slot}-image POST]`, err2);
        res.status(500).json({ error: 'Failed to save image' });
      }
    });
  });

  router.delete(`/catalog-entries/:id/${slot}-image`, requireAdmin, async (req, res) => {
    const entry = await CatalogEntry.findById(req.params.id);
    if (!entry) return res.status(404).json({ error: 'Catalog entry not found' });

    const previousUrl = entry[field];
    entry[field] = null;
    entry.updatedBy = req.admin?.email || 'unknown';
    await entry.save();
    if (previousUrl) {
      fs.unlink(path.join(CATALOG_ENTRY_IMAGES_DIR, path.basename(previousUrl)), () => {});
    }
    res.json(entry);
  });
}
catalogEntryImageSlotRoutes('front', 'frontImageUrl');
catalogEntryImageSlotRoutes('back', 'backImageUrl');

// -----------------------------------------------------------------------
// Clients
// -----------------------------------------------------------------------
// Two ways to become a client now: admin creates the account directly
// (this route -- for people admin already has a personal relationship
// with, deals with in person, over phone, etc) or self-registration via
// POST /api/auth/register (for a new/unknown customer who finds the
// website and signs themselves up). Both land in the same Clients list.

// POST /api/admin/clients
// Creates a client account and returns the plaintext temp password ONCE,
// in this response only -- it is never stored or retrievable again after
// this call. Admin is responsible for passing it on to the client.
// ---------------------------------------------------------------------------------------------------------
// Verify a client's phone (and email, if given) before an admin creates their account. The client receives a
// one-time code and reads it to the admin; the admin enters it on the Create client form. A successful check
// returns a short-lived signed token, which POST /clients below requires and checks against what was typed.
// ---------------------------------------------------------------------------------------------------------
const CLIENT_VERIFY_TTL_MS = 10 * 60 * 1000;
const CLIENT_VERIFY_COOLDOWN_MS = 45 * 1000;
const CLIENT_VERIFY_MAX_ATTEMPTS = 5;
const CLIENT_VERIFY_TOKEN_TTL = '30m';
const verifyLimiter = makeLimiter(60, 60, 'Too many verification attempts. Please wait a while and try again.');
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function cleanTarget(channel, raw) {
  const v = String(raw || '').trim();
  if (channel === 'phone') {
    const digits = v.replace(/\D/g, '');
    return /^\d{10}$/.test(digits) ? digits : null;
  }
  if (channel === 'email') return EMAIL_RE.test(v) ? v.toLowerCase() : null;
  return null;
}

// Checks a verification token from the form against the value being saved.
function tokenProves(token, channel, target) {
  try {
    const p = jwt.verify(String(token || ''), process.env.JWT_SECRET);
    return p.type === 'admin-client-verify' && p.channel === channel && p.target === target;
  } catch {
    return false;
  }
}

// POST /api/admin/clients/verify/request { channel: 'phone' | 'email', target }
router.post('/clients/verify/request', requireAdmin, verifyLimiter, async (req, res) => {
  try {
    const channel = req.body.channel;
    if (!['phone', 'email'].includes(channel)) return res.status(400).json({ error: 'Invalid channel' });
    const target = cleanTarget(channel, req.body.target);
    if (!target) {
      return res.status(400).json({ error: channel === 'phone' ? 'Phone number must be exactly 10 digits.' : 'Enter a valid email address.' });
    }
    const taken = channel === 'phone' ? await Client.exists({ phone: target }) : await Client.exists(Client.byLoginEmail(target));
    if (taken) {
      return res.status(409).json({ error: channel === 'phone' ? 'A client with this phone number already exists.' : 'A client with this email already exists.' });
    }
    const pending = await ClientVerificationOtp.findOne({ channel, target });
    if (pending?.lastSentAt && Date.now() - pending.lastSentAt.getTime() < CLIENT_VERIFY_COOLDOWN_MS) {
      return res.status(429).json({ error: 'Please wait a moment before sending another code.' });
    }
    const otp = crypto.randomInt(100000, 1000000).toString();
    await ClientVerificationOtp.findOneAndUpdate(
      { channel, target },
      { otpHash: await bcrypt.hash(otp, 10), expiresAt: new Date(Date.now() + CLIENT_VERIFY_TTL_MS), attempts: 0, lastSentAt: new Date() },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );
    if (channel === 'phone') {
      await sendSms(target, `Your OTP for login/verification is ${otp}. Please do not share this with anyone. – HUNTSWORLD`);
    } else {
      await sendEmail(target, 'Your HuntsTAG verification code', `Your HuntsTAG verification code is ${otp}. It is valid for 10 minutes. Please do not share it with anyone.`);
    }
    res.json({ ok: true, message: channel === 'phone' ? 'A code has been sent to the phone.' : 'A code has been sent to the email.' });
  } catch (err) {
    console.error('[admin/clients verify request]', err);
    res.status(500).json({ error: 'Failed to send the verification code' });
  }
});

// POST /api/admin/clients/verify/confirm { channel, target, otp } -> { verificationToken }
router.post('/clients/verify/confirm', requireAdmin, verifyLimiter, async (req, res) => {
  try {
    const channel = req.body.channel;
    const target = cleanTarget(channel, req.body.target);
    const otp = String(req.body.otp || '').trim();
    if (!['phone', 'email'].includes(channel) || !target || !/^\d{6}$/.test(otp)) {
      return res.status(400).json({ error: 'Enter the 6-digit code.' });
    }
    const pending = await ClientVerificationOtp.findOne({ channel, target });
    if (!pending) return res.status(400).json({ error: 'Invalid or expired code. Send a new one.' });
    if (pending.expiresAt < new Date()) {
      await ClientVerificationOtp.deleteOne({ _id: pending._id });
      return res.status(400).json({ error: 'Code expired. Send a new one.' });
    }
    if (pending.attempts >= CLIENT_VERIFY_MAX_ATTEMPTS) return res.status(429).json({ error: 'Too many incorrect attempts. Send a new code.' });
    if (!(await bcrypt.compare(otp, pending.otpHash))) {
      pending.attempts += 1;
      await pending.save();
      return res.status(401).json({ error: 'Incorrect code' });
    }
    await ClientVerificationOtp.deleteOne({ _id: pending._id });
    const verificationToken = jwt.sign({ type: 'admin-client-verify', channel, target }, process.env.JWT_SECRET, { expiresIn: CLIENT_VERIFY_TOKEN_TTL });
    res.json({ ok: true, verificationToken });
  } catch (err) {
    console.error('[admin/clients verify confirm]', err);
    res.status(500).json({ error: 'Verification failed' });
  }
});

router.post('/clients', requireAdmin, async (req, res) => {
  try {
    const { fullName, cardType, cardVariantId } = req.body;
    // Phone is the primary login (10 digits, numbers only). Email is optional. The admin can set the first
    // password (at least 6 characters); left blank, one is generated. Same rules as self-registration.
    const phone = String(req.body.phone || '').replace(/\D/g, '');
    const loginEmail = String(req.body.loginEmail || '').trim().toLowerCase();
    const password = typeof req.body.password === 'string' ? req.body.password : '';
    const requireChange = req.body.requireChange !== false && req.body.requireChange !== 'false';
    if (!fullName || !String(fullName).trim()) return res.status(400).json({ error: 'Full name is required.' });
    if (!/^\d{10}$/.test(phone)) return res.status(400).json({ error: 'Phone number must be exactly 10 digits.' });
    if (loginEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(loginEmail)) return res.status(400).json({ error: 'Enter a valid email address, or leave it blank.' });
    if (password && password.length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters.' });
    // The phone (and the email, when given) must have been verified with a code the client received, unless the admin ticked
    // "verified by admin" for it (they are creating the account for a customer they deal with directly).
    const phoneByAdmin = req.body.phoneVerifiedByAdmin === true || req.body.phoneVerifiedByAdmin === 'true';
    const emailByAdmin = req.body.emailVerifiedByAdmin === true || req.body.emailVerifiedByAdmin === 'true';
    if (!phoneByAdmin && !tokenProves(req.body.phoneVerificationToken, 'phone', phone)) {
      return res.status(400).json({ error: 'Verify the phone number with the code the client received, or tick "Verified by admin", before creating the account.' });
    }
    if (loginEmail && !emailByAdmin && !tokenProves(req.body.emailVerificationToken, 'email', loginEmail)) {
      return res.status(400).json({ error: 'Verify the email address with the code the client received, tick "Verified by admin", or clear the email.' });
    }

    let resolvedVariantId = null;
    if (cardType) {
      const plan = await CardPlan.findOne({ key: cardType.toLowerCase(), active: true });
      if (!plan) return res.status(400).json({ error: 'cardType must match an active card plan' });
      if (cardVariantId) {
        if (!plan.variants.some((v) => v._id.toString() === cardVariantId)) {
          return res.status(400).json({ error: 'cardVariantId must match a variant on the selected plan' });
        }
        resolvedVariantId = cardVariantId;
      }
    }

    if (await Client.exists({ phone })) {
      return res.status(409).json({ error: 'A client with this phone number already exists.' });
    }
    if (loginEmail && (await Client.exists({ loginEmail }))) {
      return res.status(409).json({ error: 'A client with this email already exists.' });
    }

    // DPDP: the admin confirms the person accepted the Privacy Policy and is 18 or older, and that is saved on the
    // account with who recorded it. Older admin screens send nothing: that is only refused once
    // REQUIRE_SIGNUP_CONSENT=true is set on the server.
    const consentRecorded = req.body.consentRecorded === true;
    if (req.body.consentRecorded === false || (process.env.REQUIRE_SIGNUP_CONSENT === 'true' && !consentRecorded)) {
      return res.status(400).json({ error: 'Confirm that the client accepted the Privacy Policy and is 18 years or older.' });
    }

    const tempPassword = password || generateTempPassword();
    const passwordHash = await bcrypt.hash(tempPassword, 12);
    const clientId = nanoid(10); // this becomes the tap URL: /c/{clientId}

    const client = await Client.create({
      clientId,
      ...(loginEmail ? { loginEmail } : {}),
      passwordHash,
      fullName: String(fullName).trim(),
      phone,
      ...(consentRecorded
        ? { consentAcceptedAt: new Date(), adultConfirmed: true, consentSource: 'admin', consentRecordedBy: String(req.admin?.email || req.admin?._id || 'admin') }
        : {}),
      cardType: cardType ? cardType.toLowerCase() : null,
      cardVariantId: resolvedVariantId,
      mustChangePassword: requireChange,
    });

    // Give a plan picked at creation an actual Card #1 too -- see the
    // matching comment on PATCH /clients/:clientId above for why: without
    // a real Card document, the client's own dashboard (Magic Business
    // Card, AR Layout, the card picker) has nothing to show for this plan
    // even though Client.cardType itself is set.
    if (client.cardType) {
      await Card.create({
        clientId: client.clientId,
        cardNumber: 1,
        cardType: client.cardType,
        cardVariantId: client.cardVariantId || null,
      });

      // Pre-creates the (normally lazy, see findOrCreateMagicCard) doc
      // right away just to carry DEFAULT_QR_POSITION -- admin can still
      // drag/Save a different spot per client afterward if ever needed.
      const magicCard = await findOrCreateMagicCard(client.clientId, 1);
      magicCard.qrX = DEFAULT_QR_POSITION.x;
      magicCard.qrY = DEFAULT_QR_POSITION.y;
      await magicCard.save();
    }

    res.status(201).json({
      clientId: client.clientId,
      phone: client.phone,
      loginEmail: client.loginEmail || '',
      tempPassword, // shown once -- copy it now to send to the client
      generated: !password,
      cardType: client.cardType,
      publicUrl: `${process.env.PUBLIC_BASE_URL}/c/${client.clientId}`,
    });
  } catch (err) {
    console.error('[admin/clients POST]', err);
    res.status(500).json({ error: 'Failed to create client' });
  }
});

// GET /api/admin/clients?status=pending-encode
router.get('/clients', requireAdmin, async (req, res) => {
  const filter = {};
  if (req.query.status === 'pending-encode') {
    filter.paid = true;
    filter.chipEncoded = false;
  }
  // ?q= -- case-insensitive "contains" match on the fields the admin search box covers.
  const q = String(req.query.q || '').trim().slice(0, 100);
  if (q) {
    const rx = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = ['fullName', 'clientId', 'loginEmail', 'publicEmail', 'phone', 'cardType'].map((f) => ({ [f]: rx }));
  }
  const clients = await Client.find(filter)
    .select('clientId fullName loginEmail publicEmail phone gender dateOfBirth cardType logoUrl paid blocked chipEncoded encodedAt encodedBy createdAt')
    .sort({ createdAt: -1 });
  res.json(clients);
});

// GET /api/admin/clients/:clientId -- one client's full detail, for the
// admin's per-client detail page (see client-app... err, admin
// ClientDetail.jsx). Same field whitelist as the list route above, plus
// bannerUrl/customDesignFrontUrl/cardShape -- needed for the AR tracking
// target download (see profile.js's withPlanFlags / public.js's own
// cardShape resolution for the client-facing equivalent of this).
router.get('/clients/:clientId', requireAdmin, async (req, res) => {
  const client = await Client.findOne({ clientId: req.params.clientId })
    .select(
      'clientId fullName loginEmail publicEmail phone gender dateOfBirth cardType logoUrl paid blocked chipEncoded encodedAt encodedBy createdAt bannerUrl customDesignFrontUrl cardVariantId'
    );
  if (!client) return res.status(404).json({ error: 'Client not found' });
  const plan = await CardPlan.findOne({ key: client.cardType }).select('variants');
  const clientObj = client.toObject();
  const variant = plan?.variants?.find((v) => v._id.toString() === String(client.cardVariantId));
  clientObj.cardShape = variant?.shape || 'horizontal';
  res.json(clientObj);
});

// PATCH /api/admin/clients/:clientId/paid
router.patch('/clients/:clientId/paid', requireAdmin, async (req, res) => {
  const client = await Client.findOneAndUpdate(
    { clientId: req.params.clientId },
    { $set: { paid: true } },
    { new: true }
  ).select('clientId fullName paid');

  if (!client) return res.status(404).json({ error: 'Client not found' });
  res.json(client);
});

// PATCH /api/admin/clients/:clientId
// General edit -- account-level fields only (name, login email, phone,
// card type). Deliberately does NOT touch the client's own profile
// content (bio, social links, photo) -- that's their content to manage,
// not admin's to overwrite without cause.
router.patch('/clients/:clientId', requireAdmin, async (req, res) => {
  try {
    const {
      fullName, loginEmail, phone, cardType, cardVariantId, blocked,
      jobTitle, bio, whatsapp, publicEmail, instagramUrl, twitterUrl, portfolioUrl, huntsworldUrl,
      chipEncoded,
    } = req.body;
    const updates = {};
    let unsetLoginEmail = false;

    if (fullName !== undefined) updates.fullName = fullName;
    if (phone !== undefined) {
      // Same rule as everywhere else: a 10-digit number (digits only) that no other client already uses.
      const digits = String(phone || '').replace(/\D/g, '');
      if (!/^\d{10}$/.test(digits)) return res.status(400).json({ error: 'Phone number must be exactly 10 digits.' });
      if (await Client.exists({ phone: digits, clientId: { $ne: req.params.clientId } })) {
        return res.status(409).json({ error: 'Another client already uses this phone number.' });
      }
      updates.phone = digits;
    }
    if (blocked !== undefined) updates.blocked = blocked;
    // Deliberately narrow: chipEncoded can only be reset to FALSE here (to
    // allow writing a replacement/second physical card for someone who
    // already has one -- lost card, backup, etc.). It can never be set to
    // TRUE through this route -- that only happens for real, via the
    // encode tool actually writing and locking a chip.
    if (chipEncoded === false) updates.chipEncoded = false;
    if (jobTitle !== undefined) updates.jobTitle = jobTitle;
    if (bio !== undefined) updates.bio = bio;
    if (whatsapp !== undefined) updates.whatsapp = whatsapp;
    if (publicEmail !== undefined) {
      // An email an admin sets here is trusted as verified (the customer proves theirs with a code).
      const clean = String(publicEmail || '').trim().toLowerCase();
      if (clean && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) return res.status(400).json({ error: 'Enter a valid public email address.' });
      updates.publicEmail = clean;
      updates.publicEmailVerified = Boolean(clean);
    }
    // same rule as the client's own profile: only http/https links (utils/safeUrl.js)
    const links = require('../utils/safeUrl').checkLinkFields(
      { instagramUrl, twitterUrl, portfolioUrl, huntsworldUrl },
      ['instagramUrl', 'twitterUrl', 'portfolioUrl', 'huntsworldUrl'],
      { instagramUrl: 'The Instagram link', twitterUrl: 'The Twitter / X link', portfolioUrl: 'The portfolio link', huntsworldUrl: 'The Huntsworld link' }
    );
    if (links.error) return res.status(400).json({ error: links.error });
    for (const [k, v] of Object.entries(links.values)) if (req.body[k] !== undefined) updates[k] = v;

    if (loginEmail !== undefined) {
      const normalizedLoginEmail = typeof loginEmail === 'string' ? loginEmail.trim().toLowerCase() : '';
      if (normalizedLoginEmail) {
        const existing = await Client.findOne({
          loginEmail: normalizedLoginEmail,
          clientId: { $ne: req.params.clientId },
        });
        if (existing) return res.status(409).json({ error: 'Another client already uses this email' });
        updates.loginEmail = normalizedLoginEmail;
      } else {
        unsetLoginEmail = true;
      }
    }

    if (cardType !== undefined) {
      if (cardType) {
        const plan = await CardPlan.findOne({ key: cardType.toLowerCase() });
        if (!plan) return res.status(400).json({ error: 'cardType must match an existing card plan' });
        if (cardVariantId) {
          if (!plan.variants.some((v) => v._id.toString() === cardVariantId)) {
            return res.status(400).json({ error: 'cardVariantId must match a variant on the selected plan' });
          }
          updates.cardVariantId = cardVariantId;
        } else if (cardVariantId !== undefined) {
          updates.cardVariantId = null;
        }
      } else {
        // Clearing the plan clears whatever variant it was carrying too.
        updates.cardVariantId = null;
      }
      updates.cardType = cardType ? cardType.toLowerCase() : null;
    } else if (cardVariantId !== undefined) {
      // cardType isn't changing -- validate the variant against the
      // client's CURRENT plan instead.
      const existingClient = await Client.findOne({ clientId: req.params.clientId }).select('cardType');
      if (!existingClient) return res.status(404).json({ error: 'Client not found' });
      if (cardVariantId) {
        const plan = existingClient.cardType ? await CardPlan.findOne({ key: existingClient.cardType }) : null;
        if (!plan || !plan.variants.some((v) => v._id.toString() === cardVariantId)) {
          return res.status(400).json({ error: "cardVariantId must match a variant on the client's current plan" });
        }
      }
      updates.cardVariantId = cardVariantId || null;
    }

    const client = await Client.findOneAndUpdate(
      { clientId: req.params.clientId },
      { $set: updates, ...(unsetLoginEmail ? { $unset: { loginEmail: '' } } : {}) },
      { new: true, runValidators: true }
    ).select('-passwordHash -chipPasswordHash');

    if (!client) return res.status(404).json({ error: 'Client not found' });

    // Keep Card #1 in sync when a plan is assigned/changed here.
    // Client.cardType/cardVariantId are a LEGACY mirror (see Card.js's own
    // comment) -- the client's actual dashboard (Magic Business Card, AR
    // Layout, the card picker) reads real Card documents via
    // GET /profile/cards, not these fields. Without this, an admin
    // "assigning a plan" from this form updated Client.cardType but the
    // client saw no change at all on their own dashboard (no Card #1 to
    // begin with, or an existing Card #1 silently left on its old plan).
    if (updates.cardType) {
      const cardOne = await Card.findOne({ clientId: req.params.clientId, cardNumber: 1 });
      if (cardOne) {
        cardOne.cardType = updates.cardType;
        if (updates.cardVariantId !== undefined) cardOne.cardVariantId = updates.cardVariantId;
        await cardOne.save();
      } else {
        await Card.create({
          clientId: req.params.clientId,
          cardNumber: 1,
          cardType: updates.cardType,
          cardVariantId: updates.cardVariantId || null,
        });
      }
    }

    res.json(client);
  } catch (err) {
    console.error('[admin/clients PATCH]', err);
    res.status(500).json({ error: 'Failed to update client' });
  }
});

// POST /api/admin/clients/:clientId/reset-password -- generates a new
// temp password and sets mustChangePassword, same handoff pattern as
// creating a new client (POST /clients) and Admin Prime's own team
// reset-password route -- shown once in the response, never stored/
// logged in plaintext. Unlike the team version this isn't Admin-Prime-
// only: resetting a CLIENT's own login password (e.g. they're locked
// out and can't use Forgot Password) is a routine support action any
// admin should be able to do.
router.post('/clients/:clientId/reset-password', requireAdmin, async (req, res) => {
  try {
    const client = await Client.findOne({ clientId: req.params.clientId }).select('clientId loginEmail fullName');
    if (!client) return res.status(404).json({ error: 'Client not found' });

    const tempPassword = generateTempPassword();
    const passwordHash = await bcrypt.hash(tempPassword, 12);
    await Client.updateOne({ clientId: req.params.clientId }, { $set: { passwordHash, mustChangePassword: true } });

    res.json({ clientId: client.clientId, loginEmail: client.loginEmail, fullName: client.fullName, tempPassword });
  } catch (err) {
    console.error('[admin/clients reset-password POST]', err);
    res.status(500).json({ error: 'Failed to reset password' });
  }
});

// POST /api/admin/clients/:clientId/impersonate -- the secure alternative
// to "let admin view client passwords" (which we explicitly refused:
// passwords are bcrypt-hashed, one-way, on purpose -- see Client.js).
// Issues a real client-scoped JWT (same `type: 'client'` shape
// routes/auth.js's own login/register issue, so it works with every
// existing client-app route unchanged) WITHOUT ever touching the client's
// password. Short-lived (20 minutes, well under the normal 1h session) and
// carries `impersonatedBy` so it's traceable to which admin started it,
// even though nothing here persists that beyond this log line -- adding a
// real audit trail is a bigger, separate feature if ever needed.
// POST /api/admin/clients/:clientId/gift-card
// Gives a client a card for free: a paid-status order for 0 rupees (like the free coupon claim) marked as a gift,
// so it shows in Fulfillment and the client's order history. Same effects as a paid checkout: the card record(s),
// the legacy card mirror on the client, and the design images for a Custom Card.
// body: { requestedPlan, quantity?, variants?: [{ variantId, quantity }], designFrontUrl?, designBackUrl?, deliveryAddressId? }
const GIFT_MAX_QUANTITY = 20;
router.post('/clients/:clientId/gift-card', requireAdmin, async (req, res) => {
  try {
    const client = await Client.findOne({ clientId: req.params.clientId });
    if (!client) return res.status(404).json({ error: 'Client not found' });
    if (client.blocked) return res.status(403).json({ error: 'This account is blocked -- unblock it first.' });

    const requestedPlan = String(req.body.requestedPlan || '').toLowerCase();
    const plan = await CardPlan.findOne({ key: requestedPlan, active: true });
    if (!plan) return res.status(400).json({ error: 'Choose an active card plan.' });

    // Quantity, split by style when the plan has styles (same rules as the Shop checkout).
    let quantity;
    let variantBreakdown = [];
    if (plan.variants.length > 0) {
      const raw = Array.isArray(req.body.variants) ? req.body.variants : [];
      const valid = new Set(plan.variants.map((v) => v._id.toString()));
      let total = 0;
      for (const entry of raw) {
        const variantId = String(entry?.variantId || '');
        const qty = Math.max(1, parseInt(entry?.quantity, 10) || 1);
        if (!valid.has(variantId)) return res.status(400).json({ error: 'One of the chosen card styles is not part of this plan.' });
        variantBreakdown.push({ variantId, quantity: qty });
        total += qty;
      }
      if (variantBreakdown.length === 0) return res.status(400).json({ error: 'Choose at least one card style and quantity.' });
      if (total > GIFT_MAX_QUANTITY) return res.status(400).json({ error: `At most ${GIFT_MAX_QUANTITY} cards per gift.` });
      quantity = total;
    } else {
      quantity = Math.min(GIFT_MAX_QUANTITY, Math.max(1, parseInt(req.body.quantity, 10) || 1));
    }

    const { designFrontUrl, designBackUrl } = req.body;
    if (plan.requiresDesignUpload && !(designFrontUrl && designBackUrl)) {
      return res.status(400).json({ error: 'Upload both a front and back design for this plan.' });
    }

    // The delivery address is optional for a gift (it can be added later); when given it must be the client's own.
    let delivery;
    const addressId = req.body.deliveryAddressId;
    if (addressId) {
      let a = null;
      if (addressId === 'profile') {
        if (client.addressLine1 && client.addressCity && client.addressPincode) {
          a = { name: client.fullName, phone: client.phone, line1: client.addressLine1, line2: client.addressLine2, country: client.addressCountry || 'India', state: client.addressState, district: client.addressDistrict || '', city: client.addressCity, pincode: client.addressPincode };
        }
      } else if (mongoose.isValidObjectId(addressId)) {
        a = await ClientAddress.findOne({ _id: addressId, clientId: client.clientId });
      }
      if (!a) return res.status(400).json({ error: 'The selected delivery address was not found.' });
      delivery = { name: a.name, phone: a.phone, line1: a.line1, line2: a.line2 || '', country: a.country, state: a.state, district: a.district || '', city: a.city, pincode: a.pincode };
    }

    const variantName = (id) => plan.variants.find((v) => v._id.toString() === String(id))?.name || 'Card';
    const invoiceItems = variantBreakdown.length > 0
      ? variantBreakdown.map((e) => ({ name: `${plan.name} - ${variantName(e.variantId)}`, unitPrice: 0, quantity: e.quantity }))
      : [{ name: plan.name, unitPrice: 0, quantity }];

    const hadAnyCardsBefore = Boolean(await Card.exists({ clientId: client.clientId }));
    const request = await CardRequest.create({
      clientId: client.clientId,
      type: 'upgrade',
      requestedPlan: plan.key,
      status: 'approved',
      paymentStatus: 'paid',
      orderNumber: await nextOrderNumber(),
      quantity,
      variantBreakdown,
      invoiceItems,
      subtotal: 0,
      deliveryFee: 0,
      gstPercent: 0,
      gstAmount: 0,
      amount: 0,
      amountPaid: 0,
      isGift: true,
      giftedBy: req.admin?.email || 'admin',
      ...(delivery ? { delivery } : {}),
    });

    const updates = { paid: true };
    if (!hadAnyCardsBefore) {
      updates.cardType = plan.key;
      updates.cardVariantId = plan.variants.length > 0 ? variantBreakdown[0].variantId : null;
    }
    if (plan.requiresDesignUpload) {
      updates.customDesignFrontUrl = designFrontUrl;
      updates.customDesignBackUrl = designBackUrl;
    }
    await Client.updateOne({ _id: client._id }, { $set: updates });

    await createCardsForPurchase({
      clientId: client.clientId,
      cardType: plan.key,
      quantity,
      variantBreakdown,
      purchaseRequestId: request._id,
      orderNumber: request.orderNumber,
    });

    res.status(201).json(request);
  } catch (err) {
    console.error('[admin/clients gift-card POST]', err);
    res.status(500).json({ error: 'Failed to gift the card' });
  }
});

router.post('/clients/:clientId/impersonate', requireAdmin, async (req, res) => {
  try {
    const client = await Client.findOne({ clientId: req.params.clientId }).select('clientId loginEmail fullName blocked');
    if (!client) return res.status(404).json({ error: 'Client not found' });
    if (client.blocked) return res.status(403).json({ error: 'This account is blocked -- unblock it first.' });

    const token = jwt.sign(
      { type: 'client', clientId: client.clientId, loginEmail: client.loginEmail, impersonatedBy: req.admin?.email || 'unknown' },
      process.env.JWT_SECRET,
      { expiresIn: '20m' }
    );
    console.log(`[admin] ${req.admin?.email || 'unknown'} started impersonating client ${client.clientId} (${client.loginEmail})`);
    // Built here (not in admin-huntscard) so that app never has to know
    // client-app's own origin -- PUBLIC_BASE_URL is already the single
    // source of truth for it (see every other `${PUBLIC_BASE_URL}/c/...`
    // link this backend hands out).
    const impersonateUrl = `${process.env.PUBLIC_BASE_URL}/impersonate?token=${encodeURIComponent(token)}&clientId=${encodeURIComponent(client.clientId)}`;
    res.json({ token, clientId: client.clientId, fullName: client.fullName, impersonateUrl });
  } catch (err) {
    console.error('[admin/clients impersonate POST]', err);
    res.status(500).json({ error: 'Failed to start impersonation session' });
  }
});

// DELETE /api/admin/clients/:clientId
// Real delete -- no "reassign first" block like plans, since the client
// IS the thing being removed, not something other data points at. Note
// left for the caller: if the card was already physically encoded, its
// tap URL (/c/{clientId}) will show "Card not found" after this, since
// the chip's URL never changes and can't point anywhere else without
// re-encoding. Everything that belongs to the client is deleted with them (cards, orders, addresses, contacts,
// AR layouts, magic cards, chat, tickets, notifications, push subscriptions, activity and uploaded files) -- see
// utils/clientCascade.js. Related data goes first, so if that fails the client is still there and the delete can
// simply be retried.
router.delete('/clients/:clientId', requireAdmin, async (req, res) => {
  try {
    const client = await Client.findOne({ clientId: req.params.clientId });
    if (!client) return res.status(404).json({ error: 'Client not found' });
    const removed = await deleteClientData(client.toObject());
    await Client.deleteOne({ _id: client._id });
    res.json({ ok: true, wasEncoded: client.chipEncoded, removed });
  } catch (err) {
    console.error('[admin/clients DELETE]', err);
    res.status(500).json({ error: 'Failed to delete the client and their data. Nothing was lost -- try again.' });
  }
});

// GET /api/admin/clients/:clientId/contacts -- read-only view into a
// client's own phone-contacts backup (see models/Contact.js, normally
// strictly private to that client -- see routes/contacts.js). Admin
// visibility into this data, per explicit request, is the groundwork for
// later cross-referencing the same phone number across multiple clients'
// contacts (a caller-ID-style lookup) -- that cross-client matching isn't
// built yet, this is just the per-client read.
router.get('/clients/:clientId/contacts', requireAdmin, async (req, res) => {
  const client = await Client.findOne({ clientId: req.params.clientId }).select('clientId fullName');
  if (!client) return res.status(404).json({ error: 'Client not found' });
  const contacts = await Contact.find({ clientId: req.params.clientId }).sort({ name: 1 });
  res.json({ client: { clientId: client.clientId, fullName: client.fullName }, contacts });
});

// -----------------------------------------------------------------------
// Fulfillment pipeline -- one row per PHYSICAL CARD (see models/Card.js),
// not per client. A paid purchase (first-time or a repeat/extra-quantity
// one) pre-creates a Card placeholder per unit paid for (see
// routes/profile.js's createCardsForPurchase), so a client who buys more
// than once, or more than one at a time, gets an independently trackable
// row for each card instead of just their first ever showing up here.
// Stages, derived from existing fields rather than a separate status to
// keep in sync: Paid -> claimedBy set -> assignedTo set -> encoded true
// (the encode tool sets this directly -- "Created" IS this flag, not a
// parallel one) -> dispatched true -> delivered true.
// Claim/assign/dispatch/deliver are requireSeniorAdmin -- subadmins can be
// assigned work and the encode tool still works for them exactly as
// before, they just can't claim or hand off orders themselves.
//
// Card #1 specifically is mirrored back onto the legacy Client fields on
// every mutation below, same precedent already established by
// POST /cards/:cardId/mark-encoded further down -- everything that still
// reads Client.dispatched/delivered/trackingId/etc directly (the client's
// own Track/Dashboard pages) keeps working for a client's first card
// without needing to be migrated itself. Cards 2+ are Card-only.
// -----------------------------------------------------------------------

function mirrorCardOneToClient(card, fields) {
  if (card.cardNumber !== 1) return Promise.resolve();
  return Client.updateOne({ clientId: card.clientId }, { $set: fields });
}

async function syncCardShipmentToPurchase(card, fields) {
  let request = null;
  if (card.purchaseRequestId) request = await CardRequest.findById(card.purchaseRequestId);
  if (!request && card.orderNumber) request = await CardRequest.findOne({ orderNumber: card.orderNumber });
  if (!request && card.createdAt) {
    const createdAt = new Date(card.createdAt);
    request = await CardRequest.findOne({
      clientId: card.clientId,
      type: 'upgrade',
      paymentStatus: 'paid',
      requestedPlan: card.cardType,
      createdAt: { $gte: new Date(createdAt.getTime() - 30 * 60 * 1000), $lte: new Date(createdAt.getTime() + 30 * 60 * 1000) },
    }).sort({ createdAt: -1 });
  }
  if (!request) return;
  await CardRequest.updateOne({ _id: request._id }, { $set: fields });
  if (!card.purchaseRequestId || (!card.orderNumber && request.orderNumber)) {
    card.purchaseRequestId = request._id;
    if (request.orderNumber) card.orderNumber = request.orderNumber;
    await card.save();
  }
}

// GET /api/admin/fulfillment
// Every card on file, grouped by client, for the fulfillment pipeline view.
// Includes already-delivered ones too (filter client-side) so the page can
// show history.
router.get('/fulfillment', requireAdmin, async (req, res) => {
  const cards = await Card.find({})
    .select('clientId cardNumber cardType cardVariantId purchaseRequestId orderNumber claimedBy assignedTo encoded encodedAt dispatched dispatchedAt dispatchedBy trackingId delivered deliveredAt createdAt')
    .sort({ createdAt: -1 });

  const clientIds = [...new Set(cards.map((c) => c.clientId))];
  const clients = await Client.find({ clientId: { $in: clientIds } }).select('clientId fullName');
  const nameMap = Object.fromEntries(clients.map((c) => [c.clientId, c.fullName]));

  // Resolve each card's cardVariantId into a real name/shape -- same join
  // pattern GET /requests already uses for CardRequest.variantBreakdown,
  // now shared via utils/cardVariant.js. Read variantByKey directly here
  // (rather than resolveCardVariant's opinionated 'horizontal' fallback)
  // to keep this table's existing null-for-unknown display unchanged.
  const { variantByKey } = await buildVariantMap(cards);

  const byClient = {};
  for (const c of cards) {
    const obj = c.toObject();
    const variant = c.cardVariantId ? variantByKey[`${c.cardType}:${String(c.cardVariantId)}`] : null;
    (byClient[c.clientId] ||= []).push({
      cardId: obj._id,
      cardNumber: obj.cardNumber,
      cardType: obj.cardType,
      orderNumber: obj.orderNumber,
      variantName: variant?.name || null,
      shape: variant?.shape || null,
      claimedBy: obj.claimedBy,
      assignedTo: obj.assignedTo,
      encoded: obj.encoded,
      encodedAt: obj.encodedAt,
      dispatched: obj.dispatched,
      dispatchedAt: obj.dispatchedAt,
      dispatchedBy: obj.dispatchedBy,
      trackingId: obj.trackingId,
      delivered: obj.delivered,
      deliveredAt: obj.deliveredAt,
      createdAt: obj.createdAt,
    });
  }

  res.json(
    clientIds.map((clientId) => ({
      clientId,
      fullName: nameMap[clientId] || '(deleted client)',
      cards: byClient[clientId],
    }))
  );
});

// PATCH /api/admin/fulfillment/cards/:cardId/claim
router.patch('/fulfillment/cards/:cardId/claim', requireSeniorAdmin, async (req, res) => {
  const card = await Card.findById(req.params.cardId);
  if (!card) return res.status(404).json({ error: 'Card not found' });
  if (card.claimedBy) return res.status(409).json({ error: `Already claimed by ${card.claimedBy}` });

  card.claimedBy = req.admin.email;
  await card.save();
  await mirrorCardOneToClient(card, { claimedBy: card.claimedBy });
  res.json(card);
});

// PATCH /api/admin/fulfillment/cards/:cardId/assign
// body: { subadminEmail }
router.patch('/fulfillment/cards/:cardId/assign', requireSeniorAdmin, async (req, res) => {
  try {
    const { subadminEmail } = req.body;
    if (!subadminEmail) return res.status(400).json({ error: 'subadminEmail is required' });

    // Any dashboard account can be given the card -- admin, subadmin or Admin Prime (not encode-only employees).
    const subadmin = await Admin.findOne({ email: String(subadminEmail).toLowerCase() });
    if (!subadmin || subadmin.role === 'employee') return res.status(400).json({ error: 'Choose an admin or subadmin account' });

    const card = await Card.findById(req.params.cardId);
    if (!card) return res.status(404).json({ error: 'Card not found' });
    if (card.delivered) return res.status(400).json({ error: 'This card is already delivered.' });

    // Assigning an unclaimed card claims it for whoever is assigning; assigning again is a reassign.
    if (!card.claimedBy) {
      card.claimedBy = req.admin.email;
      await mirrorCardOneToClient(card, { claimedBy: card.claimedBy });
    }
    card.assignedTo = subadmin.email;
    await card.save();
    await mirrorCardOneToClient(card, { assignedTo: card.assignedTo });
    res.json(card);
  } catch (err) {
    console.error('[admin/fulfillment assign]', err);
    res.status(500).json({ error: 'Failed to assign' });
  }
});

// PATCH /api/admin/fulfillment/cards/:cardId/unassign -- revoke the assignment (the card stays claimed).
router.patch('/fulfillment/cards/:cardId/unassign', requireSeniorAdmin, async (req, res) => {
  try {
    const card = await Card.findById(req.params.cardId);
    if (!card) return res.status(404).json({ error: 'Card not found' });
    if (!card.assignedTo) return res.status(400).json({ error: 'This card is not assigned.' });
    card.assignedTo = null;
    await card.save();
    await mirrorCardOneToClient(card, { assignedTo: null });
    res.json(card);
  } catch (err) {
    console.error('[admin/fulfillment unassign]', err);
    res.status(500).json({ error: 'Failed to revoke assignment' });
  }
});

// PATCH /api/admin/fulfillment/cards/:cardId/dispatch
// Blocked until the card is actually encoded -- can't ship what doesn't
// physically exist yet. Requires a tracking ID, since that's what the
// client-facing Track page shows them once it's shipped.
router.patch('/fulfillment/cards/:cardId/dispatch', requireSeniorAdmin, async (req, res) => {
  const trackingId = typeof req.body.trackingId === 'string' ? req.body.trackingId.trim() : '';
  if (trackingId.length < 3 || trackingId.length > 100 || /[\r\n]/.test(trackingId)) {
    return res.status(400).json({ error: 'Enter a valid tracking ID between 3 and 100 characters.' });
  }

  const card = await Card.findById(req.params.cardId);
  if (!card) return res.status(404).json({ error: 'Card not found' });
  if (!card.encoded) {
    return res.status(400).json({ error: 'Card must be encoded before it can be dispatched.' });
  }

  card.dispatched = true;
  if (!card.dispatchedAt) card.dispatchedAt = new Date();
  card.dispatchedBy = req.admin.email;
  card.trackingId = trackingId;
  await card.save();
  await mirrorCardOneToClient(card, {
    dispatched: card.dispatched,
    dispatchedAt: card.dispatchedAt,
    dispatchedBy: card.dispatchedBy,
    trackingId: card.trackingId,
  });
  await syncCardShipmentToPurchase(card, {
    trackingId: card.trackingId,
    dispatchedAt: card.dispatchedAt,
  });
  res.json(card);
});

// PATCH /api/admin/fulfillment/cards/:cardId/deliver
// Final stage -- confirms the card actually reached the client.
router.patch('/fulfillment/cards/:cardId/deliver', requireSeniorAdmin, async (req, res) => {
  const card = await Card.findById(req.params.cardId);
  if (!card) return res.status(404).json({ error: 'Card not found' });
  if (!card.dispatched) {
    return res.status(400).json({ error: 'Card must be dispatched before it can be marked delivered.' });
  }

  card.delivered = true;
  card.deliveredAt = new Date();
  await card.save();
  await mirrorCardOneToClient(card, { delivered: card.delivered, deliveredAt: card.deliveredAt });
  await syncCardShipmentToPurchase(card, {
    trackingId: card.trackingId,
    dispatchedAt: card.dispatchedAt,
    deliveredAt: card.deliveredAt,
  });
  res.json(card);
});

// -----------------------------------------------------------------------
// Team (other admin / support accounts)
// -----------------------------------------------------------------------

// GET /api/admin/team
router.get('/team', requireAdmin, async (req, res) => {
  const team = await Admin.find({}).select('email name role createdAt').sort({ createdAt: 1 });
  res.json(team);
});

// Email check for a new team member: send a 6-digit code to the address, the person reads it out, the admin
// types it in. Same mechanism as for clients, but the address must not already belong to a team account.
router.post('/team/verify/request', requireTeamManager, verifyLimiter, async (req, res) => {
  try {
    const target = cleanTarget('email', req.body.target);
    if (!target) return res.status(400).json({ error: 'Enter a valid email address.' });
    if (await Admin.exists({ email: target })) return res.status(409).json({ error: 'A team member with this email already exists.' });
    const pending = await ClientVerificationOtp.findOne({ channel: 'email', target });
    if (pending?.lastSentAt && Date.now() - pending.lastSentAt.getTime() < CLIENT_VERIFY_COOLDOWN_MS) {
      return res.status(429).json({ error: 'Please wait a moment before sending another code.' });
    }
    const otp = crypto.randomInt(100000, 1000000).toString();
    await ClientVerificationOtp.findOneAndUpdate(
      { channel: 'email', target },
      { otpHash: await bcrypt.hash(otp, 10), expiresAt: new Date(Date.now() + CLIENT_VERIFY_TTL_MS), attempts: 0, lastSentAt: new Date() },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );
    await sendEmail(target, 'Your HuntsTAG verification code', `Your HuntsTAG verification code is ${otp}. It is valid for 10 minutes. Please do not share it with anyone.`);
    res.json({ ok: true, message: 'A code has been sent to the email.' });
  } catch (err) {
    console.error('[admin/team verify request]', err);
    res.status(500).json({ error: 'Failed to send the verification code' });
  }
});

router.post('/team/verify/confirm', requireTeamManager, verifyLimiter, async (req, res) => {
  try {
    const target = cleanTarget('email', req.body.target);
    const otp = String(req.body.otp || '').trim();
    if (!target || !/^\d{6}$/.test(otp)) return res.status(400).json({ error: 'Enter the 6-digit code.' });
    const pending = await ClientVerificationOtp.findOne({ channel: 'email', target });
    if (!pending) return res.status(400).json({ error: 'Invalid or expired code. Send a new one.' });
    if (pending.expiresAt < new Date()) {
      await ClientVerificationOtp.deleteOne({ _id: pending._id });
      return res.status(400).json({ error: 'Code expired. Send a new one.' });
    }
    if (pending.attempts >= CLIENT_VERIFY_MAX_ATTEMPTS) return res.status(429).json({ error: 'Too many incorrect attempts. Send a new code.' });
    if (!(await bcrypt.compare(otp, pending.otpHash))) {
      pending.attempts += 1;
      await pending.save();
      return res.status(401).json({ error: 'Incorrect code' });
    }
    await ClientVerificationOtp.deleteOne({ _id: pending._id });
    const verificationToken = jwt.sign({ type: 'admin-team-verify', channel: 'email', target }, process.env.JWT_SECRET, { expiresIn: CLIENT_VERIFY_TOKEN_TTL });
    res.json({ ok: true, verificationToken });
  } catch (err) {
    console.error('[admin/team verify confirm]', err);
    res.status(500).json({ error: 'Verification failed' });
  }
});

// POST /api/admin/team
// Invites a new admin/subadmin/employee account -- Admin Prime only (see
// models/Admin.js's role comment). Role determines fulfillment pipeline
// permissions for admin/subadmin (see requireSeniorAdmin); 'employee' is
// scoped to the encode tool only (see requireEncodeAccess). 'primeadmin'
// is deliberately NOT an accepted value here -- it's a singleton, never
// created via ordinary invite, only via POST /team/:id/promote-to-prime.
// Returns the temp password once, same handoff pattern as client creation.
router.post('/team', requireTeamManager, async (req, res) => {
  try {
    const { name, email, role } = req.body;
    if (!name || !email) {
      return res.status(400).json({ error: 'name and email are required' });
    }
    const emailProof = (() => {
      try {
        const t = jwt.verify(String(req.body.emailVerificationToken || ''), process.env.JWT_SECRET);
        return t.type === 'admin-team-verify' && t.target === String(email).trim().toLowerCase();
      } catch {
        return false;
      }
    })();
    if (!emailProof) return res.status(400).json({ error: 'Verify the email address first.' });
    const chosenPassword = typeof req.body.password === 'string' ? req.body.password : '';
    if (chosenPassword && chosenPassword.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters.' });
    }
    if (role && !['admin', 'subadmin', 'employee'].includes(role)) {
      return res.status(400).json({ error: "role must be 'admin', 'subadmin', or 'employee'" });
    }

    const existing = await Admin.findOne({ email: email.toLowerCase() });
    if (existing) {
      return res.status(409).json({ error: 'An admin with this email already exists' });
    }

    const tempPassword = chosenPassword || generateTempPassword();
    const passwordHash = await bcrypt.hash(tempPassword, 12);

    await Admin.create({
      email: email.toLowerCase(),
      passwordHash,
      name,
      role: role || 'admin',
      mustChangePassword: req.body.requireChange !== false,
    });

    res.status(201).json({ email: email.toLowerCase(), tempPassword, name, role: role || 'admin' });
  } catch (err) {
    console.error('[admin/team POST]', err);
    res.status(500).json({ error: 'Failed to create team account' });
  }
});

// DELETE /api/admin/team/:id -- Admin Prime only. Guardrails: the Admin
// Prime account itself can NEVER be deleted by anyone, including itself
// (only requireAdminPrime can even reach this route, so this specifically
// blocks Prime from deleting their own account); an admin can't delete
// their own account otherwise (avoids accidentally locking themselves out
// mid-session); and the last remaining admin account can't be deleted at
// all (avoids locking EVERYONE out with no way back in short of touching
// the database directly).
router.delete('/team/:id', requireTeamManager, async (req, res) => {
  try {
    const target = await Admin.findById(req.params.id).select('role');
    if (!target) return res.status(404).json({ error: 'Admin not found' });
    if (target.role === 'primeadmin' && req.admin.role !== 'primeadmin') return res.status(403).json({ error: 'Only the Admin Prime can change the Admin Prime account.' });
    if (target.role === 'primeadmin') {
      return res.status(400).json({ error: "The Admin Prime account can't be deleted." });
    }
    if (req.params.id === req.admin.adminId) {
      return res.status(400).json({ error: "You can't delete your own account while logged in as it." });
    }

    const totalAdmins = await Admin.countDocuments({});
    if (totalAdmins <= 1) {
      return res.status(400).json({ error: 'Cannot delete the last remaining admin account.' });
    }

    await Admin.findByIdAndDelete(req.params.id);
    res.json({ ok: true });
  } catch (err) {
    console.error('[admin/team DELETE]', err);
    res.status(500).json({ error: 'Failed to delete team account' });
  }
});

// PATCH /api/admin/team/:id -- edit a team member's name/email/role.
// Admin Prime only. Role can be changed freely between
// 'admin'/'subadmin'/'employee', but this route will never set OR change
// AWAY FROM 'primeadmin' -- that's exclusively handled by the dedicated
// promote-to-prime transfer above, which also guarantees the singleton.
router.patch('/team/:id', requireTeamManager, async (req, res) => {
  try {
    const target = await Admin.findById(req.params.id).select('role');
    if (!target) return res.status(404).json({ error: 'Admin not found' });
    if (target.role === 'primeadmin' && req.admin.role !== 'primeadmin') return res.status(403).json({ error: 'Only the Admin Prime can change the Admin Prime account.' });

    const { name, email, role } = req.body || {};
    const updates = {};
    if (name !== undefined) updates.name = name;
    if (email !== undefined) updates.email = email.toLowerCase();
    if (role !== undefined) {
      if (target.role === 'primeadmin') {
        return res.status(400).json({ error: "Use the Promote to Prime action to change who holds Admin Prime, not this." });
      }
      if (!['admin', 'subadmin', 'employee'].includes(role)) {
        return res.status(400).json({ error: "role must be 'admin', 'subadmin', or 'employee'" });
      }
      updates.role = role;
    }

    if (updates.email) {
      const existing = await Admin.findOne({ email: updates.email, _id: { $ne: req.params.id } });
      if (existing) return res.status(409).json({ error: 'An admin with this email already exists' });
    }

    const updated = await Admin.findByIdAndUpdate(req.params.id, { $set: updates }, { new: true }).select('email name role createdAt');
    res.json(updated);
  } catch (err) {
    console.error('[admin/team PATCH]', err);
    res.status(500).json({ error: 'Failed to update team account' });
  }
});

// POST /api/admin/team/:id/reset-password -- Admin Prime only. Generates
// a new temp password and sets mustChangePassword, same handoff pattern
// as inviting a new account (POST /team) -- shown once in the response,
// never stored/logged in plaintext.
router.post('/team/:id/reset-password', requireTeamManager, async (req, res) => {
  try {
    const target = await Admin.findById(req.params.id).select('email name role');
    if (!target) return res.status(404).json({ error: 'Admin not found' });
    if (target.role === 'primeadmin' && req.admin.role !== 'primeadmin') return res.status(403).json({ error: 'Only the Admin Prime can change the Admin Prime account.' });

    const tempPassword = generateTempPassword();
    const passwordHash = await bcrypt.hash(tempPassword, 12);
    await Admin.updateOne({ _id: req.params.id }, { $set: { passwordHash, mustChangePassword: true } });

    res.json({ email: target.email, name: target.name, tempPassword });
  } catch (err) {
    console.error('[admin/team reset-password POST]', err);
    res.status(500).json({ error: 'Failed to reset password' });
  }
});

// POST /api/admin/team/:id/promote-to-prime -- Admin Prime only. Makes the target an Admin Prime as well
// (the requester stays Prime). There can be several Admin Primes; each can later undo another with
// /demote-from-prime below.
router.post('/team/:id/promote-to-prime', requireAdminPrime, async (req, res) => {
  try {
    const target = await Admin.findById(req.params.id).select('role email');
    if (!target) return res.status(404).json({ error: 'Admin not found' });
    if (target.role === 'employee') {
      return res.status(400).json({ error: 'An employee account must be promoted to admin first, not directly to Admin Prime.' });
    }
    if (String(target._id) === req.admin.adminId) {
      return res.status(400).json({ error: 'You are already Admin Prime.' });
    }

    if (target.role === 'primeadmin') {
      return res.status(400).json({ error: 'This person is already an Admin Prime.' });
    }
    await Admin.updateOne({ _id: target._id }, { $set: { role: 'primeadmin' } });

    res.json({ ok: true, newPrime: target.email });
  } catch (err) {
    console.error('[admin/team promote-to-prime POST]', err);
    res.status(500).json({ error: 'Failed to make this person Admin Prime' });
  }
});

// POST /api/admin/team/:id/demote-from-prime -- Admin Prime only. Puts another Admin Prime back to a normal
// Admin. You can't do it to yourself, so at least one Admin Prime always remains.
router.post('/team/:id/demote-from-prime', requireAdminPrime, async (req, res) => {
  try {
    const target = await Admin.findById(req.params.id).select('role email');
    if (!target) return res.status(404).json({ error: 'Admin not found' });
    if (target.role !== 'primeadmin') return res.status(400).json({ error: 'This person is not an Admin Prime.' });
    if (String(target._id) === req.admin.adminId) {
      return res.status(400).json({ error: "You can't remove your own Admin Prime role. Ask another Admin Prime to do it." });
    }
    await Admin.updateOne({ _id: target._id }, { $set: { role: 'admin' } });
    res.json({ ok: true, email: target.email });
  } catch (err) {
    console.error('[admin/team demote-from-prime POST]', err);
    res.status(500).json({ error: 'Failed to remove the Admin Prime role' });
  }
});

// -----------------------------------------------------------------------
// Card requests (upgrade / new card, submitted by clients)
// -----------------------------------------------------------------------

// GET /api/admin/requests?status=pending
router.get('/requests', requireAdmin, async (req, res) => {
  // Hide abandoned Razorpay checkouts while retaining old/manual unpaid
  // requests (which have no gateway order id) and every verified purchase.
  const filter = { $or: [{ paymentStatus: 'paid' }, { razorpayOrderId: null }] };
  if (req.query.status) filter.status = req.query.status;
  const requests = await CardRequest.find(filter).sort({ createdAt: -1 });

  // Attach basic client info (name) for display -- requests only store
  // clientId, so join it here rather than making the frontend do a
  // second round trip per row.
  const clientIds = [...new Set(requests.map((r) => r.clientId))];
  const [clients, savedAddresses] = await Promise.all([
    Client.find({ clientId: { $in: clientIds } }).select('clientId fullName phone cardType'),
    ClientAddress.find({ clientId: { $in: clientIds } }).sort({ isDefault: -1, createdAt: -1 }),
  ]);
  const clientMap = Object.fromEntries(clients.map((client) => [client.clientId, client]));
  const addressMap = {};
  savedAddresses.forEach((address) => {
    if (!addressMap[address.clientId]) addressMap[address.clientId] = address;
  });

  // Resolve each variantBreakdown entry's variantId into a real name/shape
  // for display -- requests only store the ObjectId reference (see
  // CardRequest.variantBreakdown's own comment), joined here the same way
  // clientName above is, rather than making the frontend do its own
  // per-plan lookup.
  const planKeys = [
    ...new Set([
      ...requests.map((request) => request.requestedPlan),
      ...clients.map((client) => client.cardType),
    ].filter(Boolean)),
  ];
  const plans = await CardPlan.find({ key: { $in: planKeys } }).select('key name price priceAmount variants');
  const planMap = Object.fromEntries(plans.map((plan) => [plan.key, plan]));
  const variantMap = {}; // `${planKey}:${variantId}` -> { name, shape }
  plans.forEach((p) => {
    p.variants.forEach((v) => {
      variantMap[`${p.key}:${v._id.toString()}`] = { name: v.name, shape: v.shape };
    });
  });

  res.json(
    requests.map((r) => {
      const obj = r.toObject();
      const client = clientMap[r.clientId];
      const effectivePlanKey = obj.requestedPlan || client?.cardType;
      const plan = planMap[effectivePlanKey];
      const invoiceDisplay = obj.paymentStatus === 'paid'
        ? normalizeCardInvoiceOrder(obj, client, plan, addressMap[r.clientId], plan ? getChargeAmount(plan) : 0)
        : null;
      return {
        ...obj,
        ...(invoiceDisplay
          ? {
              orderNumber: invoiceDisplay.orderNumber,
              delivery: invoiceDisplay.delivery,
              subtotal: invoiceDisplay.subtotal,
              deliveryFee: invoiceDisplay.deliveryFee,
              gstPercent: invoiceDisplay.gstPercent,
              gstAmount: invoiceDisplay.gstAmount,
              amount: invoiceDisplay.amount,
              legacyInvoice: invoiceDisplay.legacyInvoice,
            }
          : {}),
        clientName: client?.fullName || '(deleted client)',
        variantBreakdown: (obj.variantBreakdown || []).map((entry) => ({
          ...entry,
          ...(variantMap[`${effectivePlanKey}:${String(entry.variantId)}`] || {}),
        })),
      };
    })
  );
});

// GET /api/admin/requests/:id/invoice -- the card-purchase equivalent of
// Magic Poster invoices below. Only new paid checkouts with a snapshotted
// address and price breakdown qualify; legacy/manual requests remain
// visible but cannot produce an inaccurate tax invoice.
router.get('/requests/:id/invoice', requireAdmin, async (req, res) => {
  const request = await CardRequest.findOne({ _id: req.params.id, paymentStatus: 'paid' });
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

// A courier tracking number is entered only when this card purchase ships.
// Repeating the action edits the number without changing the first dispatch
// timestamp, so admin corrections do not rewrite the shipment history.
router.patch('/requests/:id/tracking', requireAdmin, async (req, res) => {
  try {
    const trackingId = typeof req.body.trackingId === 'string' ? req.body.trackingId.trim() : '';
    if (trackingId.length < 3 || trackingId.length > 100 || /[\r\n]/.test(trackingId)) {
      return res.status(400).json({ error: 'Enter a valid tracking ID between 3 and 100 characters.' });
    }

    const request = await CardRequest.findById(req.params.id);
    if (!request) return res.status(404).json({ error: 'Request not found' });
    if (request.paymentStatus !== 'paid') {
      return res.status(400).json({ error: 'Tracking can only be added to a paid card order.' });
    }
    if (request.status === 'rejected') {
      return res.status(400).json({ error: 'Tracking cannot be added to a rejected request.' });
    }

    request.trackingId = trackingId;
    if (!request.dispatchedAt) request.dispatchedAt = new Date();
    await request.save();
    res.json(request);
  } catch (err) {
    console.error('[admin/requests tracking PATCH]', err);
    res.status(500).json({ error: 'Failed to save tracking ID' });
  }
});

router.patch('/requests/:id/deliver', requireAdmin, async (req, res) => {
  try {
    const request = await CardRequest.findById(req.params.id);
    if (!request) return res.status(404).json({ error: 'Request not found' });
    if (!request.trackingId || !request.dispatchedAt) {
      return res.status(400).json({ error: 'Add the courier tracking ID before marking this order delivered.' });
    }

    if (!request.deliveredAt) {
      request.deliveredAt = new Date();
      await request.save();
    }
    res.json(request);
  } catch (err) {
    console.error('[admin/requests deliver PATCH]', err);
    res.status(500).json({ error: 'Failed to mark the card order delivered' });
  }
});

// PATCH /api/admin/requests/:id
// Approving an unpaid/manual 'upgrade' request creates its physical card.
// Paid Razorpay/coupon requests already create their cards at checkout,
// so the linkage check below makes approval safe to repeat.
// Approving a 'new_card' request does NOT auto-create a second client
// account (too ambiguous to automate safely); admin creates that manually
// from the Clients screen, then marks this 'fulfilled' once done.
router.patch('/requests/:id', requireAdmin, async (req, res) => {
  try {
    const { status } = req.body;
    if (!['pending', 'approved', 'rejected', 'fulfilled'].includes(status)) {
      return res.status(400).json({ error: 'Invalid status' });
    }

    const request = await CardRequest.findById(req.params.id);
    if (!request) return res.status(404).json({ error: 'Request not found' });

    if (status === 'approved' && request.type === 'upgrade') {
      const existingCardCount = await Card.countDocuments({ clientId: request.clientId });
      const linkedCard = await Card.findOne({
        clientId: request.clientId,
        $or: [
          { purchaseRequestId: request._id },
          ...(request.orderNumber ? [{ orderNumber: request.orderNumber }] : []),
        ],
      }).select('_id');

      // A manual request has no card until approval. A paid checkout or
      // coupon claim already has one linked by purchaseRequestId/orderNumber.
      // Never delete older cards: every purchase is an additional physical
      // card with its own plan, AR layout, Magic image and QR position.
      if (!linkedCard) {
        await createCardsForPurchase({
          clientId: request.clientId,
          cardType: request.requestedPlan,
          quantity: request.quantity || 1,
          variantBreakdown: request.variantBreakdown || [],
          purchaseRequestId: request._id,
          orderNumber: request.orderNumber,
        });
      }

      // These Client fields are only the legacy mirror for card #1. Do not
      // replace them when a client buys a second plan.
      if (existingCardCount === 0) {
        const primaryVariantId = request.variantBreakdown?.[0]?.variantId || null;
        await Client.findOneAndUpdate(
          { clientId: request.clientId },
          {
            $set: {
              cardType: request.requestedPlan,
              cardVariantId: primaryVariantId,
              ...(request.paymentStatus === 'paid' ? { paid: true } : {}),
            },
          }
        );
      }
    }

    request.status = status;
    await request.save();
    res.json(request);
  } catch (err) {
    console.error('[admin/requests PATCH]', err);
    res.status(500).json({ error: 'Failed to update request' });
  }
});

// DELETE /api/admin/requests/:id -- remove a single request from history.
// Purely a cleanup action, doesn't touch the client or their card in any
// way (that already happened when the request was approved, if it was).
router.delete('/requests/:id', requireAdmin, async (req, res) => {
  const request = await CardRequest.findByIdAndDelete(req.params.id);
  if (!request) return res.status(404).json({ error: 'Request not found' });
  res.json({ ok: true });
});

// DELETE /api/admin/requests -- bulk clear everything EXCEPT pending
// requests, so nothing still awaiting a decision gets wiped by mistake.
router.delete('/requests', requireAdmin, async (req, res) => {
  const result = await CardRequest.deleteMany({ status: { $ne: 'pending' } });
  res.json({ ok: true, deletedCount: result.deletedCount });
});

// -----------------------------------------------------------------------
// Magic Poster orders -- paid cart checkouts from the public Magic Poster
// shop (see routes/profile.js's /magic-poster/order + /confirm). Only
// paymentStatus 'paid' rows ever show here -- an 'unpaid' doc is just an
// abandoned cart, not a real order worth admin's attention.
// -----------------------------------------------------------------------

// GET /api/admin/magic-poster-orders?status=ordered
// `startDate`/`endDate` (plain "YYYY-MM-DD", from a <input type="date">)
// filter on createdAt, inclusive of the whole end day. `q` does a
// case-insensitive partial match against either orderNumber or trackingId
// (an order always has the former; the latter only once it's shipped),
// composed with the other filters rather than a separate mode. `skip`/
// `limit` page through the results 10-at-a-time-by-default ("Load more" on
// the admin page) -- fetches one extra row past `limit` to cheaply know
// `hasMore` without a separate count query, same trick as the client
// dashboard's own GET /api/profile/magic-poster/orders.
router.get('/magic-poster-orders', requireAdmin, async (req, res) => {
  const filter = { paymentStatus: 'paid' };
  if (req.query.status) filter.status = req.query.status;
  if (req.query.startDate || req.query.endDate) {
    filter.createdAt = {};
    if (req.query.startDate) filter.createdAt.$gte = new Date(`${req.query.startDate}T00:00:00.000Z`);
    if (req.query.endDate) filter.createdAt.$lte = new Date(`${req.query.endDate}T23:59:59.999Z`);
  }
  if (req.query.q) {
    const escaped = String(req.query.q).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rx = new RegExp(escaped, 'i');
    filter.$or = [{ orderNumber: rx }, { trackingId: rx }];
  }

  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 10));
  const skip = Math.max(0, parseInt(req.query.skip, 10) || 0);
  const orders = await MagicPosterOrder.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit + 1);
  const hasMore = orders.length > limit;
  const page = orders.slice(0, limit);

  const clientIds = [...new Set(page.map((o) => o.clientId))];
  const clients = await Client.find({ clientId: { $in: clientIds } }).select('clientId fullName');
  const clientMap = Object.fromEntries(clients.map((c) => [c.clientId, c.fullName]));

  res.json({
    orders: page.map((o) => ({ ...o.toObject(), clientName: clientMap[o.clientId] || '(deleted client)' })),
    hasMore,
  });
});

// PATCH /api/admin/magic-poster-orders/:id -- forward-only status move
// (ordered -> shipping -> delivery -> completed). Admin must enter the
// courier tracking ID when moving an order to shipping; fabricated tracking
// numbers are never generated by the server.
const MAGIC_POSTER_STATUS_ORDER = ['ordered', 'shipping', 'delivery', 'completed'];
router.patch('/magic-poster-orders/:id', requireAdmin, async (req, res) => {
  try {
    const { status, trackingId } = req.body;
    if (!MAGIC_POSTER_STATUS_ORDER.includes(status)) {
      return res.status(400).json({ error: 'Invalid status' });
    }
    const order = await MagicPosterOrder.findById(req.params.id);
    if (!order) return res.status(404).json({ error: 'Order not found' });

    const currentStage = MAGIC_POSTER_STATUS_ORDER.indexOf(order.status);
    const requestedStage = MAGIC_POSTER_STATUS_ORDER.indexOf(status);
    const isTrackingEdit = requestedStage === currentStage && trackingId !== undefined;

    // Forward-only status changes. Re-submitting the current stage is only
    // allowed when admin is explicitly editing the courier tracking ID.
    if (!isTrackingEdit && requestedStage <= currentStage) {
      return res.status(400).json({ error: `Order is already at or past "${order.status}"` });
    }

    const cleanTrackingId = typeof trackingId === 'string' ? trackingId.trim() : '';
    if (trackingId !== undefined && (cleanTrackingId.length < 3 || cleanTrackingId.length > 100 || /[\r\n]/.test(cleanTrackingId))) {
      return res.status(400).json({ error: 'Enter a valid tracking ID between 3 and 100 characters.' });
    }
    if (status === 'delivery' && !order.trackingId && !cleanTrackingId) {
      return res.status(400).json({ error: 'Tracking ID is required to move an order from shipping to delivery.' });
    }
    if (isTrackingEdit && !cleanTrackingId) {
      return res.status(400).json({ error: 'Tracking ID cannot be empty.' });
    }

    if (!isTrackingEdit) order.status = status;
    if (cleanTrackingId) order.trackingId = cleanTrackingId;
    await order.save();
    res.json(order);
  } catch (err) {
    console.error('[admin/magic-poster-orders PATCH]', err);
    res.status(500).json({ error: 'Failed to update order' });
  }
});

// GET /api/admin/magic-poster-orders/:id/invoice -- GST invoice PDF for
// any paid order, no ownership restriction (unlike the client-side
// version in routes/profile.js).
router.get('/magic-poster-orders/:id/invoice', requireAdmin, async (req, res) => {
  const order = await MagicPosterOrder.findOne({ _id: req.params.id, paymentStatus: 'paid' });
  if (!order) return res.status(404).json({ error: 'Order not found' });
  const client = await Client.findOne({ clientId: order.clientId }).select('fullName');
  res.set({
    'Content-Type': 'application/pdf',
    'Content-Disposition': `attachment; filename="invoice-${order.orderNumber}.pdf"`,
  });
  const invoiceSettings = await SiteSetting.findOne({ key: 'global' }).select('homeTheme');
  buildInvoicePdf(order, client, res, { theme: invoiceSettings?.homeTheme });
});

// -----------------------------------------------------------------------
// Contact messages -- submissions from the public Contact Us page.
// -----------------------------------------------------------------------

// GET /api/admin/contact-messages
router.get('/contact-messages', requireAdmin, async (req, res) => {
  const filter = {};
  if (req.query.startDate || req.query.endDate) {
    filter.createdAt = {};
    if (req.query.startDate) filter.createdAt.$gte = new Date(`${req.query.startDate}T00:00:00.000Z`);
    if (req.query.endDate) filter.createdAt.$lte = new Date(`${req.query.endDate}T23:59:59.999Z`);
  }

  const and = [];
  if (['new', 'in_progress', 'resolved'].includes(req.query.status)) {
    // a message saved before statuses existed counts as "new"
    if (req.query.status === 'new') and.push({ $or: [{ status: 'new' }, { status: { $exists: false } }] });
    else and.push({ status: req.query.status });
  }
  // ?taken=none (nobody attending) or ?taken=me (this admin)
  if (req.query.taken === 'none') and.push({ 'attendedBy.email': { $in: ['', null] } });
  else if (req.query.taken === 'me') {
    const me = await Admin.findById(req.admin.adminId).select('email');
    and.push({ 'attendedBy.email': me?.email || '__none__' });
  }
  if (and.length) filter.$and = and;

  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 10));
  const skip = Math.max(0, parseInt(req.query.skip, 10) || 0);

  const [total, unreadCount, messages] = await Promise.all([
    ContactMessage.countDocuments(filter),
    ContactMessage.countDocuments({ read: false }),
    ContactMessage.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit + 1),
  ]);

  const hasMore = messages.length > limit;
  const page = messages.slice(0, limit);

  res.json({
    messages: page,
    hasMore,
    total,
    unreadCount,
  });
});

// Who is acting (for "attended by" and note authors): the admin's display name, falling back to their email.
async function actingAdmin(req) {
  const a = await Admin.findById(req.admin.adminId).select('name email');
  return { name: a?.name || a?.email || 'Admin', email: a?.email || '' };
}

// PATCH /api/admin/contact-messages/:id -- { read?, status? }. Only the fields sent are changed. Taking a
// message (status in progress or resolved) records who attended it and marks it read.
router.patch('/contact-messages/:id', requireAdmin, async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: 'Message not found' });
    const { read, status } = req.body || {};
    if (status !== undefined && !['new', 'in_progress', 'resolved'].includes(status)) {
      return res.status(400).json({ error: 'Invalid status' });
    }
    const message = await ContactMessage.findById(req.params.id);
    if (!message) return res.status(404).json({ error: 'Message not found' });
    if (read !== undefined) message.read = !!read;
    if (status !== undefined && status !== message.status) {
      message.status = status;
      if (status !== 'new') {
        const who = await actingAdmin(req);
        message.attendedBy = { name: who.name, email: who.email, at: new Date() };
        message.read = true;
      } else {
        message.attendedBy = { name: '', email: '', at: null };
      }
    }
    await message.save();
    res.json(message);
  } catch (err) {
    console.error('[admin contact-messages PATCH]', err);
    res.status(500).json({ error: 'Failed to update the message' });
  }
});

// POST /api/admin/contact-messages/:id/notes { text } -- a note on what was done. Adding a note to a new message
// also takes it (in progress, attended by this admin).
router.post('/contact-messages/:id/notes', requireAdmin, async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: 'Message not found' });
    const text = typeof req.body.text === 'string' ? req.body.text.trim() : '';
    if (text.length < 1 || text.length > 1000) return res.status(400).json({ error: 'Write a note of up to 1000 characters.' });
    const message = await ContactMessage.findById(req.params.id);
    if (!message) return res.status(404).json({ error: 'Message not found' });
    if (message.notes.length >= 100) return res.status(400).json({ error: 'This message already has 100 notes.' });
    const who = await actingAdmin(req);
    message.notes.push({ text, byName: who.name, byEmail: who.email });
    if (!message.status || message.status === 'new') {
      message.status = 'in_progress';
      message.attendedBy = { name: who.name, email: who.email, at: new Date() };
    }
    message.read = true;
    await message.save();
    res.status(201).json(message);
  } catch (err) {
    console.error('[admin contact-messages notes POST]', err);
    res.status(500).json({ error: 'Failed to add the note' });
  }
});

// POST /api/admin/contact-messages/:id/assign { email } -- give the message to a chosen admin or subadmin.
// Leaves a note ("Assigned to X") so the log shows who changed it.
router.post('/contact-messages/:id/assign', requireAdmin, async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: 'Message not found' });
    const target = await Admin.findOne({ email: String(req.body.email || '').trim().toLowerCase() }).select('name email role');
    if (!target || target.role === 'employee') return res.status(400).json({ error: 'Choose an admin or subadmin account.' });
    const message = await ContactMessage.findById(req.params.id);
    if (!message) return res.status(404).json({ error: 'Message not found' });
    const who = await actingAdmin(req);
    const targetName = target.name || target.email;
    message.attendedBy = { name: targetName, email: target.email, at: new Date() };
    if (!message.status || message.status === 'new') message.status = 'in_progress';
    message.read = true;
    if (message.notes.length < 100) message.notes.push({ text: `Assigned to ${targetName}.`, byName: who.name, byEmail: who.email });
    await message.save();
    res.json(message);
  } catch (err) {
    console.error('[admin contact-messages assign POST]', err);
    res.status(500).json({ error: 'Failed to assign the message' });
  }
});

// POST /api/admin/contact-messages/:id/take -- this admin takes the message (or takes it over from someone else).
router.post('/contact-messages/:id/take', requireAdmin, async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: 'Message not found' });
    const message = await ContactMessage.findById(req.params.id);
    if (!message) return res.status(404).json({ error: 'Message not found' });
    const who = await actingAdmin(req);
    const was = message.attendedBy?.name;
    message.attendedBy = { name: who.name, email: who.email, at: new Date() };
    if (!message.status || message.status === 'new') message.status = 'in_progress';
    message.read = true;
    if (message.notes.length < 100) message.notes.push({ text: was && was !== who.name ? `Took over from ${was}.` : 'Took this message.', byName: who.name, byEmail: who.email });
    await message.save();
    res.json(message);
  } catch (err) {
    console.error('[admin contact-messages take POST]', err);
    res.status(500).json({ error: 'Failed to take the message' });
  }
});

// POST /api/admin/contact-messages/:id/unassign -- undo: nobody is attending it. The status is left as it is.
router.post('/contact-messages/:id/unassign', requireAdmin, async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: 'Message not found' });
    const message = await ContactMessage.findById(req.params.id);
    if (!message) return res.status(404).json({ error: 'Message not found' });
    const who = await actingAdmin(req);
    const was = message.attendedBy?.name;
    message.attendedBy = { name: '', email: '', at: null };
    if (was && message.notes.length < 100) message.notes.push({ text: `Removed the assignment (was ${was}).`, byName: who.name, byEmail: who.email });
    await message.save();
    res.json(message);
  } catch (err) {
    console.error('[admin contact-messages unassign POST]', err);
    res.status(500).json({ error: 'Failed to remove the assignment' });
  }
});

// DELETE /api/admin/contact-messages/:id
router.delete('/contact-messages/:id', requireAdmin, async (req, res) => {
  const message = await ContactMessage.findByIdAndDelete(req.params.id);
  if (!message) return res.status(404).json({ error: 'Message not found' });
  res.json({ ok: true });
});

// -----------------------------------------------------------------------
// Chat support -- real two-way conversations with logged-in clients
// (client-app's ChatSupport.jsx), kept separate from the one-way
// ContactMessage submissions above. One thread per clientId, derived
// from ChatMessage.clientId rather than its own document -- same
// "group by shared key" approach CardTicket.clientId already uses.
// -----------------------------------------------------------------------

// GET /api/admin/chats?q=&skip=0&limit=20 -- one page of conversations
// (unread first, then newest activity). Returns { threads, hasMore,
// totalUnread } -- totalUnread covers every conversation, not just this page.
router.get('/chats', requireAdmin, async (req, res) => {
  try {
    const skip = Math.max(0, parseInt(req.query.skip, 10) || 0);
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 20));
    const q = String(req.query.q || '').trim().slice(0, 100);
    const rx = q ? new RegExp(q.replace(/[.*+?^$\{\}()|[\]\\]/g, '\\$&'), 'i') : null;

    const pipeline = [
      { $match: { hiddenFor: { $ne: 'admin' } } }, // skip messages the admin deleted "for me"
      { $sort: { createdAt: -1 } },
      {
        $group: {
          _id: '$clientId',
          lastMessage: { $first: '$text' },
          lastSender: { $first: '$sender' },
          lastDeleted: { $first: '$deleted' },
          lastAt: { $first: '$createdAt' },
          unread: { $sum: { $cond: [{ $and: [{ $eq: ['$sender', 'client'] }, { $eq: ['$read', false] }] }, 1, 0] } },
        },
      },
      { $lookup: { from: Client.collection.name, localField: '_id', foreignField: 'clientId', as: 'client' } },
      {
        $project: {
          clientId: '$_id',
          lastMessage: { $cond: [{ $eq: ['$lastDeleted', true] }, 'This message was deleted', '$lastMessage'] },
          lastSender: 1,
          lastAt: 1,
          unread: 1,
          fullName: { $ifNull: [{ $arrayElemAt: ['$client.fullName', 0] }, '$_id'] },
          loginEmail: { $ifNull: [{ $arrayElemAt: ['$client.loginEmail', 0] }, ''] },
          cardType: { $ifNull: [{ $arrayElemAt: ['$client.cardType', 0] }, null] },
        },
      },
    ];
    if (rx) pipeline.push({ $match: { $or: [{ fullName: rx }, { loginEmail: rx }, { lastMessage: rx }] } });
    pipeline.push(
      { $sort: { unread: -1, lastAt: -1, clientId: 1 } },
      { $skip: skip },
      { $limit: limit + 1 } // one extra row tells us whether another page exists
    );

    const [rows, totalUnread] = await Promise.all([
      ChatMessage.aggregate(pipeline),
      ChatMessage.countDocuments({ sender: 'client', read: false, hiddenFor: { $ne: 'admin' } }),
    ]);
    const hasMore = rows.length > limit;
    const threads = rows.slice(0, limit).map(({ _id, ...t }) => t);
    res.json({ threads, hasMore, totalUnread });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/admin/chats/:clientId -- one page of a conversation, oldest
// first within the page. No params: the latest 20. ?before=<messageId>:
// the 20 messages older than that one (scroll-up). ?after=<messageId>:
// every message newer than that one (live polling, up to 100). Loading the
// latest page or newer messages marks the client's messages read, since
// fetching them IS the admin viewing them.
router.get('/chats/:clientId', requireAdmin, async (req, res) => {
  try {
    const mongoose = require('mongoose');
    const { before, after, since } = req.query;
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));
    const filter = { clientId: req.params.clientId, hiddenFor: { $ne: 'admin' } };
    if (before && !mongoose.isValidObjectId(before)) return res.status(400).json({ error: 'Invalid before id' });
    if (after && !mongoose.isValidObjectId(after)) return res.status(400).json({ error: 'Invalid after id' });

    let messages;
    let hasMore = false;
    if (after) {
      messages = await ChatMessage.find({ ...filter, _id: { $gt: after } }).sort({ _id: 1 }).limit(100);
    } else {
      if (before) filter._id = { $lt: before };
      const page = await ChatMessage.find(filter).sort({ _id: -1 }).limit(limit + 1);
      hasMore = page.length > limit;
      messages = page.slice(0, limit).reverse();
    }

    if (!before) {
      await ChatMessage.updateMany(
        { clientId: req.params.clientId, sender: 'client', read: false },
        { $set: { read: true } }
      );
    }
    // Polling (?after=): also report messages edited/deleted since the last poll,
    // so a change made elsewhere shows up without reloading the conversation.
    let changed = [];
    if (after && since && !Number.isNaN(Date.parse(since))) {
      const sinceDate = new Date(since);
      changed = await ChatMessage.find({
        ...filter,
        _id: { $lte: after },
        $or: [{ editedAt: { $gt: sinceDate } }, { deletedAt: { $gt: sinceDate } }],
      });
    }
    res.json({ messages, changed, hasMore, now: new Date().toISOString() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/admin/chats/:clientId { text } -- admin's reply.
router.post('/chats/:clientId', requireAdmin, async (req, res) => {
  const text = (req.body.text || '').toString().trim();
  if (!text) return res.status(400).json({ error: 'Message cannot be empty.' });

  const client = await Client.findOne({ clientId: req.params.clientId }).select('clientId');
  if (!client) return res.status(404).json({ error: 'Client not found' });

  const doc = { clientId: req.params.clientId, sender: 'admin', text, read: false };
  // Optional reply: quote a message from this same conversation.
  if (req.body.replyTo && require('mongoose').isValidObjectId(req.body.replyTo)) {
    const quoted = await ChatMessage.findOne({ _id: req.body.replyTo, clientId: req.params.clientId });
    if (quoted) {
      doc.replyTo = {
        messageId: quoted._id,
        sender: quoted.sender,
        text: quoted.deleted ? '' : quoted.text.slice(0, 160),
        deleted: quoted.deleted || undefined,
      };
    }
  }
  const message = await ChatMessage.create(doc);
  res.status(201).json(message);
});

// PATCH /api/admin/chats/:clientId/messages/:id { text } -- edit one of the
// admin's own (not deleted) messages.
router.patch('/chats/:clientId/messages/:id', requireAdmin, async (req, res) => {
  try {
    const text = (req.body.text || '').toString().trim();
    if (!text) return res.status(400).json({ error: 'Message cannot be empty.' });
    if (text.length > 4000) return res.status(400).json({ error: 'Message is too long.' });
    const message = await ChatMessage.findOne({ _id: req.params.id, clientId: req.params.clientId });
    if (!message) return res.status(404).json({ error: 'Message not found' });
    if (message.sender !== 'admin') return res.status(403).json({ error: 'Only your own messages can be edited.' });
    if (message.deleted) return res.status(400).json({ error: 'A deleted message cannot be edited.' });
    message.text = text;
    message.editedAt = new Date();
    await message.save();
    // Keep quotes of this message in sync.
    await ChatMessage.updateMany(
      { 'replyTo.messageId': message._id, 'replyTo.deleted': { $ne: true } },
      { $set: { 'replyTo.text': text.slice(0, 160) } }
    );
    res.json(message);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/admin/chats/:clientId/messages/:id -- "delete for everyone":
// the row stays (shown as "This message was deleted") but its text is wiped,
// including inside any reply that quoted it.
router.delete('/chats/:clientId/messages/:id', requireAdmin, async (req, res) => {
  try {
    const message = await ChatMessage.findOne({ _id: req.params.id, clientId: req.params.clientId });
    if (!message) return res.status(404).json({ error: 'Message not found' });
    // ?mode=me -- hide it from this admin view only; anyone's message can be hidden.
    if (req.query.mode === 'me') {
      await ChatMessage.updateOne({ _id: message._id }, { $addToSet: { hiddenFor: 'admin' } });
      return res.json({ _id: message._id, hidden: true });
    }
    if (message.sender !== 'admin') return res.status(403).json({ error: 'Only your own messages can be deleted for everyone.' });
    if (!message.deleted) {
      await ChatMessage.updateOne({ _id: message._id }, { $set: { deleted: true, deletedAt: new Date(), text: '' } });
      await ChatMessage.updateMany(
        { 'replyTo.messageId': message._id },
        { $set: { 'replyTo.text': '', 'replyTo.deleted': true } }
      );
    }
    res.json(await ChatMessage.findById(message._id));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// -----------------------------------------------------------------------
// Card tickets -- "Raise a ticket" submissions from the public tap page,
// shown there when a specific card is temporarily deactivated (see
// routes/public.js's POST /card-tickets/:clientId and PublicProfile.jsx).
// Distinct from contact messages above: these carry which client/card
// they're about, so they're joined with the client's name here the same
// way GET /requests already resolves clientName for CardRequest.
// -----------------------------------------------------------------------

// GET /api/admin/card-tickets
router.get('/card-tickets', requireAdmin, async (req, res) => {
  const tickets = await CardTicket.find({}).sort({ createdAt: -1 });
  const clientIds = [...new Set(tickets.map((t) => t.clientId))];
  const clients = await Client.find({ clientId: { $in: clientIds } }).select('clientId fullName');
  const nameMap = Object.fromEntries(clients.map((c) => [c.clientId, c.fullName]));
  res.json(tickets.map((t) => ({ ...t.toObject(), clientName: nameMap[t.clientId] || '(deleted client)' })));
});

// PATCH /api/admin/card-tickets/:id -- mark open/resolved
router.patch('/card-tickets/:id', requireAdmin, async (req, res) => {
  const { status } = req.body;
  if (!['open', 'resolved'].includes(status)) return res.status(400).json({ error: 'status must be open or resolved' });
  const ticket = await CardTicket.findByIdAndUpdate(req.params.id, { $set: { status } }, { new: true });
  if (!ticket) return res.status(404).json({ error: 'Ticket not found' });
  res.json(ticket);
});

// -----------------------------------------------------------------------
// Support tickets raised by logged-in clients ("Raise a ticket" in their dashboard), with a two-way
// conversation. Client side: routes/supportTickets.js.
// -----------------------------------------------------------------------
const SUPPORT_STATUSES = ['open', 'in_progress', 'resolved'];

// A ticket's conversation is returned one window at a time: `limit` messages ending `offset` messages before the
// newest. totalMessages / hasOlder tell the page whether scrolling up has more to load.
function messageWindow(o, limit = 10, offset = 0) {
  const total = o.messages.length;
  const end = Math.max(0, total - offset);
  const start = Math.max(0, end - limit);
  return { ...o, messages: o.messages.slice(start, end), totalMessages: total, hasOlder: start > 0 };
}

async function withClientNames(tickets) {
  const ids = [...new Set(tickets.map((t) => t.clientId))];
  const clients = await Client.find({ clientId: { $in: ids } }).select('clientId fullName phone loginEmail');
  const map = Object.fromEntries(clients.map((c) => [c.clientId, c]));
  return tickets.map((t) => {
    const o = t.toObject();
    const last = o.messages[o.messages.length - 1];
    return {
      ...o,
      clientName: map[o.clientId]?.fullName || '(deleted client)',
      clientPhone: map[o.clientId]?.phone || '',
      clientEmail: map[o.clientId]?.loginEmail || '',
      lastMessageFrom: last ? last.from : null,
      messageCount: o.messages.length,
      preview: last ? last.text.slice(0, 140) : '',
    };
  });
}

// GET /api/admin/support-tickets?status=open|in_progress|resolved&q=text&limit=10&skip=0
// One page per call (default 10, newest activity first); the page scrolls down to fetch the next.
router.get('/support-tickets', requireAdmin, async (req, res) => {
  try {
    const filter = {};
    if (SUPPORT_STATUSES.includes(req.query.status)) filter.status = req.query.status;
    // ?taken=none (nobody has it yet) or ?taken=me (this admin has it)
    if (req.query.taken === 'none') filter['takenBy.email'] = { $in: ['', null] };
    else if (req.query.taken === 'me') {
      const me = await Admin.findById(req.admin.adminId).select('email');
      filter['takenBy.email'] = me?.email || '__none__';
    }
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 60) : '';
    if (q) {
      const re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      const matchingClients = await Client.find({ $or: [{ fullName: re }, { phone: re }] }).select('clientId').limit(50);
      filter.$or = [{ ticketNumber: re }, { subject: re }, { orderNumber: re }, { clientId: re }, { clientId: { $in: matchingClients.map((c) => c.clientId) } }];
    }
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 10));
    const skip = Math.max(0, parseInt(req.query.skip, 10) || 0);
    const [tickets, total, counts] = await Promise.all([
      SupportTicket.find(filter).sort({ lastActivityAt: -1, _id: -1 }).skip(skip).limit(limit),
      SupportTicket.countDocuments(filter),
      SupportTicket.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]),
    ]);
    // Rows only need the last message as a preview, not the whole conversation.
    const rows = (await withClientNames(tickets)).map(({ messages, ...row }) => row);
    res.json({ tickets: rows, total, hasMore: skip + tickets.length < total, counts: Object.fromEntries(counts.map((c) => [c._id, c.n])) });
  } catch (err) {
    console.error('[admin support-tickets GET]', err);
    res.status(500).json({ error: 'Failed to load tickets' });
  }
});

// GET /api/admin/support-tickets/:id?limit=10&offset=0 -- the newest `limit` messages (offset = how many of the
// newest are already on screen, to fetch older ones). Opening the latest window clears the unread dot.
router.get('/support-tickets/:id', requireAdmin, async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: 'Ticket not found' });
    const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 10));
    const offset = Math.max(0, parseInt(req.query.offset, 10) || 0);
    const ticket = offset === 0
      ? await SupportTicket.findByIdAndUpdate(req.params.id, { $set: { adminUnread: false } }, { new: true })
      : await SupportTicket.findById(req.params.id);
    if (!ticket) return res.status(404).json({ error: 'Ticket not found' });
    res.json(messageWindow((await withClientNames([ticket]))[0], limit, offset));
  } catch (err) {
    console.error('[admin support-tickets/:id GET]', err);
    res.status(500).json({ error: 'Failed to load the ticket' });
  }
});

// POST /api/admin/support-tickets/:id/reply { text } -- also moves an open ticket to in progress and tells the client.
router.post('/support-tickets/:id/reply', requireAdmin, async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: 'Ticket not found' });
    const text = typeof req.body.text === 'string' ? req.body.text.trim() : '';
    if (text.length < 1 || text.length > 2000) return res.status(400).json({ error: 'Write a reply of up to 2000 characters.' });
    const ticket = await SupportTicket.findById(req.params.id);
    if (!ticket) return res.status(404).json({ error: 'Ticket not found' });
    // Who replied (internal only -- the customer just sees "Support team"): the admin's display name.
    const replier = await Admin.findById(req.admin.adminId).select('name email');
    ticket.messages.push({ from: 'admin', text, byName: replier?.name || replier?.email || 'Support' });
    if (!ticket.takenBy?.email) ticket.takenBy = { name: replier?.name || replier?.email || 'Admin', email: replier?.email || '', at: new Date() };
    if (ticket.status === 'open') ticket.status = 'in_progress';
    ticket.clientUnread = true;
    ticket.lastActivityAt = new Date();
    await ticket.save();
    Client.findOne({ clientId: ticket.clientId }).select('clientId fullName loginEmail').then((client) => {
      sendTicketReply({ ticket, client, text });
    }).catch(() => {});
    try {
      await Notification.create({ clientId: ticket.clientId, message: `Support replied to your ticket ${ticket.ticketNumber}.`, link: '/dashboard/tickets' });
    } catch { /* the reply is saved; a missing bell notification is not worth failing it */ }
    res.json(messageWindow((await withClientNames([ticket]))[0]));
  } catch (err) {
    console.error('[admin support-tickets reply POST]', err);
    res.status(500).json({ error: 'Failed to send the reply' });
  }
});

// POST /api/admin/support-tickets/:id/take -- this admin takes the ticket (or takes it over from someone else).
router.post('/support-tickets/:id/take', requireAdmin, async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: 'Ticket not found' });
    const ticket = await SupportTicket.findById(req.params.id);
    if (!ticket) return res.status(404).json({ error: 'Ticket not found' });
    const who = await Admin.findById(req.admin.adminId).select('name email');
    ticket.takenBy = { name: who?.name || who?.email || 'Admin', email: who?.email || '', at: new Date() };
    if (ticket.status === 'open') ticket.status = 'in_progress';
    await ticket.save();
    res.json(messageWindow((await withClientNames([ticket]))[0]));
  } catch (err) {
    console.error('[admin support-tickets take POST]', err);
    res.status(500).json({ error: 'Failed to take the ticket' });
  }
});

// POST /api/admin/support-tickets/:id/assign { email } -- give the ticket to a chosen admin or subadmin.
router.post('/support-tickets/:id/assign', requireAdmin, async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: 'Ticket not found' });
    const target = await Admin.findOne({ email: String(req.body.email || '').trim().toLowerCase() }).select('name email role');
    if (!target || target.role === 'employee') return res.status(400).json({ error: 'Choose an admin or subadmin account.' });
    const ticket = await SupportTicket.findById(req.params.id);
    if (!ticket) return res.status(404).json({ error: 'Ticket not found' });
    ticket.takenBy = { name: target.name || target.email, email: target.email, at: new Date() };
    if (ticket.status === 'open') ticket.status = 'in_progress';
    await ticket.save();
    res.json(messageWindow((await withClientNames([ticket]))[0]));
  } catch (err) {
    console.error('[admin support-tickets assign POST]', err);
    res.status(500).json({ error: 'Failed to assign the ticket' });
  }
});

// POST /api/admin/support-tickets/:id/release -- hand the ticket back (nobody has it).
router.post('/support-tickets/:id/release', requireAdmin, async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: 'Ticket not found' });
    const ticket = await SupportTicket.findById(req.params.id);
    if (!ticket) return res.status(404).json({ error: 'Ticket not found' });
    ticket.takenBy = { name: '', email: '', at: null };
    await ticket.save();
    res.json(messageWindow((await withClientNames([ticket]))[0]));
  } catch (err) {
    console.error('[admin support-tickets release POST]', err);
    res.status(500).json({ error: 'Failed to release the ticket' });
  }
});

// PATCH /api/admin/support-tickets/:id/status { status }
router.patch('/support-tickets/:id/status', requireAdmin, async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: 'Ticket not found' });
    const status = req.body.status;
    if (!SUPPORT_STATUSES.includes(status)) return res.status(400).json({ error: 'Invalid status' });
    const ticket = await SupportTicket.findById(req.params.id);
    if (!ticket) return res.status(404).json({ error: 'Ticket not found' });
    ticket.status = status;
    if (status !== 'open' && !ticket.takenBy?.email) {
      const who = await Admin.findById(req.admin.adminId).select('name email');
      ticket.takenBy = { name: who?.name || who?.email || 'Admin', email: who?.email || '', at: new Date() };
    }
    ticket.resolvedAt = status === 'resolved' ? new Date() : null;
    ticket.lastActivityAt = new Date();
    if (status === 'resolved') ticket.clientUnread = true;
    await ticket.save();
    if (status === 'resolved') {
      Client.findOne({ clientId: ticket.clientId }).select('clientId fullName loginEmail').then((client) => {
        sendTicketResolved({ ticket, client });
      }).catch(() => {});
      try {
        await Notification.create({ clientId: ticket.clientId, message: `Your ticket ${ticket.ticketNumber} was marked resolved.`, link: '/dashboard/tickets' });
      } catch { /* see above */ }
    }
    res.json(messageWindow((await withClientNames([ticket]))[0]));
  } catch (err) {
    console.error('[admin support-tickets status PATCH]', err);
    res.status(500).json({ error: 'Failed to update the ticket' });
  }
});

// DELETE /api/admin/card-tickets/:id
router.delete('/card-tickets/:id', requireAdmin, async (req, res) => {
  const ticket = await CardTicket.findByIdAndDelete(req.params.id);
  if (!ticket) return res.status(404).json({ error: 'Ticket not found' });
  res.json({ ok: true });
});

// GET /api/admin/ar-layout -- the DEFAULT AR layout template, used as the
// starting point for any client who hasn't customized their own (clients
// now set their own arrangement from their dashboard). Creates the
// default document on first access if none exists yet.
router.get('/ar-layout', requireAdmin, async (req, res) => {
  try {
    let layout = await ArLayout.findOne({ key: 'global' });
    if (!layout) layout = await ArLayout.create({ key: 'global' });
    res.json(layout);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/admin/ar-layout -- save new positions from the drag-and-drop
// editor. Each field is optional so the editor can send only what
// actually moved.
router.put('/ar-layout', requireAdmin, async (req, res) => {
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
      customElements,
    } = req.body || {};
    const updates = { updatedBy: req.admin?.email || 'unknown' };
    if (qr) updates.qr = qr;
    if (video) updates.video = video;
    if (contact) updates.contact = contact;
    if (portfolio) updates.portfolio = portfolio;
    if (social) updates.social = social;
    if (huntsworld) updates.huntsworld = huntsworld;
    if (model) updates.model = model;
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
    // -- a whole-map replace, same as every other field here being
    // "whatever the editor actually sent," not a per-key merge.
    if (customElements && typeof customElements === 'object') updates.customElements = customElements;

    const layout = await ArLayout.findOneAndUpdate(
      { key: 'global' },
      { $set: updates },
      { new: true, upsert: true }
    );
    res.json(layout);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/admin/magic-layout -- the DEFAULT arrangement for Magic
// Business Card's floating components, used as the starting point for any
// client who hasn't customized their own (see utils/magicLayout.js and
// models/MagicLayoutDefault.js). Same "create on first access" pattern as
// GET /api/admin/ar-layout above -- true singleton, no key/clientId filter
// needed here since this collection never holds anything else.
router.get('/magic-layout', requireAdmin, async (req, res) => {
  try {
    const layout = await getGlobalMagicLayoutDefault();
    res.json(layout);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/admin/magic-layout -- save new positions from the admin's
// drag-and-drop editor. Each field is optional so the editor can send
// only what actually changed, same convention PUT /api/admin/ar-layout
// above already uses.
router.put('/magic-layout', requireAdmin, async (req, res) => {
  try {
    const { contact, portfolio, social, huntsworld, customElements } = req.body || {};
    const updates = { updatedBy: req.admin?.email || 'unknown' };
    if (contact) updates.contact = contact;
    if (portfolio) updates.portfolio = portfolio;
    if (social) updates.social = social;
    if (huntsworld) updates.huntsworld = huntsworld;
    // Positions for Magic-flagged attributes (see AttributeDefinition.magicComponent)
    // -- a whole-map replace, same as every other field here being
    // "whatever the editor actually sent," not a per-key merge.
    if (customElements && typeof customElements === 'object') updates.customElements = customElements;

    const layout = await MagicLayoutDefault.findOneAndUpdate({}, { $set: updates }, { new: true, upsert: true });
    res.json(layout);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/admin/ar-icons -- current logo per attribute, if any.
router.get('/ar-icons', requireAdmin, async (req, res) => {
  try {
    let icons = await ArIcon.findOne({ key: 'global' });
    if (!icons) icons = await ArIcon.create({ key: 'global' });
    res.json(mergeArIcons(icons));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/admin/ar-icons/:key -- upload/replace the logo for one
// attribute. Removes the previous file for that key first, if any, so
// re-uploads don't pile up orphaned images on disk.
router.post('/ar-icons/:key', requireAdmin, uploadArIcon.single('icon'), async (req, res) => {
  try {
    const { key } = req.params;
    const validKeys = await getValidArIconKeys();
    if (!validKeys.has(key)) {
      return res.status(400).json({ error: `Unknown attribute "${key}"` });
    }
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });

    const icons = (await ArIcon.findOne({ key: 'global' })) || new ArIcon({ key: 'global' });
    const previousUrl = icons.sectionIcons.get(key) || icons[key];
    icons.sectionIcons.set(key, `${process.env.BACKEND_URL}/uploads/ar-icons/${req.file.filename}`);
    icons.updatedBy = req.admin?.email || 'unknown';
    await icons.save();

    if (previousUrl) {
      const previousPath = path.join(AR_ICONS_DIR, path.basename(previousUrl));
      fs.unlink(previousPath, () => {}); // best-effort -- a leftover orphaned file isn't worth failing the request over
    }

    res.json(mergeArIcons(icons));
  } catch (err) {
    const message = err.code === 'LIMIT_FILE_SIZE' ? 'File is too large -- max 2MB.' : err.message;
    res.status(400).json({ error: message });
  }
});

// DELETE /api/admin/ar-icons/:key -- revert that attribute back to its
// plain colored text pill.
router.delete('/ar-icons/:key', requireAdmin, async (req, res) => {
  try {
    const { key } = req.params;
    const validKeys = await getValidArIconKeys();
    if (!validKeys.has(key)) {
      return res.status(400).json({ error: `Unknown attribute "${key}"` });
    }
    const icons = await ArIcon.findOne({ key: 'global' });
    const previousUrl = icons?.sectionIcons?.get(key) || icons?.[key];
    if (previousUrl) {
      const previousPath = path.join(AR_ICONS_DIR, path.basename(previousUrl));
      fs.unlink(previousPath, () => {});
      icons.sectionIcons.delete(key);
      // Also clear the legacy named field, if this key is one of the
      // original five and still had a value stored there.
      if (['video', 'contact', 'portfolio', 'social', 'huntsworld'].includes(key)) icons[key] = undefined;
      icons.updatedBy = req.admin?.email || 'unknown';
      await icons.save();
    }
    res.json(mergeArIcons(icons));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---------------------------------------------------------------------
// Magic Art -- a collection of admin-managed "packs" (target image +
// overlay video each), see MagicArt.js. Consumed publicly via
// GET /api/public/magic-art (array, complete packs only) and scanned
// client-side via mind-ar-js on the client dashboard's Magic Camera page.
// "Art 1"/"Art 2"/etc. in the admin UI are just list position, not
// stored -- ordering is createdAt ascending.
// ---------------------------------------------------------------------
const MAGIC_ART_DIR = path.join(__dirname, '..', 'uploads', 'magic-art');
fs.mkdirSync(MAGIC_ART_DIR, { recursive: true });
const magicArtStorage = multer.diskStorage({
  destination: MAGIC_ART_DIR,
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname) || '';
    cb(null, `${crypto.randomBytes(8).toString('hex')}${ext}`);
  },
});
const magicArtImageUpload = multer({
  storage: magicArtStorage,
  limits: { fileSize: 50 * 1024 * 1024 }, // 50MB -- admin's crop tool already resizes before upload, but a real photo can still be large
  fileFilter: (req, file, cb) => {
    if (!THEME_MIME_TYPES.includes(file.mimetype)) {
      return cb(new Error('Only JPEG, PNG, or WEBP images are allowed'));
    }
    cb(null, true);
  },
});
// Same video mimetypes/limit as profile.js's arBannerUpload -- always a
// video here (unlike arBannerUpload's video-OR-image slot), so the filter
// only accepts video mimetypes, no image fallback.
const MAGIC_ART_VIDEO_MIME_TYPES = ['video/mp4', 'video/quicktime'];
const magicArtVideoUpload = multer({
  storage: magicArtStorage,
  limits: { fileSize: 80 * 1024 * 1024 }, // 80MB
  fileFilter: (req, file, cb) => {
    if (!MAGIC_ART_VIDEO_MIME_TYPES.includes(file.mimetype)) {
      return cb(new Error('Only MP4 or MOV videos are allowed'));
    }
    cb(null, true);
  },
});
// .glb/.fbx gated on file EXTENSION, not mimetype -- browsers/OSes don't
// report a consistent mimetype for 3D model files, same reasoning as
// the per-client magicCardModelUpload this mirrors.
const MAGIC_ART_MODEL_EXTENSIONS = ['.glb', '.fbx'];
const magicArtModelUpload = multer({
  storage: magicArtStorage,
  limits: { fileSize: 50 * 1024 * 1024 }, // 50MB
  fileFilter: (req, file, cb) => {
    if (!MAGIC_ART_MODEL_EXTENSIONS.includes(path.extname(file.originalname).toLowerCase())) {
      return cb(new Error('Only .glb or .fbx 3D model files are allowed'));
    }
    cb(null, true);
  },
});

function serializeMagicArt(doc) {
  return {
    _id: doc._id,
    name: doc.name,
    description: doc.description,
    imageUrl: doc.imageUrl,
    imageWidth: doc.imageWidth,
    imageHeight: doc.imageHeight,
    priceAmount: doc.priceAmount,
    discountPriceAmount: doc.discountPriceAmount,
    weightGrams: doc.weightGrams,
    modelUrl: doc.modelUrl,
    modelType: doc.modelType,
    ...serializePack(doc),
    overlays: (doc.overlays || []).map((o) => ({
      _id: o._id,
      label: o.label,
      videoUrl: o.videoUrl,
      videoCropX: o.videoCropX,
      videoCropY: o.videoCropY,
      videoCropWidth: o.videoCropWidth,
      videoCropHeight: o.videoCropHeight,
      x: o.x,
      y: o.y,
      width: o.width,
      height: o.height,
    })),
    active: doc.active,
    updatedBy: doc.updatedBy,
  };
}

// GET /api/admin/magic-art -- every pack, oldest first ("Art 1" = index 0).
router.get('/magic-art', requireAdmin, async (req, res) => {
  try {
    const docs = await MagicArt.find({}).sort({ createdAt: 1 });
    res.json(docs.map(serializeMagicArt));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/admin/magic-art -- create one new empty pack ("+ Add Art").
router.post('/magic-art', requireAdmin, async (req, res) => {
  try {
    const doc = await MagicArt.create({ updatedBy: req.admin?.email || 'unknown' });
    res.status(201).json(serializeMagicArt(doc));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PATCH /api/admin/magic-art/:id -- update a pack's name/description.
// Overlay-specific edits (position, crop, label) go through the overlay
// sub-routes below instead.
router.patch('/magic-art/:id', requireAdmin, async (req, res) => {
  try {
    const doc = await MagicArt.findById(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Not found' });
    if (req.body.name !== undefined) doc.name = req.body.name;
    if (req.body.description !== undefined) doc.description = req.body.description;
    if (req.body.priceAmount !== undefined) {
      doc.priceAmount = req.body.priceAmount === '' || req.body.priceAmount === null ? null : Number(req.body.priceAmount);
    }
    if (req.body.discountPriceAmount !== undefined) {
      doc.discountPriceAmount = req.body.discountPriceAmount === '' || req.body.discountPriceAmount === null ? null : Number(req.body.discountPriceAmount);
    }
    if (req.body.weightGrams !== undefined) {
      const grams = Number(req.body.weightGrams);
      if (!Number.isFinite(grams) || grams <= 0) {
        return res.status(400).json({ error: 'weightGrams must be a positive number' });
      }
      doc.weightGrams = grams;
    }
    const packError = applyPackFields(doc, req.body);
    if (packError) return res.status(400).json({ error: packError });
    doc.updatedBy = req.admin?.email || 'unknown';
    await doc.save();
    res.json(serializeMagicArt(doc));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/admin/magic-art/:id/activate -- add this pack to the set the
// client dashboard's Magic Camera scans. NOT exclusive -- several packs
// can be active at once; Magic Camera auto-detects which one it's
// pointed at (mind-ar tracks against every registered target by
// default, see MagicCamera.jsx's own comment for the confirmation).
// Requires a name, an image, at least one overlay clip, and every
// existing overlay to have its own video -- same gate as Street Art's.
router.post('/magic-art/:id/activate', requireAdmin, async (req, res) => {
  try {
    const doc = await MagicArt.findById(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Not found' });
    const hasIncompleteOverlay = (doc.overlays || []).some((o) => !o.videoUrl);
    if (!doc.name?.trim() || !doc.imageUrl || !doc.overlays?.length || hasIncompleteOverlay) {
      return res.status(400).json({ error: 'This pack needs a name, an image, and at least one overlay clip -- every overlay must have a video before activating.' });
    }
    doc.active = true;
    doc.updatedBy = req.admin?.email || 'unknown';
    await doc.save();
    const docs = await MagicArt.find({}).sort({ createdAt: 1 });
    res.json(docs.map(serializeMagicArt));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/admin/magic-art/:id/deactivate -- remove this pack from the
// active set (it stops being scanned, but the pack itself and its files
// are untouched).
router.post('/magic-art/:id/deactivate', requireAdmin, async (req, res) => {
  try {
    const doc = await MagicArt.findById(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Not found' });
    doc.active = false;
    doc.updatedBy = req.admin?.email || 'unknown';
    await doc.save();
    const docs = await MagicArt.find({}).sort({ createdAt: 1 });
    res.json(docs.map(serializeMagicArt));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/admin/magic-art/:id -- remove a whole pack (image + every
// overlay's video file + the 3D model file, if any + the doc).
router.delete('/magic-art/:id', requireAdmin, async (req, res) => {
  try {
    const doc = await MagicArt.findById(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Not found' });
    if (doc.imageUrl) fs.unlink(path.join(MAGIC_ART_DIR, path.basename(doc.imageUrl)), () => {});
    if (doc.modelUrl) fs.unlink(path.join(MAGIC_ART_DIR, path.basename(doc.modelUrl)), () => {});
    for (const o of doc.overlays || []) {
      if (o.videoUrl) fs.unlink(path.join(MAGIC_ART_DIR, path.basename(o.videoUrl)), () => {});
    }
    await doc.deleteOne();
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/admin/magic-art/:id/image -- upload/replace one pack's target
// image. `width`/`height` are the dimensions the admin's crop tool already
// resized to client-side. Removes the previous file first, if any, so
// re-uploads don't pile up orphaned files on disk.
router.post('/magic-art/:id/image', requireAdmin, magicArtImageUpload.single('image'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
    const doc = await MagicArt.findById(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Not found' });
    const previousUrl = doc.imageUrl;
    doc.imageUrl = `${process.env.BACKEND_URL}/uploads/magic-art/${req.file.filename}`;
    doc.imageWidth = Number(req.body.width) || undefined;
    doc.imageHeight = Number(req.body.height) || undefined;
    doc.updatedBy = req.admin?.email || 'unknown';
    await doc.save();
    if (previousUrl) {
      fs.unlink(path.join(MAGIC_ART_DIR, path.basename(previousUrl)), () => {});
    }
    res.json(serializeMagicArt(doc));
  } catch (err) {
    const message = err.code === 'LIMIT_FILE_SIZE' ? 'File is too large -- max 50MB.' : err.message;
    res.status(400).json({ error: message });
  }
});

// DELETE /api/admin/magic-art/:id/image -- clear just the image (the pack
// and its overlays stay put, but obviously can't be activated without one).
router.delete('/magic-art/:id/image', requireAdmin, async (req, res) => {
  try {
    const doc = await MagicArt.findById(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Not found' });
    if (doc.imageUrl) fs.unlink(path.join(MAGIC_ART_DIR, path.basename(doc.imageUrl)), () => {});
    doc.imageUrl = undefined;
    doc.imageWidth = undefined;
    doc.imageHeight = undefined;
    doc.updatedBy = req.admin?.email || 'unknown';
    await doc.save();
    res.json(serializeMagicArt(doc));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/admin/magic-art/:id/model -- optional 3D model shown
// ANCHORED above the tracked image in Magic Camera, additive to (not a
// replacement for) the overlay video(s) -- see the field's own comment
// in models/MagicArt.js.
router.post('/magic-art/:id/model', requireAdmin, magicArtModelUpload.single('model'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
    const doc = await MagicArt.findById(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Not found' });
    const previousUrl = doc.modelUrl;
    doc.modelUrl = `${process.env.BACKEND_URL}/uploads/magic-art/${req.file.filename}`;
    doc.modelType = path.extname(req.file.originalname).toLowerCase() === '.fbx' ? 'fbx' : 'glb';
    doc.updatedBy = req.admin?.email || 'unknown';
    await doc.save();
    if (previousUrl) {
      fs.unlink(path.join(MAGIC_ART_DIR, path.basename(previousUrl)), () => {});
    }
    res.json(serializeMagicArt(doc));
  } catch (err) {
    const message = err.code === 'LIMIT_FILE_SIZE' ? 'File is too large -- max 50MB.' : err.message;
    res.status(400).json({ error: message });
  }
});

// DELETE /api/admin/magic-art/:id/model
router.delete('/magic-art/:id/model', requireAdmin, async (req, res) => {
  try {
    const doc = await MagicArt.findById(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Not found' });
    if (doc.modelUrl) fs.unlink(path.join(MAGIC_ART_DIR, path.basename(doc.modelUrl)), () => {});
    doc.modelUrl = undefined;
    doc.modelType = undefined;
    doc.updatedBy = req.admin?.email || 'unknown';
    await doc.save();
    res.json(serializeMagicArt(doc));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/admin/magic-art/:id/overlays -- add one new overlay clip
// (default full-image box, no video yet).
router.post('/magic-art/:id/overlays', requireAdmin, async (req, res) => {
  try {
    const doc = await MagicArt.findById(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Not found' });
    doc.overlays.push({ label: req.body.label || `Clip ${doc.overlays.length + 1}` });
    doc.updatedBy = req.admin?.email || 'unknown';
    await doc.save();
    res.json(serializeMagicArt(doc));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PATCH /api/admin/magic-art/:id/overlays/:overlayId -- update one
// overlay's label and/or position/size (x/y/width/height, dragged in the
// admin's positioning canvas), and/or its video crop (videoCropX/Y/
// Width/Height -- MagicArt.jsx's "Edit crop" flow re-crops an ALREADY-
// uploaded video without re-uploading the file, see that page's own
// handleConfirmCrop 'video-edit' branch).
router.patch('/magic-art/:id/overlays/:overlayId', requireAdmin, async (req, res) => {
  try {
    const doc = await MagicArt.findById(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Not found' });
    const overlay = doc.overlays.id(req.params.overlayId);
    if (!overlay) return res.status(404).json({ error: 'Overlay not found' });
    for (const field of ['label', 'x', 'y', 'width', 'height', 'videoCropX', 'videoCropY', 'videoCropWidth', 'videoCropHeight']) {
      if (req.body[field] !== undefined) overlay[field] = req.body[field];
    }
    doc.updatedBy = req.admin?.email || 'unknown';
    await doc.save();
    res.json(serializeMagicArt(doc));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/admin/magic-art/:id/overlays/:overlayId -- remove one
// overlay clip (its video file + the sub-document).
router.delete('/magic-art/:id/overlays/:overlayId', requireAdmin, async (req, res) => {
  try {
    const doc = await MagicArt.findById(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Not found' });
    const overlay = doc.overlays.id(req.params.overlayId);
    if (!overlay) return res.status(404).json({ error: 'Overlay not found' });
    if (overlay.videoUrl) fs.unlink(path.join(MAGIC_ART_DIR, path.basename(overlay.videoUrl)), () => {});
    overlay.deleteOne();
    doc.updatedBy = req.admin?.email || 'unknown';
    await doc.save();
    res.json(serializeMagicArt(doc));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/admin/magic-art/:id/overlays/:overlayId/video -- upload/replace
// one overlay clip's video. cropX/cropY/cropWidth/cropHeight (fractional
// 0-1) describe a display-only crop -- the file itself is stored exactly
// as uploaded.
router.post('/magic-art/:id/overlays/:overlayId/video', requireAdmin, magicArtVideoUpload.single('video'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
    const doc = await MagicArt.findById(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Not found' });
    const overlay = doc.overlays.id(req.params.overlayId);
    if (!overlay) return res.status(404).json({ error: 'Overlay not found' });
    const previousUrl = overlay.videoUrl;
    overlay.videoUrl = `${process.env.BACKEND_URL}/uploads/magic-art/${req.file.filename}`;
    overlay.videoCropX = Number(req.body.cropX) || 0;
    overlay.videoCropY = Number(req.body.cropY) || 0;
    overlay.videoCropWidth = Number(req.body.cropWidth) || 1;
    overlay.videoCropHeight = Number(req.body.cropHeight) || 1;
    doc.updatedBy = req.admin?.email || 'unknown';
    await doc.save();
    if (previousUrl) {
      fs.unlink(path.join(MAGIC_ART_DIR, path.basename(previousUrl)), () => {});
    }
    res.json(serializeMagicArt(doc));
  } catch (err) {
    const message = err.code === 'LIMIT_FILE_SIZE' ? 'File is too large -- max 80MB.' : err.message;
    res.status(400).json({ error: message });
  }
});

// ---------------------------------------------------------------------
// Street Art -- a separate, isolated admin-only feature (does NOT touch AR
// QR/ArLayout, Magic Business Card, or Magic Art anywhere in this block).
// Real-world wall art/mural photos, each with one or more positioned
// overlay video clips (a mural can need more than one -- e.g. each wing of
// a painted wings mural animates independently), see StreetArt.js.
// Deliberately has NO public listing route anywhere -- unlike Magic Art's
// public gallery, a street art piece is only ever discoverable by scanning
// the physical wall art itself. Client-side scan consumption is a
// follow-up step, not built yet.
// ---------------------------------------------------------------------
const STREET_ART_DIR = path.join(__dirname, '..', 'uploads', 'street-art');
fs.mkdirSync(STREET_ART_DIR, { recursive: true });
const streetArtStorage = multer.diskStorage({
  destination: STREET_ART_DIR,
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname) || '';
    cb(null, `${crypto.randomBytes(8).toString('hex')}${ext}`);
  },
});
const streetArtImageUpload = multer({
  storage: streetArtStorage,
  limits: { fileSize: 50 * 1024 * 1024 }, // 50MB
  fileFilter: (req, file, cb) => {
    if (!THEME_MIME_TYPES.includes(file.mimetype)) {
      return cb(new Error('Only JPEG, PNG, or WEBP images are allowed'));
    }
    cb(null, true);
  },
});
// Same video mimetypes as Magic Art's overlay video upload.
const STREET_ART_VIDEO_MIME_TYPES = ['video/mp4', 'video/quicktime'];
const streetArtVideoUpload = multer({
  storage: streetArtStorage,
  limits: { fileSize: 80 * 1024 * 1024 }, // 80MB
  fileFilter: (req, file, cb) => {
    if (!STREET_ART_VIDEO_MIME_TYPES.includes(file.mimetype)) {
      return cb(new Error('Only MP4 or MOV videos are allowed'));
    }
    cb(null, true);
  },
});

function serializeStreetArt(doc) {
  return {
    _id: doc._id,
    name: doc.name,
    description: doc.description,
    location: doc.location,
    mapUrl: doc.mapUrl || '',
    imageUrl: doc.imageUrl,
    imageWidth: doc.imageWidth,
    imageHeight: doc.imageHeight,
    priceAmount: doc.priceAmount,
    discountPriceAmount: doc.discountPriceAmount,
    weightGrams: doc.weightGrams,
    ...serializePack(doc),
    overlays: (doc.overlays || []).map((o) => ({
      _id: o._id,
      label: o.label,
      videoUrl: o.videoUrl,
      videoCropX: o.videoCropX,
      videoCropY: o.videoCropY,
      videoCropWidth: o.videoCropWidth,
      videoCropHeight: o.videoCropHeight,
      x: o.x,
      y: o.y,
      width: o.width,
      height: o.height,
    })),
    active: doc.active,
    updatedBy: doc.updatedBy,
  };
}

// GET /api/admin/street-art -- every piece, oldest first.
router.get('/street-art', requireAdmin, async (req, res) => {
  try {
    const docs = await StreetArt.find({}).sort({ createdAt: 1 });
    res.json(docs.map(serializeStreetArt));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/admin/street-art -- create one new empty piece ("+ Add Street Art").
router.post('/street-art', requireAdmin, async (req, res) => {
  try {
    const doc = await StreetArt.create({ updatedBy: req.admin?.email || 'unknown' });
    res.status(201).json(serializeStreetArt(doc));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PATCH /api/admin/street-art/:id -- update a piece's name/description/location.
router.patch('/street-art/:id', requireAdmin, async (req, res) => {
  try {
    const doc = await StreetArt.findById(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Not found' });
    if (req.body.name !== undefined) doc.name = req.body.name;
    if (req.body.description !== undefined) doc.description = req.body.description;
    if (req.body.location !== undefined) doc.location = req.body.location;
    if (req.body.mapUrl !== undefined) {
      const mapUrl = String(req.body.mapUrl || '').trim();
      if (mapUrl && !/^https?:\/\//i.test(mapUrl)) return res.status(400).json({ error: 'The map link must start with http:// or https://' });
      doc.mapUrl = mapUrl;
    }
    // Street Art is not sold any more, so the price, weight and pack fields are no longer edited here.
    doc.updatedBy = req.admin?.email || 'unknown';
    await doc.save();
    res.json(serializeStreetArt(doc));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/admin/street-art/:id/activate -- requires a name, an image, at
// least one overlay clip, and every existing overlay to have its own video
// (a half-positioned overlay with no video would just be a dead zone).
router.post('/street-art/:id/activate', requireAdmin, async (req, res) => {
  try {
    const doc = await StreetArt.findById(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Not found' });
    const hasIncompleteOverlay = (doc.overlays || []).some((o) => !o.videoUrl);
    if (!doc.name?.trim() || !doc.imageUrl || !doc.overlays?.length || hasIncompleteOverlay) {
      return res.status(400).json({ error: 'This piece needs a name, an image, and at least one overlay clip -- every overlay must have a video before activating.' });
    }
    doc.active = true;
    doc.updatedBy = req.admin?.email || 'unknown';
    await doc.save();
    const docs = await StreetArt.find({}).sort({ createdAt: 1 });
    res.json(docs.map(serializeStreetArt));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/admin/street-art/:id/deactivate
router.post('/street-art/:id/deactivate', requireAdmin, async (req, res) => {
  try {
    const doc = await StreetArt.findById(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Not found' });
    doc.active = false;
    doc.updatedBy = req.admin?.email || 'unknown';
    await doc.save();
    const docs = await StreetArt.find({}).sort({ createdAt: 1 });
    res.json(docs.map(serializeStreetArt));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/admin/street-art/:id -- remove a whole piece (base image +
// every overlay's video file + the doc).
router.delete('/street-art/:id', requireAdmin, async (req, res) => {
  try {
    const doc = await StreetArt.findById(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Not found' });
    if (doc.imageUrl) fs.unlink(path.join(STREET_ART_DIR, path.basename(doc.imageUrl)), () => {});
    for (const o of doc.overlays || []) {
      if (o.videoUrl) fs.unlink(path.join(STREET_ART_DIR, path.basename(o.videoUrl)), () => {});
    }
    await doc.deleteOne();
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/admin/street-art/:id/image -- upload/replace the base mural
// photo. Unlike Magic Art, no fixed crop aspect -- kept as whatever shape
// the real wall photo is, since the overlay boxes below are positioned
// against its actual dimensions. `width`/`height` are the client's own
// (possibly downscaled) pixel size.
router.post('/street-art/:id/image', requireAdmin, streetArtImageUpload.single('image'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
    const doc = await StreetArt.findById(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Not found' });
    const previousUrl = doc.imageUrl;
    doc.imageUrl = `${process.env.BACKEND_URL}/uploads/street-art/${req.file.filename}`;
    doc.imageWidth = Number(req.body.width) || undefined;
    doc.imageHeight = Number(req.body.height) || undefined;
    doc.updatedBy = req.admin?.email || 'unknown';
    await doc.save();
    if (previousUrl) {
      fs.unlink(path.join(STREET_ART_DIR, path.basename(previousUrl)), () => {});
    }
    res.json(serializeStreetArt(doc));
  } catch (err) {
    const message = err.code === 'LIMIT_FILE_SIZE' ? 'File is too large -- max 50MB.' : err.message;
    res.status(400).json({ error: message });
  }
});

// DELETE /api/admin/street-art/:id/image -- clear just the base photo (the
// piece and its overlays stay put, but obviously can't be activated
// without one).
router.delete('/street-art/:id/image', requireAdmin, async (req, res) => {
  try {
    const doc = await StreetArt.findById(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Not found' });
    if (doc.imageUrl) fs.unlink(path.join(STREET_ART_DIR, path.basename(doc.imageUrl)), () => {});
    doc.imageUrl = undefined;
    doc.imageWidth = undefined;
    doc.imageHeight = undefined;
    doc.updatedBy = req.admin?.email || 'unknown';
    await doc.save();
    res.json(serializeStreetArt(doc));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/admin/street-art/:id/overlays -- add one new overlay clip
// (default centered box, no video yet) -- e.g. "+ Add overlay" per wing.
router.post('/street-art/:id/overlays', requireAdmin, async (req, res) => {
  try {
    const doc = await StreetArt.findById(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Not found' });
    doc.overlays.push({ label: req.body.label || `Clip ${doc.overlays.length + 1}` });
    doc.updatedBy = req.admin?.email || 'unknown';
    await doc.save();
    res.json(serializeStreetArt(doc));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PATCH /api/admin/street-art/:id/overlays/:overlayId -- update one
// overlay's label and/or position/size (x/y/width/height, dragged in the
// admin's positioning canvas).
router.patch('/street-art/:id/overlays/:overlayId', requireAdmin, async (req, res) => {
  try {
    const doc = await StreetArt.findById(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Not found' });
    const overlay = doc.overlays.id(req.params.overlayId);
    if (!overlay) return res.status(404).json({ error: 'Overlay not found' });
    for (const field of ['label', 'x', 'y', 'width', 'height']) {
      if (req.body[field] !== undefined) overlay[field] = req.body[field];
    }
    doc.updatedBy = req.admin?.email || 'unknown';
    await doc.save();
    res.json(serializeStreetArt(doc));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/admin/street-art/:id/overlays/:overlayId -- remove one
// overlay clip (its video file + the sub-document).
router.delete('/street-art/:id/overlays/:overlayId', requireAdmin, async (req, res) => {
  try {
    const doc = await StreetArt.findById(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Not found' });
    const overlay = doc.overlays.id(req.params.overlayId);
    if (!overlay) return res.status(404).json({ error: 'Overlay not found' });
    if (overlay.videoUrl) fs.unlink(path.join(STREET_ART_DIR, path.basename(overlay.videoUrl)), () => {});
    overlay.deleteOne();
    doc.updatedBy = req.admin?.email || 'unknown';
    await doc.save();
    res.json(serializeStreetArt(doc));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/admin/street-art/:id/overlays/:overlayId/video -- upload/replace
// one overlay clip's video. cropX/cropY/cropWidth/cropHeight (fractional
// 0-1) describe a display-only crop, same shape as Magic Art's video
// upload -- the file itself is stored exactly as uploaded.
router.post('/street-art/:id/overlays/:overlayId/video', requireAdmin, streetArtVideoUpload.single('video'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
    const doc = await StreetArt.findById(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Not found' });
    const overlay = doc.overlays.id(req.params.overlayId);
    if (!overlay) return res.status(404).json({ error: 'Overlay not found' });
    const previousUrl = overlay.videoUrl;
    overlay.videoUrl = `${process.env.BACKEND_URL}/uploads/street-art/${req.file.filename}`;
    overlay.videoCropX = Number(req.body.cropX) || 0;
    overlay.videoCropY = Number(req.body.cropY) || 0;
    overlay.videoCropWidth = Number(req.body.cropWidth) || 1;
    overlay.videoCropHeight = Number(req.body.cropHeight) || 1;
    doc.updatedBy = req.admin?.email || 'unknown';
    await doc.save();
    if (previousUrl) {
      fs.unlink(path.join(STREET_ART_DIR, path.basename(previousUrl)), () => {});
    }
    res.json(serializeStreetArt(doc));
  } catch (err) {
    const message = err.code === 'LIMIT_FILE_SIZE' ? 'File is too large -- max 80MB.' : err.message;
    res.status(400).json({ error: message });
  }
});

// ---------------------------------------------------------------------
// Magic Business Card -- one personal AR image+video pair PER CLIENT
// (unlike Magic Art's shared gallery above), see MagicBusinessCard.js.
// Admin-curated: only this route block ever writes it. Consumed by the
// client themselves via GET /api/profile/magic-card (client-app's
// MagicBusinessCard.jsx dashboard page, read-only there).
// ---------------------------------------------------------------------
const MAGIC_CARD_DIR = path.join(__dirname, '..', 'uploads', 'magic-cards');
fs.mkdirSync(MAGIC_CARD_DIR, { recursive: true });
const magicCardStorage = multer.diskStorage({
  destination: MAGIC_CARD_DIR,
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname) || '';
    cb(null, `${crypto.randomBytes(8).toString('hex')}${ext}`);
  },
});
const magicCardImageUpload = multer({
  storage: magicCardStorage,
  limits: { fileSize: 50 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (!THEME_MIME_TYPES.includes(file.mimetype)) {
      return cb(new Error('Only JPEG, PNG, or WEBP images are allowed'));
    }
    cb(null, true);
  },
});
const magicCardVideoUpload = multer({
  storage: magicCardStorage,
  limits: { fileSize: 80 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (!MAGIC_ART_VIDEO_MIME_TYPES.includes(file.mimetype)) {
      return cb(new Error('Only MP4 or MOV videos are allowed'));
    }
    cb(null, true);
  },
});
const magicCardAudioUpload = multer({
  storage: magicCardStorage,
  limits: { fileSize: 20 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (!['audio/mpeg', 'audio/wav', 'audio/mp3', 'audio/x-wav'].includes(file.mimetype)) {
      return cb(new Error('Only MP3 or WAV audio is allowed'));
    }
    cb(null, true);
  },
});
// .glb/.fbx gated on file EXTENSION, not mimetype -- browsers/OSes don't
// report a consistent mimetype for 3D model files, same reasoning as
// routes/profile.js's own MODEL_EXTENSIONS-gated arModelUpload.
const MAGIC_CARD_MODEL_EXTENSIONS = ['.glb', '.fbx'];
const magicCardModelUpload = multer({
  storage: magicCardStorage,
  limits: { fileSize: 50 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (!MAGIC_CARD_MODEL_EXTENSIONS.includes(path.extname(file.originalname).toLowerCase())) {
      return cb(new Error('Only .glb or .fbx 3D model files are allowed'));
    }
    cb(null, true);
  },
});
// Async -- resolves the derived image (Custom Card's checkout design, or
// the purchased variant's own front image, see utils/cardVariant.js) the
// same way routes/profile.js's serializeMyMagicCard does, so admin's view
// of a card matches exactly what the client (and the live AR view) sees.
// `card` is the Card doc (cardType/cardVariantId) this doc belongs to.
async function serializeMagicCard(doc, card) {
  const resolved = card ? await resolveCardVariant(card) : null;
  const plan = card ? await CardPlan.findOne({ key: card.cardType }).select('isSpecialEdition') : null;
  let imageUrl = null;
  if (resolved?.requiresDesignUpload) {
    // Custom Card only -- a client- or admin-set image here takes
    // priority over the checkout design, same order routes/profile.js's
    // serializeMyMagicCard uses so admin's view matches the client's own.
    imageUrl = doc.imageUrl || null;
    if (!imageUrl) {
      const client = await Client.findOne({ clientId: doc.clientId }).select('customDesignFrontUrl');
      imageUrl = client?.customDesignFrontUrl || null;
    }
  } else if (resolved?.hasVariant) {
    imageUrl = resolved.frontImageUrl || doc.imageUrl || null; // doc.imageUrl here is admin's own override escape hatch
  } else {
    imageUrl = doc.imageUrl || null; // no resolvable variant -- admin-set fallback escape hatch
  }

  // Same override-escape-hatch priority as imageUrl above: this card's
  // OWN uploaded video/model wins when set, falling back to the shared
  // one on its plan variant (see CardPlan.js's own comment) otherwise --
  // lets a plan like Limited Edition upload its video/model ONCE and
  // have every client on it inherit it, without forcing a per-client
  // re-upload of the exact same file.
  const videoInherited = !doc.videoUrl && Boolean(resolved?.videoUrl);
  const modelInherited = !doc.modelUrl && Boolean(resolved?.modelUrl);
  const effectiveVideoUrl = doc.videoUrl || resolved?.videoUrl || null;
  const effectiveVideoCrop = doc.videoUrl
    ? { x: doc.videoCropX ?? 0, y: doc.videoCropY ?? 0, width: doc.videoCropWidth ?? 1, height: doc.videoCropHeight ?? 1 }
    : resolved?.videoCrop || { x: 0, y: 0, width: 1, height: 1 };

  // Visual-only fallback for the admin preview box -- NOT the same as
  // `imageUrl` above, and deliberately kept separate. `imageUrl` still
  // gates Upload/Download/"Set as active": a Custom Card client's plan
  // catalog example is generic marketing art, not their real purchased
  // design, so it must never silently become the file "Download card
  // (with QR)" produces. `displayImageUrl` exists purely so the preview
  // box shown here isn't a confusing blank/black square before any real
  // upload exists -- same fallback client-app's own dashboard hero
  // already shows (see profile.js's withPlanFlags).
  const imageInherited = !imageUrl && Boolean(resolved?.frontImageUrl);
  const displayImageUrl = imageUrl || resolved?.frontImageUrl || null;

  return {
    _id: doc._id,
    clientId: doc.clientId,
    cardNumber: doc.cardNumber,
    cardType: resolved?.shape || doc.cardType || null,
    available: Boolean(imageUrl),
    requiresDesignUpload: Boolean(resolved?.requiresDesignUpload),
    isSpecialEdition: Boolean(plan?.isSpecialEdition),
    imageUrl,
    displayImageUrl,
    imageInherited,
    imageWidth: doc.imageWidth,
    imageHeight: doc.imageHeight,
    videoUrl: effectiveVideoUrl,
    videoInherited,
    videoCropX: effectiveVideoCrop.x,
    videoCropY: effectiveVideoCrop.y,
    videoCropWidth: effectiveVideoCrop.width,
    videoCropHeight: effectiveVideoCrop.height,
    modelUrl: doc.modelUrl || resolved?.modelUrl || null,
    modelType: doc.modelUrl ? doc.modelType : resolved?.modelType || null,
    modelInherited,
    audioUrl: doc.audioUrl,
    qrX: doc.qrX ?? 82,
    qrY: doc.qrY ?? 82,
    active: doc.active,
    updatedBy: doc.updatedBy,
  };
}

// For a plan flagged isSpecialEdition ("Limited Edition"-style: every
// buyer gets the exact same fixed video/model, not an individually
// customized one), a per-client video/model upload from ClientDetail.jsx
// should land on the shared PLAN VARIANT itself -- the same subdocument
// Plans.jsx's own variant uploader writes to -- instead of a per-client
// override. That way editing from EITHER admin surface updates the one
// real shared value, and every other client on that same variant sees it
// too (not just the client whose page the edit was made from).
// Resolves to `card.cardVariantId`'s own variant when set; falls back to
// the plan's lone variant if it has exactly one and this card has none
// assigned yet (same fallback utils/cardVariant.js's resolveCardVariant
// uses). Returns null when no single variant can be determined (e.g.
// several variants on the plan, none assigned to this card) -- callers
// fall back to the normal per-client override in that case rather than
// guessing which variant to write to.
function resolveWritableVariant(plan, card) {
  if (!plan) return null;
  if (card.cardVariantId) return plan.variants.id(card.cardVariantId) || null;
  if (plan.variants.length === 1) return plan.variants[0];
  return null;
}

// One doc per (clientId, cardNumber) pair, implicitly created on first
// touch -- there's no separate "+ Add" step like Magic Art has, since
// every physical card gets exactly one (empty until admin uploads a
// video into it). Every route below upserts rather than 404ing on a
// missing doc.
async function findOrCreateMagicCard(clientId, cardNumber) {
  return MagicBusinessCard.findOneAndUpdate(
    { clientId, cardNumber },
    { $setOnInsert: { clientId, cardNumber } },
    { upsert: true, new: true }
  );
}

// Shared by every /clients/:clientId/magic-card* route below -- resolves
// which of that client's physical cards is being edited (query param for
// GET, body field for POST/DELETE, including multipart bodies since
// multer parses non-file fields into req.body too), defaulting to card
// #1, and loads the actual Card doc it refers to. Writes the 404 itself
// and returns null when that card doesn't exist.
async function loadAdminCard(req, res) {
  const cardNumber = Number(req.query.card ?? req.body?.cardNumber) || 1;
  const card = await Card.findOne({ clientId: req.params.clientId, cardNumber }).select('cardType cardVariantId');
  if (!card) {
    res.status(404).json({ error: 'Card not found' });
    return null;
  }
  return { cardNumber, card };
}

// GET /api/admin/clients/:clientId/magic-card?card=N
router.get('/clients/:clientId/magic-card', requireAdmin, async (req, res) => {
  try {
    const loaded = await loadAdminCard(req, res);
    if (!loaded) return;
    const doc = await findOrCreateMagicCard(req.params.clientId, loaded.cardNumber);
    res.json(await serializeMagicCard(doc, loaded.card));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /clients/:clientId/magic-card/card-type removed -- shape is
// derived from the card's own purchased variant now (see
// utils/cardVariant.js), never admin/client-settable.

// POST /api/admin/clients/:clientId/magic-card/activate -- requires a
// video AND a resolvable image (variant/checkout design/admin fallback --
// see serializeMagicCard), not a raw doc.imageUrl check anymore, since
// most cards never have their own uploaded image field populated at all.
router.post('/clients/:clientId/magic-card/activate', requireAdmin, async (req, res) => {
  try {
    const loaded = await loadAdminCard(req, res);
    if (!loaded) return;
    const doc = await findOrCreateMagicCard(req.params.clientId, loaded.cardNumber);
    const serialized = await serializeMagicCard(doc, loaded.card);
    // serialized.videoUrl (not doc.videoUrl) -- a plan variant's shared
    // video (see CardPlan.js) satisfies this too, same as a client's own
    // upload would, so a Limited-Edition-style client never needs a
    // redundant personal copy of the exact same file just to activate.
    // Checked -- and reported -- separately, not as one combined message:
    // the preview box can be playing a video just fine (from serialized.
    // videoUrl) while serialized.available is still false, because
    // available is gated on a REAL uploaded design (serialized.imageUrl),
    // not the plan's generic catalog example the preview falls back to
    // showing (see serialized.imageInherited) -- a combined "needs a
    // video AND a design" message read as confusing/wrong when the video
    // half was visibly already there.
    if (!serialized.videoUrl) {
      return res.status(400).json({ error: 'This card needs a video before it can be activated.' });
    }
    if (!serialized.available) {
      return res.status(400).json({
        error:
          "This card needs a real uploaded design before it can be activated -- the preview shown is just the plan's generic catalog example, not this client's actual design. Upload one in the Image section below.",
      });
    }
    doc.active = true;
    doc.updatedBy = req.admin?.email || 'unknown';
    await doc.save();
    res.json(await serializeMagicCard(doc, loaded.card));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/admin/clients/:clientId/magic-card/deactivate
router.post('/clients/:clientId/magic-card/deactivate', requireAdmin, async (req, res) => {
  try {
    const loaded = await loadAdminCard(req, res);
    if (!loaded) return;
    const doc = await findOrCreateMagicCard(req.params.clientId, loaded.cardNumber);
    doc.active = false;
    doc.updatedBy = req.admin?.email || 'unknown';
    await doc.save();
    res.json(await serializeMagicCard(doc, loaded.card));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/admin/clients/:clientId/magic-card/image -- kept as an
// admin-only escape hatch (see models/MagicBusinessCard.js's own comment)
// for a card with no resolvable variant/checkout design -- not exposed in
// the normal admin UI flow, which now shows the derived image read-only.
router.post(
  '/clients/:clientId/magic-card/image',
  requireAdmin,
  magicCardImageUpload.single('image'),
  async (req, res) => {
    try {
      if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
      const loaded = await loadAdminCard(req, res);
      if (!loaded) return;
      const doc = await findOrCreateMagicCard(req.params.clientId, loaded.cardNumber);
      const previousUrl = doc.imageUrl;
      doc.imageUrl = `${process.env.BACKEND_URL}/uploads/magic-cards/${req.file.filename}`;
      doc.imageWidth = Number(req.body.width) || undefined;
      doc.imageHeight = Number(req.body.height) || undefined;
      // Reset the QR back to the known-good default on every (re-)upload,
      // for every client regardless of plan -- a position dragged/saved
      // for the PREVIOUS image isn't guaranteed to still sit somewhere
      // sensible on a brand new photo/design, so start from the verified
      // default again rather than silently carrying over a spot that may
      // no longer make sense (or, for a client with no default ever
      // applied at all -- e.g. cardType still null pre-purchase -- was
      // just stuck on the schema's old generic value). Admin can still
      // drag/Save a different spot afterward as usual.
      doc.qrX = DEFAULT_QR_POSITION.x;
      doc.qrY = DEFAULT_QR_POSITION.y;
      doc.updatedBy = req.admin?.email || 'unknown';
      await doc.save();
      if (previousUrl) {
        fs.unlink(path.join(MAGIC_CARD_DIR, path.basename(previousUrl)), () => {});
      }
      res.json(await serializeMagicCard(doc, loaded.card));
    } catch (err) {
      const message = err.code === 'LIMIT_FILE_SIZE' ? 'File is too large -- max 50MB.' : err.message;
      res.status(400).json({ error: message });
    }
  }
);

// POST /api/admin/clients/:clientId/magic-card/video -- Special Edition
// (see resolveWritableVariant above) writes to the shared plan VARIANT
// instead of this one client's own doc.
router.post(
  '/clients/:clientId/magic-card/video',
  requireAdmin,
  magicCardVideoUpload.single('video'),
  async (req, res) => {
    try {
      if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
      const loaded = await loadAdminCard(req, res);
      if (!loaded) return;
      const doc = await findOrCreateMagicCard(req.params.clientId, loaded.cardNumber);
      const plan = await CardPlan.findOne({ key: loaded.card.cardType });
      const variant = plan?.isSpecialEdition ? resolveWritableVariant(plan, loaded.card) : null;
      const fileUrl = `${process.env.BACKEND_URL}/uploads/magic-cards/${req.file.filename}`;
      const cropX = Number(req.body.cropX) || 0;
      const cropY = Number(req.body.cropY) || 0;
      const cropWidth = Number(req.body.cropWidth) || 1;
      const cropHeight = Number(req.body.cropHeight) || 1;
      if (variant) {
        const previousUrl = variant.videoUrl;
        variant.videoUrl = fileUrl;
        variant.videoCropX = cropX;
        variant.videoCropY = cropY;
        variant.videoCropWidth = cropWidth;
        variant.videoCropHeight = cropHeight;
        await plan.save();
        if (previousUrl) fs.unlink(path.join(MAGIC_CARD_DIR, path.basename(previousUrl)), () => {});
      } else {
        const previousUrl = doc.videoUrl;
        doc.videoUrl = fileUrl;
        doc.videoCropX = cropX;
        doc.videoCropY = cropY;
        doc.videoCropWidth = cropWidth;
        doc.videoCropHeight = cropHeight;
        doc.updatedBy = req.admin?.email || 'unknown';
        await doc.save();
        if (previousUrl) fs.unlink(path.join(MAGIC_CARD_DIR, path.basename(previousUrl)), () => {});
      }
      res.json(await serializeMagicCard(doc, loaded.card));
    } catch (err) {
      const message = err.code === 'LIMIT_FILE_SIZE' ? 'File is too large -- max 80MB.' : err.message;
      res.status(400).json({ error: message });
    }
  }
);

// POST /api/admin/clients/:clientId/magic-card/model -- optional 3D
// model shown ANCHORED to the tracked card in Magic Camera, additive to
// (not a replacement for) the required video above -- see the field's own
// comment in models/MagicBusinessCard.js. Special Edition (see
// resolveWritableVariant above) writes to the shared plan VARIANT instead
// of this one client's own doc.
router.post(
  '/clients/:clientId/magic-card/model',
  requireAdmin,
  magicCardModelUpload.single('model'),
  async (req, res) => {
    try {
      if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
      const loaded = await loadAdminCard(req, res);
      if (!loaded) return;
      const doc = await findOrCreateMagicCard(req.params.clientId, loaded.cardNumber);
      const plan = await CardPlan.findOne({ key: loaded.card.cardType });
      const variant = plan?.isSpecialEdition ? resolveWritableVariant(plan, loaded.card) : null;
      const fileUrl = `${process.env.BACKEND_URL}/uploads/magic-cards/${req.file.filename}`;
      const modelType = path.extname(req.file.originalname).toLowerCase() === '.fbx' ? 'fbx' : 'glb';
      if (variant) {
        const previousUrl = variant.modelUrl;
        variant.modelUrl = fileUrl;
        variant.modelType = modelType;
        await plan.save();
        if (previousUrl) fs.unlink(path.join(MAGIC_CARD_DIR, path.basename(previousUrl)), () => {});
      } else {
        const previousUrl = doc.modelUrl;
        doc.modelUrl = fileUrl;
        doc.modelType = modelType;
        doc.updatedBy = req.admin?.email || 'unknown';
        await doc.save();
        if (previousUrl) fs.unlink(path.join(MAGIC_CARD_DIR, path.basename(previousUrl)), () => {});
      }
      res.json(await serializeMagicCard(doc, loaded.card));
    } catch (err) {
      const message = err.code === 'LIMIT_FILE_SIZE' ? 'File is too large -- max 50MB.' : err.message;
      res.status(400).json({ error: message });
    }
  }
);

// POST /api/admin/clients/:clientId/magic-card/audio
router.post(
  '/clients/:clientId/magic-card/audio',
  requireAdmin,
  magicCardAudioUpload.single('audio'),
  async (req, res) => {
    try {
      if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
      const loaded = await loadAdminCard(req, res);
      if (!loaded) return;
      const doc = await findOrCreateMagicCard(req.params.clientId, loaded.cardNumber);
      const previousUrl = doc.audioUrl;
      doc.audioUrl = `${process.env.BACKEND_URL}/uploads/magic-cards/${req.file.filename}`;
      doc.updatedBy = req.admin?.email || 'unknown';
      await doc.save();
      if (previousUrl) {
        fs.unlink(path.join(MAGIC_CARD_DIR, path.basename(previousUrl)), () => {});
      }
      res.json(await serializeMagicCard(doc, loaded.card));
    } catch (err) {
      const message = err.code === 'LIMIT_FILE_SIZE' ? 'File is too large -- max 20MB.' : err.message;
      res.status(400).json({ error: message });
    }
  }
);

// POST /api/admin/clients/:clientId/magic-card/qr-position -- admin-side
// equivalent of routes/profile.js's own /magic-card/qr-position (that one
// is client-facing but has no UI calling it anymore, see ClientDetail.jsx
// -- admin now sets this directly instead). Same x/y-percent convention,
// composited into the printable download at this spot (see
// handleDownloadMagicCardWithQr in ClientDetail.jsx) and shown live in
// the client's own Magic Business Card page.
router.post('/clients/:clientId/magic-card/qr-position', requireAdmin, async (req, res) => {
  try {
    const loaded = await loadAdminCard(req, res);
    if (!loaded) return;
    const { x, y } = req.body;
    if (typeof x !== 'number' || typeof y !== 'number' || x < 0 || x > 100 || y < 0 || y > 100) {
      return res.status(400).json({ error: 'x and y must be numbers between 0 and 100' });
    }
    const doc = await findOrCreateMagicCard(req.params.clientId, loaded.cardNumber);
    doc.qrX = x;
    doc.qrY = y;
    doc.updatedBy = req.admin?.email || 'unknown';
    await doc.save();
    res.json(await serializeMagicCard(doc, loaded.card));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/admin/clients/:clientId/magic-card/:field?card=N
router.delete('/clients/:clientId/magic-card/:field', requireAdmin, async (req, res) => {
  try {
    const { field } = req.params;
    if (field !== 'image' && field !== 'video' && field !== 'audio' && field !== 'model') {
      return res.status(400).json({ error: 'Unknown field' });
    }
    const loaded = await loadAdminCard(req, res);
    if (!loaded) return;
    const doc = await findOrCreateMagicCard(req.params.clientId, loaded.cardNumber);

    // Special Edition (see resolveWritableVariant above) -- video/model
    // removal clears the shared plan VARIANT instead of this client's own
    // (never-written-to, for this plan type) doc fields.
    if (field === 'video' || field === 'model') {
      const plan = await CardPlan.findOne({ key: loaded.card.cardType });
      const variant = plan?.isSpecialEdition ? resolveWritableVariant(plan, loaded.card) : null;
      if (variant) {
        if (field === 'video') {
          if (variant.videoUrl) fs.unlink(path.join(MAGIC_CARD_DIR, path.basename(variant.videoUrl)), () => {});
          variant.videoUrl = undefined;
          variant.videoCropX = undefined;
          variant.videoCropY = undefined;
          variant.videoCropWidth = undefined;
          variant.videoCropHeight = undefined;
        } else {
          if (variant.modelUrl) fs.unlink(path.join(MAGIC_CARD_DIR, path.basename(variant.modelUrl)), () => {});
          variant.modelUrl = undefined;
          variant.modelType = undefined;
        }
        await plan.save();
        return res.json(await serializeMagicCard(doc, loaded.card));
      }
    }

    if (field === 'image') {
      if (doc.imageUrl) fs.unlink(path.join(MAGIC_CARD_DIR, path.basename(doc.imageUrl)), () => {});
      doc.imageUrl = undefined;
      doc.imageWidth = undefined;
      doc.imageHeight = undefined;
    } else if (field === 'audio') {
      if (doc.audioUrl) fs.unlink(path.join(MAGIC_CARD_DIR, path.basename(doc.audioUrl)), () => {});
      doc.audioUrl = undefined;
    } else if (field === 'model') {
      if (doc.modelUrl) fs.unlink(path.join(MAGIC_CARD_DIR, path.basename(doc.modelUrl)), () => {});
      doc.modelUrl = undefined;
      doc.modelType = undefined;
    } else {
      if (doc.videoUrl) fs.unlink(path.join(MAGIC_CARD_DIR, path.basename(doc.videoUrl)), () => {});
      doc.videoUrl = undefined;
      doc.videoCropX = undefined;
      doc.videoCropY = undefined;
      doc.videoCropWidth = undefined;
      doc.videoCropHeight = undefined;
    }
    doc.updatedBy = req.admin?.email || 'unknown';
    await doc.save();
    res.json(await serializeMagicCard(doc, loaded.card));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/admin/magic-layout/image -- optional reference image for the
// Magic Layout drag editor's backdrop (see models/MagicLayoutDefault.js's
// own comment on why this is preview-only, not a real client's card).
// Reuses the same magic-cards upload dir/multer instances the per-client
// routes above already set up.
function layoutShapeFromReq(req) {
  return req.query.shape === 'vertical' ? 'Vertical' : 'Horizontal';
}

router.post('/magic-layout/image', requireAdmin, magicCardImageUpload.single('image'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
    const shape = layoutShapeFromReq(req);
    const layout = await getGlobalMagicLayoutDefault();
    const previousUrl = layout[`previewImageUrl${shape}`];
    layout[`previewImageUrl${shape}`] = `${process.env.BACKEND_URL}/uploads/magic-cards/${req.file.filename}`;
    layout[`previewImageWidth${shape}`] = Number(req.body.width) || undefined;
    layout[`previewImageHeight${shape}`] = Number(req.body.height) || undefined;
    layout.updatedBy = req.admin?.email || 'unknown';
    await layout.save();
    if (previousUrl) fs.unlink(path.join(MAGIC_CARD_DIR, path.basename(previousUrl)), () => {});
    res.json(layout);
  } catch (err) {
    const message = err.code === 'LIMIT_FILE_SIZE' ? 'File is too large -- max 50MB.' : err.message;
    res.status(400).json({ error: message });
  }
});

// POST /api/admin/magic-layout/video -- same preview-only reasoning as
// the image route above.
router.post('/magic-layout/video', requireAdmin, magicCardVideoUpload.single('video'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
    const shape = layoutShapeFromReq(req);
    const layout = await getGlobalMagicLayoutDefault();
    const previousUrl = layout[`previewVideoUrl${shape}`];
    layout[`previewVideoUrl${shape}`] = `${process.env.BACKEND_URL}/uploads/magic-cards/${req.file.filename}`;
    layout.updatedBy = req.admin?.email || 'unknown';
    await layout.save();
    if (previousUrl) fs.unlink(path.join(MAGIC_CARD_DIR, path.basename(previousUrl)), () => {});
    res.json(layout);
  } catch (err) {
    const message = err.code === 'LIMIT_FILE_SIZE' ? 'File is too large -- max 80MB.' : err.message;
    res.status(400).json({ error: message });
  }
});

// DELETE /api/admin/magic-layout/:field -- 'image' or 'video', for
// whichever shape ?shape= names (defaults to horizontal).
router.delete('/magic-layout/:field', requireAdmin, async (req, res) => {
  try {
    const { field } = req.params;
    if (field !== 'image' && field !== 'video') {
      return res.status(400).json({ error: 'Unknown field' });
    }
    const shape = layoutShapeFromReq(req);
    const layout = await getGlobalMagicLayoutDefault();
    if (field === 'image') {
      const url = layout[`previewImageUrl${shape}`];
      if (url) fs.unlink(path.join(MAGIC_CARD_DIR, path.basename(url)), () => {});
      layout[`previewImageUrl${shape}`] = undefined;
      layout[`previewImageWidth${shape}`] = undefined;
      layout[`previewImageHeight${shape}`] = undefined;
    } else {
      const url = layout[`previewVideoUrl${shape}`];
      if (url) fs.unlink(path.join(MAGIC_CARD_DIR, path.basename(url)), () => {});
      layout[`previewVideoUrl${shape}`] = undefined;
    }
    layout.updatedBy = req.admin?.email || 'unknown';
    await layout.save();
    res.json(layout);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---------------------------------------------------------------------
// Attributes -- admin-defined extra profile fields (e.g. "Telegram" under
// Contact). Definitions only; each client's actual value lives in their
// own Client.customAttributes map (see profile.js's PUT /me route).
// ---------------------------------------------------------------------
function slugifyAttributeKey(label) {
  return label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

const RESERVED_SECTIONS = ['contact', 'portfolio', 'social', 'huntsworld'];

// Resolves whatever the client sent for `section` into a real section slug
// plus (only when this is the first attribute to use a brand new custom
// section) a human label to remember for it. The admin UI sends either one
// of the four built-in keys as-is, an EXISTING custom section's slug
// (picked from a dropdown, already known), or free-typed text for a new
// one -- this one function handles all three without the caller needing
// to know which case it is.
async function resolveSection(rawSection) {
  const trimmed = String(rawSection || '').trim();
  if (RESERVED_SECTIONS.includes(trimmed)) return { section: trimmed, sectionLabel: undefined };

  const slug = slugifyAttributeKey(trimmed);
  if (!slug) return null;
  const existing = await AttributeDefinition.exists({ section: slug });
  // First time this slug's been used -- remember the label the admin
  // actually typed so the frontend has something nicer than the slug to
  // show as the tab name. Already-existing sections keep whatever label
  // their first attribute set; no need to touch it again here.
  return { section: slug, sectionLabel: existing ? undefined : trimmed };
}

router.get('/attributes', requireAdmin, async (req, res) => {
  try {
    const attributes = await AttributeDefinition.find().sort({ section: 1, order: 1 });
    res.json(attributes);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/attributes', requireAdmin, async (req, res) => {
  try {
    const { label, section, fieldType, order, arComponent, magicComponent } = req.body || {};
    if (!label || !String(label).trim()) return res.status(400).json({ error: 'Label is required' });
    const resolved = await resolveSection(section);
    if (!resolved) return res.status(400).json({ error: 'Section is required' });

    const baseKey = slugifyAttributeKey(label);
    if (!baseKey) return res.status(400).json({ error: 'Label must contain at least one letter or number' });
    // Slug collisions (e.g. two labels that both reduce to "phone_2") get a
    // numeric suffix rather than rejecting the create outright.
    let key = baseKey;
    let suffix = 2;
    while (await AttributeDefinition.exists({ key })) {
      key = `${baseKey}_${suffix++}`;
    }

    const attribute = await AttributeDefinition.create({
      key,
      label: String(label).trim(),
      section: resolved.section,
      sectionLabel: resolved.sectionLabel,
      fieldType: ['text', 'phone', 'url', 'email'].includes(fieldType) ? fieldType : 'text',
      order: Number.isFinite(order) ? order : 0,
      arComponent: Boolean(arComponent),
      magicComponent: Boolean(magicComponent),
    });
    res.status(201).json(attribute);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.patch('/attributes/:id', requireAdmin, async (req, res) => {
  try {
    const { label, section, fieldType, order, active, arComponent, magicComponent } = req.body || {};
    const updates = {};
    if (label !== undefined) updates.label = String(label).trim();
    if (section !== undefined) {
      const resolved = await resolveSection(section);
      if (!resolved) return res.status(400).json({ error: 'Section is required' });
      updates.section = resolved.section;
      if (resolved.sectionLabel !== undefined) updates.sectionLabel = resolved.sectionLabel;
    }
    if (fieldType !== undefined) {
      if (!['text', 'phone', 'url', 'email'].includes(fieldType)) {
        return res.status(400).json({ error: 'Invalid field type' });
      }
      updates.fieldType = fieldType;
    }
    if (order !== undefined) updates.order = order;
    if (active !== undefined) updates.active = Boolean(active);
    if (arComponent !== undefined) updates.arComponent = Boolean(arComponent);
    if (magicComponent !== undefined) updates.magicComponent = Boolean(magicComponent);

    const attribute = await AttributeDefinition.findByIdAndUpdate(req.params.id, { $set: updates }, { new: true });
    if (!attribute) return res.status(404).json({ error: 'Attribute not found' });
    res.json(attribute);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/attributes/:id', requireAdmin, async (req, res) => {
  try {
    const attribute = await AttributeDefinition.findByIdAndDelete(req.params.id);
    if (!attribute) return res.status(404).json({ error: 'Attribute not found' });
    // Clients' saved values for this key are left in place (harmless,
    // unused Map entries) -- not worth a bulk update across every client
    // just to scrub a key nothing reads anymore.
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});


// ---------------------------------------------------------------------
// Video Shorts -- a free-form list of short demo clips shown on the
// public Catalog page's "See it in motion" section, see VideoShort.js.
// Not tied to a specific card plan (an earlier one-per-CardPlan design
// was replaced with this) -- the admin pastes an already-hosted video URL
// directly, no file upload/storage here at all.
// ---------------------------------------------------------------------

function serializeVideoShort(doc) {
  return { _id: doc._id, title: doc.title, videoUrl: doc.videoUrl, active: doc.active, updatedBy: doc.updatedBy };
}

// GET /api/admin/video-shorts -- every clip, oldest first.
router.get('/video-shorts', requireAdmin, async (req, res) => {
  try {
    const docs = await VideoShort.find({}).sort({ createdAt: 1 });
    res.json(docs.map(serializeVideoShort));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/admin/video-shorts -- create one new empty clip ("+ Add Video Short").
router.post('/video-shorts', requireAdmin, async (req, res) => {
  try {
    const doc = await VideoShort.create({ updatedBy: req.admin?.email || 'unknown' });
    res.status(201).json(serializeVideoShort(doc));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PATCH /api/admin/video-shorts/:id -- update title/videoUrl/active.
router.patch('/video-shorts/:id', requireAdmin, async (req, res) => {
  try {
    const doc = await VideoShort.findById(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Not found' });
    if (req.body.title !== undefined) doc.title = req.body.title;
    if (req.body.videoUrl !== undefined) doc.videoUrl = req.body.videoUrl;
    if (req.body.active !== undefined) doc.active = req.body.active;
    doc.updatedBy = req.admin?.email || 'unknown';
    await doc.save();
    res.json(serializeVideoShort(doc));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/admin/video-shorts/:id
router.delete('/video-shorts/:id', requireAdmin, async (req, res) => {
  try {
    await VideoShort.deleteOne({ _id: req.params.id });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---------------------------------------------------------------------
// Encode-tool support routes -- these exist so the NFC encode tool
// (encode-tool/) never needs its own direct MongoDB connection string.
// Previously it connected straight to the database with a raw URI in
// its .env file; once that tool is packaged and installed on multiple
// employees' machines, a baked-in database credential would mean anyone
// who ever extracted it could read/write the whole clients collection,
// completely bypassing login. These three routes give the encode tool
// everything it needs through the same authenticated admin session
// every other admin action already uses.
// ---------------------------------------------------------------------

// GET /api/admin/encode/client/:clientId -- full profile lookup, used by
// the encode tool's "Write" panel to find and display any client (no
// paid/chipEncoded filter -- the point there is fixing up a specific
// person's details, not listing who's ready for a card). Also returns
// this client's existing Card records, so the tool can show "N cards
// already encoded -- write another?" instead of assuming at most one.
router.get('/encode/client/:clientId', requireEncodeAccess, async (req, res) => {
  try {
    const rawId = (req.params.clientId || '').trim();
    if (!rawId) return res.status(400).json({ error: 'Client ID required' });

    let client = await Client.findOne({ clientId: rawId }).select(
      'clientId fullName phone loginEmail cardType paid chipEncoded jobTitle bio whatsapp publicEmail instagramUrl twitterUrl portfolioUrl huntsworldUrl'
    );

    if (!client) {
      const escaped = rawId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      client = await Client.findOne({ clientId: { $regex: new RegExp(`^${escaped}$`, 'i') } }).select(
        'clientId fullName phone loginEmail cardType paid chipEncoded jobTitle bio whatsapp publicEmail instagramUrl twitterUrl portfolioUrl huntsworldUrl'
      );
    }

    if (!client) return res.status(404).json({ error: `No client found with ID "${req.params.clientId}"` });

    const cards = await Card.find({ clientId: client.clientId }).select('-passwordEncrypted').sort({ cardNumber: 1 });
    const clientObj = client.toObject();
    clientObj.cards = cards;

    // The variant choices for this client's current plan, if it has any --
    // lets the "Create a card" flow offer a style picker when reserving a
    // new card slot, the same way a real purchase's checkout does.
    if (client.cardType) {
      const plan = await CardPlan.findOne({ key: client.cardType }).select('variants');
      clientObj.planVariants = plan ? plan.variants.map((v) => ({ _id: v._id, name: v.name, shape: v.shape })) : [];
    } else {
      clientObj.planVariants = [];
    }

    res.json(clientObj);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/admin/encode/pending -- paid clients who don't have a card
// encoded yet, for the "Create a card" list. Kept as chipEncoded-based
// (legacy single-card flag) since it's specifically "never had a first
// card" -- a client with existing Card records but wanting an extra one
// goes through the picker + "Encode a new card" action instead, not this
// list.
router.get('/encode/pending', requireEncodeAccess, async (req, res) => {
  try {
    const pending = await Client.find({ paid: true, chipEncoded: false }).select(
      'clientId fullName cardType phone loginEmail'
    );
    res.json(pending);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---------------------------------------------------------------------
// Per-card records (see models/Card.js) -- one profile can have several
// physical cards now, each independently tracked/encoded/deactivated.
// ---------------------------------------------------------------------

// GET /api/admin/clients/:clientId/cards -- list, NEVER includes the
// password (see the dedicated reveal route below for that).
router.get('/clients/:clientId/cards', requireAdmin, async (req, res) => {
  try {
    const cards = await Card.find({ clientId: req.params.clientId }).select('-passwordEncrypted').sort({ cardNumber: 1 });
    res.json(cards);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/admin/clients/:clientId/assign-plan -- purely additive: mints
// `quantity` brand-new Card records for this plan, appended after
// whatever cards the client already has (of this or any other plan) --
// never reuses/overwrites an existing card. Distinct from
// POST /clients/:clientId/cards just below, which the encode tool uses
// and deliberately DOES reuse an unencoded placeholder -- that reuse
// behavior is wrong here, since admin picking "Custom x2" for a client
// who already has an unencoded Basic placeholder should get 2 new Custom
// cards, not have that Basic placeholder silently retyped. Same "always
// add, never replace" principle routes/profile.js's own upgrade-confirm
// uses for a client's self-service purchases -- this is that same
// capability for admin, so a client can end up owning several different
// plans at once (e.g. 2 Basic + 3 Custom).
router.post('/clients/:clientId/assign-plan', requireAdmin, async (req, res) => {
  try {
    const { cardType, cardVariantId, quantity } = req.body || {};
    if (!cardType) return res.status(400).json({ error: 'cardType is required' });

    const plan = await CardPlan.findOne({ key: cardType.toLowerCase() });
    if (!plan) return res.status(400).json({ error: 'cardType must match an existing card plan' });
    if (cardVariantId && !plan.variants.some((v) => v._id.toString() === cardVariantId)) {
      return res.status(400).json({ error: 'cardVariantId must match a variant on the selected plan' });
    }

    const client = await Client.findOne({ clientId: req.params.clientId }).select('clientId');
    if (!client) return res.status(404).json({ error: 'Client not found' });

    // Same cap Shop.jsx's own MAX_QUANTITY enforces for a self-service order.
    const qty = Math.max(1, Math.min(20, Number(quantity) || 1));
    const lastCard = await Card.findOne({ clientId: client.clientId }).sort({ cardNumber: -1 }).select('cardNumber');
    let nextNumber = (lastCard?.cardNumber || 0) + 1;
    const cardDocs = Array.from({ length: qty }, () => ({
      clientId: client.clientId,
      cardNumber: nextNumber++,
      cardType: cardType.toLowerCase(),
      cardVariantId: cardVariantId || null,
    }));
    const created = await Card.insertMany(cardDocs);
    res.status(201).json(created);
  } catch (err) {
    console.error('[admin/clients assign-plan POST]', err);
    res.status(500).json({ error: 'Failed to assign plan' });
  }
});

// POST /api/admin/clients/:clientId/cards -- claims a card slot to write to
// BEFORE the physical write happens, so the encode tool knows what ?card=N
// to put in the chip's own URL. cardNumber is sequential per client, not a
// global ID.
//
// A paid purchase now pre-creates unencoded Card placeholders (see
// routes/profile.js's createCardsForPurchase) so a repeat/multi-quantity
// order has somewhere to be tracked before anyone touches the encode tool.
// This route has to know about that: it reuses the client's oldest
// not-yet-encoded card instead of always minting a new slot on top, or
// arming the encode tool for a client with an unencoded placeholder would
// create a second, genuinely orphaned slot -- the placeholder would sit
// forever as a phantom "needs attention" row nothing physical will ever
// satisfy.
router.post('/clients/:clientId/cards', requireEncodeAccess, async (req, res) => {
  try {
    const client = await Client.findOne({ clientId: req.params.clientId }).select('clientId cardType');
    if (!client) return res.status(404).json({ error: 'Client not found' });

    const { cardType, cardVariantId, label } = req.body || {};

    const existing = await Card.findOne({ clientId: client.clientId, encoded: false }).sort({ cardNumber: 1 });
    if (existing) {
      // Reusing a placeholder (e.g. auto-created by a purchase) shouldn't
      // silently drop a label/variant the caller just specified for it --
      // apply whatever was actually provided this time, leave the rest as
      // it was.
      if (label !== undefined) existing.label = label || null;
      if (cardVariantId !== undefined) existing.cardVariantId = cardVariantId || null;
      if (cardType) existing.cardType = cardType;
      await existing.save();
      return res.status(200).json({ cardId: existing._id, cardNumber: existing.cardNumber });
    }

    const last = await Card.findOne({ clientId: client.clientId }).sort({ cardNumber: -1 }).select('cardNumber');
    const cardNumber = (last?.cardNumber || 0) + 1;
    const card = await Card.create({
      clientId: client.clientId,
      cardNumber,
      cardType: cardType || client.cardType || null,
      cardVariantId: cardVariantId || null,
      label: label || null,
    });
    res.status(201).json({ cardId: card._id, cardNumber: card.cardNumber });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/admin/cards/:cardId/password -- a separate, explicit-action
// route rather than part of the list response above, so the decrypted
// password isn't casually exposed every time the card list loads.
router.get('/cards/:cardId/password', requireAdmin, async (req, res) => {
  try {
    const card = await Card.findById(req.params.cardId).select('passwordEncrypted');
    if (!card) return res.status(404).json({ error: 'Card not found' });
    if (!card.passwordEncrypted) {
      // Either never encoded yet, or migrated from the old single-card
      // model where only a one-way hash existed -- the original raw
      // password genuinely can't be recovered in that case.
      return res.json({ password: null });
    }
    res.json({ password: cardCrypto.decrypt(card.passwordEncrypted) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PATCH /api/admin/cards/:cardId -- active/cardType/cardVariantId/label,
// plus a direct `delivered` toggle for cards handed to the client in
// person (gifted/manually created ones especially) rather than shipped --
// that path has no tracking ID or dispatch step to go through, so this
// skips straight past the postal claim/assign/dispatch pipeline
// (/fulfillment/cards/:cardId/*, further up) instead of forcing it through
// stages that don't apply. Password/encoded status change exclusively via
// mark-encoded below.
router.patch('/cards/:cardId', requireAdmin, async (req, res) => {
  try {
    const updates = {};
    for (const field of ['active', 'cardType', 'cardVariantId', 'label']) {
      if (field in req.body) updates[field] = req.body[field];
    }
    if ('delivered' in req.body) {
      updates.delivered = Boolean(req.body.delivered);
      updates.deliveredAt = updates.delivered ? new Date() : null;
    }
    const card = await Card.findByIdAndUpdate(req.params.cardId, { $set: updates }, { new: true, runValidators: true }).select(
      '-passwordEncrypted'
    );
    if (!card) return res.status(404).json({ error: 'Card not found' });
    res.json(card);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/admin/cards/:cardId
router.delete('/cards/:cardId', requireAdmin, async (req, res) => {
  try {
    const result = await Card.deleteOne({ _id: req.params.cardId });
    if (result.deletedCount === 0) return res.status(404).json({ error: 'Card not found' });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/admin/cards/:cardId/mark-encoded -- called right after a real
// hardware write+lock succeeds. Takes the RAW chip password (not a hash
// -- see the Context note in the plan: encode-tool already has this value
// in memory right after lockCard() succeeds, it's just discarded after
// hashing today) and encrypts it at rest via utils/crypto.js, so it can
// later be shown back to an admin. encodedBy comes from the admin's own
// verified token, never the request body, so this can't be spoofed as
// someone else.
router.post('/cards/:cardId/mark-encoded', requireEncodeAccess, async (req, res) => {
  try {
    const { chipPassword } = req.body || {};
    if (!chipPassword) return res.status(400).json({ error: 'chipPassword required' });
    const card = await Card.findByIdAndUpdate(
      req.params.cardId,
      {
        $set: {
          encoded: true,
          passwordEncrypted: cardCrypto.encrypt(chipPassword),
          encodedAt: new Date(),
          encodedBy: req.admin.email,
        },
      },
      { new: true }
    ).select('-passwordEncrypted');
    if (!card) return res.status(404).json({ error: 'Card not found' });

    // Keep the legacy single-card fields on Client in sync for card #1
    // specifically -- everything that still reads Client.chipEncoded
    // directly (e.g. the /encode/pending list above, dispatch gating
    // elsewhere in this file) keeps working for a client's first card
    // without needing to be migrated in this same pass.
    if (card.cardNumber === 1) {
      await Client.updateOne(
        { clientId: card.clientId },
        { $set: { chipEncoded: true, encodedAt: card.encodedAt, encodedBy: card.encodedBy } }
      );
    }

    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---------------------------------------------------------------------
// Encode-tool installer upload -- Admin Prime only. Replaces the manual
// `npm run dist` + copy-the-file-by-hand step: always overwrites the same
// fixed filename (same path client-app/admin's "Download Encode Tool"
// link already serves via the static /uploads route), so that link never
// needs to change as the tool gets updated.
// ---------------------------------------------------------------------
const ENCODE_TOOL_DIR = path.join(__dirname, '..', 'uploads', 'encode-tool');
fs.mkdirSync(ENCODE_TOOL_DIR, { recursive: true });
const encodeToolStorage = multer.diskStorage({
  destination: ENCODE_TOOL_DIR,
  filename: (req, file, cb) => cb(null, 'huntsTAG-Encode-Tool-Setup.exe'),
});
const uploadEncodeTool = multer({
  storage: encodeToolStorage,
  limits: { fileSize: 300 * 1024 * 1024 }, // generous -- Electron installers commonly run 80-150MB+
  fileFilter: (req, file, cb) => {
    // Browsers report wildly inconsistent mimetypes for .exe depending on
    // OS/browser -- the file extension is the reliable signal here, not
    // content-type sniffing, same trade-off any installer-hosting service
    // has to make.
    if (path.extname(file.originalname).toLowerCase() !== '.exe') {
      return cb(new Error('Only a .exe installer is allowed'));
    }
    cb(null, true);
  },
});

// POST /api/admin/encode-tool/upload
router.post('/encode-tool/upload', requireAdminPrime, uploadEncodeTool.single('installer'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file received' });
  res.json({ ok: true, size: req.file.size });
});

// ---------------------------------------------------------------------
// Mobile app downloads (website footer): upload the Android .apk / iOS .ipa, or set an iOS
// store / TestFlight link. Files overwrite fixed names so the public URL never changes.
// ---------------------------------------------------------------------
const APP_DL_DIR = path.join(__dirname, '..', 'uploads', 'app-downloads');
fs.mkdirSync(APP_DL_DIR, { recursive: true });
function appUpload(field, ext, fixedName) {
  return multer({
    storage: multer.diskStorage({ destination: APP_DL_DIR, filename: (req, file, cb) => cb(null, fixedName) }),
    limits: { fileSize: 500 * 1024 * 1024 },
    fileFilter: (req, file, cb) => (path.extname(file.originalname).toLowerCase() === ext ? cb(null, true) : cb(new Error('Only a ' + ext + ' file is allowed'))),
  }).single(field);
}
const uploadApk = appUpload('apk', '.apk', 'HuntsTAG.apk');
const uploadIpa = appUpload('ipa', '.ipa', 'HuntsTAG.ipa');

async function appDownloadsDoc() {
  const doc = await SiteSetting.findOne({ key: 'global' });
  return (doc && doc.appDownloads) || {};
}

router.get('/app-downloads', requireAdmin, async (req, res) => {
  try { res.json(await appDownloadsDoc()); } catch (err) { res.status(500).json({ error: err.message }); }
});

router.post('/app-downloads/android', requireAdmin, (req, res) => {
  uploadApk(req, res, async (err) => {
    if (err) return res.status(400).json({ error: err.message });
    if (!req.file) return res.status(400).json({ error: 'No .apk received' });
    try {
      const update = { 'appDownloads.androidFile': req.file.filename, 'appDownloads.androidSize': req.file.size, 'appDownloads.androidUpdatedAt': new Date(), updatedBy: req.admin?.email || 'unknown' };
      if (req.body.version) update['appDownloads.androidVersion'] = String(req.body.version).trim();
      await SiteSetting.findOneAndUpdate({ key: 'global' }, update, { upsert: true });
      res.json(await appDownloadsDoc());
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
});

router.post('/app-downloads/ios', requireAdmin, (req, res) => {
  uploadIpa(req, res, async (err) => {
    if (err) return res.status(400).json({ error: err.message });
    if (!req.file) return res.status(400).json({ error: 'No .ipa received' });
    try {
      const update = { 'appDownloads.iosFile': req.file.filename, 'appDownloads.iosSize': req.file.size, updatedBy: req.admin?.email || 'unknown' };
      if (req.body.version) update['appDownloads.iosVersion'] = String(req.body.version).trim();
      if (req.body.bundleId) update['appDownloads.iosBundleId'] = String(req.body.bundleId).trim();
      await SiteSetting.findOneAndUpdate({ key: 'global' }, update, { upsert: true });
      res.json(await appDownloadsDoc());
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
});

// ---- Chunked upload for the app files -------------------------------------------------
// A large .apk/.ipa in one request is rejected by many proxies ("request entity too large"),
// so the admin page sends it in small pieces and then asks us to stitch them together:
//   POST /app-downloads/:platform/chunk?uploadId=..&index=..   (raw bytes of one piece)
//   POST /app-downloads/:platform/complete {uploadId, total, size, version, bundleId}
// Pieces live in uploads/app-downloads/.tmp/<uploadId>/ until completed (stale ones are swept).
const APP_TMP_DIR = path.join(APP_DL_DIR, '.tmp');
const APP_MAX_BYTES = 500 * 1024 * 1024;
const APP_MAX_CHUNKS = 2000;
const APP_PLATFORMS = {
  android: { ext: '.apk', name: 'HuntsTAG.apk' },
  ios: { ext: '.ipa', name: 'HuntsTAG.ipa' },
};
const validUploadId = (v) => /^[A-Za-z0-9_-]{8,64}$/.test(String(v || ''));

function sweepStaleUploads() {
  try {
    for (const dir of fs.readdirSync(APP_TMP_DIR)) {
      const full = path.join(APP_TMP_DIR, dir);
      if (Date.now() - fs.statSync(full).mtimeMs > 60 * 60 * 1000) fs.rmSync(full, { recursive: true, force: true });
    }
  } catch { /* nothing to sweep */ }
}

router.post(
  '/app-downloads/:platform/chunk',
  requireAdmin,
  express.raw({ type: 'application/octet-stream', limit: '4mb' }),
  (req, res) => {
    try {
      if (!APP_PLATFORMS[req.params.platform]) return res.status(400).json({ error: 'platform must be android or ios' });
      const { uploadId } = req.query;
      const index = Number(req.query.index);
      if (!validUploadId(uploadId)) return res.status(400).json({ error: 'Invalid upload id' });
      if (!Number.isInteger(index) || index < 0 || index >= APP_MAX_CHUNKS) return res.status(400).json({ error: 'Invalid chunk index' });
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) return res.status(400).json({ error: 'Empty chunk' });

      const dir = path.join(APP_TMP_DIR, String(uploadId));
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, index + '.part'), req.body);
      if (index === 0) sweepStaleUploads();
      res.json({ ok: true, index, size: req.body.length });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  }
);

router.post('/app-downloads/:platform/complete', requireAdmin, async (req, res) => {
  const platform = APP_PLATFORMS[req.params.platform];
  if (!platform) return res.status(400).json({ error: 'platform must be android or ios' });
  const { uploadId, total, size, filename, version, bundleId } = req.body || {};
  const dir = path.join(APP_TMP_DIR, String(uploadId || ''));
  try {
    if (!validUploadId(uploadId)) return res.status(400).json({ error: 'Invalid upload id' });
    if (path.extname(String(filename || '')).toLowerCase() !== platform.ext) {
      return res.status(400).json({ error: 'Only a ' + platform.ext + ' file is allowed' });
    }
    const count = Number(total);
    if (!Number.isInteger(count) || count < 1 || count > APP_MAX_CHUNKS) return res.status(400).json({ error: 'Invalid chunk count' });
    if (!fs.existsSync(dir)) return res.status(400).json({ error: 'Upload not found -- please try again' });

    // Stitch the pieces together, in order, into a temporary file first.
    const assembled = path.join(APP_DL_DIR, platform.name + '.uploading');
    fs.writeFileSync(assembled, '');
    let bytes = 0;
    for (let i = 0; i < count; i += 1) {
      const part = path.join(dir, i + '.part');
      if (!fs.existsSync(part)) throw new Error('Chunk ' + (i + 1) + ' of ' + count + ' is missing -- please upload again');
      const buf = fs.readFileSync(part);
      bytes += buf.length;
      if (bytes > APP_MAX_BYTES) throw new Error('File is larger than ' + APP_MAX_BYTES / 1048576 + ' MB');
      fs.appendFileSync(assembled, buf);
    }
    if (Number(size) && Number(size) !== bytes) throw new Error('Upload was incomplete (' + bytes + ' of ' + size + ' bytes) -- please try again');

    // .apk and .ipa are both zip archives -- reject anything else renamed to the right extension.
    const fd = fs.openSync(assembled, 'r');
    const head = Buffer.alloc(4);
    fs.readSync(fd, head, 0, 4, 0);
    fs.closeSync(fd);
    if (!head.equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))) throw new Error('This is not a valid ' + platform.ext + ' file (not a zip archive)');

    fs.renameSync(assembled, path.join(APP_DL_DIR, platform.name));
    fs.rmSync(dir, { recursive: true, force: true });

    const prefix = req.params.platform === 'android' ? 'android' : 'ios';
    const update = {
      ['appDownloads.' + prefix + 'File']: platform.name,
      ['appDownloads.' + prefix + 'Size']: bytes,
      updatedBy: req.admin?.email || 'unknown',
    };
    if (prefix === 'android') update['appDownloads.androidUpdatedAt'] = new Date();
    if (version) update['appDownloads.' + prefix + 'Version'] = String(version).trim();
    if (prefix === 'ios' && bundleId) update['appDownloads.iosBundleId'] = String(bundleId).trim();
    await SiteSetting.findOneAndUpdate({ key: 'global' }, update, { upsert: true });
    res.json(await appDownloadsDoc());
  } catch (err) {
    fs.rmSync(path.join(APP_DL_DIR, platform.name + '.uploading'), { force: true });
    res.status(400).json({ error: err.message });
  }
});

// Called when the admin cancels, so the half-uploaded pieces are not left behind.
router.delete('/app-downloads/upload/:uploadId', requireAdmin, (req, res) => {
  if (!validUploadId(req.params.uploadId)) return res.status(400).json({ error: 'Invalid upload id' });
  fs.rmSync(path.join(APP_TMP_DIR, req.params.uploadId), { recursive: true, force: true });
  res.json({ ok: true });
});

// Text fields: iOS store / TestFlight link, versions, bundle id.
router.patch('/app-downloads', requireAdmin, async (req, res) => {
  try {
    const update = { updatedBy: req.admin?.email || 'unknown' };
    for (const key of ['iosUrl', 'androidStoreUrl', 'iosVersion', 'androidVersion', 'iosBundleId']) {
      if (req.body[key] === undefined) continue;
      const v = String(req.body[key]).trim();
      if ((key === 'iosUrl' || key === 'androidStoreUrl') && v && !/^(https?:\/\/|itms-services:\/\/)/i.test(v)) {
        return res.status(400).json({ error: 'Store links must start with https://' });
      }
      update['appDownloads.' + key] = v;
    }
    await SiteSetting.findOneAndUpdate({ key: 'global' }, update, { upsert: true });
    res.json(await appDownloadsDoc());
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.delete('/app-downloads/:platform', requireAdmin, async (req, res) => {
  try {
    const cur = await appDownloadsDoc();
    if (req.params.platform === 'android') {
      if (cur.androidFile) fs.unlink(path.join(APP_DL_DIR, cur.androidFile), () => {});
      await SiteSetting.findOneAndUpdate({ key: 'global' }, { $unset: { 'appDownloads.androidFile': '', 'appDownloads.androidSize': '', 'appDownloads.androidUpdatedAt': '', 'appDownloads.androidStoreUrl': '' } });
    } else if (req.params.platform === 'ios') {
      if (cur.iosFile) fs.unlink(path.join(APP_DL_DIR, cur.iosFile), () => {});
      await SiteSetting.findOneAndUpdate({ key: 'global' }, { $unset: { 'appDownloads.iosFile': '', 'appDownloads.iosSize': '', 'appDownloads.iosUrl': '' } });
    } else {
      return res.status(400).json({ error: 'platform must be android or ios' });
    }
    res.json(await appDownloadsDoc());
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ---------------------------------------------------------------------
// Blank-card inventory (see models/CardInventory.js) -- physical stock on
// hand before it's ever assigned to a client, distinct from the per-
// client Card model above. Admin Prime only.
// ---------------------------------------------------------------------

// GET /api/admin/inventory
router.get('/inventory', requireAdminPrime, async (req, res) => {
  const items = await CardInventory.find({}).sort({ color: 1 });
  res.json(items);
});

// POST /api/admin/inventory -- add a new color bucket.
router.post('/inventory', requireAdminPrime, async (req, res) => {
  try {
    const { color, quantity } = req.body || {};
    const trimmedColor = (color || '').toString().trim().toLowerCase();
    if (!trimmedColor) return res.status(400).json({ error: 'color is required' });

    const existing = await CardInventory.findOne({ color: trimmedColor });
    if (existing) return res.status(409).json({ error: 'This color already has an inventory entry -- edit it instead.' });

    const item = await CardInventory.create({ color: trimmedColor, quantity: Number(quantity) || 0 });
    res.status(201).json(item);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PATCH /api/admin/inventory/:id -- set a new quantity.
router.patch('/inventory/:id', requireAdminPrime, async (req, res) => {
  try {
    const { quantity } = req.body || {};
    if (quantity === undefined || Number(quantity) < 0) {
      return res.status(400).json({ error: 'quantity must be a non-negative number' });
    }
    const item = await CardInventory.findByIdAndUpdate(req.params.id, { $set: { quantity: Number(quantity) } }, { new: true });
    if (!item) return res.status(404).json({ error: 'Inventory entry not found' });
    res.json(item);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/admin/inventory/:id
router.delete('/inventory/:id', requireAdminPrime, async (req, res) => {
  try {
    const result = await CardInventory.deleteOne({ _id: req.params.id });
    if (result.deletedCount === 0) return res.status(404).json({ error: 'Inventory entry not found' });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---------------------------------------------------------------------
// Data backup -- a job so the admin UI can show real progress:
//   POST /backup/start {type: clients|contacts|both, month: all|YYYY-MM} -> {jobId}
//   GET  /backup/status/:id  -> {state, clients:{done,total}, contacts:{done,total}, size}
//   GET  /backup/download/:id -> the zip (Content-Length set, so the browser can show %)
// Each zip holds one .xlsx per dataset, filtered by createdAt month when
// given. Credentials/OTP/reset fields are never exported. Jobs live in
// memory only (10 min) -- fine for a single backend process.
// ---------------------------------------------------------------------
const backupJobs = new Map();
const BACKUP_TTL_MS = 10 * 60 * 1000;

const CLIENT_BACKUP_COLUMNS = [
  ['Client ID', 'clientId'], ['Full Name', 'fullName'], ['Login Email', 'loginEmail'],
  ['Job Title', 'jobTitle'], ['Bio', 'bio'], ['Highlights', 'highlights'],
  ['Gender', 'gender'], ['Date of Birth', 'dateOfBirth'], ['Phone', 'phone'],
  ['WhatsApp', 'whatsapp'], ['Public Email', 'publicEmail'], ['Instagram', 'instagramUrl'],
  ['Twitter', 'twitterUrl'], ['Portfolio', 'portfolioUrl'], ['Huntsworld', 'huntsworldUrl'],
  ['Card Type', 'cardType'], ['Paid', 'paid'], ['Blocked', 'blocked'],
  ['Chip Encoded', 'chipEncoded'], ['Custom Attributes', 'customAttributes'],
  ['Created At', 'createdAt'], ['Updated At', 'updatedAt'],
];
const CONTACT_BACKUP_COLUMNS = [
  ['Owner Client ID', 'clientId'], ['Owner Name', 'ownerName'], ['Name', 'name'],
  ['First Name', 'firstName'], ['Last Name', 'lastName'], ['Phone', 'phone'],
  ['Email', 'email'], ['Company', 'org'], ['Address', 'address'], ['Notes', 'notes'],
  ['Source', 'source'], ['Created At', 'createdAt'],
];

function backupMonthFilter(month) {
  if (month === 'all') return {};
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  return { createdAt: { $gte: new Date(Date.UTC(y, mo - 1, 1)), $lt: new Date(Date.UTC(y, mo, 1)) } };
}

async function runBackupJob(job, type, month, filter) {
  const fmt = (v) => (v instanceof Date ? v.toISOString() : v == null ? '' : v);

  // Builds one sheet row by row off a cursor, bumping job progress as it
  // goes and yielding to the event loop so status polls keep being served.
  async function buildSheet(name, columns, cursor, progress, mapRow) {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet(name);
    ws.columns = columns.map(([header, key]) => ({ header, key, width: Math.max(14, header.length + 4) }));
    ws.getRow(1).font = { bold: true };
    for await (const doc of cursor) {
      const r = mapRow(doc);
      ws.addRow(Object.fromEntries(columns.map(([, key]) => [key, fmt(r[key])])));
      progress.done += 1;
      if (progress.done % 100 === 0) await new Promise((resolve) => setImmediate(resolve));
    }
    return Buffer.from(await wb.xlsx.writeBuffer());
  }

  try {
    const files = [];
    if (job.clients) {
      const buf = await buildSheet(
        'Clients',
        CLIENT_BACKUP_COLUMNS,
        Client.find(filter).select('-passwordHash').sort({ createdAt: 1 }).lean().cursor(),
        job.clients,
        (c) => ({
          ...c,
          customAttributes: c.customAttributes ? JSON.stringify(c.customAttributes) : '',
          highlights: (c.highlights || []).join(', '),
        })
      );
      files.push([`clients_${month}.xlsx`, buf]);
    }
    if (job.contacts) {
      const ownerIds = await Contact.distinct('clientId', filter);
      const owners = await Client.find({ clientId: { $in: ownerIds } }).select('clientId fullName').lean();
      const ownerName = Object.fromEntries(owners.map((o) => [o.clientId, o.fullName]));
      const buf = await buildSheet(
        'Contacts',
        CONTACT_BACKUP_COLUMNS,
        Contact.find(filter).sort({ createdAt: 1 }).lean().cursor(),
        job.contacts,
        (c) => ({ ...c, ownerName: ownerName[c.clientId] || '' })
      );
      files.push([`contacts_${month}.xlsx`, buf]);
    }

    job.state = 'zipping';
    const out = new PassThrough();
    const chunks = [];
    out.on('data', (c) => chunks.push(c));
    const zip = new ZipArchive({ zlib: { level: 6 } });
    const finished = new Promise((resolve, reject) => {
      out.on('end', resolve);
      zip.on('error', reject);
    });
    zip.pipe(out);
    files.forEach(([name, buf]) => zip.append(buf, { name }));
    await zip.finalize();
    await finished;
    job.buffer = Buffer.concat(chunks);
    job.size = job.buffer.length;
    job.filename = `huntscard-backup-${type}-${month}.zip`;
    job.state = 'done';
  } catch (err) {
    job.state = 'error';
    job.error = err.message;
  }
}

router.post('/backup/start', requireSeniorAdmin, async (req, res) => {
  try {
    const type = ['clients', 'contacts', 'both'].includes(req.body?.type) ? req.body.type : 'both';
    const month = String(req.body?.month || 'all');
    const filter = backupMonthFilter(month);
    if (!filter) return res.status(400).json({ error: 'month must be "all" or YYYY-MM' });

    for (const [id, j] of backupJobs) if (Date.now() - j.createdAt > BACKUP_TTL_MS) backupJobs.delete(id);

    const job = { id: nanoid(16), createdAt: Date.now(), state: 'running', clients: null, contacts: null };
    if (type !== 'contacts') job.clients = { done: 0, total: await Client.countDocuments(filter) };
    if (type !== 'clients') job.contacts = { done: 0, total: await Contact.countDocuments(filter) };
    backupJobs.set(job.id, job);
    runBackupJob(job, type, month, filter); // not awaited -- the client polls /status
    res.json({ jobId: job.id, clients: job.clients, contacts: job.contacts });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Overview numbers shown on the Data Backup page: totals, month-wise
// sign-ups/contacts (each bar is a selectable backup period), plan split
// and the biggest contact owners.
router.get('/backup/analytics', requireSeniorAdmin, async (req, res) => {
  try {
    // Optional ?from=YYYY-MM-DD&to=YYYY-MM-DD (inclusive, UTC) narrows every number;
    // ?group=day buckets the timeline by day instead of month.
    const dateRe = /^\d{4}-\d{2}-\d{2}$/;
    const range = {};
    if (dateRe.test(req.query.from || '')) range.$gte = new Date(`${req.query.from}T00:00:00.000Z`);
    if (dateRe.test(req.query.to || '')) range.$lt = new Date(new Date(`${req.query.to}T00:00:00.000Z`).getTime() + 86400000);
    const dateFilter = Object.keys(range).length ? { createdAt: range } : {};
    const fmtKey = req.query.group === 'day' ? '%Y-%m-%d' : '%Y-%m';
    const byPeriod = () => [
      { $match: dateFilter },
      { $group: { _id: { $dateToString: { format: fmtKey, date: '$createdAt' } }, count: { $sum: 1 } } },
    ];
    const [
      clients, paid, blocked, chipEncoded, contacts, tapLeads,
      clientMonths, contactMonths, plans, topOwners, clientRange, contactRange,
    ] = await Promise.all([
      Client.countDocuments(dateFilter),
      Client.countDocuments({ ...dateFilter, paid: true }),
      Client.countDocuments({ ...dateFilter, blocked: true }),
      Client.countDocuments({ ...dateFilter, chipEncoded: true }),
      Contact.countDocuments(dateFilter),
      Contact.countDocuments({ ...dateFilter, source: 'tap' }),
      Client.aggregate(byPeriod()),
      Contact.aggregate(byPeriod()),
      Client.aggregate([{ $match: dateFilter }, { $group: { _id: { $ifNull: ['$cardType', 'none'] }, count: { $sum: 1 } } }, { $sort: { count: -1 } }]),
      Contact.aggregate([{ $match: dateFilter }, { $group: { _id: '$clientId', count: { $sum: 1 } } }, { $sort: { count: -1 } }, { $limit: 5 }]),
      Client.aggregate([{ $match: dateFilter }, { $group: { _id: null, first: { $min: '$createdAt' }, last: { $max: '$createdAt' } } }]),
      Contact.aggregate([{ $match: dateFilter }, { $group: { _id: null, first: { $min: '$createdAt' }, last: { $max: '$createdAt' } } }]),
    ]);

    const months = {};
    clientMonths.forEach((m) => { months[m._id] = { month: m._id, clients: m.count, contacts: 0 }; });
    contactMonths.forEach((m) => {
      months[m._id] = months[m._id] || { month: m._id, clients: 0, contacts: 0 };
      months[m._id].contacts = m.count;
    });

    const owners = await Client.find({ clientId: { $in: topOwners.map((o) => o._id) } }).select('clientId fullName').lean();
    const ownerName = Object.fromEntries(owners.map((o) => [o.clientId, o.fullName]));

    res.json({
      totals: { clients, paid, blocked, chipEncoded, contacts, tapLeads, manualContacts: contacts - tapLeads },
      months: Object.values(months).sort((a, b) => (a.month < b.month ? 1 : -1)),
      plans: plans.map((p) => ({ plan: p._id, count: p.count })),
      topOwners: topOwners.map((o) => ({ clientId: o._id, name: ownerName[o._id] || o._id, count: o.count })),
      range: {
        clientsFirst: clientRange[0]?.first || null,
        clientsLast: clientRange[0]?.last || null,
        contactsFirst: contactRange[0]?.first || null,
        contactsLast: contactRange[0]?.last || null,
      },
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/backup/status/:id', requireSeniorAdmin, (req, res) => {
  const job = backupJobs.get(req.params.id);
  if (!job) return res.status(404).json({ error: 'Backup job not found or expired' });
  res.json({ state: job.state, clients: job.clients, contacts: job.contacts, size: job.size || 0, error: job.error || null });
});

router.get('/backup/download/:id', requireSeniorAdmin, (req, res) => {
  const job = backupJobs.get(req.params.id);
  if (!job || job.state !== 'done') return res.status(404).json({ error: 'Backup not ready or expired' });
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Length', job.buffer.length);
  res.setHeader('Content-Disposition', `attachment; filename="${job.filename}"`);
  res.end(job.buffer, () => backupJobs.delete(job.id));
});

// -----------------------------------------------------------------------
// DPDP Act: consent given or not, data requests (copy / correct / delete) and consent withdrawals.
// -----------------------------------------------------------------------
const DPDP_ANSWER_DAYS = 90; // a data request must be answered within this many days
const DPDP_KINDS = [
  { kind: 'copy', words: 'a copy of my personal data' },
  { kind: 'correct', words: 'correction of my personal data' },
  { kind: 'erase', words: 'deletion of my personal data' },
];
const dpdpKindOf = (subject) => DPDP_KINDS.find((k) => String(subject || '').includes(k.words))?.kind || 'other';
const dpdpPage = (req, def = 10) => ({
  limit: Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || def)),
  skip: Math.max(0, parseInt(req.query.skip, 10) || 0),
});

// GET /api/admin/dpdp/summary
router.get('/dpdp/summary', requireAdmin, async (req, res) => {
  try {
    const now = new Date();
    const dueBefore = new Date(now.getTime() - DPDP_ANSWER_DAYS * 86400000); // opened before this = overdue
    const requestOpen = { subject: DATA_REQUEST_SUBJECT, status: { $ne: 'resolved' } };
    const [total, given, bySource, adults, reqOpen, reqOverdue, reqDone, wTotal, wUnseen, wPending] = await Promise.all([
      Client.countDocuments({}),
      Client.countDocuments({ consentAcceptedAt: { $ne: null } }),
      Client.aggregate([{ $match: { consentAcceptedAt: { $ne: null } } }, { $group: { _id: '$consentSource', n: { $sum: 1 } } }]),
      Client.countDocuments({ adultConfirmed: true }),
      SupportTicket.countDocuments(requestOpen),
      SupportTicket.countDocuments({ ...requestOpen, createdAt: { $lt: dueBefore } }),
      SupportTicket.countDocuments({ subject: DATA_REQUEST_SUBJECT, status: 'resolved' }),
      PrivacyWithdrawal.countDocuments({}),
      PrivacyWithdrawal.countDocuments({ seenByAdmin: false }),
      PrivacyWithdrawal.countDocuments({ status: 'pending' }),
    ]);
    res.json({
      consent: { total, given, missing: total - given, adultConfirmed: adults, bySource: Object.fromEntries(bySource.map((r) => [r._id || 'unknown', r.n])) },
      requests: { open: reqOpen, overdue: reqOverdue, resolved: reqDone, answerWithinDays: DPDP_ANSWER_DAYS },
      withdrawals: { total: wTotal, unseen: wUnseen, pending: wPending },
    });
  } catch (err) {
    console.error('[admin dpdp summary]', err);
    res.status(500).json({ error: 'Failed to load the DPDP summary' });
  }
});

// GET /api/admin/dpdp/consents?status=given|missing&q=text&limit=10&skip=0
router.get('/dpdp/consents', requireAdmin, async (req, res) => {
  try {
    const filter = {};
    if (req.query.status === 'given') filter.consentAcceptedAt = { $ne: null };
    else if (req.query.status === 'missing') filter.consentAcceptedAt = null;
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 60) : '';
    if (q) {
      const re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      filter.$or = [{ fullName: re }, { phone: re }, { clientId: re }, { loginEmail: re }];
    }
    const { limit, skip } = dpdpPage(req);
    const sort = req.query.status === 'given' ? { consentAcceptedAt: -1, _id: -1 } : { createdAt: -1, _id: -1 };
    const [rows, total] = await Promise.all([
      Client.find(filter).sort(sort).skip(skip).limit(limit).select('clientId fullName phone loginEmail consentAcceptedAt adultConfirmed consentSource consentRecordedBy createdAt').lean(),
      Client.countDocuments(filter),
    ]);
    res.json({
      total,
      hasMore: skip + rows.length < total,
      consents: rows.map((c) => ({
        clientId: c.clientId,
        name: c.fullName || '',
        phone: c.phone || '',
        email: c.loginEmail || '',
        given: !!c.consentAcceptedAt,
        acceptedAt: c.consentAcceptedAt || null,
        source: c.consentSource || null,
        adultConfirmed: !!c.adultConfirmed,
        recordedBy: c.consentRecordedBy || null,
        joinedAt: c.createdAt || null,
      })),
    });
  } catch (err) {
    console.error('[admin dpdp consents]', err);
    res.status(500).json({ error: 'Failed to load consents' });
  }
});

// GET /api/admin/dpdp/requests?status=open|overdue|resolved&limit=10&skip=0
// Data requests are support tickets; the answer (and its status) lives on the ticket, so this is a focused view of them.
router.get('/dpdp/requests', requireAdmin, async (req, res) => {
  try {
    const now = new Date();
    const dueBefore = new Date(now.getTime() - DPDP_ANSWER_DAYS * 86400000);
    const filter = { subject: DATA_REQUEST_SUBJECT };
    if (req.query.status === 'open') filter.status = { $ne: 'resolved' };
    else if (req.query.status === 'overdue') { filter.status = { $ne: 'resolved' }; filter.createdAt = { $lt: dueBefore }; }
    else if (req.query.status === 'resolved') filter.status = 'resolved';
    const { limit, skip } = dpdpPage(req);
    const [tickets, total] = await Promise.all([
      SupportTicket.find(filter).sort({ createdAt: filter.status === 'resolved' || !filter.status ? -1 : 1, _id: -1 }).skip(skip).limit(limit), // open ones: oldest first (most urgent); resolved / all: newest first
      SupportTicket.countDocuments(filter),
    ]);
    const named = await withClientNames(tickets);
    res.json({
      total,
      hasMore: skip + tickets.length < total,
      requests: named.map((t) => {
        const dueAt = new Date(new Date(t.createdAt).getTime() + DPDP_ANSWER_DAYS * 86400000);
        const open = t.status !== 'resolved';
        return {
          _id: t._id,
          ticketNumber: t.ticketNumber,
          kind: dpdpKindOf(t.subject),
          clientId: t.clientId,
          clientName: t.clientName,
          status: t.status,
          raisedAt: t.createdAt,
          dueAt,
          daysLeft: open ? Math.ceil((dueAt.getTime() - now.getTime()) / 86400000) : null,
          overdue: open && dueAt.getTime() < now.getTime(),
          takenBy: t.takenBy?.name || null,
          details: (t.messages?.[0]?.text || '').replace(/^DATA REQUEST \(DPDP\):\s*/, '').slice(0, 400),
        };
      }),
    });
  } catch (err) {
    console.error('[admin dpdp requests]', err);
    res.status(500).json({ error: 'Failed to load data requests' });
  }
});

// GET /api/admin/dpdp/withdrawals?limit=10&skip=0
// status: pending = account closed, data held until purgeAt (can be restored); restored; deleted = erased for good.
// While pending, the person's name and contact are looked up live from the account (nothing extra is stored).
router.get('/dpdp/withdrawals', requireAdmin, async (req, res) => {
  try {
    const { limit, skip } = dpdpPage(req);
    const now = Date.now();
    const [rows, total] = await Promise.all([
      PrivacyWithdrawal.find({}).sort({ withdrawnAt: -1, _id: -1 }).skip(skip).limit(limit).lean(),
      PrivacyWithdrawal.countDocuments({}),
    ]);
    const pendingIds = rows.filter((w) => w.status === 'pending').map((w) => w.clientId);
    const people = pendingIds.length ? await Client.find({ clientId: { $in: pendingIds } }).select('clientId fullName phone loginEmail').lean() : [];
    const byId = Object.fromEntries(people.map((c) => [c.clientId, c]));
    res.json({
      total,
      hasMore: skip + rows.length < total,
      withdrawals: rows.map((w) => ({
        _id: w._id,
        clientId: w.clientId,
        status: w.status || 'deleted', // records made before the cooling-off period existed were deleted at once
        withdrawnAt: w.withdrawnAt,
        purgeAt: w.purgeAt || null,
        daysLeft: w.status === 'pending' && w.purgeAt ? Math.max(0, Math.ceil((new Date(w.purgeAt).getTime() - now) / 86400000)) : null,
        deletedAt: w.deletedAt || null,
        restoredAt: w.restoredAt || null,
        restoredBy: w.restoredBy || null,
        person: w.status === 'pending' && byId[w.clientId] ? { name: byId[w.clientId].fullName || '', phone: byId[w.clientId].phone || '', email: byId[w.clientId].loginEmail || '' } : null,
        removed: w.removed || {},
        keptPaidOrders: !!w.keptPaidOrders,
        seenByAdmin: !!w.seenByAdmin,
        seenBy: w.seenBy || null,
        seenAt: w.seenAt || null,
      })),
    });
  } catch (err) {
    console.error('[admin dpdp withdrawals]', err);
    res.status(500).json({ error: 'Failed to load withdrawals' });
  }
});

const dpdpAudit = (req, action, summary, details) =>
  require('../models/AdminAuditLog').create({ kind: 'dpdp', adminEmail: String(req.admin?.email || ''), action, summary, details }).catch(() => {});

// POST /api/admin/dpdp/withdrawals/:id/restore -- the person asked to get the account back inside the cooling-off period
router.post('/dpdp/withdrawals/:id/restore', requireAdmin, async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ error: 'Invalid id' });
    const w = await PrivacyWithdrawal.findById(req.params.id);
    if (!w) return res.status(404).json({ error: 'Withdrawal not found' });
    if (w.status !== 'pending') return res.status(409).json({ error: w.status === 'deleted' ? 'This account was already deleted for good, so it cannot be restored.' : 'This account was already restored.' });
    const result = await require('../utils/withdrawal').restoreWithdrawal(w, req.admin?.email);
    if (!result) return res.status(409).json({ error: 'This account can no longer be restored.' });
    await dpdpAudit(req, 'withdrawal-restore', `Restored the account ${w.clientId} after a consent withdrawal`, { clientId: w.clientId });
    require('../utils/supportMail').sendWithdrawalRestored({ client: result.client });
    res.json({ ok: true, clientId: w.clientId });
  } catch (err) {
    console.error('[admin dpdp restore]', err);
    res.status(500).json({ error: 'Could not restore the account' });
  }
});

// POST /api/admin/dpdp/withdrawals/:id/delete-now -- the person wants it gone now, not after the cooling-off period
router.post('/dpdp/withdrawals/:id/delete-now', requireAdmin, async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ error: 'Invalid id' });
    const w = await PrivacyWithdrawal.findById(req.params.id);
    if (!w) return res.status(404).json({ error: 'Withdrawal not found' });
    if (w.status !== 'pending') return res.status(409).json({ error: 'This account is not waiting to be deleted.' });
    const done = await require('../utils/withdrawal').purgeWithdrawal(w);
    if (!done) return res.status(409).json({ error: 'This account is not waiting to be deleted any more.' });
    await dpdpAudit(req, 'withdrawal-delete-now', `Deleted the account ${w.clientId} for good, before the end of the cooling-off period`, { clientId: w.clientId });
    res.json({ ok: true, clientId: w.clientId });
  } catch (err) {
    console.error('[admin dpdp delete-now]', err);
    res.status(500).json({ error: 'Could not delete the account' });
  }
});

// GET /api/admin/dpdp/data-copy/:clientId -- the "copy of my data" answer: one Excel file with everything held about the
// person. Staff then send it ONLY to the phone number or email on the account (see DPDP Compliance & SOP). Every
// download is written to the audit log, because it is a full copy of someone's personal data.
router.get('/dpdp/data-copy/:clientId', requireAdmin, async (req, res) => {
  try {
    const built = await require('../utils/dataCopy').buildDataCopy(String(req.params.clientId), { requestedBy: String(req.admin?.email || '') });
    if (!built) return res.status(404).json({ error: 'That client no longer exists.' });
    await require('../models/AdminAuditLog').create({
      kind: 'dpdp',
      adminEmail: String(req.admin?.email || ''),
      action: 'data-copy-download',
      summary: `Downloaded a copy of the data of ${built.client.clientId}`,
      details: { clientId: built.client.clientId },
    }).catch(() => {});
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="huntstag-data-${built.client.clientId}.xlsx"`);
    res.end(built.buffer);
  } catch (err) {
    console.error('[admin dpdp data-copy]', err);
    res.status(500).json({ error: 'Could not build the data copy' });
  }
});

// POST /api/admin/dpdp/withdrawals/seen -- the admin has looked at the withdrawals (clears the sidebar badge)
router.post('/dpdp/withdrawals/seen', requireAdmin, async (req, res) => {
  try {
    const r = await PrivacyWithdrawal.updateMany({ seenByAdmin: false }, { $set: { seenByAdmin: true, seenAt: new Date(), seenBy: String(req.admin?.email || 'admin') } });
    res.json({ ok: true, marked: r.modifiedCount || 0 });
  } catch (err) {
    console.error('[admin dpdp seen]', err);
    res.status(500).json({ error: 'Failed to mark as seen' });
  }
});

module.exports = router;
