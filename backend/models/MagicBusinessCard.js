const mongoose = require('mongoose');
const { MAGIC_BUTTON_THEMES, DEFAULT_MAGIC_BUTTON_THEME } = require('../utils/magicThemes');

// Position for ONE admin-defined custom Magic component (see
// AttributeDefinition.magicComponent) -- same {x,y,z} shape as the
// built-in contactX/Y/Z etc. fields below, just keyed dynamically since
// the set of custom components can grow without a schema change (same
// "own Map, own system" pattern ArLayout.customElements already uses for
// the main AR Layout's own custom components).
const magicElementPositionSchema = new mongoose.Schema(
  {
    x: { type: Number, default: 50 },
    y: { type: Number, default: 120 },
    z: { type: Number, min: 0, max: 100, default: 0 },
    // In-plane rotation, degrees, -180..180 -- how the button itself is
    // tilted, independent of its x/y/z placement.
    rotation: { type: Number, min: -180, max: 180, default: 0 },
  },
  { _id: false }
);

// One doc per client -- unlike MagicArt's shared gallery, this is a
// personal AR image+video pair admin assigns to an individual client
// (their own "Magic Business Card"). No name/description fields, unlike
// MagicArt -- there's nothing to label, it's already known whose card
// this is. Same crop-metadata shape as MagicArt otherwise, so the admin
// upload UI (ClientDetail.jsx) and playback logic can mirror MagicArt's
// proven pattern exactly.
const magicBusinessCardSchema = new mongoose.Schema(
  {
    clientId: { type: String, required: true, trim: true },
    // Which of that client's PHYSICAL cards this doc belongs to (see
    // models/Card.js's own cardNumber) -- a client with several physical
    // cards (different purchased variants/shapes/videos) gets one Magic
    // Business Card doc per card, not one shared arrangement for all of
    // them. See the schema-level unique index below.
    cardNumber: { type: Number, default: null },
    // A real physical business card is 85x55mm -- 'horizontal' (85mm
    // wide, 55mm tall) or 'vertical' (55mm wide, 85mm tall). No longer
    // client-settable -- routes/utils/cardVariant.js resolves this from
    // whatever the client actually purchased for THIS specific card
    // (Card.cardVariantId -> CardPlan.variants[].shape) and the response
    // always overrides this stored value with that resolved shape. Kept
    // as a real field (not computed-only) since the existing crop-sizing
    // math in MagicBusinessCard.jsx/ClientDetail.jsx reads it directly.
    cardType: { type: String, enum: ['vertical', 'horizontal'] },
    // No longer a client upload for most plans -- see utils/cardVariant.js.
    // Custom Card reuses the design uploaded at checkout
    // (Client.customDesignFrontUrl/backDesignUrl); every other plan uses
    // its purchased variant's own frontImageUrl (CardPlan.variants[]).
    // These raw fields stay in the schema as an admin-only escape hatch
    // (never exposed to a client upload route) rather than being removed
    // outright.
    imageUrl: { type: String, trim: true },
    imageWidth: Number,
    imageHeight: Number,
    videoUrl: { type: String, trim: true },
    // Advertisement video: slides out to the right of the card when it is scanned (width grows left to right). Plays only while adEnabled.
    adVideoUrl: { type: String, trim: true, default: null },
    adEnabled: { type: Boolean, default: false },
    // Where the advertisement video sits relative to the card (percent of the card's own width/height; x/y = its top-left corner,
    // 0-100 is on the card), its size, and a rotation. null = the built-in default (just right of the card, top-aligned, 90% wide, natural height).
    adX: { type: Number, default: null },
    adY: { type: Number, default: null },
    adWidth: { type: Number, default: null },
    adHeight: { type: Number, default: null },
    adRotation: { type: Number, default: null },
    // The client's AR Layout 3D model (Client.arModelUrl) shown on this card in the Magic scan: off until switched on, then placed with these
    // (x/y = its centre, percent of the card; z = height off the card 0-100; scale; rotations in degrees). null = the built-in default.
    magicModelEnabled: { type: Boolean, default: false },
    mmX: { type: Number, default: null },
    mmY: { type: Number, default: null },
    mmZ: { type: Number, default: null },
    mmScale: { type: Number, default: null },
    mmRotX: { type: Number, default: null },
    mmRotY: { type: Number, default: null },
    mmRotZ: { type: Number, default: null },
    // Optional 3D model shown ANCHORED to the tracked card in Magic
    // Camera, in addition to (not instead of) the flat video above --
    // additive so it doesn't touch the existing video-required activation
    // rule. Same .glb/.fbx-only, extension-gated upload as Profile
    // Settings' own arModelUrl/arModelType slot (see routes/profile.js's
    // MODEL_EXTENSIONS) -- reusing that exact convention rather than
    // inventing a second one.
    modelUrl: { type: String, trim: true, default: null },
    modelType: { type: String, enum: ['glb', 'fbx', null], default: null },
    // Audio / Sound Effect exclusively uploaded by Admin for Special Edition cards.
    audioUrl: { type: String, trim: true, default: null },
    // Display-only crop, fractional (0-1) within the ORIGINAL video's own
    // pixel size -- same as MagicArt.js, applied at playback via a
    // texture UV transform, the uploaded file itself is never re-encoded.
    videoCropX: Number,
    videoCropY: Number,
    videoCropWidth: Number,
    videoCropHeight: Number,
    // Lets admin upload/crop in draft before it's visible on the client's
    // dashboard -- the client-facing GET only returns data when active.
    active: { type: Boolean, default: false },
    // Where the client dragged the AR QR onto their own card design (see
    // MagicBusinessCard.jsx) -- percentages of the card image (0-100 on
    // each axis), same convention the main AR Layout system already uses
    // for element positions, so this stays visually intuitive if either
    // ever needs to be cross-referenced. Composited into the printable
    // download at this exact spot (see handleDownloadImage) rather than
    // shipping as a separate QR file the client has to place themselves.
    // Defaults to the bottom-right corner, clear of a typically-centered
    // design -- 71/80, not a rounder-looking 82/82, verified against a
    // real working card (see routes/admin.js's DEFAULT_QR_POSITION,
    // applied there on every image (re-)upload so an existing doc still
    // sitting at the old 82/82 default gets corrected too, not just
    // brand new ones).
    qrX: { type: Number, min: 0, max: 100, default: 71 },
    qrY: { type: Number, min: 0, max: 100, default: 80 },
    // AR component positions (contact/portfolio/social/huntsworld -- the
    // same 4 built-ins the main AR Layout system has) -- deliberately
    // separate from that system's own positions, not derived/synced from
    // them (only the underlying link VALUES, e.g. a client's phone
    // number or Instagram URL, are shared -- see MagicCamera.jsx, which
    // reads those from the client's public profile). This system has its
    // own shapes (rectangular buttons, not AR Layout's round pills) and
    // its own 3D placement relative to THIS card's tracked image, so it
    // needs its own saved arrangement.
    // x/y are percentages of the card image (0-100 = on the card; can go
    // outside that range to float above/below/beside it, same permissive
    // range as the main AR Layout system). z is height off the card's
    // own surface, toward the viewer, 0-100 (0 = flat on the card).
    // rotation: in-plane tilt, degrees (-180..180), independent of x/y/z --
    // same "own field per built-in" pattern, defaults to 0 (upright).
    contactX: { type: Number, default: 20 },
    contactY: { type: Number, default: 120 },
    contactZ: { type: Number, min: 0, max: 100, default: 0 },
    contactRotation: { type: Number, min: -180, max: 180, default: 0 },
    portfolioX: { type: Number, default: 50 },
    portfolioY: { type: Number, default: 120 },
    portfolioZ: { type: Number, min: 0, max: 100, default: 0 },
    portfolioRotation: { type: Number, min: -180, max: 180, default: 0 },
    socialX: { type: Number, default: 80 },
    socialY: { type: Number, default: 120 },
    socialZ: { type: Number, min: 0, max: 100, default: 0 },
    socialRotation: { type: Number, min: -180, max: 180, default: 0 },
    // Own row below the other three by default, so it doesn't start out
    // crowding/overlapping them.
    huntsworldX: { type: Number, default: 50 },
    huntsworldY: { type: Number, default: 145 },
    huntsworldZ: { type: Number, min: 0, max: 100, default: 0 },
    huntsworldRotation: { type: Number, min: -180, max: 180, default: 0 },
    // Positions for admin-defined custom Magic components (see
    // AttributeDefinition.magicComponent) -- same idea as the named
    // fields above, but for a set that can grow without a schema change.
    magicElements: { type: Map, of: magicElementPositionSchema, default: {} },
    // Look of the floating buttons on this card (see utils/magicThemes.js) -- the client picks it on the Magic Business Card page.
    buttonTheme: { type: String, enum: MAGIC_BUTTON_THEMES, default: DEFAULT_MAGIC_BUTTON_THEME },
    // Flips true the first time this client ever saves a component
    // position of their own (see routes/profile.js's component-position
    // route). Until then, the fields above sit at their hardcoded schema
    // defaults, which routes/utils/magicLayout.js's merge helper ignores
    // in favor of admin's own MagicLayoutDefault -- so an untouched
    // client starts from whatever admin most recently set as the shared
    // default, not a value nobody actually chose.
    layoutCustomized: { type: Boolean, default: false },
    updatedBy: { type: String, trim: true },
  },
  { timestamps: true }
);

// One doc per (clientId, cardNumber) pair -- replaces the old bare
// clientId-unique constraint now that a client can have several physical
// cards, each with their own arrangement.
magicBusinessCardSchema.index({ clientId: 1, cardNumber: 1 }, { unique: true });

module.exports = mongoose.model('MagicBusinessCard', magicBusinessCardSchema);
