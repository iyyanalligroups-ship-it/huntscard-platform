// Rate limit tests. The limiter rules are tested on a small express app; the real auth routes are tested with fake models
// (nothing touches a database, an SMS provider or the network).
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('path');
const express = require('express');
const bcrypt = require('bcryptjs');

process.env.JWT_SECRET = 'test-secret-not-real';
process.env.PUBLIC_BASE_URL = 'http://localhost:5173';

const { buildLimiters, accountOf } = require('../middleware/rateLimit');

// ---------- helpers ----------
function request(port, method, urlPath, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const req = http.request(
      { port, method, path: urlPath, agent: false, headers: { 'Content-Type': 'application/json', ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}), ...headers } },
      (res) => {
        let text = '';
        res.on('data', (c) => (text += c));
        res.on('end', () => { let json = null; try { json = JSON.parse(text); } catch { /* not json */ } resolve({ status: res.statusCode, body: json }); });
      }
    );
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}
// every server is closed at the end, even when a test fails half way (an open server would keep the test process alive)
const servers = [];
test.after(() => { for (const s of servers) s.close(); });
const listen = (app) => new Promise((resolve) => {
  const server = app.listen(0, () => { servers.push(server); resolve({ server, port: server.address().port }); });
});

// ---------- accountOf ----------
test('accountOf gives one key for the same phone written in different ways, and for e-mail in any case', () => {
  const a = accountOf({ body: { phone: '9876543210' } });
  assert.equal(accountOf({ body: { phone: '+91 98765 43210' } }), a);
  assert.equal(accountOf({ body: { identifier: '98765-43210' } }), a);
  assert.equal(accountOf({ body: { loginEmail: 'A@B.com' } }), accountOf({ body: { email: ' a@b.com ' } }));
  assert.notEqual(accountOf({ body: { phone: '9876543211' } }), a);
  assert.equal(accountOf({ body: {} }), '');
  assert.equal(accountOf({}), '');
  assert.equal(accountOf({ body: { phone: { $ne: '' } } }), ''); // an object (NoSQL trick) names nobody
});

// ---------- the limiters on a small app ----------
function limiterApp(env = {}, opts = { skipLoopback: false }) {
  const L = buildLimiters({ env, ...opts });
  const app = express();
  app.use(express.json());
  app.post('/login', L.loginAccount, (req, res) => (req.body.password === 'right' ? res.json({ ok: true }) : res.status(401).json({ error: 'bad' })));
  app.post('/otp', L.otpSendIp, L.otpSendAccount, (req, res) => res.json({ ok: true }));
  app.post('/verify', L.verifyAccount, (req, res) => (req.body.otp === '123456' ? res.json({ ok: true }) : res.status(401).json({ error: 'wrong' })));
  app.post('/verify-ip', L.verifyIp, (req, res) => res.json({ ok: true }));
  return app;
}

test('login: 10 wrong tries lock that account, the 11th gets 429 { error }, other accounts are fine', async () => {
  const { server, port } = await listen(limiterApp());
  for (let i = 0; i < 10; i++) assert.equal((await request(port, 'POST', '/login', { identifier: 'a@b.com', password: 'x' })).status, 401);
  const blocked = await request(port, 'POST', '/login', { identifier: 'a@b.com', password: 'x' });
  assert.equal(blocked.status, 429);
  assert.match(blocked.body.error, /Too many attempts/);
  assert.equal((await request(port, 'POST', '/login', { identifier: 'other@b.com', password: 'x' })).status, 401);
  server.close();
});

test('login: good logins are not counted, only failures', async () => {
  const { server, port } = await listen(limiterApp());
  for (let i = 0; i < 30; i++) assert.equal((await request(port, 'POST', '/login', { identifier: 'ok@b.com', password: 'right' })).status, 200);
  assert.equal((await request(port, 'POST', '/login', { identifier: 'ok@b.com', password: 'x' })).status, 401);
  server.close();
});

