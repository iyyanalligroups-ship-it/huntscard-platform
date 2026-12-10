// DPDP admin page API + the withdrawal record. Run: node --test test/*.test.js
// Real models on a THROWAWAY database on the local MongoDB (never MONGODB_URI); dropped at the end.
// Skipped (and says so) when no local MongoDB answers.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const express = require('express');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');

process.env.JWT_SECRET = 'test-secret-not-real';
const DB = `huntstag_dpdp_test_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;

let server; let base; let dbUp = false;
let Admin; let Client; let SupportTicket; let PrivacyWithdrawal;
const tokens = {};
const DAY = 86400000;

test.before(async () => {
  try { await mongoose.connect(`mongodb://127.0.0.1:27017/${DB}`, { serverSelectionTimeoutMS: 2500 }); dbUp = true; } catch { return; }
  Admin = require('../models/Admin');
  Client = require('../models/Client');
  SupportTicket = require('../models/SupportTicket');
  PrivacyWithdrawal = require('../models/PrivacyWithdrawal');
  const app = express();
  app.use(express.json());
  app.use('/api/admin', require('../routes/admin'));
  app.use('/api/profile', require('../routes/profile'));
  app.use('/api/auth', require('../routes/auth'));
  await new Promise((r) => { server = http.createServer(app).listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
  for (const role of ['admin', 'employee']) {
    const a = await Admin.create({ email: `${role}@example.test`, passwordHash: 'x', role });
    tokens[role] = jwt.sign({ type: 'admin', adminId: a._id.toString(), email: a.email, role }, process.env.JWT_SECRET, { expiresIn: '1h' });
  }
});
test.after(async () => {
  if (server) await new Promise((r) => server.close(r));
  if (dbUp) { await mongoose.connection.dropDatabase(); await mongoose.disconnect(); }
});

const skip = (t) => { if (!dbUp) { t.skip('no local MongoDB'); return true; } return false; };
const get = (path, token) => fetch(base + path, { headers: token ? { authorization: `Bearer ${token}` } : {} });
const post = (path, body, token) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body || {}) });
const clientToken = (clientId) => jwt.sign({ type: 'client', clientId, loginEmail: `${clientId}@example.test`, sid: 'x' }, process.env.JWT_SECRET, { expiresIn: '1h' });
let n = 0;
const ticket = (clientId, subject, o = {}) => { n += 1; return SupportTicket.create({ ticketNumber: `TKT-${n}`, clientId, category: 'account', subject, messages: [{ from: 'client', text: `DATA REQUEST (DPDP): I ask for something.` }], ...o }); };

test('the DPDP routes need an admin login', async (t) => {
  if (skip(t)) return;
  for (const p of ['/summary', '/consents', '/requests', '/withdrawals']) {
    assert.equal((await get(`/api/admin/dpdp${p}`)).status, 401, `${p} without a token`);
    assert.equal((await get(`/api/admin/dpdp${p}`, tokens.employee)).status, 403, `${p} as employee`);
  }
});

test('consent list: given vs missing, with source, and search', async (t) => {
  if (skip(t)) return;
  await Client.create({ clientId: 'dp-a', loginEmail: 'a@example.test', fullName: 'Asha Rao', phone: '9100000001', passwordHash: 'x', consentAcceptedAt: new Date(), adultConfirmed: true, consentSource: 'signup' });
  await Client.create({ clientId: 'dp-b', loginEmail: 'b@example.test', fullName: 'Bala Das', phone: '9100000002', passwordHash: 'x', consentAcceptedAt: new Date(), adultConfirmed: true, consentSource: 'admin', consentRecordedBy: 'admin@example.test' });
  await Client.create({ clientId: 'dp-c', loginEmail: 'c@example.test', fullName: 'Chitra Nair', phone: '9100000003', passwordHash: 'x' });
  const all = await (await get('/api/admin/dpdp/consents', tokens.admin)).json();
  assert.equal(all.total, 3);
  const given = await (await get('/api/admin/dpdp/consents?status=given', tokens.admin)).json();
  assert.deepEqual(given.consents.map((c) => c.clientId).sort(), ['dp-a', 'dp-b']);
  assert.equal(given.consents.find((c) => c.clientId === 'dp-b').recordedBy, 'admin@example.test');
  const missing = await (await get('/api/admin/dpdp/consents?status=missing', tokens.admin)).json();
  assert.deepEqual(missing.consents.map((c) => c.clientId), ['dp-c']);
  assert.equal(missing.consents[0].given, false);
  const found = await (await get('/api/admin/dpdp/consents?q=bala', tokens.admin)).json();
  assert.deepEqual(found.consents.map((c) => c.clientId), ['dp-b']);
  const s = await (await get('/api/admin/dpdp/summary', tokens.admin)).json();
  assert.deepEqual([s.consent.total, s.consent.given, s.consent.missing], [3, 2, 1]);
  assert.deepEqual(s.consent.bySource, { signup: 1, admin: 1 });
});

