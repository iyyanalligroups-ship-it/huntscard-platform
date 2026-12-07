// Graceful shutdown and crash handlers.
// Each piece receives what it needs (server, mongoose, exit ...), so tests can run it with fakes and no database.

const state = { shuttingDown: false };

const withTimeout = (promise, ms) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms);
    promise.then((v) => { clearTimeout(timer); resolve(v); }, (e) => { clearTimeout(timer); reject(e); });
  });

// GET /health  ->  200 { ok:true, status:"ok", db:"up" } when MongoDB answers, 503 when it does not or while the server is
// shutting down (so a monitor or a load balancer stops sending traffic). It shows nothing else about the server.
// "ok" is kept from the old { ok: true } answer, so anything that reads it keeps working.
function createHealthHandler({ mongoose, state: s = state, pingMs = 2000 }) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (s.shuttingDown) return res.status(503).json({ ok: false, status: 'shutting_down', db: 'unknown' });
    let db = 'down';
    try {
      if (mongoose.connection.readyState === 1) {
        await withTimeout(mongoose.connection.db.admin().ping(), pingMs);
        db = 'up';
      }
    } catch {
      db = 'down';
    }
    const ok = db === 'up';
    return res.status(ok ? 200 : 503).json({ ok, status: ok ? 'ok' : 'degraded', db });
  };
}

// Stop taking new requests, let the running ones finish, stop background timers (before), close MongoDB, then exit.
// If this takes longer than timeoutMs the process exits anyway (code 1). A second signal while shutting down is ignored.
function createShutdown({ server, mongoose, before = async () => {}, exit = process.exit, log = console, timeoutMs = 10000, state: s = state, flush = async () => {} }) {
  return async function shutdown(reason, code = 0) {
    if (s.shuttingDown) return;
    s.shuttingDown = true;
    log.log(`[shutdown] ${reason}: no new requests, finishing the running ones`);
    const deadline = setTimeout(() => {
      log.error('[shutdown] took too long, forcing exit');
      exit(1);
    }, timeoutMs);
    if (typeof deadline.unref === 'function') deadline.unref();
    let exitCode = code;
    try {
      try { await before(); } catch (err) { log.error('[shutdown] before-hook failed:', err && err.message); }
      if (typeof server.closeIdleConnections === 'function') server.closeIdleConnections();
      await new Promise((resolve) => server.close(() => resolve()));
      await mongoose.connection.close();
    } catch (err) {
      log.error('[shutdown] error while closing:', err && err.message);
      exitCode = 1;
    }
    try { await flush(); } catch { /* sending a report must never stop the exit */ }
    clearTimeout(deadline);
    log.log('[shutdown] done');
    exit(exitCode);
  };
}

// SIGTERM / SIGINT (pm2 restart, deploy, Ctrl+C) shut down cleanly with code 0.
// An error nobody handled is logged with its stack, then the process shuts down with code 1 so pm2 starts a fresh one.
function installProcessHandlers({ shutdown, proc = process, log = console }) {
  const text = (e) => (e instanceof Error ? e.stack || e.message : String(e));
  proc.on('SIGTERM', () => shutdown('SIGTERM'));
  proc.on('SIGINT', () => shutdown('SIGINT'));
  proc.on('unhandledRejection', (reason) => {
    log.error('[fatal] unhandledRejection:', text(reason));
    shutdown('unhandledRejection', 1);
  });
  proc.on('uncaughtException', (err) => {
    log.error('[fatal] uncaughtException:', text(err));
    shutdown('uncaughtException', 1);
  });
}

module.exports = { state, createHealthHandler, createShutdown, installProcessHandlers };