test('the same phone written differently shares one counter', async () => {
  const { server, port } = await listen(limiterApp());
  for (let i = 0; i < 5; i++) await request(port, 'POST', '/otp', { phone: i % 2 ? '9111111111' : '+91 91111 11111' });
  assert.equal((await request(port, 'POST', '/otp', { phone: '09111111111' })).status, 429);
  server.close();
});

test('OTP send: 6th request for one phone gets 429, another phone is fine', async () => {
  const { server, port } = await listen(limiterApp());
  for (let i = 0; i < 5; i++) assert.equal((await request(port, 'POST', '/otp', { phone: '9222222222' })).status, 200);
  const r = await request(port, 'POST', '/otp', { phone: '9222222222' });
  assert.equal(r.status, 429);
  assert.match(r.body.error, /Too many code requests/);
  assert.equal((await request(port, 'POST', '/otp', { phone: '9333333333' })).status, 200);
  server.close();
});

test('OTP send per IP: 10 per 15 minutes whatever the phone', async () => {
  const { server, port } = await listen(limiterApp());
  for (let i = 0; i < 10; i++) assert.equal((await request(port, 'POST', '/otp', { phone: `98000000${String(i).padStart(2, '0')}` })).status, 200);
  assert.equal((await request(port, 'POST', '/otp', { phone: '9899999999' })).status, 429);
  server.close();
});

test('code check: 10 wrong answers per account per hour, then even the right code is refused', async () => {
  const { server, port } = await listen(limiterApp());
  for (let i = 0; i < 10; i++) assert.equal((await request(port, 'POST', '/verify', { phone: '9444444444', otp: '000000' })).status, 401);
  assert.equal((await request(port, 'POST', '/verify', { phone: '9444444444', otp: '123456' })).status, 429);
  assert.equal((await request(port, 'POST', '/verify', { phone: '9555555555', otp: '123456' })).status, 200);
  server.close();
});

test('requests without any account in the body are not blocked by the account limiters', async () => {
  const { server, port } = await listen(limiterApp());
  for (let i = 0; i < 15; i++) assert.equal((await request(port, 'POST', '/verify', { otp: '000000' })).status, 401);
  server.close();
});

test('code check per IP: 30 per 15 minutes', async () => {
  const { server, port } = await listen(limiterApp());
  for (let i = 0; i < 30; i++) assert.equal((await request(port, 'POST', '/verify-ip', { phone: `9${String(i).padStart(9, '0')}` })).status, 200);
  assert.equal((await request(port, 'POST', '/verify-ip', { phone: '9999999999' })).status, 429);
  server.close();
});

test('IP limits ignore requests from this machine (loopback) by default, so a missing proxy header cannot lock everyone out', async () => {
  const { server, port } = await listen(limiterApp({}, {})); // default: skipLoopback on
  for (let i = 0; i < 40; i++) assert.equal((await request(port, 'POST', '/verify-ip', { phone: '9000000000' })).status, 200);
  server.close();
});

test('RATE_LIMIT=off switches every limiter off; RL_* variables change the numbers', async () => {
  const off = await listen(limiterApp({ RATE_LIMIT: 'off' }));
  for (let i = 0; i < 25; i++) assert.equal((await request(off.port, 'POST', '/login', { identifier: 'z@b.com', password: 'x' })).status, 401);
  off.server.close();

  const small = await listen(limiterApp({ RL_LOGIN_ACCOUNT: '2' }));
  await request(small.port, 'POST', '/login', { identifier: 'y@b.com', password: 'x' });
  await request(small.port, 'POST', '/login', { identifier: 'y@b.com', password: 'x' });
  assert.equal((await request(small.port, 'POST', '/login', { identifier: 'y@b.com', password: 'x' })).status, 429);
  small.server.close();
});

