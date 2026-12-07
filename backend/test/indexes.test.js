const test = require('node:test');
const assert = require('node:assert/strict');

// These indexes were added because the app searches on these fields every day (see scripts/index-report.js).
// If one is removed by mistake, this test says so.
const has = (Model, keys) => Model.schema.indexes().some(([k]) => JSON.stringify(k) === JSON.stringify(keys));

test('Client has indexes for phone login and for the admin list order', () => {
  const Client = require('../models/Client');
  assert.ok(has(Client, { phone: 1 }));
  assert.ok(has(Client, { createdAt: 1 }));
  const phone = Client.schema.indexes().find(([k]) => k.phone)[1];
  assert.ok(!phone.unique, 'phone must not be unique: existing data may repeat numbers');
});

test('payment lookups by Razorpay payment id are indexed (partial: only real ids)', () => {
  for (const name of ['CardRequest', 'MagicPosterOrder']) {
    const M = require(`../models/${name}`);
    const found = M.schema.indexes().find(([k]) => JSON.stringify(k) === JSON.stringify({ razorpayPaymentId: 1 }));
    assert.ok(found, `${name} needs the razorpayPaymentId index`);
    assert.deepEqual(found[1].partialFilterExpression, { razorpayPaymentId: { $type: 'string' } });
  }
});

test('order lists, notifications have their compound indexes', () => {
  assert.ok(has(require('../models/CardRequest'), { status: 1, createdAt: -1 }));
  assert.ok(has(require('../models/MagicPosterOrder'), { paymentStatus: 1, status: 1 }));
  assert.ok(has(require('../models/Notification'), { clientId: 1, read: 1, createdAt: -1 }));
});
