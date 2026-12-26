const test = require('node:test');
const assert = require('node:assert/strict');
const { cleanPageContent, publicPageContent } = require('../utils/magicPosterPage');
const SiteSetting = require('../models/SiteSetting');

test('cleanPageContent trims, caps length and keeps only known fields', () => {
  const { value } = cleanPageContent({ packaging: { en: '  Rolled in a tube  ', hi: '' }, quantityLabel: { en: 'x'.repeat(100), hi: '' }, evil: { en: 'no' } });
  assert.equal(value.packaging.en, 'Rolled in a tube');
  assert.equal(value.quantityLabel.en.length, 40);
  assert.equal(value.evil, undefined);
});

test('cleanPageContent bullets: list, null (reset) and limits', () => {
  assert.deepEqual(cleanPageContent({ bullets: [{ en: 'A', hi: '' }, { en: '', hi: '' }] }).value.bullets, [{ en: 'A', hi: '' }]);
  assert.equal(cleanPageContent({ bullets: null }).value.bullets, null);
  assert.ok(cleanPageContent({ bullets: 'x' }).error);
  assert.ok(cleanPageContent({ bullets: Array.from({ length: 11 }, () => ({ en: 'a' })) }).error);
  assert.ok(cleanPageContent(null).error);
});

test('publicPageContent only sends fields with text; bullets only when saved', () => {
  assert.deepEqual(publicPageContent(undefined), {});
  assert.deepEqual(publicPageContent({ packaging: { en: '', hi: '' }, shipping: { en: 'S', hi: '' } }), { shipping: { en: 'S', hi: '' } });
  assert.deepEqual(publicPageContent({ bullets: [] }), { bullets: [] });
});

test('SiteSetting leaves bullets undefined until the admin saves a list', () => {
  const doc = new SiteSetting({ key: 'x' });
  assert.equal(doc.magicPosterPage?.bullets, undefined);
  const withList = new SiteSetting({ key: 'y', magicPosterPage: { bullets: [{ en: 'a', hi: 'b' }] } });
  assert.equal(withList.validateSync(), undefined);
  assert.deepEqual(publicPageContent(withList.magicPosterPage), { bullets: [{ en: 'a', hi: 'b' }] });
});

test('faqs: saved list is cleaned, null resets, questions without text are dropped', () => {
  const { value } = cleanPageContent({ faqs: [{ q: { en: ' Q1 ', hi: '' }, a: { en: 'A1', hi: '' } }, { q: { en: '', hi: '' }, a: { en: 'orphan', hi: '' } }] });
  assert.deepEqual(value.faqs, [{ q: { en: 'Q1', hi: '' }, a: { en: 'A1', hi: '' } }]);
  assert.equal(cleanPageContent({ faqs: null }).value.faqs, null);
  assert.ok(cleanPageContent({ faqs: 'x' }).error);
  assert.ok(cleanPageContent({ faqs: Array.from({ length: 31 }, () => ({ q: { en: 'q' } })) }).error);
});

test('publicPageContent sends faqs only when a list was saved; defaults are a ready list', () => {
  const { DEFAULT_FAQS } = require('../utils/magicPosterPage');
  assert.equal(publicPageContent({}).faqs, undefined);
  assert.deepEqual(publicPageContent({ faqs: [] }).faqs, []);
  assert.ok(DEFAULT_FAQS.length >= 3 && DEFAULT_FAQS.every((f) => f.q.en && f.a.en));
});