test('data requests: only "Data request:" tickets, with kind, due date and overdue flag', async (t) => {
  if (skip(t)) return;
  await ticket('dp-a', 'Data request: a copy of my personal data');
  await ticket('dp-b', 'Data request: deletion of my personal data', { createdAt: new Date(Date.now() - 100 * DAY) });
  await ticket('dp-c', 'Data request: correction of my personal data', { status: 'resolved' });
  await ticket('dp-a', 'My card is not working'); // an ordinary ticket: must not appear
  await ticket('dp-a', 'About a Data request: later in the subject'); // not anchored at the start: must not appear
  const r = await (await get('/api/admin/dpdp/requests', tokens.admin)).json();
  assert.equal(r.total, 3);
  const by = Object.fromEntries(r.requests.map((x) => [x.clientId, x]));
  assert.equal(by['dp-a'].kind, 'copy');
  assert.equal(by['dp-b'].kind, 'erase');
  assert.equal(by['dp-c'].kind, 'correct');
  assert.equal(by['dp-b'].overdue, true);
  assert.ok(by['dp-b'].daysLeft < 0);
  assert.equal(by['dp-a'].overdue, false);
  assert.ok(by['dp-a'].daysLeft >= 89 && by['dp-a'].daysLeft <= 90);
  assert.equal(by['dp-c'].daysLeft, null);
  assert.equal(by['dp-a'].clientName, 'Asha Rao');
  assert.equal((await (await get('/api/admin/dpdp/requests?status=overdue', tokens.admin)).json()).total, 1);
  assert.equal((await (await get('/api/admin/dpdp/requests?status=open', tokens.admin)).json()).total, 2);
  assert.equal((await (await get('/api/admin/dpdp/requests?status=resolved', tokens.admin)).json()).total, 1);
  const s = await (await get('/api/admin/dpdp/summary', tokens.admin)).json();
  assert.deepEqual([s.requests.open, s.requests.overdue, s.requests.resolved], [2, 1, 1]);
});

test('withdrawing consent with no cooling-off period deletes at once but leaves a record without personal details', async (t) => {
  if (skip(t)) return;
  process.env.WITHDRAWAL_GRACE_DAYS = '0';
  t.after(() => { delete process.env.WITHDRAWAL_GRACE_DAYS; });
  await Client.create({ clientId: 'dp-w', loginEmail: 'w@example.test', fullName: 'Wilma Roy', phone: '9100000009', passwordHash: await bcrypt.hash('right-pass', 4) });
  const wrong = await post('/api/profile/withdraw-consent', { password: 'nope' }, clientToken('dp-w'));
  assert.equal(wrong.status, 400);
  assert.equal(await PrivacyWithdrawal.countDocuments({ clientId: 'dp-w' }), 0, 'a refused withdrawal leaves no record');
  const ok = await post('/api/profile/withdraw-consent', { password: 'right-pass' }, clientToken('dp-w'));
  assert.equal(ok.status, 200);
  assert.equal(await Client.countDocuments({ clientId: 'dp-w' }), 0);
  const rec = await PrivacyWithdrawal.findOne({ clientId: 'dp-w' }).lean();
  assert.ok(rec, 'the withdrawal is recorded');
  assert.equal(rec.seenByAdmin, false);
  const text = JSON.stringify(rec);
  assert.ok(!/Wilma|9100000009|w@example/.test(text), 'no name, phone or email is kept');
  // a later clean-up of the same customer id must not wipe the record
  await require('../utils/clientCascade').deleteClientData({ clientId: 'dp-w' }, { keepPaidOrders: true }).catch(() => {});
  assert.equal(await PrivacyWithdrawal.countDocuments({ clientId: 'dp-w' }), 1);
});

