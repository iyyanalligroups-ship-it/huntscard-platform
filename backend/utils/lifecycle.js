// Graceful shutdown and crash handlers.
// Each piece receives what it needs (server, mongoose, exit ...), so tests can run it with fakes and no database.

const state = { shuttingDown: false };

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

module.exports = { state, createShutdown, installProcessHandlers };
