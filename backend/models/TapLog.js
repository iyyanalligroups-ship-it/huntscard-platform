const mongoose = require('mongoose');

// One row per open of a public profile: when, how (card tap / QR / link), which card number and what kind of device.
// No IP address, name or city is kept. Old rows are dropped by Mongo itself after 12 months.
const TapLogSchema = new mongoose.Schema(
  {
    clientId: { type: String, required: true },
    source: { type: String, enum: ['nfc', 'qr', 'link'], required: true },
    cardNumber: { type: Number, default: null },
    device: { type: String, enum: ['android', 'iphone', 'desktop', 'other'], default: 'other' },
    at: { type: Date, default: Date.now, expires: 60 * 60 * 24 * 365 },
  },
  { versionKey: false }
);
TapLogSchema.index({ clientId: 1, at: -1 });

module.exports = mongoose.model('TapLog', TapLogSchema);
