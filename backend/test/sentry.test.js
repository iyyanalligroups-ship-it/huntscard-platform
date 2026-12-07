const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const zlib = require('node:zlib');
const { spawn } = require('node:child_process');
const express = require('express');
const { scrubText, scrubValue, scrubEvent, stripQuery } = require('../utils/sentryScrub');
const { makeReport5xx } = require('../utils/sentry');

test('scrubText removes tokens, emails and Indian mobile numbers', () => {
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop';
  const out = scrubText(`bad ${jwt} for a@b.com call 9876543210 and +91 98765 43210? Bearer abcdefghij12345`);
  assert.ok(!out.includes('eyJ'));
  assert.ok(!out.includes('a@b.com'));
  assert.ok(!out.includes('9876543210'));
  assert.ok(!out.includes('abcdefghij12345'));
  assert.match(out, /\[token\]/);
  assert.match(out, /\[email\]/);
  assert.match(out, /\[mobile\]/);
});

test('stripQuery cuts the query string and hash from addresses only', () => {
  assert.equal(stripQuery('https://api.huntstag.com/x?sig=abc#h'), 'https://api.huntstag.com/x');
  assert.equal(stripQuery('not a url?keep'), 'not a url?keep');
});

test('scrubValue redacts secret keys (incl. Huntscard ones) but keeps status_code', () => {
  const out = scrubValue({ password: 'a', token: 'b', phone: 'c', whatsapp: 'w', address: 'd', pincode: 'p', upi: 'u', razorpay_signature: 'f', status_code: 500, nested: { otp: '1' }, note: 'ok' });
  for (const k of ['password', 'token', 'phone', 'whatsapp', 'address', 'pincode', 'upi', 'razorpay_signature']) assert.equal(out[k], '[redacted]', k);
  assert.equal(out.nested.otp, '[redacted]');
  assert.equal(out.status_code, 500);
  assert.equal(out.note, 'ok');
});

test('scrubEvent drops user, body, headers, cookies and the query string', () => {
  const ev = scrubEvent({
    user: { id: 'u1', email: 'a@b.com', ip_address: '1.2.3.4' },
    request: { method: 'POST', url: 'https://api.huntstag.com/api/auth/login?phone=9876543210', data: { password: 'x' }, headers: { authorization: 'Bearer zzzzzzzzzzzz' }, cookies: { a: 'b' } },
    exception: { values: [{ value: 'failed for a@b.com 9876543210' }] },
    extra: { token: 't', fine: 1 },
  });
  assert.equal(ev.user, undefined);
  assert.deepEqual(Object.keys(ev.request).sort(), ['method', 'url']);
  assert.equal(ev.request.url, 'https://api.huntstag.com/api/auth/login');
  assert.ok(!JSON.stringify(ev).includes('9876543210'));
  assert.ok(!JSON.stringify(ev).includes('a@b.com'));
  assert.equal(ev.extra.token, '[redacted]');
  assert.equal(ev.extra.fine, 1);
});

test('without SENTRY_DSN every helper does nothing and flush resolves', async () => {
  const old = process.env.SENTRY_DSN;
  delete process.env.SENTRY_DSN;
  const s = require('../utils/sentry');
  assert.equal(s.enabled(), false);
  let called = 0;
  s.tagRequest({ id: 'x' }, {}, () => called++);
  assert.equal(called, 1);
  assert.doesNotThrow(() => s.captureServerError({ id: 'x', method: 'GET', originalUrl: '/a?b=1' }, 'boom'));
  assert.doesNotThrow(() => s.setupErrorHandler({ use() { throw new Error('must not be called'); } }));
  assert.equal(await s.flush(10), true);
  if (old !== undefined) process.env.SENTRY_DSN = old;
});

