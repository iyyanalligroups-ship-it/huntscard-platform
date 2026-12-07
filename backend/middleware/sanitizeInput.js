// NoSQL injection guard. A request like  POST /login {"identifier":{"$ne":null},"password":{"$ne":null}}  or  ?clientId[$ne]=x
// would reach a Mongo query as an operator instead of a plain value. This removes every key that starts with "$"
// (and the prototype keys) from the JSON body and the query string, at any depth, before any route sees them.
// Many routes also wrap values in str() (utils/upload.js); this is the second wall for the ones that do not
// (for example ChatMessage.findOne({ _id: req.body.replyTo })).
// Route params (req.params) are always plain strings, so a value like "$ne" there is only text and needs no cleaning.
// Not covered: multipart bodies (file uploads). multer fills req.body after this runs; no upload route passes a body field
// straight into a query (checked), and they use str() for text fields.

const BAD_KEY = /^\$|^__proto__$|^constructor$|^prototype$/;
const MAX_DEPTH = 10;

// Returns a cleaned copy; `stats.removed` counts the keys that were dropped.
function clean(value, stats, depth = 0) {
  if (!value || typeof value !== 'object') return value;
  if (depth > MAX_DEPTH) {
    stats.removed += 1; // absurdly deep: cut it off instead of walking it
    return undefined;
  }
  if (Array.isArray(value)) return value.map((v) => clean(v, stats, depth + 1));
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value; // Date, Buffer, ObjectId ... are left alone
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    if (BAD_KEY.test(key)) {
      stats.removed += 1;
      continue;
    }
    out[key] = clean(item, stats, depth + 1);
  }
  return out;
}

function sanitizeInput(req, res, next) {
  const stats = { removed: 0 };
  if (req.body && typeof req.body === 'object') req.body = clean(req.body, stats);
  if (req.query && typeof req.query === 'object') req.query = clean(req.query, stats);
  if (stats.removed > 0) {
    // keys only, never values: the values can be passwords or tokens
    console.warn(`[security] removed ${stats.removed} unsafe key(s) from input: ${req.method} ${String(req.originalUrl || '').split('?')[0]} id=${req.id || '-'}`);
  }
  next();
}

module.exports = { sanitizeInput, clean };
