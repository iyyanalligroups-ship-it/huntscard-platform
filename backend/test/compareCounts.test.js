const test = require("node:test");
const assert = require("node:assert");
const { compareCounts } = require("../scripts/ops/compareCounts");

test("matching or slightly older restore is ok", () => {
  const r = compareCounts({ users: 100, products: 50 }, { users: 95, products: 50 });
  assert.strictEqual(r.ok, true);
});

test("a collection missing from the restore is a failure", () => {
  const r = compareCounts({ users: 100, products: 50 }, { users: 100 });
  assert.strictEqual(r.ok, false);
  assert.match(r.rows.find((x) => x.name === "products").status, /MISSING/);
});

test("an empty restored collection is a failure when live has data", () => {
  const r = compareCounts({ users: 100 }, { users: 0 });
  assert.strictEqual(r.ok, false);
  assert.match(r.rows[0].status, /EMPTY/);
});

test("restore far behind live is a failure", () => {
  const r = compareCounts({ users: 100 }, { users: 50 });
  assert.strictEqual(r.ok, false);
});

test("restore with more than live is a failure (wrong database?)", () => {
  const r = compareCounts({ users: 100 }, { users: 300 });
  assert.strictEqual(r.ok, false);
});

test("empty collections on both sides are fine", () => {
  assert.strictEqual(compareCounts({ logs: 0 }, { logs: 0 }).ok, true);
});