// ---------- the REAL auth routes with fake models ----------
const root = path.join(__dirname, '..');
function fake(modPath, exports) {
  const file = require.resolve(path.join(root, modPath));
  require.cache[file] = { id: file, filename: file, loaded: true, exports, children: [], paths: [] };
}
const thenable = (result) => Object.assign(Promise.resolve(result), { select: () => Promise.resolve(result) });
const clients = new Map(); // phone -> record
const sms = [];
fake('models/Client.js', {
  byLoginEmail: (e) => ({ loginEmail: e }),
  findOne: (q) => thenable(q.phone ? clients.get(q.phone) || null : null),
  create: async (d) => d,
});
fake('models/RegistrationOtp.js', { findOne: async () => null, findOneAndUpdate: async () => ({}), deleteOne: async () => {} });
fake('utils/sms.js', { sendSms: async (phone, message) => { sms.push({ phone, message }); } });
fake('routes/appointments.js', { claimAppointmentRequests: async () => {} });
fake('models/Admin.js', { findById: () => thenable(null), findOne: () => thenable(null) });

async function realApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json());
  app.use('/api/auth', require('../routes/auth'));
  app.use('/api/admin/auth', require('../routes/adminAuth'));
  return listen(app);
}

test('REAL route login-otp/request: the 6th request for one phone in 15 minutes is refused and sends no more SMS', async () => {
  const phone = '9600000001';
  clients.set(phone, { phone, blocked: false, loginOtpLastSentAt: null, save: async () => {} });
  const { server, port } = await realApp();
  let ok = 0;
  for (let i = 0; i < 5; i++) if ((await request(port, 'POST', '/api/auth/login-otp/request', { phone })).status === 200) ok++;
  assert.equal(ok, 5);
  const before = sms.length;
  const r = await request(port, 'POST', '/api/auth/login-otp/request', { phone });
  assert.equal(r.status, 429);
  assert.match(r.body.error, /Too many code requests/);
  assert.equal(sms.length, before, 'no SMS for the refused request');
  server.close();
});

test('REAL route login-otp/verify: asking for a new code no longer gives new guesses', async () => {
  const phone = '9600000002';
  const record = {
    phone, blocked: false,
    loginOtpHash: await bcrypt.hash('123456', 4),
    loginOtpExpiresAt: new Date(Date.now() + 600000),
    loginOtpAttempts: 0,
    // a new code was requested before the next try: the per-code counter starts again (this is what an attacker does)
    save: async function save() { this.loginOtpAttempts = 0; },
  };
  clients.set(phone, record);
  const { server, port } = await realApp();
  for (let i = 0; i < 10; i++) {
    const r = await request(port, 'POST', '/api/auth/login-otp/verify', { phone, otp: '000000' });
    assert.equal(r.status, 401, `try ${i + 1}`);
  }
  const blocked = await request(port, 'POST', '/api/auth/login-otp/verify', { phone, otp: '000000' });
  assert.equal(blocked.status, 429);
  assert.match(blocked.body.error, /Too many attempts\. Please wait/); // from the new limiter, not the per-code counter
  server.close();
});

test('REAL route login: 10 wrong passwords lock the account, another identifier still gets the normal answer', async () => {
  const { server, port } = await realApp();
  for (let i = 0; i < 10; i++) {
    const r = await request(port, 'POST', '/api/auth/login', { identifier: 'victim@example.com', password: 'guess' });
    assert.equal(r.status, 401);
  }
  const blocked = await request(port, 'POST', '/api/auth/login', { identifier: 'victim@example.com', password: 'guess' });
  assert.equal(blocked.status, 429);
  assert.equal((await request(port, 'POST', '/api/auth/login', { identifier: 'someone.else@example.com', password: 'guess' })).status, 401);
  server.close();
});

test('REAL route admin login: 10 wrong tries lock that admin e-mail', async () => {
  const { server, port } = await realApp();
  for (let i = 0; i < 10; i++) assert.equal((await request(port, 'POST', '/api/admin/auth/login', { email: 'boss@example.com', password: 'guess' })).status, 401);
  assert.equal((await request(port, 'POST', '/api/admin/auth/login', { email: 'boss@example.com', password: 'guess' })).status, 429);
  server.close();
});
