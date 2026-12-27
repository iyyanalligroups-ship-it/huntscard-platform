// Caller ID: number normalising, lookup gating, and the opt-in / lookup routes. Run: node --test test/callerId.test.js
// The route tests use a THROWAWAY database on the local MongoDB (never MONGODB_URI) and are skipped when none answers.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const express = require('express');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');

process.env.JWT_SECRET = 'test-secret-not-real';
const { nationalNumber, findCaller, maskPhone } = require('../utils/callerId');

test('nationalNumber reads the 10-digit Indian number from the usual call formats', () => {
  for (const raw of ['9876543210', '+91 98765 43210', '+919876543210', '919876543210', '09876543210', '098765-43210']) {
    assert.equal(nationalNumber(raw), '9876543210', raw);
  }
});

test('nationalNumber refuses foreign, short and garbage numbers (no matching on the last digits)', () => {
  for (const raw of ['+14155551234', '+447911123456', '12345', '', null, undefined, 'abc', '+91 98765', '98765432101234']) {
    assert.equal(nationalNumber(raw), null, String(raw));
  }
});

test('maskPhone keeps only the last two digits', () => {
  assert.equal(maskPhone('9876543210'), '••••••••10');
  assert.equal(maskPhone(''), '');
});

test('findCaller asks only for an opted-in, verified, open account and needs exactly one match', async () => {
  let seen;
  const fake = (rows) => ({ find: (q) => { seen = q; return { select: () => ({ limit: async () => rows }) }; } });
  assert.deepEqual(await findCaller(fake([{ clientId: 'abc', fullName: ' Asha ' }]), '+91 98765 43210'), { clientId: 'abc', name: 'Asha' });
  assert.equal(seen.callerIdOptIn, true);
  assert.equal(seen.callerIdVerifiedPhone, '9876543210');
  assert.equal(seen.phone, '9876543210');
  assert.deepEqual(seen.blocked, { $ne: true });
  assert.equal(seen.withdrawalRequestedAt, null);
  assert.equal(await findCaller(fake([]), '9876543210'), null);
  assert.equal(await findCaller(fake([{ clientId: 'a', fullName: 'A' }, { clientId: 'b', fullName: 'B' }]), '9876543210'), null, 'two accounts share the number');
  assert.equal(await findCaller(fake([{ clientId: 'a', fullName: '' }]), '9876543210'), null);
  seen = null;
  assert.equal(await findCaller(fake([{ clientId: 'a', fullName: 'A' }]), '+14155551234'), null);
  assert.equal(seen, null, 'a foreign number never reaches the database');
});

