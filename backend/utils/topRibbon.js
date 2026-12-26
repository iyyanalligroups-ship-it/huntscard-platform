// The moving ribbon above the public website's header. Text is typed in the admin; until something is saved the
// website shows its own short built-in lines (client-app/src/components/TopRibbon.jsx keeps that copy).
const SPEEDS = ['slow', 'normal', 'fast'];
const MAX_ITEMS = 10;
const MAX_LEN = 140;

// Cleans the admin form body. Returns { value } (what to $set) or { error }.
function cleanTopRibbon(body) {
  if (!body || typeof body !== 'object') return { error: 'topRibbon is required' };
  const out = {};
  if (body.enabled !== undefined) out.enabled = Boolean(body.enabled);
  if (body.speed !== undefined) {
    if (!SPEEDS.includes(body.speed)) return { error: `speed must be one of: ${SPEEDS.join(', ')}` };
    out.speed = body.speed;
  }
  if (body.items === null) out.items = null; // back to the built-in lines
  else if (body.items !== undefined) {
    if (!Array.isArray(body.items)) return { error: 'items must be a list' };
    if (body.items.length > MAX_ITEMS) return { error: `At most ${MAX_ITEMS} lines` };
    out.items = body.items.map((t) => String(t ?? '').trim().slice(0, MAX_LEN)).filter(Boolean);
  }
  return { value: out };
}

// What the public site receives. items is omitted until the admin saves their own lines.
function publicTopRibbon(stored) {
  const src = stored && typeof stored.toObject === 'function' ? stored.toObject() : stored || {};
  const out = { enabled: src.enabled !== false, speed: SPEEDS.includes(src.speed) ? src.speed : 'normal' };
  if (Array.isArray(src.items)) out.items = src.items;
  return out;
}

module.exports = { SPEEDS, cleanTopRibbon, publicTopRibbon };
