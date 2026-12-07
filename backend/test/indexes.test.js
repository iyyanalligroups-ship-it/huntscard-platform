const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { summarizePlan } = require('../utils/queryPlan');
const { stringEq } = require('../utils/indexedQuery');

// These indexes were added because the app searches on these fields every day (see scripts/index-report.js).
// If one is removed by mistake, these tests say so.
const has = (Model, keys) => Model.schema.indexes().some(([k]) => JSON.stringify(k) === JSON.stringify(keys));
const PARTIAL = { razorpayPaymentId: { $type: 'string' } };

test('Client has indexes for phone login, the admin list order and the chip-encoding list', () => {
  const Client = require('../models/Client');
  assert.ok(has(Client, { phone: 1 }));
  assert.ok(has(Client, { createdAt: 1 }));
  assert.ok(has(Client, { paid: 1, chipEncoded: 1 }));
  const phone = Client.schema.indexes().find(([k]) => JSON.stringify(k) === '{"phone":1}')[1];
  assert.ok(!phone.unique, 'phone must not be unique: existing data may repeat numbers');
});

test('payment lookups by Razorpay payment id are indexed (partial: only real ids)', () => {
  for (const name of ['CardRequest', 'MagicPosterOrder']) {
    const M = require(`../models/${name}`);
    const found = M.schema.indexes().find(([k]) => JSON.stringify(k) === JSON.stringify({ razorpayPaymentId: 1 }));
    assert.ok(found, `${name} needs the razorpayPaymentId index`);
    assert.deepEqual(found[1].partialFilterExpression, PARTIAL);
  }
});

test('order lists, notifications and the inbox have their compound indexes', () => {
  assert.ok(has(require('../models/CardRequest'), { status: 1, createdAt: -1 }));
  assert.ok(has(require('../models/CardRequest'), { clientId: 1, createdAt: -1 }));
  assert.ok(has(require('../models/MagicPosterOrder'), { paymentStatus: 1, status: 1 }));
  assert.ok(has(require('../models/Notification'), { clientId: 1, read: 1, createdAt: -1 }));
  assert.ok(has(require('../models/ContactMessage'), { createdAt: -1 }));
});

test('stringEq and byLoginEmail build the query shape that partial indexes need', () => {
  assert.deepEqual(stringEq('a'), { $eq: 'a', $type: 'string' });
  assert.deepEqual(require('../models/Client').byLoginEmail('a@b.c'), { loginEmail: { $eq: 'a@b.c', $type: 'string' } });
});

// Proof on a real (local, throw-away) MongoDB: the app's own queries use the indexes. Skipped when no local MongoDB.
test('the real queries use an index, not a full collection read', async (t) => {
  try {
    await mongoose.connect('mongodb://127.0.0.1:27017/hc_index_plan_test', { serverSelectionTimeoutMS: 2500 });
  } catch {
    return t.skip('no local MongoDB');
  }
  try {
    const Client = require('../models/Client');
    const CardRequest = require('../models/CardRequest');
    const MagicPosterOrder = require('../models/MagicPosterOrder');
    for (const M of [Client, CardRequest, MagicPosterOrder]) await M.init();
    // plans only change from COLLSCAN to IXSCAN once the collection has some data to choose from
    await Client.collection.insertMany([{ clientId: 'a', phone: '1' }, { clientId: 'b', loginEmail: 'x@y.z' }, { clientId: 'c' }]);
    const plan = async (q) => summarizePlan(await q.explain('queryPlanner'));
    const check = async (label, q) => { const s = await plan(q); assert.ok(!s.collscan, `${label} reads the whole collection: ${s.stages}`); };
    await check('login by phone', Client.find({ phone: '1' }));
    await check('login by email', Client.find(Client.byLoginEmail('x@y.z')));
    await check('login by email or phone', Client.find({ $or: [Client.byLoginEmail('x@y.z'), { phone: '1' }] }));
    await check('admin client list', Client.find({}).sort({ createdAt: 1 }));
    await check('card request by payment id', CardRequest.find({ razorpayPaymentId: stringEq('pay_1') }));
    await check('order by payment id', MagicPosterOrder.find({ razorpayPaymentId: stringEq('pay_1') }));
    await check('pending card requests', CardRequest.find({ status: 'pending' }).sort({ createdAt: -1 }));
    // the plain form is the trap this file exists to prevent: it would NOT use the partial index
    const plain = await plan(CardRequest.find({ razorpayPaymentId: 'pay_1' }));
    assert.ok(plain.collscan, 'plain equality should not use the partial index (this documents why stringEq is needed)');
  } finally {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});
