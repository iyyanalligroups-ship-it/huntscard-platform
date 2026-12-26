// Shared "what is in this pack" fields for Magic Art and Street Art pieces.
// A piece is either ONE poster ('single') or a 'set' of several posters
// (split panels + single posters) that are hung together to make one big
// picture. packContents lists what the buyer receives, one row per kind of
// piece, e.g. { label: '5-piece A3 split', size: '148.5 x 42 cm assembled',
// quantity: 1, pieces: 5 }. The page shows the total from these rows, so the
// admin never types a total that could disagree with the list.

const mongoose = require('mongoose');
const { cleanPageContent, publicPageContent, pageTextFieldsDefinition } = require('./magicPosterPage');

const PACK_TYPES = ['single', 'set'];
const BADGE_TONES = ['gold', 'dark', 'green', 'blue'];
const MAX_BADGE_LEN = 24;
const MAX_PACK_ROWS = 20;

const packContentSchemaDefinition = {
  label: { type: String, trim: true },
  size: { type: String, trim: true },
  quantity: { type: Number, default: 1 },
  pieces: { type: Number, default: 1 },
};

const packFieldsDefinition = {
  packType: { type: String, enum: PACK_TYPES, default: 'single' },
  // Free text such as "148 x 105 cm" -- the wall area a set covers once hung.
  coverage: { type: String, trim: true, default: '' },
  packContents: { type: [new mongoose.Schema(packContentSchemaDefinition, { _id: false })], default: [] },
  // Label chip on the shop card, e.g. "Most popular" / "Best value" -- free text typed by the admin, nothing is
  // hard-coded. The "Save ₹X" chip is worked out from the regular and sale price (showSaving turns it off).
  badgeLabel: { type: String, trim: true, default: '' },
  badgeTone: { type: String, enum: BADGE_TONES, default: 'gold' },
  showSaving: { type: Boolean, default: true },
  // Lets the automatic badges (Top seller / Most popular / Most viewed, see utils/posterStats.js) land on this poster.
  allowAutoBadges: { type: Boolean, default: true },
  // This poster's own page text (packaging, shipping, FAQ ...). Empty = use the shared text.
  pageText: pageTextFieldsDefinition(mongoose),
};

function toWholeNumber(value, fallback, min, max) {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

// Turns whatever the admin form sent into clean rows; rows without a label
// are dropped. Throws a message (string) when the shape is wrong.
function cleanPackContents(input) {
  if (!Array.isArray(input)) throw new Error('packContents must be a list');
  if (input.length > MAX_PACK_ROWS) throw new Error(`A pack can have at most ${MAX_PACK_ROWS} rows`);
  return input
    .map((row) => ({
      label: String(row?.label ?? '').trim().slice(0, 80),
      size: String(row?.size ?? '').trim().slice(0, 80),
      quantity: toWholeNumber(row?.quantity, 1, 1, 99),
      pieces: toWholeNumber(row?.pieces, 1, 1, 99),
    }))
    .filter((row) => row.label);
}

// Total number of printed pieces the buyer receives.
function totalPieces(contents) {
  return (contents || []).reduce((sum, row) => sum + (row.quantity || 1) * (row.pieces || 1), 0);
}

// Applies the pack fields of a request body onto a Mongoose doc. Returns an
// error message, or null when everything was fine.
function applyPackFields(doc, body) {
  try {
    if (body.packType !== undefined) {
      if (!PACK_TYPES.includes(body.packType)) return 'packType must be "single" or "set"';
      doc.packType = body.packType;
    }
    if (body.coverage !== undefined) doc.coverage = String(body.coverage || '').trim().slice(0, 80);
    if (body.packContents !== undefined) doc.packContents = cleanPackContents(body.packContents);
    if (body.badgeLabel !== undefined) doc.badgeLabel = String(body.badgeLabel || '').trim().slice(0, MAX_BADGE_LEN);
    if (body.badgeTone !== undefined) {
      if (!BADGE_TONES.includes(body.badgeTone)) return 'badgeTone must be one of: ' + BADGE_TONES.join(', ');
      doc.badgeTone = body.badgeTone;
    }
    if (body.showSaving !== undefined) doc.showSaving = Boolean(body.showSaving);
    if (body.allowAutoBadges !== undefined) doc.allowAutoBadges = Boolean(body.allowAutoBadges);
    if (body.pageText !== undefined) {
      const { value, error } = cleanPageContent(body.pageText);
      if (error) return error;
      // The form always sends the whole block: null bullets/faqs mean "use the shared / built-in list".
      const next = {};
      for (const [key, v] of Object.entries(value)) if (v !== null) next[key] = v;
      doc.pageText = next;
    }
  } catch (err) {
    return err.message;
  }
  return null;
}

// Public/admin JSON for the pack fields.
function serializePack(doc) {
  const contents = (doc.packContents || []).map((r) => ({ label: r.label, size: r.size, quantity: r.quantity, pieces: r.pieces }));
  return {
    packType: doc.packType || 'single',
    coverage: doc.coverage || '',
    packContents: contents,
    badgeLabel: doc.badgeLabel || '',
    badgeTone: doc.badgeTone || 'gold',
    showSaving: doc.showSaving !== false,
    allowAutoBadges: doc.allowAutoBadges !== false,
    pageText: publicPageContent(doc.pageText),
    totalPieces: totalPieces(contents),
  };
}

module.exports = { PACK_TYPES, packFieldsDefinition, cleanPackContents, totalPieces, applyPackFields, serializePack };
