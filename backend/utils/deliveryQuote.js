// Shared by the Magic Poster checkout (routes/profile.js) and the public delivery estimate on the poster page
// (routes/public.js), so the number a visitor sees on the poster page is worked out exactly like the one charged.
const mongoose = require('mongoose');
const MagicArt = require('../models/MagicArt');
const StreetArt = require('../models/StreetArt');
const DeliveryLaneRate = require('../models/DeliveryLaneRate');
const { laneForState, DEFAULT_LANE_RATES, computeDeliveryAmount, DEFAULT_POSTER_WEIGHT_GRAMS } = require('./deliveryRates');

const MAX_MAGIC_POSTER_ITEM_QUANTITY = 20;

// Resolves ONE piece's per-unit weight, defaulting a piece that hasn't had its own weightGrams set yet.
function pieceWeightGrams(piece) {
  return piece.weightGrams || DEFAULT_POSTER_WEIGHT_GRAMS;
}

// Looks up the delivery charge for one destination state + total cart weight (see models/DeliveryLaneRate.js's
// weight-tiered, per-DTDC-lane rates) -- falls back to the DTDC-derived default for that lane if it somehow has no
// saved row yet, so a brand-new/unseeded lane never blocks checkout.
async function resolveDeliveryFee(stateName, totalWeightGrams) {
  if (!stateName) return null;
  const lane = laneForState(stateName);
  const row = await DeliveryLaneRate.findOne({ lane });
  const rates = row || DEFAULT_LANE_RATES[lane];
  return computeDeliveryAmount(rates, totalWeightGrams);
}

// A cart can hold Magic Art and Street Art pieces. Ids are unique across both collections, so the piece is looked up
// in each and the CLIENT's idea of what kind it is never matters. Returns { [id]: { piece, kind } }.
async function loadPosterPieces(artIds) {
  const valid = artIds.filter((id) => mongoose.isValidObjectId(id));
  const [magic, street] = await Promise.all([
    MagicArt.find({ _id: { $in: valid } }),
    StreetArt.find({ _id: { $in: valid } }),
  ]);
  const byId = {};
  for (const p of magic) byId[p._id.toString()] = { piece: p, kind: 'magic' };
  // Street Art is no longer sold, so it never resolves into a cart line (an old cart item for one is rejected as not found).
  void street;
  return byId;
}

module.exports = { MAX_MAGIC_POSTER_ITEM_QUANTITY, pieceWeightGrams, resolveDeliveryFee, loadPosterPieces };
