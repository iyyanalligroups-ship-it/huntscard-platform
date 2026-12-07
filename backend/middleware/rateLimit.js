// Extra rate limits for the unauthenticated entry points (login, OTP, forgot password). They work TOGETHER with the
// per-IP limits that already exist in routes/auth.js:
//   - per ACCOUNT (the phone / email in the request): stops guessing one account's password or code from many IP addresses,
//     and stops SMS / e-mail bombing one person. These are the tight ones.
//   - per IP address: stops one machine from trying many accounts. Mobile networks in India put MANY people behind one
//     IP address (carrier NAT), so the IP limits are generous on purpose.
// A wrong-code counter already exists per code (loginOtpAttempts ...), but asking for a NEW code resets it. The "failures
// only" limiters below count wrong answers per account over a longer time, so new codes do not give new guesses.
// State is kept in this process's memory (a restart resets it). RATE_LIMIT=off switches everything off.
// Limits can be changed with the RL_* variables below.

const { rateLimit } = require('express-rate-limit');

const num = (value, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

const MIN = 60 * 1000;
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

// One key for the same person whichever way they write it: a phone number (+91 98765 43210 == 9876543210) or an e-mail.
// "" when the request names nobody (then the account limiters do nothing).
function accountOf(req) {
  const b = req.body || {};
  for (const field of ['identifier', 'loginEmail', 'email', 'phone']) {
    const raw = b[field];
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const text = raw.trim().toLowerCase();
    if (!text.includes('@')) {
      const digits = text.replace(/\D/g, '');
      if (digits.length >= 10) return `p:${digits.slice(-10)}`;
    }
    return `e:${text.slice(0, 120)}`;
  }
  return '';
}

function tooMany(message) {
  return (req, res, next, options) => {
    res.status(options.statusCode).json({ error: message });
  };
}

// by: 'ip' or 'account'. skipLoopback (default true) ignores requests whose address is this machine: that happens when
// nginx does not pass the real address on, and then every user would share one counter and lock each other out.
function makeLimiter({ windowMs, limit, by, message, failuresOnly = false, skipLoopback = true, env = process.env }) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skipSuccessfulRequests: failuresOnly, // count only answers with status 400 or more
    skip: (req) => env.RATE_LIMIT === 'off' || (by === 'ip' && skipLoopback && LOOPBACK.has(req.ip)) || (by === 'account' && !accountOf(req)),
    ...(by === 'account' ? { keyGenerator: (req) => `acct:${accountOf(req)}` } : {}), // for 'ip' the default key (req.ip) is used
    handler: tooMany(message),
  });
}

const WAIT = 'Too many attempts. Please wait a few minutes and try again.';
const OTP_WAIT = 'Too many code requests. Please wait a few minutes and try again.';

function buildLimiters(opts = {}) {
  const env = opts.env || process.env;
  const skipLoopback = opts.skipLoopback !== false;
  const make = (cfg) => makeLimiter({ ...cfg, skipLoopback, env });
  return {
    // password login: 10 FAILED tries per account in 15 minutes (a good login is not counted)
    loginAccount: make({ by: 'account', failuresOnly: true, windowMs: 15 * MIN, limit: num(env.RL_LOGIN_ACCOUNT, 10), message: WAIT }),
    // admin login: same idea, the account is the admin e-mail
    adminLoginAccount: make({ by: 'account', failuresOnly: true, windowMs: 15 * MIN, limit: num(env.RL_ADMIN_LOGIN_ACCOUNT, 10), message: WAIT }),
    // sending a code costs money and can annoy a person: 5 per account per 15 minutes, 10 per IP per 15 minutes
    otpSendAccount: make({ by: 'account', windowMs: 15 * MIN, limit: num(env.RL_OTP_ACCOUNT, 5), message: OTP_WAIT }),
    otpSendIp: make({ by: 'ip', windowMs: 15 * MIN, limit: num(env.RL_OTP_IP, 10), message: OTP_WAIT }),
    // checking a code: 10 WRONG answers per account per hour (about 240 guesses a day at most, however many new codes are asked)
    verifyAccount: make({ by: 'account', failuresOnly: true, windowMs: 60 * MIN, limit: num(env.RL_VERIFY_ACCOUNT, 10), message: WAIT }),
    verifyIp: make({ by: 'ip', windowMs: 15 * MIN, limit: num(env.RL_VERIFY_IP, 30), message: WAIT }),
  };
}

const limiters = buildLimiters();

module.exports = { buildLimiters, makeLimiter, accountOf, ...limiters };
