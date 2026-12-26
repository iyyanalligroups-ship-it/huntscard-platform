// Small helpers shared by the Magic Poster list (pages/MagicArt.jsx) and the
// poster detail page (pages/MagicPosterDetail.jsx). Works for both Magic Art
// and Street Art pieces -- they share the same fields.

// A4 print sheet: 210 x 297 mm upright, 297 x 210 mm on its side.
export const A4 = { vertical: '210 × 297 mm', horizontal: '297 × 210 mm' };

// Orientation comes from the uploaded image's own shape.
export function posterOrientation(piece) {
  return piece.imageWidth && piece.imageHeight && piece.imageWidth > piece.imageHeight ? 'horizontal' : 'vertical';
}

// Posters cropped in the admin's A4 step are stored at 2480x3508 / 3508x2480
// (A4 at 300 DPI). Older uploads have other shapes, so only claim "A4" when
// the stored shape matches.
export function isA4Shape(piece) {
  if (!piece.imageWidth || !piece.imageHeight) return false;
  const long = Math.max(piece.imageWidth, piece.imageHeight);
  const short = Math.min(piece.imageWidth, piece.imageHeight);
  return Math.abs(long / short - 297 / 210) < 0.03;
}

export function isSet(piece) {
  return piece.packType === 'set' && Array.isArray(piece.packContents) && piece.packContents.length > 0;
}

// The rows of the "What is in the pack" table. A set shows what the admin
// entered; a single poster gets one row made from the image's own shape.
export function packRows(piece) {
  // Whatever the admin typed wins, for a set or a single poster alike.
  if (Array.isArray(piece.packContents) && piece.packContents.length > 0) return piece.packContents;
  const orientation = posterOrientation(piece);
  return [
    {
      label: 'Single poster',
      size: isA4Shape(piece) ? `A4 · ${A4[orientation]}` : '',
      quantity: 1,
      pieces: 1,
    },
  ];
}

export function totalPieces(piece) {
  return packRows(piece).reduce((sum, row) => sum + (row.quantity || 1) * (row.pieces || 1), 0);
}

// Short badge such as "Set of 17" / "Single poster".
export function packBadge(piece) {
  return isSet(piece) ? `Set of ${totalPieces(piece)} pieces` : 'Single poster';
}

// Money the buyer saves (regular price minus sale price), 0 when there is no sale or the admin turned it off.
export function savingAmount(piece) {
  if (piece.showSaving === false) return 0;
  const regular = Number(piece.priceAmount) || 0;
  const sale = Number(piece.discountPriceAmount) || 0;
  return sale > 0 && regular > sale ? regular - sale : 0;
}

// Chips for a card: the admin's own label first, then "Save ₹X" worked out from the prices. Nothing is fixed text.
export function cardBadges(piece) {
  const out = [];
  const label = String(piece.badgeLabel || '').trim();
  if (label) out.push({ key: 'label', text: label, tone: piece.badgeTone || 'gold' });
  for (const b of piece.autoBadges || []) out.push({ key: b.key, text: b.text, tone: b.tone || 'gold' }); // from real sales / views
  const saving = savingAmount(piece);
  if (saving > 0) out.push({ key: 'save', text: `Save ₹${saving.toLocaleString('en-IN')}`, tone: 'green' });
  return out;
}

export function pieceName(piece, fallback = 'Magic Poster') {
  return piece.name || fallback;
}
