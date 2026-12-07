const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const out = require('../utils/outbound');
const { createBreaker } = require('../utils/circuitBreaker');

function fresh(mod) { delete require.cache[require.resolve(mod)]; return require(mod); }
function quiet() { const o = { log: console.log, error: console.error, warn: console.warn }; console.log = console.error = console.warn = () => {}; return () => Object.assign(console, o); }

test('circuit breaker: opens after N failures in a row, refuses at once, then lets one trial through', async () => {
  let t = 0;
  const b = createBreaker({ name: 'x', failureThreshold: 3, openMs: 1000, now: () => t, log: { log() {}, warn() {} } });
  for (let i = 0; i < 3; i++) await assert.rejects(b.run(async () => { throw new Error('down'); }));
  assert.equal(b.state(), 'open');
  let called = false;
  await assert.rejects(b.run(async () => { called = true; }), (e) => e.code === 'CIRCUIT_OPEN');
  assert.equal(called, false);
  t = 1500;
  await b.run(async () => 'ok');
  assert.equal(b.state(), 'closed');
});

test('isNetworkFailure: timeouts and unreachable hosts count, a refusal does not', () => {
  assert.ok(out.isNetworkFailure(Object.assign(new Error('x'), { name: 'TimeoutError' })));
  assert.ok(out.isNetworkFailure(Object.assign(new Error('x'), { code: 'ETIMEDOUT' })));
  assert.ok(out.isNetworkFailure(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } })));
  assert.ok(!out.isNetworkFailure(Object.assign(new Error('bad login'), { code: 'EAUTH' })));
  assert.ok(!out.isNetworkFailure(null));
});

test('smtpTimeouts: defaults and env override', () => {
  assert.deepEqual(out.smtpTimeouts({}), { connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 30000 });
  assert.equal(out.smtpTimeouts({ SMTP_TIMEOUT_MS: '5000' }).connectionTimeout, 5000);
});

test('SMS: every call carries a timeout signal; after 5 dead-gateway calls the breaker stops calling out; it never throws', async () => {
  const realFetch = global.fetch; const restore = quiet();
  process.env.BREAKER_FAILURES = '5';
  const sms = fresh('../utils/sms');
  fresh('../utils/outbound');
  const sms2 = fresh('../utils/sms');
  let calls = 0; let sawSignal = false;
  global.fetch = async (url, opts) => { calls++; sawSignal = opts && opts.signal instanceof AbortSignal; throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }); };
  try {
    for (let i = 0; i < 8; i++) await sms2.sendSms('9999999999', 'hi'); // must not throw
    assert.equal(calls, 5);
    assert.ok(sawSignal);
  } finally { global.fetch = realFetch; restore(); delete process.env.BREAKER_FAILURES; }
});

test('SMS: a 4xx answer (bad request) does not trip the breaker; a 5xx does', async () => {
  const realFetch = global.fetch; const restore = quiet();
  fresh('../utils/outbound');
  const sms = fresh('../utils/sms');
  let calls = 0; let status = 400;
  global.fetch = async () => { calls++; return { ok: status < 400, status, text: async () => 'x' }; };
  try {
    for (let i = 0; i < 8; i++) await sms.sendSms('9', 'm');
    assert.equal(calls, 8); // 4xx never opens it
    status = 503;
    for (let i = 0; i < 8; i++) await sms.sendSms('9', 'm');
    assert.equal(calls, 8 + 5); // 5 server errors open it
  } finally { global.fetch = realFetch; restore(); }
});

test('SMS: the timeout really cancels a hanging gateway', async () => {
  const realFetch = global.fetch; const restore = quiet();
  process.env.SMS_TIMEOUT_MS = '50';
  fresh('../utils/outbound');
  const sms = fresh('../utils/sms');
  global.fetch = (url, opts) => new Promise((_, reject) => opts.signal.addEventListener('abort', () => reject(opts.signal.reason)));
  try {
    const t0 = Date.now();
    await sms.sendSms('9', 'm');
    assert.ok(Date.now() - t0 < 2000);
  } finally { global.fetch = realFetch; restore(); delete process.env.SMS_TIMEOUT_MS; }
});

test('email: the mail transport is created with timeouts, and a dead mail server opens the "mail" breaker', async () => {
  const restore = quiet();
  const nmPath = require.resolve('nodemailer');
  const realNm = require.cache[nmPath];
  let transportOpts; let sends = 0;
  require.cache[nmPath] = { id: nmPath, filename: nmPath, loaded: true, exports: { createTransport: (o) => { transportOpts = o; return { sendMail: async () => { sends++; throw Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }); } }; } } };
  process.env.APP_EMAIL = 'a@b.c'; process.env.APP_PASSWORD = 'x';
  fresh('../utils/outbound');
  const email = fresh('../utils/email');
  try {
    for (let i = 0; i < 8; i++) await email.sendEmail('x@y.z', 's', 'b'); // never throws
    assert.equal(transportOpts.connectionTimeout, 15000);
    assert.equal(transportOpts.socketTimeout, 30000);
    assert.equal(sends, 5);
  } finally { if (realNm) require.cache[nmPath] = realNm; else delete require.cache[nmPath]; delete process.env.APP_EMAIL; delete process.env.APP_PASSWORD; restore(); delete require.cache[require.resolve('../utils/email')]; }
});

test('push: every send gets a timeout option', async () => {
  const restore = quiet();
  const wp = require('web-push'); const PS = require('../models/PushSubscription');
  const origSend = wp.sendNotification, origVapid = wp.setVapidDetails, origFind = PS.find;
  let opts;
  wp.sendNotification = async (s, b, o) => { opts = o; }; wp.setVapidDetails = () => {};
  PS.find = async () => [{ endpoint: 'https://e', keys: {} }];
  process.env.WEB_PUSH_PUBLIC_KEY = 'a'; process.env.WEB_PUSH_PRIVATE_KEY = 'b';
  try {
    await fresh('../utils/push').sendPushToClient('c1', { t: 1 });
    assert.equal(opts.timeout, 10000);
  } finally { wp.sendNotification = origSend; wp.setVapidDetails = origVapid; PS.find = origFind; delete process.env.WEB_PUSH_PUBLIC_KEY; delete process.env.WEB_PUSH_PRIVATE_KEY; restore(); }
});

test('Huntsworld coupon client: the request carries a timeout signal', async () => {
  const realFetch = global.fetch; let sig;
  process.env.HUNTSWORLD_SERVER_URL = 'http://x'; process.env.HUNTSTAG_COUPON_SERVICE_SECRET = 's';
  global.fetch = async (u, o) => { sig = o.signal; return { ok: true, status: 200, json: async () => ({ valid: false }) }; };
  try {
    await fresh('../utils/huntsworldCouponClient').peekHuntstagCoupon('C', '9');
    assert.ok(sig instanceof AbortSignal);
  } finally { global.fetch = realFetch; delete process.env.HUNTSWORLD_SERVER_URL; delete process.env.HUNTSTAG_COUPON_SERVICE_SECRET; }
});

test('Razorpay client gets a 30s timeout (it has none by default)', () => {
  const Razorpay = require('razorpay');
  const r = out.withRazorpayTimeout(new Razorpay({ key_id: 'k', key_secret: 's' }));
  assert.equal(r.api.rq.defaults.timeout, 30000);
  assert.doesNotThrow(() => out.withRazorpayTimeout({}));
});
