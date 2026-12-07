// Request IDs and request logging.
// Every request gets a short ID. It is returned in the X-Request-Id response header and written in the log lines,
// so one failing request can be followed through the PM2 logs:  pm2 logs huntscard-api | grep <id>

const crypto = require('crypto');

// An ID sent in by nginx or a caller is reused only when it is plain letters, digits, dot, dash or underscore
// (so nobody can put a new line or other text into the log).
const VALID_ID = /^[A-Za-z0-9._-]{8,64}$/;

function requestId(req, res, next) {
  const incoming = req.get('x-request-id');
  req.id = incoming && VALID_ID.test(incoming) ? incoming : crypto.randomBytes(6).toString('hex');
  res.setHeader('X-Request-Id', req.id);
  next();
}

// The path without the query string: the query can hold tokens, signed file links or search text.
const pathOf = (req) => String(req.originalUrl || req.url || '').split('?')[0];

// One JSON line per request (production) or a readable line (development), written when the response is finished.
// write() is injectable so tests can capture the lines.
function accessLog({ env = process.env, write = (line) => console.log(line) } = {}) {
  // JSON lines when NODE_ENV=production, or when LOG_FORMAT=json is set (without touching NODE_ENV); LOG_FORMAT=text forces the readable line
  const json = env.LOG_FORMAT ? env.LOG_FORMAT === 'json' : env.NODE_ENV === 'production';
  return (req, res, next) => {
    const start = process.hrtime.bigint();
    res.on('finish', () => {
      const ms = Math.round(Number(process.hrtime.bigint() - start) / 1e4) / 100; // 2 decimals
      if (json) {
        write(JSON.stringify({
          time: new Date().toISOString(), id: req.id, method: req.method, path: pathOf(req), status: res.statusCode, ms,
        }));
      } else {
        write(`${req.id} ${req.method} ${pathOf(req)} ${res.statusCode} - ${ms} ms`);
      }
    });
    next();
  };
}

module.exports = { requestId, accessLog, VALID_ID };
