const test = require('node:test');
const assert = require('node:assert/strict');
const { summarizePlan, verdict } = require('../utils/queryPlan');

const explain = (winningPlan) => ({ queryPlanner: { winningPlan } });

test('a plain index lookup is ok', () => {
  const s = summarizePlan(explain({ stage: 'FETCH', inputStage: { stage: 'IXSCAN', indexName: 'phone_1' } }));
  assert.equal(s.index, 'phone_1');
  assert.equal(verdict(s), 'ok');
});

test('reading the whole collection is flagged, even when nested', () => {
  const s = summarizePlan(explain({ stage: 'LIMIT', inputStage: { stage: 'COLLSCAN' } }));
  assert.equal(s.collscan, true);
  assert.match(verdict(s), /^SLOW/);
});

test('a sort done in memory is flagged as a warning', () => {
  const s = summarizePlan(explain({ stage: 'SORT', inputStage: { stage: 'FETCH', inputStage: { stage: 'IXSCAN', indexName: 'clientId_1' } } }));
  assert.equal(s.memorySort, true);
  assert.match(verdict(s), /^WARN/);
});

test('an $or plan with several inputs is read; a missing plan does not crash', () => {
  const s = summarizePlan(explain({ stage: 'SUBPLAN', inputStage: { stage: 'OR', inputStages: [{ stage: 'IXSCAN', indexName: 'a_1' }, { stage: 'COLLSCAN' }] } }));
  assert.equal(s.collscan, true);
  assert.deepEqual(summarizePlan({}).stages, []);
});
