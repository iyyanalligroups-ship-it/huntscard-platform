// Automatic badges for Magic Poster / Street Art cards, worked out from what visitors actually do:
//   purchases  = units on PAID orders in the window
//   likes      = hearts given in the window
//   cartAdds   = "Add to cart" presses
//   views      = poster page opens
// popularity score = purchases x 10 + likes x 5 + cartAdds x 3 + views x 1. Nothing here is typed by hand.
//   Top seller   -> the piece with the most purchases (at least MIN_PURCHASES)
//   Most popular -> the highest score among the others (at least MIN_SCORE)
//   Most viewed  -> the most page opens among the rest (at least MIN_VIEWS)
// A piece gets at most one automatic badge, and a badge goes to a piece only if it clears its minimum, so a
// brand-new site shows none until there is real activity.

const PosterDayStat = require('../models/PosterDayStat');
const PosterLike = require('../models/PosterLike');
const MagicPosterOrder = require('../models/MagicPosterOrder');
const mongoose = require('mongoose');

const WINDOW_DAYS = 30;
const MIN_PURCHASES = 1;
const MIN_SCORE = 10;
const MIN_VIEWS = 20;
const WEIGHTS = { purchases: 10, likes: 5, cartAdds: 3, views: 1 };

const dayKey = (d = new Date()) => d.toISOString().slice(0, 10);
const score = (s) => s.purchases * WEIGHTS.purchases + (s.likes || 0) * WEIGHTS.likes + s.cartAdds * WEIGHTS.cartAdds + s.views * WEIGHTS.views;

// stats: Map(id -> {views, cartAdds, purchases}); ids: the pieces that may receive a badge.
// Returns Map(id -> { key, text, tone }). Pure function, no database.
function computeAutoBadges(stats, ids) {
  const get = (id) => stats.get(String(id)) || { views: 0, cartAdds: 0, purchases: 0, likes: 0 };
  const out = new Map();
  const pick = (pool, valueOf, min, badge) => {
    let best = 0;
    for (const id of pool) best = Math.max(best, valueOf(get(id)));
    if (best < min) return;
    for (const id of pool) if (valueOf(get(id)) === best) out.set(String(id), badge);
  };
  const open = () => ids.map(String).filter((id) => !out.has(id));
  pick(open(), (s) => s.purchases, MIN_PURCHASES, { key: 'top-seller', text: 'Top seller', tone: 'dark' });
  pick(open(), score, MIN_SCORE, { key: 'most-popular', text: 'Most popular', tone: 'gold' });
  pick(open(), (s) => s.views, MIN_VIEWS, { key: 'most-viewed', text: 'Most viewed', tone: 'blue' });
  return out;
}

let cache = null; // { at, stats }
const CACHE_MS = 5 * 60 * 1000;

async function loadStats({ fresh = false } = {}) {
  if (!fresh && cache && Date.now() - cache.at < CACHE_MS) return cache.stats;
  const since = new Date(Date.now() - WINDOW_DAYS * 86400000);
  const stats = new Map();
  const bucket = (id) => {
    const key = String(id);
    if (!stats.has(key)) stats.set(key, { views: 0, cartAdds: 0, purchases: 0, likes: 0 });
    return stats.get(key);
  };
  const [days, bought, liked] = await Promise.all([
    PosterDayStat.aggregate([
      { $match: { day: { $gte: dayKey(since) } } },
      { $group: { _id: '$pieceId', views: { $sum: '$views' }, cartAdds: { $sum: '$cartAdds' } } },
    ]),
    MagicPosterOrder.aggregate([
      { $match: { paymentStatus: 'paid', createdAt: { $gte: since } } },
      { $unwind: '$items' },
      { $group: { _id: '$items.magicArtId', purchases: { $sum: '$items.quantity' } } },
    ]),
    PosterLike.aggregate([{ $match: { createdAt: { $gte: since } } }, { $group: { _id: '$pieceId', likes: { $sum: 1 } } }]),
  ]);
  for (const d of days) Object.assign(bucket(d._id), { views: d.views, cartAdds: d.cartAdds });
  for (const b of bought) bucket(b._id).purchases = b.purchases;
  for (const l of liked) bucket(l._id).likes = l.likes;
  cache = { at: Date.now(), stats };
  return stats;
}

// Adds to each already-serialised piece: autoBadges = [{key,text,tone}] (empty if none) and likeCount (all-time hearts).
async function attachAutoBadges(pieces) {
  let badges = new Map();
  const counts = new Map();
  try {
    const rows = await PosterLike.aggregate([{ $match: { pieceId: { $in: pieces.map((p) => p._id) } } }, { $group: { _id: '$pieceId', n: { $sum: 1 } } }]);
    for (const r of rows) counts.set(String(r._id), r.n);
  } catch (err) {
    console.error('[posterStats] could not count likes:', err.message);
  }
  try {
    const stats = await loadStats();
    badges = computeAutoBadges(stats, pieces.filter((p) => p.allowAutoBadges !== false).map((p) => p._id));
  } catch (err) {
    console.error('[posterStats] could not work out automatic badges:', err.message); // cards simply show none
  }
  return pieces.map((p) => ({ ...p, likeCount: counts.get(String(p._id)) || 0, autoBadges: badges.has(String(p._id)) ? [badges.get(String(p._id))] : [] }));
}

async function recordEvent(pieceId, type) {
  if (!mongoose.isValidObjectId(pieceId)) return false;
  const field = type === 'view' ? 'views' : type === 'cart' ? 'cartAdds' : null;
  if (!field) return false;
  await PosterDayStat.updateOne({ pieceId, day: dayKey() }, { $inc: { [field]: 1 }, $setOnInsert: { createdAt: new Date() } }, { upsert: true });
  return true;
}

// Heart on/off for one visitor. Returns { liked, likes } (likes = all-time count for the piece).
// clientId (optional) = the logged-in account: one like per account per poster, whichever device it came from.
async function setLike(pieceId, visitorId, liked, clientId = null) {
  if (!mongoose.isValidObjectId(pieceId)) throw new Error('Unknown poster');
  const who = clientId ? { $or: [{ clientId }, { visitorId }] } : { visitorId };
  if (liked) {
    const existing = await PosterLike.findOne({ pieceId, ...who });
    if (!existing) await PosterLike.create({ pieceId, visitorId, clientId });
    else if (clientId && !existing.clientId) await PosterLike.updateOne({ _id: existing._id }, { clientId });
  } else {
    await PosterLike.deleteMany({ pieceId, ...who });
  }
  cache = null; // the next card list picks the new like up
  return { liked: Boolean(liked), likes: await PosterLike.countDocuments({ pieceId }) };
}

// Pieces this visitor (and, when logged in, this account) has liked. Likes given while logged out on this browser are
// attached to the account the first time it asks, so they follow the person from then on.
async function likedIds(visitorId, clientId = null) {
  if (clientId && visitorId) await PosterLike.updateMany({ visitorId, clientId: null }, { clientId });
  const rows = await PosterLike.find(clientId ? { $or: [{ clientId }, { visitorId }] } : { visitorId }).select('pieceId').limit(500).lean();
  return [...new Set(rows.map((r) => String(r.pieceId)))];
}

module.exports = { setLike, likedIds, WINDOW_DAYS, WEIGHTS, MIN_PURCHASES, MIN_SCORE, MIN_VIEWS, computeAutoBadges, loadStats, attachAutoBadges, recordEvent, score };
