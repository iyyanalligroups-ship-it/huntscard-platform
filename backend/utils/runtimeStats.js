// Memory and event-loop monitoring: one JSON line in the PM2 log every minute.
//   {"type":"runtime","rssMB":..,"heapUsedMB":..,"heapLimitMB":..,"heapPct":..,"externalMB":..,
//    "loopP50Ms":..,"loopP99Ms":..,"loopMaxMs":..,"warn":[..]}
// How to read it:
//  - heapUsedMB slowly climbing for days and never dropping after busy hours = a memory leak.
//  - loopP99Ms is the delay above normal. High (above 200) = something blocks the server for a while, so every request
//    waits (a long loop, a huge JSON, a sync file call).
// "warn" is only filled when a limit is crossed, so you can search the logs:  pm2 logs huntscard-api | grep '"warn":\["'
// Settings (optional): RUNTIME_STATS_INTERVAL_MS (default 60000, 0 = off)   RUNTIME_RSS_WARN_MB (default 1024)

const { monitorEventLoopDelay } = require("node:perf_hooks");
const v8 = require("node:v8");

const MB = 1024 * 1024;
const round = (n) => Math.round(n * 10) / 10;
const LOOP_WARN_MS = 200;
const RESOLUTION_MS = 20; // the timer measures in steps of 20 ms, so even a healthy loop reads about 20 ms: that baseline is subtracted
const HEAP_WARN_PCT = 85;
const RSS_WARN_MB = 1024;

function createRuntimeStats({
  histogram = monitorEventLoopDelay({ resolution: RESOLUTION_MS }),
  memoryUsage = () => process.memoryUsage(),
  heapLimit = () => v8.getHeapStatistics().heap_size_limit,
  extra = () => ({}), // more numbers to add to the line
  rssWarnMB = RSS_WARN_MB,
  log = console,
  setTimer = setInterval,
  clearTimer = clearInterval,
} = {}) {
  let timer = null;

  // Reads the numbers since the last sample, then starts a fresh window.
  function sample() {
    const mem = memoryUsage();
    const limit = heapLimit();
    const heapPct = limit ? (mem.heapUsed / limit) * 100 : 0;
    const toMs = (ns) => (Number.isFinite(ns) ? Math.max(0, ns / 1e6 - RESOLUTION_MS) : 0);
    let more = {};
    try { more = extra() || {}; } catch { /* a monitor must never break the server */ }
    const line = {
      type: "runtime",
      time: new Date().toISOString(),
      rssMB: round(mem.rss / MB),
      heapUsedMB: round(mem.heapUsed / MB),
      heapLimitMB: Math.round(limit / MB),
      heapPct: round(heapPct),
      externalMB: round((mem.external || 0) / MB),
      ...more,
      loopP50Ms: round(toMs(histogram.percentile(50))),
      loopP99Ms: round(toMs(histogram.percentile(99))),
      loopMaxMs: round(toMs(histogram.max)),
      warn: [],
    };
    if (line.loopP99Ms > LOOP_WARN_MS) line.warn.push(`event loop p99 ${line.loopP99Ms}ms`);
    if (heapPct > HEAP_WARN_PCT) line.warn.push(`heap ${round(heapPct)}% of limit`);
    if (rssWarnMB > 0 && line.rssMB > rssWarnMB) line.warn.push(`memory ${line.rssMB}MB above ${rssWarnMB}MB`);
    histogram.reset();
    log.log(JSON.stringify(line));
    return line;
  }

  function start(intervalMs = 60000) {
    if (timer || !(intervalMs > 0)) return false;
    histogram.enable();
    timer = setTimer(sample, intervalMs);
    if (timer && typeof timer.unref === "function") timer.unref(); // never keeps the process alive on its own
    return true;
  }

  function stop() {
    if (!timer) return;
    clearTimer(timer);
    timer = null;
    histogram.disable();
  }

  return { sample, start, stop };
}

// Interval from the environment: unset = 60 s, 0 = off, a bad value falls back to 60 s.
function intervalFromEnv(env = process.env) {
  const raw = env.RUNTIME_STATS_INTERVAL_MS;
  if (raw === undefined || raw === "") return 60000;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : 60000;
}

function rssWarnFromEnv(env = process.env) {
  const n = Number(env.RUNTIME_RSS_WARN_MB);
  return Number.isFinite(n) && n >= 0 && env.RUNTIME_RSS_WARN_MB !== undefined && env.RUNTIME_RSS_WARN_MB !== "" ? n : RSS_WARN_MB;
}

module.exports = { createRuntimeStats, intervalFromEnv, rssWarnFromEnv, LOOP_WARN_MS, HEAP_WARN_PCT, RSS_WARN_MB };