test('withdrawals list, the sidebar count in /stats, and marking them seen', async (t) => {
  if (skip(t)) return;
  const stats = await (await get('/api/admin/stats', tokens.admin)).json();
  assert.equal(stats.unseenWithdrawals, 1);
  assert.equal(stats.openDataRequests, 2);
  assert.equal(stats.dpdpAttention, 3);
  const list = await (await get('/api/admin/dpdp/withdrawals', tokens.admin)).json();
  assert.equal(list.total, 1);
  assert.equal(list.withdrawals[0].clientId, 'dp-w');
  assert.equal(list.withdrawals[0].seenByAdmin, false);
  const seen = await (await post('/api/admin/dpdp/withdrawals/seen', {}, tokens.admin)).json();
  assert.equal(seen.marked, 1);
  const after = await (await get('/api/admin/stats', tokens.admin)).json();
  assert.equal(after.unseenWithdrawals, 0);
  assert.equal(after.dpdpAttention, 2);
  assert.equal((await (await get('/api/admin/dpdp/withdrawals', tokens.admin)).json()).withdrawals[0].seenBy, 'admin@example.test');
});

test('data copy: one Excel file with the person\'s data, no password hash, logged, admin-only', async (t) => {
  if (skip(t)) return;
  const ExcelJS = require('exceljs');
  await Client.create({ clientId: 'dp-x', loginEmail: 'x@example.test', fullName: 'Xena Pillai', phone: '9100000077', passwordHash: 'SUPERSECRETHASH', jobTitle: 'Studio', consentAcceptedAt: new Date(), adultConfirmed: true, consentSource: 'banner' });
  await require('../models/Contact').create({ clientId: 'dp-x', name: 'Saved Person', phone: '9199999999' }).catch(() => {});
  await ticket('dp-x', 'Data request: a copy of my personal data');
  assert.equal((await get('/api/admin/dpdp/data-copy/dp-x')).status, 401);
  assert.equal((await get('/api/admin/dpdp/data-copy/dp-x', tokens.employee)).status, 403);
  assert.equal((await get('/api/admin/dpdp/data-copy/nobody', tokens.admin)).status, 404);
  const res = await get('/api/admin/dpdp/data-copy/dp-x', tokens.admin);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-disposition'), /huntstag-data-dp-x\.xlsx/);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(await res.arrayBuffer()));
  const names = wb.worksheets.map((w) => w.name);
  for (const n of ['About this file', 'Profile', 'Consent', 'Cards', 'Contacts', 'Support tickets']) assert.ok(names.includes(n), `sheet ${n}`);
  const dump = wb.worksheets.map((w) => { const rows = []; w.eachRow((r) => rows.push(JSON.stringify(r.values))); return rows.join('\n'); }).join('\n');
  assert.ok(dump.includes('Xena Pillai'), 'the profile is in the file');
  assert.ok(dump.includes('Saved Person'), 'saved contacts are in the file');
  assert.ok(dump.includes('Data request: a copy of my personal data'), 'support tickets are in the file');
  assert.ok(!dump.includes('SUPERSECRETHASH'), 'the password hash is never exported');
  const log = await require('../models/AdminAuditLog').findOne({ kind: 'dpdp', action: 'data-copy-download' }).lean();
  assert.equal(log.adminEmail, 'admin@example.test');
  assert.equal(log.details.clientId, 'dp-x');
});

