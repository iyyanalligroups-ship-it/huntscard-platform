// DPDP: age check and private uploads. Run: node --test test/
process.env.JWT_SECRET = 'privacy-test-secret-not-real';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const { checkAdult } = require('../utils/ageCheck');
const { signString, stripString, signDeep, stripDeep, signaturePart, verifySignature, isPrivatePath } = require('../utils/privateFiles');
const { signPrivateFiles, requireSignedLink } = require('../middleware/privateFiles');

const NOW = new Date(Date.UTC(2026, 11, 2));
const HOST = 'https://api.huntstag.example';
const PHOTO = `${HOST}/uploads/contact-photos/abc123.jpg`;
const BANNER = `${HOST}/uploads/banners/abc123.jpg`;

test('age check: exactly 18 today is allowed, a day short is not, bad dates are invalid', () => {
  assert.equal(checkAdult('2008-12-02', NOW), 'ok');
  assert.equal(checkAdult('2008-12-03', NOW), 'underage');
  assert.equal(checkAdult('2015-01-01', NOW), 'underage');
  assert.equal(checkAdult('1990-05-17', NOW), 'ok');
  for (const bad of ['2026-02-31', '2030-01-01', '1899-12-31', '17-05-2000', '', null, undefined]) {
    assert.equal(checkAdult(bad, NOW), 'invalid', String(bad));
  }
});

test('private addresses are signed, public ones are left alone, and stripping gives the plain address back', () => {
  const signed = signString(PHOTO);
  assert.match(signed, /\?e=\d+&s=[0-9a-f]{64}$/);
  assert.equal(signString(BANNER), BANNER);
  assert.equal(stripString(signed), PHOTO);
  assert.equal((signString(signed).match(/e=\d+/g) || []).length, 1);
  const body = { contacts: [{ photoUrl: PHOTO, logo: BANNER }], design: `see ${PHOTO}` };
  assert.deepEqual(stripDeep(signDeep(body)), body);
});

test('the signature matches the path and is refused for another path, a changed expiry or an old link', () => {
  const p = new URL(PHOTO).pathname;
  const q = Object.fromEntries(new URLSearchParams(signaturePart(p)));
  assert.equal(verifySignature(p, q.e, q.s), true);
  assert.equal(verifySignature(p.replace('abc123', 'abc124'), q.e, q.s), false);
  assert.equal(verifySignature(p, Number(q.e) + 1, q.s), false);
  const old = Object.fromEntries(new URLSearchParams(signaturePart(p, Date.now() - 2 * 3600 * 1000)));
  assert.equal(verifySignature(p, old.e, old.s), false);
});

test('private paths are recognised and path tricks are not', () => {
  assert.equal(isPrivatePath('/uploads/contact-photos/a.jpg'), true);
  assert.equal(isPrivatePath('/uploads/designs/a.png'), true);
  assert.equal(isPrivatePath('/uploads/banners/a.jpg'), false);
  assert.equal(isPrivatePath('/uploads/designs/../banners/a.jpg'), false);
});

// a small /uploads folder: one private file, one public file
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'uploads-test-'));
fs.mkdirSync(path.join(root, 'contact-photos'), { recursive: true });
fs.mkdirSync(path.join(root, 'banners'), { recursive: true });
fs.writeFileSync(path.join(root, 'contact-photos', 'abc123.jpg'), 'PRIVATE');
fs.writeFileSync(path.join(root, 'banners', 'abc123.jpg'), 'PUBLIC');

const app = express();
app.use(express.json());
app.use(signPrivateFiles);
app.use('/uploads', requireSignedLink);
app.use('/uploads', express.static(root));
let seenByCode = null;
app.post('/echo', (req, res) => {
  seenByCode = req.body.photoUrl;
  res.json({ contact: { photoUrl: PHOTO, banner: BANNER } });
});

let server;
let port;
test.before(() => new Promise((resolve) => { server = app.listen(0, () => { port = server.address().port; resolve(); }); }));
test.after(() => { server.close(); fs.rmSync(root, { recursive: true, force: true }); });

const call = (method, p, body) =>
  new Promise((resolve, reject) => {
    const req = http.request({ port, method, path: p, headers: body ? { 'Content-Type': 'application/json' } : {} }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode, body: data, headers: res.headers }));
    });
    req.on('error', reject);
    req.end(body ? JSON.stringify(body) : undefined);
  });

test('a private file is refused without a link, opens with a signed one, and public files stay public', async () => {
  assert.equal((await call('GET', '/uploads/contact-photos/abc123.jpg')).status, 403);
  const part = signaturePart('/uploads/contact-photos/abc123.jpg');
  const ok = await call('GET', `/uploads/contact-photos/abc123.jpg?${part}`);
  assert.equal(ok.status, 200);
  assert.equal(ok.body, 'PRIVATE');
  assert.match(ok.headers['cache-control'], /private/);
  const pub = await call('GET', '/uploads/banners/abc123.jpg');
  assert.equal(pub.status, 200);
  assert.equal(pub.body, 'PUBLIC');
});

test('a link signed for one file does not open another, and path tricks do not reach a private file', async () => {
  fs.writeFileSync(path.join(root, 'contact-photos', 'other.jpg'), 'OTHER');
  const part = signaturePart('/uploads/contact-photos/abc123.jpg');
  assert.equal((await call('GET', `/uploads/contact-photos/other.jpg?${part}`)).status, 403);
  assert.notEqual((await call('GET', '/uploads/banners/..%2Fcontact-photos%2Fabc123.jpg')).status, 200);
  assert.notEqual((await call('GET', '/uploads/banners/%2e%2e/contact-photos/abc123.jpg')).status, 200);
});

test('the middleware signs answers and strips requests', async () => {
  const res = await call('POST', '/echo', { photoUrl: signString(PHOTO) });
  const reply = JSON.parse(res.body);
  assert.equal(seenByCode, PHOTO); // a signature copied back from a link is removed before the code sees it
  assert.match(reply.contact.photoUrl, /\?e=\d+&s=[0-9a-f]{64}$/); // the answer carries a fresh signed link
  assert.equal(reply.contact.banner, BANNER);
  const opened = await call('GET', new URL(reply.contact.photoUrl).pathname + new URL(reply.contact.photoUrl).search);
  assert.equal(opened.status, 200);
});
