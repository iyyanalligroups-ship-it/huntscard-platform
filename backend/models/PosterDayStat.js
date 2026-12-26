const mongoose = require('mongoose');

// One row per poster per day: how many times its page was opened and how many times "Add to cart" was pressed.
// Kept per day so "most viewed / most popular" can look at a recent window instead of all time. Purchases are not
// stored here -- they are counted from paid MagicPosterOrder rows (see utils/posterStats.js).
const PosterDayStatSchema = new mongoose.Schema(
  {
    pieceId: { type: mongoose.Schema.Types.ObjectId, required: true },
    day: { type: String, required: true }, // 'YYYY-MM-DD'
    views: { type: Number, default: 0 },
    cartAdds: { type: Number, default: 0 },
    createdAt: { type: Date, default: Date.now, expires: 60 * 60 * 24 * 120 }, // old days are dropped by Mongo itself
  },
  { versionKey: false }
);
PosterDayStatSchema.index({ pieceId: 1, day: 1 }, { unique: true });
PosterDayStatSchema.index({ day: 1 });

module.exports = mongoose.model('PosterDayStat', PosterDayStatSchema);