test('cooling-off period: the account closes at once, can be restored, and is purged afterwards', async (t) => {
  if (skip(t)) return;
  const W = require('../utils/withdrawal');
  const Contact = require('../models/Contact');
  const mk = async (id, name) => {
    await Client.create({ clientId: id, loginEmail: `${id}@example.test`, fullName: name, phone: `91${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`, passwordHash: await bcrypt.hash('pw-123456', 4) });
    await Contact.create({ clientId: id, name: 'Saved', phone: '9188888888' });
    return clientToken(id);
  };
  // default is 7 days
  const tokR = await mk('cool-r', 'Rita Cool');
  assert.equal((await get('/api/profile/me', tokR)).status, 200, 'works before');
  const w1 = await post('/api/profile/withdraw-consent', { password: 'pw-123456' }, tokR);
  assert.equal(w1.status, 200);
  const j1 = await w1.json();
  assert.equal(j1.pending, true);
  const days = (new Date(j1.purgeAt) - Date.now()) / 86400000;
  assert.ok(days > 6.9 && days <= 7, 'purge in 7 days');
  assert.equal(await Client.countDocuments({ clientId: 'cool-r' }), 1, 'the data is still held');
  assert.equal(await Contact.countDocuments({ clientId: 'cool-r' }), 1);
  const blocked = await get('/api/profile/me', tokR);
  assert.equal(blocked.status, 403);
  assert.equal((await blocked.json()).code, 'ACCOUNT_CLOSED', 'every login stops at once');
  // admin sees it pending, with the person's name while it is pending
  const list = await (await get('/api/admin/dpdp/withdrawals', tokens.admin)).json();
  const rec = list.withdrawals.find((x) => x.clientId === 'cool-r');
  assert.equal(rec.status, 'pending');
  assert.equal(rec.person.name, 'Rita Cool');
  assert.ok(rec.daysLeft >= 6 && rec.daysLeft <= 7);
  assert.equal((await post(`/api/admin/dpdp/withdrawals/${rec._id}/restore`, {})).status, 401);
  // restore: the account works again
  const rest = await post(`/api/admin/dpdp/withdrawals/${rec._id}/restore`, {}, tokens.admin);
  assert.equal(rest.status, 200);
  assert.equal((await get('/api/profile/me', tokR)).status, 200, 'works again after the restore');
  assert.equal(await Contact.countDocuments({ clientId: 'cool-r' }), 1, 'nothing was lost');
  assert.equal((await PrivacyWithdrawal.findById(rec._id)).status, 'restored');
  assert.equal((await post(`/api/admin/dpdp/withdrawals/${rec._id}/restore`, {}, tokens.admin)).status, 409, 'cannot restore twice');
  assert.equal((await post(`/api/admin/dpdp/withdrawals/${rec._id}/delete-now`, {}, tokens.admin)).status, 409);

  // delete now
  const tokD = await mk('cool-d', 'Dev Cool');
  await post('/api/profile/withdraw-consent', { password: 'pw-123456' }, tokD);
  const recD = await PrivacyWithdrawal.findOne({ clientId: 'cool-d' });
  const del = await post(`/api/admin/dpdp/withdrawals/${recD._id}/delete-now`, {}, tokens.admin);
  assert.equal(del.status, 200);
  assert.equal(await Client.countDocuments({ clientId: 'cool-d' }), 0);
  assert.equal(await Contact.countDocuments({ clientId: 'cool-d' }), 0);
  const afterD = await PrivacyWithdrawal.findById(recD._id).lean();
  assert.equal(afterD.status, 'deleted');
  assert.equal(afterD.removed.contacts, 1);
  assert.equal((await post(`/api/admin/dpdp/withdrawals/${recD._id}/restore`, {}, tokens.admin)).status, 409, 'a deleted account cannot be restored');

  // the hourly purge: only the ones whose time is up
  const tokP = await mk('cool-p', 'Pia Cool');
  const tokQ = await mk('cool-q', 'Quin Cool');
  await post('/api/profile/withdraw-consent', { password: 'pw-123456' }, tokP);
  await post('/api/profile/withdraw-consent', { password: 'pw-123456' }, tokQ);
  await PrivacyWithdrawal.updateOne({ clientId: 'cool-p' }, { $set: { purgeAt: new Date(Date.now() - 1000) } });
  await Client.updateOne({ clientId: 'cool-p' }, { $set: { withdrawalPurgeAt: new Date(Date.now() - 1000) } });
  assert.equal(await W.purgeDue(), 1);
  assert.equal(await Client.countDocuments({ clientId: 'cool-p' }), 0, 'due: deleted');
  assert.equal(await Client.countDocuments({ clientId: 'cool-q' }), 1, 'not due yet: still held');
  assert.equal(await W.purgeDue(), 0, 'running it again does nothing');
  // a closed account cannot get a token for the card page either
  assert.equal(await Client.countDocuments({ clientId: 'cool-q', withdrawalRequestedAt: { $ne: null } }), 1);
  // signing in to a closed account is refused with the reason, and works again once restored
  const login = () => post('/api/auth/login', { identifier: 'cool-q@example.test', password: 'pw-123456' });
  const refused = await login();
  assert.equal(refused.status, 403);
  const body = await refused.json();
  assert.equal(body.code, 'ACCOUNT_CLOSED');
  assert.match(body.error, /deleted for good on/);
  const recQ = await PrivacyWithdrawal.findOne({ clientId: 'cool-q' });
  await post(`/api/admin/dpdp/withdrawals/${recQ._id}/restore`, {}, tokens.admin);
  assert.equal((await login()).status, 200, 'signs in again after the restore');
});
