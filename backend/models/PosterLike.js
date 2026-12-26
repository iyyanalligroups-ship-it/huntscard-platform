const mongoose = require('mongoose');

// One like on a Magic Poster / Street Art piece. Visitors do not need an account, so a like belongs to a random
// visitor id the browser keeps (see client-app/src/posterLikes.js). The unique index means one visitor can like a
// piece once, and unliking deletes the row.
const PosterLikeSchema = new mongoose.Schema(
  {
    pieceId: { type: mongoose.Schema.Types.ObjectId, required: true },
    visitorId: { type: String, required: true },
    // Set when the visitor was logged in: the like then follows the account to other devices and shows in the dashboard.
    clientId: { type: String, default: null },
    createdAt: { type: Date, default: Date.now },
  },
  { versionKey: false }
);
PosterLikeSchema.index({ pieceId: 1, visitorId: 1 }, { unique: true });
PosterLikeSchema.index({ visitorId: 1 });
PosterLikeSchema.index({ clientId: 1 }, { partialFilterExpression: { clientId: { $type: 'string' } } });
PosterLikeSchema.index({ createdAt: 1 });

module.exports = mongoose.model('PosterLike', PosterLikeSchema);
