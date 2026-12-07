const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const express = require('express');
const { sanitizeInput, clean } = require('../middleware/sanitizeInput');

process.env.JWT_SECRET = 'test-secret-not-real';
process.env.PUBLIC_BASE_URL = 'http://localhost:5173';

const run = (v) => {
  const stats = { removed: 0 };
  return { out: clean(v, stats), removed: stats.removed };
};

test('removes $ keys at any depth, including inside arrays', () => {
  const { out, removed } = run({ identifier: { $ne: null }, a: { b: { $gt: '' }, ok: 1 }, list: [{ $or: [1] }, { fine: true }] });
  assert.deepEqual(out, { identifier: {}, a: { b: {}, ok: 1 }, list: [{}, { fine: true }] });
  assert.equal(removed, 3);
});

test('removes prototype-pollution keys', () => {
  const { out, removed } = run(JSON.parse('{"__proto__":{"admin":true},"constructor":{"x":1},"name":"ok"}'));
  assert.deepEqual(out, { name: 'ok' });
  assert.equal(removed, 2);
  assert.equal({}.admin, undefined);
});

test('normal data is unchanged: strings, numbers, nulls, dates, dotted keys and $-inside-value text', () => {
  const d = new Date();
  const input = { name: 'A$B', price: 10, none: null, when: d, 'address.city': 'Chennai', note: '$ne', nested: { list: [1, 'x', null] } };
  const { out, removed } = run(input);
  assert.equal(removed, 0);
  assert.deepEqual(out, input);
  assert.equal(out.when, d);
});

test('very deep input is cut off, not walked forever', () => {
  let deep = { v: 1 };
  for (let i = 0; i < 50; i++) deep = { n: deep };
  const { removed } = run(deep);
  assert.ok(removed >= 1);
});

// ---------- over HTTP ----------
const servers = [];
test.after(() => { for (const s of servers) s.close(); });

function start({ withCleaner = true, handlers } = {}) {
  const app = express();
  app.use(express.json());
  if (withCleaner) app.use(sanitizeInput);
  app.post('/echo', (req, res) => res.json({ body: req.body, query: req.query }));
  if (handlers) handlers(app);
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => { servers.push(server); resolve({ server, port: server.address().port }); });
  });
}

function call(port, method, urlPath, body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body);
    const req = http.request({ port, method, path: urlPath, agent: false, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } }, (res) => {
      let t = '';
      res.on('data', (c) => (t += c));
      res.on('end', () => resolve({ status: res.statusCode, body: t ? JSON.parse(t) : null }));
    });
    req.on('error', reject);
    req.end(data);
  });
}

test('over HTTP: an operator body and a ?field[$ne]= query are cleaned, and the warning has no values', async () => {
  const { port } = await start();
  const warn = console.warn;
  const logs = [];
  console.warn = (m) => logs.push(m);
  try {
    const r = await call(port, 'POST', '/echo?clientId[$ne]=x&keep=1', { identifier: { $ne: null }, password: { $gt: '' }, ok: 'yes-secret-value' });
    assert.deepEqual(r.body.body, { identifier: {}, password: {}, ok: 'yes-secret-value' });
    assert.deepEqual(r.body.query, { clientId: {}, keep: '1' });
    assert.equal(logs.length, 1);
    assert.ok(logs[0].startsWith('[security] removed 3 unsafe key(s)'));
    assert.ok(!logs[0].includes('yes-secret-value'));
  } finally {
    console.warn = warn;
  }
});

test('a request with an empty body passes through untouched', async () => {
  const { port } = await start();
  const r = await call(port, 'POST', '/echo', '{}');
  assert.deepEqual(r.body.body, {});
});

// The real pattern in routes/chat.js:  ChatMessage.findOne({ _id: req.body.replyTo, clientId })
function chatApp(queries) {
  return (app) => {
    app.post('/reply', (req, res) => {
      queries.push({ _id: req.body.replyTo, clientId: 'c1' });
      res.json({ ok: true });
    });
  };
}

test('CONTROL: without the cleaner an operator in replyTo reaches the query (so the test below is meaningful)', async () => {
  const queries = [];
  const { port } = await start({ withCleaner: false, handlers: chatApp(queries) });
  await call(port, 'POST', '/reply', { replyTo: { $gt: '' } });
  assert.deepEqual(queries[0]._id, { $gt: '' });
});

test('with the cleaner the same replyTo no longer carries an operator', async () => {
  const queries = [];
  const { port } = await start({ handlers: chatApp(queries) });
  await call(port, 'POST', '/reply', { replyTo: { $gt: '' } });
  assert.ok(!JSON.stringify(queries[0]).includes('$'));
});

// ---------- the real login route ----------
const root = path.join(__dirname, '..');
function fake(modPath, exports) {
  const file = require.resolve(path.join(root, modPath));
  require.cache[file] = { id: file, filename: file, loaded: true, exports, children: [], paths: [] };
}
const findOneCalls = [];
const thenable = (result) => Object.assign(Promise.resolve(result), { select: () => Promise.resolve(result) });
fake('models/Client.js', { byLoginEmail: (e) => ({ loginEmail: e }), findOne: (q) => { findOneCalls.push(q); return thenable(null); }, create: async (d) => d });
fake('models/RegistrationOtp.js', { findOne: async () => null, findOneAndUpdate: async () => ({}), deleteOne: async () => {} });
fake('utils/sms.js', { sendSms: async () => {} });
fake('routes/appointments.js', { claimAppointmentRequests: async () => {} });
fake('models/Admin.js', { findById: () => thenable(null), findOne: () => thenable(null) });

test('REAL login route: operator values for identifier and password are refused before any database query', async () => {
  const { port } = await start({
    handlers: (app) => app.use('/api/auth', require('../routes/auth')),
  });
  findOneCalls.length = 0;
  const r = await call(port, 'POST', '/api/auth/login', { identifier: { $ne: null }, password: { $ne: null } });
  assert.equal(r.status, 400);
  assert.equal(findOneCalls.length, 0, 'no query reached the database');
});
