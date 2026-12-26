const test = require('node:test');
const assert = require('node:assert/strict');
const { cleanPackContents, totalPieces, applyPackFields, serializePack } = require('../utils/packInfo');

test('cleanPackContents drops unnamed rows and clamps numbers', () => {
  const rows = cleanPackContents([
    { label: ' 5-piece A3 split ', size: '148.5 x 42 cm', quantity: '1', pieces: 5 },
    { label: '', size: 'ignored' },
    { label: 'A5 singles', quantity: 400, pieces: -2 },
    { label: 'Bad numbers', quantity: 'abc', pieces: null },
  ]);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].label, '5-piece A3 split');
  assert.deepEqual([rows[1].quantity, rows[1].pieces], [99, 1]);
  assert.deepEqual([rows[2].quantity, rows[2].pieces], [1, 1]);
});

test('cleanPackContents rejects a non-list and an oversized list', () => {
  assert.throws(() => cleanPackContents('nope'));
  assert.throws(() => cleanPackContents(Array.from({ length: 21 }, (_, i) => ({ label: `r${i}` }))));
});

test('totalPieces multiplies quantity by pieces', () => {
  assert.equal(totalPieces([{ quantity: 1, pieces: 5 }, { quantity: 1, pieces: 5 }, { quantity: 1, pieces: 3 }, { quantity: 4, pieces: 1 }]), 17);
  assert.equal(totalPieces([]), 0);
});

test('applyPackFields validates packType and returns an error message instead of throwing', () => {
  const doc = {};
  assert.match(applyPackFields(doc, { packType: 'bundle' }), /packType/);
  assert.equal(applyPackFields(doc, { packType: 'set', coverage: ' 148 x 105 cm ', packContents: [{ label: 'A', quantity: 2, pieces: 3 }] }), null);
  assert.equal(doc.packType, 'set');
  assert.equal(doc.coverage, '148 x 105 cm');
  assert.equal(serializePack(doc).totalPieces, 6);
  assert.match(applyPackFields({}, { packContents: 'x' }), /list/);
});

test('serializePack defaults to a single poster', () => {
  assert.deepEqual(serializePack({}), { packType: 'single', coverage: '', packContents: [], badgeLabel: '', badgeTone: 'gold', showSaving: true, allowAutoBadges: true, pageText: {}, totalPieces: 0 });
});

test('applyPackFields stores each poster own page text; null lists mean use the shared ones', () => {
  const doc = {};
  assert.equal(applyPackFields(doc, { pageText: { packaging: { en: ' Box ', hi: '' }, bullets: null, faqs: null } }), null);
  assert.deepEqual(doc.pageText, { packaging: { en: 'Box', hi: '' } });
  assert.equal(applyPackFields(doc, { pageText: { bullets: [] } }), null);
  assert.deepEqual(doc.pageText, { bullets: [] });
  assert.match(applyPackFields({}, { pageText: { faqs: 'x' } }), /faqs/);
});

test('applyPackFields stores the card badge and rejects an unknown tone', () => {
  const doc = {};
  assert.equal(applyPackFields(doc, { badgeLabel: '  Most popular and a very long label that is cut  ', badgeTone: 'dark', showSaving: false }), null);
  assert.equal(doc.badgeLabel.length, 24);
  assert.equal(doc.badgeTone, 'dark');
  assert.equal(doc.showSaving, false);
  assert.match(applyPackFields({}, { badgeTone: 'pink' }), /badgeTone/);
  assert.equal(serializePack({ badgeLabel: 'Best value', badgeTone: 'blue', showSaving: false }).showSaving, false);
});
