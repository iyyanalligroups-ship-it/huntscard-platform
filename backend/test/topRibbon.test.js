const test = require('node:test');
const assert = require('node:assert/strict');
const { cleanTopRibbon, publicTopRibbon } = require('../utils/topRibbon');

test('cleanTopRibbon trims lines, drops empty ones and caps the count', () => {
  const { value } = cleanTopRibbon({ items: ['  Hello  ', '', '   ', 'World'], enabled: 0, speed: 'fast' });
  assert.deepEqual(value, { items: ['Hello', 'World'], enabled: false, speed: 'fast' });
  assert.match(cleanTopRibbon({ items: Array(11).fill('x') }).error, /At most/);
  assert.match(cleanTopRibbon({ speed: 'warp' }).error, /speed/);
  assert.equal(cleanTopRibbon({ items: null }).value.items, null);
});

test('publicTopRibbon is on by default and only sends items once saved', () => {
  assert.deepEqual(publicTopRibbon(undefined), { enabled: true, speed: 'normal' });
  assert.deepEqual(publicTopRibbon({ enabled: false, speed: 'slow', items: ['A'] }), { enabled: false, speed: 'slow', items: ['A'] });
});