// ---- the 5xx wrapper (routes that answer 500 themselves) ----
function startApp(captured, logged, withHandler = false) {
  const app = express();
  app.use((req, res, next) => { req.id = 'req-test-0001'; next(); });
  app.use(makeReport5xx({ capture: (req, detail) => captured.push([req.id, req.method, detail]), log: (...a) => logged.push(a.join(' ')) }));
  app.get('/self500', (req, res) => res.status(500).json({ error: 'database exploded' }));
  app.get('/self502', (req, res) => res.status(502).json({ error: 'upstream' }));
  app.get('/bad', (req, res) => res.status(400).json({ error: 'nope' }));
  app.get('/ok', (req, res) => res.json({ ok: true }));
  app.get('/no-error-key', (req, res) => res.status(500).json({ message: 'x' }));
  app.get('/thrown', () => { throw new Error('thrown in route'); });
  if (withHandler) {
    app.use((err, req, res, next) => { res.locals.errorReported = true; next(err); }); // same as server.js
    app.use((err, req, res, next) => res.status(500).json({ error: 'Internal server error' }));
  }
  return new Promise((resolve) => { const server = app.listen(0, () => resolve({ server, port: server.address().port })); });
}
function get(port, p) {
  return new Promise((resolve, reject) => {
    http.get({ port, path: p, agent: false }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode, body }));
    }).on('error', reject);
  });
}

test('a route that answers 5xx with { error } is logged and reported, and the client answer is unchanged', async () => {
  const captured = []; const logged = [];
  const { server, port } = await startApp(captured, logged);
  const a = await get(port, '/self500?token=SECRET9');
  const b = await get(port, '/self502');
  server.close();
  assert.equal(a.status, 500);
  assert.deepEqual(JSON.parse(a.body), { error: 'database exploded' }); // not changed
  assert.deepEqual(captured.map((c) => c[2]), ['database exploded', 'upstream']);
  assert.equal(captured[0][0], 'req-test-0001');
  assert.ok(logged[0].includes('[5xx] req-test-0001 GET /self500 - database exploded'));
  assert.ok(!logged.join('\n').includes('SECRET9'), 'no query string in the log');
});

test('4xx, 2xx and 5xx without an error key are not reported', async () => {
  const captured = []; const logged = [];
  const { server, port } = await startApp(captured, logged);
  await get(port, '/bad'); await get(port, '/ok'); await get(port, '/no-error-key');
  server.close();
  assert.deepEqual(captured, []);
});

test('an error that Sentry already reported is not reported a second time by the wrapper', async () => {
  const captured = []; const logged = [];
  const { server, port } = await startApp(captured, logged, true);
  const r = await get(port, '/thrown');
  server.close();
  assert.equal(r.status, 500);
  assert.deepEqual(JSON.parse(r.body), { error: 'Internal server error' });
  assert.deepEqual(captured, []);
});

// ---- end to end: real SDK in a child process, fake Sentry server on localhost ----
test('a reported 5xx reaches a fake Sentry with the request id and app tag, WITHOUT personal data or the query string', async () => {
  const received = [];
  const fake = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      let buf = Buffer.concat(chunks);
      try { buf = zlib.gunzipSync(buf); } catch { /* not compressed */ }
      received.push(buf.toString('utf8'));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{}');
    });
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  const port = fake.address().port;

  const script = `
    require('./instrument');
    const s = require('./utils/sentry');
    s.captureServerError(
      { id: 'req123456789', method: 'POST', originalUrl: '/api/auth/login?phone=9876543210&sig=SECRETTOKEN1' },
      new Error('Login failed for a@b.com mobile 9876543210')
    );
    s.flush(4000).then(() => process.exit(0));
  `;
  const child = spawn(process.execPath, ['-e', script], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, SENTRY_DSN: `http://publickey@127.0.0.1:${port}/1`, NODE_ENV: 'test' },
    stdio: 'ignore',
  });
  await new Promise((r) => child.on('exit', r));
  fake.close();

  const all = received.join('\n');
  assert.ok(all.includes('req123456789'), 'request id tag is sent');
  assert.ok(all.includes('huntscard-backend'), 'app tag is sent');
  assert.ok(all.includes('/api/auth/login'), 'path is sent');
  assert.ok(!all.includes('9876543210'), 'mobile number is removed');
  assert.ok(!all.includes('a@b.com'), 'email is removed');
  assert.ok(!all.includes('SECRETTOKEN1'), 'query string is removed');
});
