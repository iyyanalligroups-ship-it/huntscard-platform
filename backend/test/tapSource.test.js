const test = require('node:test');
const assert = require('node:assert/strict');
const { tapSource, tapIncrement } = require('../utils/tapSource');

test('an explicit src wins', () => {
  assert.equal(tapSource({ src: 'qr', card: '2' }), 'qr');
  assert.equal(tapSource({ src: 'NFC' }), 'nfc');
  assert.equal(tapSource({ src: 'link', card: '1' }), 'link');
});

test('no src: a card number means a card tap, a bare link means a link', () => {
  assert.equal(tapSource({ card: '3' }), 'nfc');
  assert.equal(tapSource({}), 'link');
  assert.equal(tapSource({ card: '' }), 'link');
  assert.equal(tapSource({ card: 'abc' }), 'link');
  assert.equal(tapSource(), 'link');
});

test('an unknown src is ignored, not stored', () => {
  assert.equal(tapSource({ src: 'x$ne' }), 'link');
  assert.equal(tapSource({ src: 'tapCount', card: '1' }), 'nfc');
});

test('every open adds to the total and to exactly one source counter', () => {
  assert.deepEqual(tapIncrement({ src: 'qr' }), { tapCount: 1, tapQr: 1 });
  assert.deepEqual(tapIncrement({ card: '1' }), { tapCount: 1, tapNfc: 1 });
  assert.deepEqual(tapIncrement({}), { tapCount: 1, tapLink: 1 });
});

test('history row: source, card number and a coarse device', () => {
  const { tapLogEntry, deviceKind } = require('../utils/tapSource');
  assert.deepEqual(tapLogEntry('c1', { card: '2' }, 'Mozilla/5.0 (Linux; Android 14)'), { clientId: 'c1', source: 'nfc', cardNumber: 2, device: 'android' });
  assert.deepEqual(tapLogEntry('c1', { src: 'qr' }, 'Mozilla/5.0 (iPhone; CPU iPhone OS 17)'), { clientId: 'c1', source: 'qr', cardNumber: null, device: 'iphone' });
  assert.equal(deviceKind('Mozilla/5.0 (Windows NT 10.0)'), 'desktop');
  assert.equal(deviceKind(undefined), 'other');
});
