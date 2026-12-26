const CardPlan = require('../models/CardPlan');

// Resolves a Card (or Client, which has the same cardType/cardVariantId
// shape) into its real plan/variant info -- name, shape, print images,
// and the plan-level flags that gate AR/Magic/design-upload. Generalizes
// the join routes/admin.js's GET /fulfillment used to build inline
// (`${planKey}:${variantId}` -> {name, shape}) before this existed.
//
// Batch-friendly: buildVariantMap does ONE CardPlan query for however
// many cards you're resolving, so a route handling a list of cards (like
// /fulfillment) doesn't hit the DB once per card.
async function buildVariantMap(cards) {
  const planKeys = [...new Set(cards.map((c) => c.cardType).filter(Boolean))];
  const plans = await CardPlan.find({ key: { $in: planKeys } })
    .select('key name variants requiresDesignUpload arEnabled zingEnabled magicEnabled');
  const variantByKey = {};
  const planByKey = {};
  for (const p of plans) {
    planByKey[p.key] = p;
    for (const v of p.variants) {
      variantByKey[`${p.key}:${v._id.toString()}`] = v;
    }
  }
  return { variantByKey, planByKey };
}

// Single-card convenience wrapper -- don't call this in a loop, use
// buildVariantMap once + resolveCardVariant per card instead.
async function resolveCardVariant(card, mapsOrNull) {
  const maps = mapsOrNull || (await buildVariantMap([card]));
  const plan = maps.planByKey[card.cardType] || null;
  let variant = card.cardVariantId ? maps.variantByKey[`${card.cardType}:${String(card.cardVariantId)}`] : null;
  // A card with no cardVariantId chosen yet (e.g. onboarded from the
  // admin's "create client" form, which only picks a PLAN, not a
  // variant) has nothing genuinely ambiguous to resolve when the plan
  // only offers ONE variant -- there's no other option it could mean.
  // Without this, a single-variant plan's already-uploaded design/video
  // never resolved for a client who hadn't separately picked "the only
  // choice" too, showing as if nothing had been uploaded at all. Only
  // kicks in when cardVariantId is genuinely unset -- an explicit but
  // stale/mismatched cardVariantId still resolves to no variant, same as
  // before, rather than silently overriding it.
  if (!variant && !card.cardVariantId && plan?.variants?.length === 1) {
    variant = plan.variants[0];
  }
  // Shape specifically (as opposed to the exact image/finish) is often
  // still unambiguous even across MULTIPLE variants, when every one of
  // them happens to share the same physical shape (e.g. a plan offering
  // 5 different vertical finishes) -- there's genuinely only one possible
  // answer for "is this card vertical or horizontal" even though which
  // exact finish it is stays unknown without a real cardVariantId. Falls
  // back to that shared shape instead of the hardcoded 'horizontal'
  // default below, without ever guessing which specific variant.
  let fallbackShape = 'horizontal';
  if (!variant && plan?.variants?.length > 0) {
    const shapes = new Set(plan.variants.map((v) => v.shape));
    if (shapes.size === 1) fallbackShape = plan.variants[0].shape;
  }
  return {
    hasVariant: Boolean(variant),
    // Same 'horizontal' fallback routes/public.js's GET /profile/:clientId
    // already uses for a client with no variant chosen (older accounts
    // from before variants existed, or a plan with none configured).
    shape: variant?.shape || fallbackShape,
    variantName: variant?.name || null,
    frontImageUrl: variant?.frontImageUrl || null,
    backImageUrl: variant?.backImageUrl || null,
    // Shared Magic Business Card video/model for this variant (see
    // CardPlan.js's own comment on these fields) -- a per-client
    // MagicBusinessCard doc's own upload still takes priority over this
    // when present; callers (admin.js's serializeMagicCard, public.js's
    // magic-card routes, profile.js's serializeMyMagicCard) apply that
    // `doc.videoUrl || resolved.videoUrl` precedence themselves.
    videoUrl: variant?.videoUrl || null,
    videoCrop: variant
      ? { x: variant.videoCropX ?? 0, y: variant.videoCropY ?? 0, width: variant.videoCropWidth ?? 1, height: variant.videoCropHeight ?? 1 }
      : null,
    modelUrl: variant?.modelUrl || null,
    modelType: variant?.modelType || null,
    requiresDesignUpload: Boolean(plan?.requiresDesignUpload),
    arEnabled: Boolean(plan?.arEnabled),
    zingEnabled: Boolean(plan?.zingEnabled),
    magicEnabled: Boolean(plan?.magicEnabled),
    // Printed-QR convention used by AR Layout/tracking: Magic plans
    // (Limited Edition + Custom Card) print the QR on the front near the
    // lower-right; standard plans print it centered on the back.
    qrSide: plan?.magicEnabled ? 'front' : 'back',
    defaultQrPosition: plan?.magicEnabled ? { x: 71, y: 80 } : { x: 50, y: 50 },
    planName: plan?.name || null,
  };
}

module.exports = { buildVariantMap, resolveCardVariant };