const DB = `huntstag_callerid_test_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
let server; let base; let dbUp = false; let Client;
const login = (clientId) => jwt.sign({ type: 'client', clientId, loginEmail: `${clientId}@x.test` }, process.env.JWT_SECRET, { expiresIn: '1h' });
const call = async (path, { method = 'POST', token, body } = {}) => {
  const res = await fetch(`${base}/api/caller-id${path}`, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => ({})) };
};

test.before(async () => {
  try { await mongoose.connect(`mongodb://127.0.0.1:27017/${DB}`, { serverSelectionTimeoutMS: 2500 }); dbUp = true; } catch { return; }
  Client = require('../models/Client');
  const app = express();
  app.use(express.json());
  app.use('/api/caller-id', require('../routes/callerId'));
  await new Promise((r) => { server = http.createServer(app).listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => {
  if (server) server.close();
  if (dbUp) { await mongoose.connection.dropDatabase(); await mongoose.disconnect(); }
});

async function mkClient(clientId, phone, extra = {}) {
  return Client.create({ clientId, fullName: `Person ${clientId}`, phone, passwordHash: await bcrypt.hash('x', 4), ...extra });
}

test('opt-in needs the SMS code; lookup finds only opted-in, verified numbers', async (t) => {
  if (!dbUp) return t.skip('no local MongoDB');
  await mkClient('callee1', '9876543210');
  await mkClient('looker1', '9123456780');
  // not opted in -> not found
  const enroll = await call('/enroll', { token: login('looker1') });
  assert.equal(enroll.status, 200);
  const lookupToken = enroll.body.token;
  assert.deepEqual((await call('/lookup', { token: lookupToken, body: { number: '+91 98765 43210' } })).body, { found: false });
  // a wrong or missing code never turns it on
  assert.equal((await call('/enable', { token: login('callee1'), body: { otp: '123456' } })).status, 400);
  // plant a known code the way /otp/request would have
  await Client.updateOne({ clientId: 'callee1' }, { callerIdOtpHash: await bcrypt.hash('246810', 4), callerIdOtpExpiresAt: new Date(Date.now() + 60000), callerIdOtpAttempts: 0 });
  assert.equal((await call('/enable', { token: login('callee1'), body: { otp: '000000' } })).status, 401);
  assert.equal((await call('/enable', { token: login('callee1'), body: { otp: '246810' } })).status, 200);
  assert.equal((await call('/status', { method: 'GET', token: login('callee1') })).body.optIn, true);
  const hit = await call('/lookup', { token: lookupToken, body: { number: '09876543210' } });
  assert.deepEqual(hit.body, { found: true, name: 'Person callee1', clientId: 'callee1' });
  // editing the phone to another number switches it off without any request
  await Client.updateOne({ clientId: 'callee1' }, { phone: '9000000001' });
  assert.deepEqual((await call('/lookup', { token: lookupToken, body: { number: '9876543210' } })).body, { found: false });
  assert.equal((await call('/status', { method: 'GET', token: login('callee1') })).body.optIn, false);
  await Client.updateOne({ clientId: 'callee1' }, { phone: '9876543210' });
  // turning it off, closing the account and blocking all hide the name
  assert.equal((await call('/lookup', { token: lookupToken, body: { number: '9876543210' } })).body.found, true);
  await call('/disable', { token: login('callee1') });
  assert.equal((await call('/lookup', { token: lookupToken, body: { number: '9876543210' } })).body.found, false);
});

test('lookup tokens: only the lookup token works, and revoking cancels it', async (t) => {
  if (!dbUp) return t.skip('no local MongoDB');
  await mkClient('looker2', '9111111111');
  assert.equal((await call('/lookup', { token: login('looker2'), body: { number: '9876543210' } })).status, 403, 'a login token is not a lookup token');
  assert.equal((await call('/lookup', { body: { number: '9876543210' } })).status, 401);
  const { body: { token } } = await call('/enroll', { token: login('looker2') });
  assert.equal((await call('/lookup', { token, body: { number: '9876543210' } })).status, 200);
  assert.equal((await call('/status', { method: 'GET', token })).status, 403, 'a lookup token opens nothing else');
  await call('/revoke', { token: login('looker2') });
  assert.equal((await call('/lookup', { token, body: { number: '9876543210' } })).status, 401);
});

test('blocked and withdrawn accounts are never shown', async (t) => {
  if (!dbUp) return t.skip('no local MongoDB');
  const base2 = { callerIdOptIn: true };
  await mkClient('blk1', '9222222222', { ...base2, callerIdVerifiedPhone: '9222222222', blocked: true });
  await mkClient('wd1', '9333333333', { ...base2, callerIdVerifiedPhone: '9333333333', withdrawalRequestedAt: new Date() });
  await mkClient('dup1', '9444444444', { ...base2, callerIdVerifiedPhone: '9444444444' });
  await mkClient('dup2', '9444444444', { ...base2, callerIdVerifiedPhone: '9444444444' });
  await mkClient('looker3', '9555555555');
  const { body: { token } } = await call('/enroll', { token: login('looker3') });
  for (const n of ['9222222222', '9333333333', '9444444444']) {
    assert.deepEqual((await call('/lookup', { token, body: { number: n } })).body, { found: false }, n);
  }
});
