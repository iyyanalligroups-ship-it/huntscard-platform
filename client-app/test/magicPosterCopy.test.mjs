import test from 'node:test';
import assert from 'node:assert/strict';
import * as copy from '../src/magicPosterCopy.js';
import { isSet, packBadge, packRows, totalPieces } from '../src/magicPoster.js';

// Same banned-claim list as landingPages.test.mjs: no prices, delivery times or rankings in fixed page text.
const BANNED = [/₹/, /\brs\.?\s?\d/i, /\bfree shipping\b/i, /#\s?1\b/, /\bbest\b/i, /\baward/i, /\bnumber one\b/i, /\d+\s*(days|hours)\b/i, /\bworking days\b/i];

test('detail page copy has no banned claims and every block has English and Hindi', () => {
  const all = JSON.stringify(copy);
  for (const re of BANNED) assert.ok(!re.test(all), `banned claim ${re} found`);
  const blocks = [copy.PACKAGING, copy.SHIPPING, copy.STICK_NOTE, ...copy.SCAN_STEPS, ...copy.SET_STEPS, ...copy.SINGLE_STEPS, ...copy.FAQS.flatMap((f) => [f.q, f.a])];
  for (const b of blocks) {
    assert.ok(b.en && b.en.length > 5, 'missing English text');
    assert.ok(b.hi && b.hi.length > 5, 'missing Hindi text');
  }
});

test('a single poster gets one row from its own shape', () => {
  const piece = { packType: 'single', packContents: [], imageWidth: 2480, imageHeight: 3508 };
  assert.equal(isSet(piece), false);
  assert.equal(totalPieces(piece), 1);
  assert.equal(packBadge(piece), 'Single poster');
  assert.match(packRows(piece)[0].size, /210 × 297 mm/);
});

test('a set totals its rows as quantity x pieces', () => {
  const piece = {
    packType: 'set',
    packContents: [
      { label: '5-piece A3 split', quantity: 1, pieces: 5 },
      { label: '5-piece A4 split', quantity: 1, pieces: 5 },
      { label: '3-piece A4 split', quantity: 1, pieces: 3 },
      { label: 'A5 singles', quantity: 4, pieces: 1 },
    ],
  };
  assert.equal(isSet(piece), true);
  assert.equal(totalPieces(piece), 17);
  assert.equal(packBadge(piece), 'Set of 17 pieces');
});

test('a set with no rows falls back to a single poster', () => {
  const piece = { packType: 'set', packContents: [] };
  assert.equal(isSet(piece), false);
  assert.equal(totalPieces(piece), 1);
});

import { DEFAULT_PAGE_TEXT, resolvePageText } from '../src/magicPosterCopy.js';

test('default editable page text has no banned claims', () => {
  const all = JSON.stringify(DEFAULT_PAGE_TEXT);
  for (const re of BANNED) assert.ok(!re.test(all), `banned claim ${re} found`);
});

test('resolvePageText keeps the built-in text when the admin left a field empty', () => {
  const t = resolvePageText({});
  assert.deepEqual(t.packaging, DEFAULT_PAGE_TEXT.packaging);
  assert.equal(t.bullets.length, 2);
  assert.deepEqual(resolvePageText(null).quantityLabel, DEFAULT_PAGE_TEXT.quantityLabel);
});

test('resolvePageText uses admin text, and a saved bullet list replaces the built-in one', () => {
  const t = resolvePageText({ packaging: { en: 'Rolled in a tube', hi: '' }, bullets: [{ en: 'One', hi: 'Ek' }, { en: '', hi: '' }] });
  assert.equal(t.packaging.en, 'Rolled in a tube');
  assert.equal(t.packaging.hi, '');
  assert.deepEqual(t.bullets, [{ en: 'One', hi: 'Ek' }]);
  assert.deepEqual(resolvePageText({ bullets: [] }).bullets, []);
  // a field with only Hindi text keeps the built-in English
  assert.equal(resolvePageText({ shipping: { en: '', hi: 'Hindi only' } }).shipping.en, DEFAULT_PAGE_TEXT.shipping.en);
});
