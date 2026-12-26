const mongoose = require('mongoose');

// One line item in a Magic Poster cart order -- name/unitPrice are a
// SNAPSHOT of the MagicArt piece at purchase time (same reasoning as
// CardRequest.variantBreakdown storing a reference but resolving the
// display name at read time would be wrong here: a later admin price/name
// edit must not rewrite what this client actually paid for).
const magicPosterOrderItemSchema = new mongoose.Schema(
  {
    // Id of a MagicArt or a StreetArt piece (see `kind`); the order stores a snapshot of name/price, so no ref/populate is needed.
    magicArtId: { type: mongoose.Schema.Types.ObjectId, required: true },
    kind: { type: String, enum: ['magic', 'street'], default: 'magic' },
    name: { type: String, trim: true },
    unitPrice: { type: Number, required: true },
    quantity: { type: Number, required: true, min: 1 },
  },
  { _id: false }
);

// A cart checkout for one or more Magic Poster pieces, unlike CardRequest
// this is created UP FRONT at checkout-start (paymentStatus 'unpaid'),
// not only after payment confirms -- a cart's items + delivery address
// don't fit safely in Razorpay's own small `notes` fields the way
// upgrade-order's single plan/quantity does, so there's nowhere else to
// stash them across the create-order -> confirm gap. An abandoned/unpaid
// doc is harmless: admin's order list only ever shows paymentStatus
// 'paid' rows.
const MagicPosterOrderSchema = new mongoose.Schema(
  {
    clientId: { type: String, required: true, index: true },
    items: { type: [magicPosterOrderItemSchema], default: [] },
    // Pricing breakdown -- subtotal/deliveryFee/gstPercent/gstAmount are all
    // SNAPSHOTS of SiteSetting's global delivery/GST config at the moment
    // this order was created, same snapshot principle as items[].unitPrice
    // above -- a later admin change to the global fee/GST% must never
    // rewrite what this order actually charged. amount = the grand total
    // (subtotal + deliveryFee + gstAmount), whole rupees -- this is what
    // Razorpay actually charges (see routes/profile.js).
    subtotal: { type: Number, required: true },
    deliveryFee: { type: Number, required: true, default: 0 },
    gstPercent: { type: Number, required: true, default: 0 },
    gstAmount: { type: Number, required: true, default: 0 },
    amount: { type: Number, required: true }, // expected total, whole rupees, set at order-creation
    amountPaid: { type: Number, default: null }, // set once confirmed
    paymentStatus: { type: String, enum: ['unpaid', 'paid'], default: 'unpaid' },
    // Delivery tracking -- Ordered -> Shipping -> Delivery -> Completed,
    // forward-only (see admin.js's PATCH /magic-poster-orders/:id).
    // trackingId is entered by an admin when the order moves to shipping.
    status: { type: String, enum: ['ordered', 'shipping', 'delivery', 'completed'], default: 'ordered' },
    // Human-readable order number, assigned at creation (unlike trackingId,
    // which only exists once an order ships) -- lets a client/admin look an
    // order up from the moment it's placed. See routes/profile.js POST
    // /magic-poster/order.
    orderNumber: { type: String, required: true, unique: true, index: true },
    // Previous MO/legacy identifier retained by migrate-order-numbers.js.
    legacyOrderNumber: { type: String, default: null },
    razorpayOrderId: { type: String, default: null },
    razorpayPaymentId: { type: String, default: null },
    // Snapshot of the ClientAddress the buyer picked (or newly added) at
    // checkout -- same field shape as ClientAddress.js, copied rather
    // than referenced so a later edit/delete of the saved address never
    // rewrites what this order actually shipped to.
    delivery: {
      name: { type: String, trim: true, required: true },
      phone: { type: String, trim: true, required: true },
      line1: { type: String, trim: true, required: true },
      line2: { type: String, trim: true, default: '' },
      country: { type: String, trim: true, required: true },
      state: { type: String, trim: true, required: true },
      city: { type: String, trim: true, required: true },
      district: { type: String, trim: true, default: '' },
      pincode: { type: String, trim: true, required: true },
    },
    trackingId: { type: String, default: null },
  },
  { timestamps: true }
);

// Payment confirmation looks an order up by Razorpay payment id.
MagicPosterOrderSchema.index({ razorpayPaymentId: 1 }, { partialFilterExpression: { razorpayPaymentId: { $type: 'string' } } }); // partial: only real ids; query with stringEq() from utils/indexedQuery
// Admin 'paid and still to be ordered' count.
MagicPosterOrderSchema.index({ paymentStatus: 1, status: 1 });

module.exports = mongoose.model('MagicPosterOrder', MagicPosterOrderSchema);
