// Reads a MongoDB explain() result and says how the query was run. Pure functions, used by scripts/index-report.js.
//   IXSCAN   an index was used (good)
//   COLLSCAN the whole collection was read (slow once the collection is big)
//   SORT     the sort was done in memory (fails on big results: 32 MB limit)

function collectStages(plan, out = []) {
  if (!plan || typeof plan !== 'object') return out;
  if (plan.stage) out.push({ stage: plan.stage, indexName: plan.indexName || null });
  if (plan.inputStage) collectStages(plan.inputStage, out);
  if (Array.isArray(plan.inputStages)) plan.inputStages.forEach((p) => collectStages(p, out));
  if (plan.shards) plan.shards.forEach((s) => collectStages(s.winningPlan, out));
  return out;
}

function summarizePlan(explain) {
  const winning = explain && explain.queryPlanner && explain.queryPlanner.winningPlan;
  const stages = collectStages(winning);
  const names = stages.map((s) => s.stage);
  const index = (stages.find((s) => s.stage === 'IXSCAN') || {}).indexName || null;
  return {
    collscan: names.includes('COLLSCAN'),
    memorySort: names.includes('SORT'),
    index,
    stages: names,
  };
}

function verdict(summary) {
  if (summary.collscan) return 'SLOW: reads the whole collection';
  if (summary.memorySort) return 'WARN: uses an index but sorts in memory';
  return 'ok';
}

module.exports = { collectStages, summarizePlan, verdict };
