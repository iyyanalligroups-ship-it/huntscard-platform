// A circuit breaker for an outside service (SMS gateway, mail server, Firebase ...).
//
//   closed     normal: calls go through. After `failureThreshold` failures IN A ROW the breaker opens.
//   open       calls are refused at once (error code CIRCUIT_OPEN) for `openMs`, so a dead service cannot make every
//              request wait for its timeout and pile up.
//   half-open  after `openMs` ONE trial call is let through. If it works the breaker closes; if it fails it opens again.
//
// Only real failures count (the caller decides what a failure is); a service that answers "bad request" is working.

function createBreaker({ name = "service", failureThreshold = 5, openMs = 30000, now = Date.now, log = console } = {}) {
  let state = "closed";
  let failures = 0;
  let openedAt = 0;
  let trialRunning = false;

  const current = () => {
    if (state === "open" && now() - openedAt >= openMs) {
      state = "half-open";
      trialRunning = false;
    }
    return state;
  };

  const open = (why) => {
    state = "open";
    openedAt = now();
    trialRunning = false;
    log.warn(`[breaker:${name}] OPEN for ${Math.round(openMs / 1000)}s (${why})`);
  };

  const breaker = {
    name,
    state: () => current(),
    // true when a call may go ahead
    allow() {
      const s = current();
      if (s === "closed") return true;
      if (s === "half-open" && !trialRunning) {
        trialRunning = true;
        return true;
      }
      return false;
    },
    success() {
      if (current() !== "closed") log.log(`[breaker:${name}] closed again (the service answered)`);
      state = "closed";
      failures = 0;
      trialRunning = false;
    },
    failure(why = "failure") {
      const s = current();
      if (s === "half-open") return open(`trial call failed: ${why}`);
      if (s === "open") return; // a call that was already running when it opened
      failures += 1;
      if (failures >= failureThreshold) open(`${failures} failures in a row, last: ${why}`);
    },
    // Runs fn through the breaker. isFailure(err) says whether an error means "the service is down".
    async run(fn, isFailure = () => true) {
      if (!breaker.allow()) {
        const err = new Error(`${name} is temporarily unavailable (circuit open)`);
        err.code = "CIRCUIT_OPEN";
        throw err;
      }
      try {
        const out = await fn();
        breaker.success();
        return out;
      } catch (err) {
        if (isFailure(err)) breaker.failure(err && err.message);
        else breaker.success();
        throw err;
      }
    },
  };
  return breaker;
}

module.exports = { createBreaker };
