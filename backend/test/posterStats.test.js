const test = require('node:test');
const assert = require('node:assert/strict');
const { computeAutoBadges } = require('../utils/posterStats');

const stats = (o) => new Map(Object.entries(o).map(([k, v]) => [k, { views: 0, cartAdds: 0, purchases: 0, ...v }]));

test('no badges until there is real activity', () => {
  assert.equal(computeAutoBadges(stats({ a: { views: 3 }, b: {} }), ['a', 'b']).size, 0);
});

test('likes count towards popularity', () => {
  const out = computeAutoBadges(stats({ a: { likes: 2 }, b: { likes: 1 } }), ['a', 'b']);
  assert.equal(out.get('a').key, 'most-popular'); // 2 x 5 = 10 clears the minimum
  assert.equal(out.has('b'), false);
});

test('top seller goes to the piece with the most purchases', () => {
  const out = computeAutoBadges(stats({ a: { purchases: 2 }, b: { purchases: 5 } }), ['a', 'b']);
  assert.equal(out.get('b').key, 'top-seller');
  assert.equal(out.get('a').key, 'most-popular'); // 2 purchases = score 20, clears the popularity minimum
});

test('a piece gets one badge only; the next award goes to the rest', () => {
  const out = computeAutoBadges(stats({ a: { purchases: 4, views: 50 }, b: { cartAdds: 5, views: 10 }, c: { views: 22 } }), ['a', 'b', 'c']);
  assert.equal(out.get('a').key, 'top-seller');
  assert.equal(out.get('b').key, 'most-popular'); // 5x3 + 10 = 25, ahead of c at 22
  assert.equal(out.get('c').key, 'most-viewed');
});

test('only the pieces passed in can win', () => {
  const out = computeAutoBadges(stats({ a: { purchases: 9 }, b: { purchases: 1 } }), ['b']);
  assert.equal(out.get('b').key, 'top-seller');
  assert.equal(out.has('a'), false);
});
