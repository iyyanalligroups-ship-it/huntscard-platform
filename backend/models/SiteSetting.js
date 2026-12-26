const mongoose = require('mongoose');

// Single-document collection (one row, key: 'global') for site-wide
// toggles that don't belong to any one client -- currently just which
// homepage design client-app's App.jsx renders. Modeled as a singleton
// rather than a plain key-value table since there's only this one
// setting so far; if more show up later, this is where they'd go.
const siteSettingSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true, default: 'global' },
    // 'default' = Home.jsx (original hero), 'orange' = HomeD1.jsx (the
    // orange-theme redesign) -- see client-app's App.jsx for the switch.
    // 'cyber' doesn't swap the homepage component (see HomeSwitch.jsx --
    // it renders Home.jsx same as 'default'); it only applies the
    // .theme-cyber dashboard palette, same scope theme-orange had at
    // first before HomeD1.jsx existed.
    homeTheme: { type: String, enum: ['default', 'orange', 'cyber'], default: 'default' },
    // Magic Poster checkout -- flat rupee delivery charge + GST percentage,
    // both admin-editable any time (see admin-huntscard's Magic Poster
    // Settings page). GST is applied to (subtotal + deliveryFee). Each
    // MagicPosterOrder snapshots these at creation time -- changing these
    // here never rewrites a past order's charged amount.
    deliveryFee: { type: Number, default: 0 },
    gstPercent: { type: Number, default: 0 },
    // Mobile app downloads shown in the website footer. Android is an uploaded .apk; iOS is either
    // a store/TestFlight link (iosUrl) or an uploaded .ipa served through an itms-services manifest.
    appDownloads: {
      androidFile: { type: String, trim: true },
      androidSize: { type: Number },
      androidVersion: { type: String, trim: true },
      androidStoreUrl: { type: String, trim: true },
      androidUpdatedAt: { type: Date },
      iosFile: { type: String, trim: true },
      iosSize: { type: Number },
      iosUrl: { type: String, trim: true },
      iosVersion: { type: String, trim: true },
      iosBundleId: { type: String, trim: true },
    },
    // The moving ribbon above the public header -- see utils/topRibbon.js. items undefined = built-in lines.
    topRibbon: {
      enabled: { type: Boolean, default: true },
      speed: { type: String, enum: ['slow', 'normal', 'fast'], default: 'normal' },
      items: { type: [String], default: undefined },
    },
    // Text on the Magic Poster / Street Art detail page -- see utils/magicPosterPage.js. Empty = built-in text.
    magicPosterPage: {
      packaging: { en: String, hi: String },
      shipping: { en: String, hi: String },
      descriptionSingle: { en: String, hi: String },
      descriptionSet: { en: String, hi: String },
      colourNote: { en: String, hi: String },
      deliveryNote: { en: String, hi: String },
      quantityLabel: { en: String, hi: String },
      // undefined until the admin saves a list; then the saved list (possibly empty) replaces the built-in bullets
      bullets: { type: [new mongoose.Schema({ en: String, hi: String }, { _id: false })], default: undefined },
      // the questions and answers at the bottom of the page; undefined until saved, then replaces the built-in list
      faqs: {
        type: [new mongoose.Schema({ q: { en: String, hi: String }, a: { en: String, hi: String } }, { _id: false })],
        default: undefined,
      },
    },
    updatedBy: { type: String, trim: true },
  },
  { timestamps: true }
);

module.exports = mongoose.model('SiteSetting', siteSettingSchema);
