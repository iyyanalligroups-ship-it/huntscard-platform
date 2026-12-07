const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const { createBodyParsers, bodyErrorResponse } = require('../middleware/bodyParsers');

// Same shape as server.js: the body parser, a route, then the error handler that maps body errors.
function start(env) {
  const app = express();
  app.use(createBodyParsers(env));
  app.post('/x', (req, res) => res.json({ n: JSON.stringify(req.body).length }));
  app.use((err, req, res, next) => {
    const be = bodyErrorResponse(err);
    if (be) return res.status(be.status).json({ error: be.error });
    res.status(500).json({ error: 'Internal server error' });
  });
  return new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
}

function post(server, raw, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { port: server.address().port, host: '127.0.0.1', path: '/x', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(raw), ...headers } },
      (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(b || '{}') })); }
    );
    req.on('error', reject);
    req.end(raw);
  });
}

const contacts = (n) => JSON.stringify({ contacts: Array.from({ length: n }, (_, i) => ({ name: `Person Number ${i}`, phone: `98765${String(i).padStart(5, '0')}`, email: `p${i}@example.com`, org: 'Some Company', address: '12 Some Street, City' })) });

test('a normal body passes; 3000 imported contacts pass the new 1mb limit but would have failed the old 100kb default', async () => {
  const s = await start({});
  try {
    assert.equal((await post(s, JSON.stringify({ a: 'hi' }))).status, 200);
    const big = contacts(3000);
    assert.ok(Buffer.byteLength(big) > 100 * 1024, 'sample is bigger than the old limit');
    assert.ok(Buffer.byteLength(big) < 1024 * 1024);
    assert.equal((await post(s, big)).status, 200);
  } finally { s.close(); }
});

test('a body over the limit gets 413 with a plain message (not 500)', async () => {
  const s = await start({});
  try {
    const r = await post(s, JSON.stringify({ a: 'x'.repeat(2 * 1024 * 1024) }));
    assert.equal(r.status, 413);
    assert.match(r.body.error, /too large/i);
  } finally { s.close(); }
});

test('JSON_BODY_LIMIT changes the limit', async () => {
  const s = await start({ JSON_BODY_LIMIT: '3mb' });
  try {
    assert.equal((await post(s, JSON.stringify({ a: 'x'.repeat(2 * 1024 * 1024) }))).status, 200);
  } finally { s.close(); }
});

test('invalid JSON gets 400 (not 500)', async () => {
  const s = await start({});
  try {
    const r = await post(s, '{"a": ');
    assert.equal(r.status, 400);
    assert.match(r.body.error, /Invalid JSON/);
  } finally { s.close(); }
});

test('bodyErrorResponse ignores other errors, so real faults still become 500', () => {
  assert.equal(bodyErrorResponse(new Error('boom')), null);
  assert.equal(bodyErrorResponse(null), null);
});

test('server.js uses these parsers and the error mapping (and no bare express.json())', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.ok(src.includes("middleware/bodyParsers').createBodyParsers()"));
  assert.ok(src.includes('bodyErrorResponse(err)'));
  assert.ok(!/app\.use\(express\.json\(\)\)/.test(src));
});
