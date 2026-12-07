const test = require("node:test");
const assert = require("node:assert/strict");
const { createRuntimeStats, intervalFromEnv, rssWarnFromEnv } = require("../utils/runtimeStats");

const MB = 1024 * 1024;

function fakes({ rss = 200, heapUsed = 100, heapLimit = 1000, p50 = 21e6, p99 = 25e6, max = 40e6, external = 5, extra, rssWarnMB } = {}) {
  const lines = [];
  const state = { enabled: false, resets: 0, timers: [] };
  const histogram = {
    percentile: (p) => (p === 50 ? p50 : p99),
    max,
    reset: () => { state.resets += 1; },
    enable: () => { state.enabled = true; },
    disable: () => { state.enabled = false; },
  };
  const stats = createRuntimeStats({
    histogram,
    memoryUsage: () => ({ rss: rss * MB, heapUsed: heapUsed * MB, external: external * MB }),
    heapLimit: () => heapLimit * MB,
    extra,
    rssWarnMB,
    log: { log: (l) => lines.push(JSON.parse(l)) },
    setTimer: (fn, ms) => { const t = { fn, ms, unref() { this.unrefd = true; } }; state.timers.push(t); return t; },
    clearTimer: (t) => { t.cleared = true; },
  });
  return { stats, lines, state };
}

test("a sample is one JSON line with memory, event-loop numbers and an empty warn list", () => {
  const { stats, lines, state } = fakes();
  const line = stats.sample();
  assert.equal(lines.length, 1);
  assert.equal(line.type, "runtime");
  assert.equal(line.rssMB, 200);
  assert.equal(line.heapUsedMB, 100);
  assert.equal(line.heapLimitMB, 1000);
  assert.equal(line.heapPct, 10);
  assert.equal(line.externalMB, 5);
  assert.deepEqual(line.warn, []);
  assert.equal(state.resets, 1, "a fresh window starts after each sample");
});

test("the 20 ms timer step is subtracted, so a healthy loop reads about 0", () => {
  const { stats } = fakes({ p50: 20e6, p99: 21e6, max: 22e6 });
  const l = stats.sample();
  assert.equal(l.loopP50Ms, 0);
  assert.equal(l.loopP99Ms, 1);
  assert.equal(l.loopMaxMs, 2);
});

test("warns when the event loop is slow (p99 above 200 ms)", () => {
  const { stats } = fakes({ p99: 320e6 });
  const l = stats.sample();
  assert.equal(l.loopP99Ms, 300);
  assert.match(l.warn[0], /event loop p99 300ms/);
});

test("warns when the heap passes 85% of its limit, and when the process memory passes the limit", () => {
  const a = fakes({ heapUsed: 900, heapLimit: 1000 }).stats.sample();
  assert.match(a.warn.join(), /heap 90% of limit/);
  const b = fakes({ rss: 1500 }).stats.sample();
  assert.match(b.warn.join(), /memory 1500MB above 1024MB/);
  const c = fakes({ rss: 1500, rssWarnMB: 2000 }).stats.sample();
  assert.deepEqual(c.warn, []);
  const d = fakes({ rss: 1500, rssWarnMB: 0 }).stats.sample();
  assert.deepEqual(d.warn, [], "0 switches the memory warning off");
});

test("extra numbers (like other numbers) are added to the line, and a failing extra never breaks it", () => {
  const ok = fakes({ extra: () => ({ queue: 42 }) }).stats.sample();
  assert.equal(ok.queue, 42);
  const bad = fakes({ extra: () => { throw new Error("boom"); } }).stats.sample();
  assert.equal(bad.type, "runtime");
  assert.equal(bad.queue, undefined);
});

test("start schedules the timer (not keeping the process alive), starts the histogram; start(0) does nothing; stop cleans up", () => {
  const { stats, state } = fakes();
  assert.equal(stats.start(0), false);
  assert.equal(state.timers.length, 0);
  assert.equal(stats.start(60000), true);
  assert.equal(state.timers[0].ms, 60000);
  assert.equal(state.timers[0].unrefd, true);
  assert.equal(state.enabled, true);
  assert.equal(stats.start(60000), false, "a second start is ignored");
  stats.stop();
  assert.equal(state.timers[0].cleared, true);
  assert.equal(state.enabled, false);
});

test("settings from the environment: interval default 60 s, 0 = off, bad = default; memory limit default 1024 MB", () => {
  assert.equal(intervalFromEnv({}), 60000);
  assert.equal(intervalFromEnv({ RUNTIME_STATS_INTERVAL_MS: "0" }), 0);
  assert.equal(intervalFromEnv({ RUNTIME_STATS_INTERVAL_MS: "5000" }), 5000);
  assert.equal(intervalFromEnv({ RUNTIME_STATS_INTERVAL_MS: "abc" }), 60000);
  assert.equal(rssWarnFromEnv({}), 1024);
  assert.equal(rssWarnFromEnv({ RUNTIME_RSS_WARN_MB: "512" }), 512);
  assert.equal(rssWarnFromEnv({ RUNTIME_RSS_WARN_MB: "0" }), 0);
  assert.equal(rssWarnFromEnv({ RUNTIME_RSS_WARN_MB: "x" }), 1024);
});

test("the real monitor (no fakes) produces a sane line", () => {
  const lines = [];
  const stats = createRuntimeStats({ log: { log: (l) => lines.push(JSON.parse(l)) } });
  const l = stats.sample();
  assert.ok(l.rssMB > 10 && l.heapLimitMB > 100);
  assert.ok(Array.isArray(l.warn));
  assert.equal(lines.length, 1);
});
