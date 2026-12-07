const mongoose = require('mongoose');

// MongoDB connection with timeouts, a pool limit, retries at start-up and log lines for drops and reconnects.
// Every number can be changed with an environment variable (names below); the defaults suit one pm2 process.
//
//   MONGO_SERVER_SELECTION_MS  how long to look for the database before an attempt fails   (default 10000)
//   MONGO_CONNECT_TIMEOUT_MS   how long the first socket may take to open                  (default 10000)
//   MONGO_SOCKET_TIMEOUT_MS    a connection silent this long is closed; 5 minutes so long exports still finish (default 300000)
//   MONGO_POOL_SIZE            most connections open at once                               (default 50)
//   MONGO_MIN_POOL_SIZE        connections kept ready                                      (default 2)
//   MONGO_CONNECT_RETRIES      attempts at start-up before giving up                       (default 6)
//
// After the first connection the driver reconnects by itself when the database drops; this file only logs it.

const num = (value, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
};

function buildOptions(env = process.env) {
  return {
    serverSelectionTimeoutMS: num(env.MONGO_SERVER_SELECTION_MS, 10000),
    connectTimeoutMS: num(env.MONGO_CONNECT_TIMEOUT_MS, 10000),
    socketTimeoutMS: num(env.MONGO_SOCKET_TIMEOUT_MS, 300000),
    maxPoolSize: Math.max(1, num(env.MONGO_POOL_SIZE, 50)),
    minPoolSize: num(env.MONGO_MIN_POOL_SIZE, 2),
    maxIdleTimeMS: 60000,
  };
}

const shuttingDown = () => require('./utils/lifecycle').state.shuttingDown === true;

const watched = new WeakSet(); // each connection object gets its listeners once
function watchConnection(conn, log) {
  if (!conn || typeof conn.on !== 'function' || watched.has(conn)) return;
  watched.add(conn);
  conn.on('connected', () => log.log('[db] connected to MongoDB'));
  conn.on('disconnected', () => {
    // utils/lifecycle.js sets this when pm2 / a deploy stops the server: closing is then expected, not a drop
    if (shuttingDown()) log.log('[db] connection closed for shutdown');
    else log.warn('[db] MongoDB disconnected (the driver will try to reconnect)');
  });
  conn.on('reconnected', () => log.log('[db] MongoDB reconnected'));
  conn.on('error', (err) => log.error('[db] connection error:', err && err.message));
}

// Factory so tests can pass a fake mongoose, a fake sleep and a fake log.
function createConnect({ mongoose: m = mongoose, env = process.env, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), log = console } = {}) {
  return async function connectDB() {
    const uri = env.MONGODB_URI;
    if (!uri) {
      throw new Error('MONGODB_URI is not set. Copy .env.example to .env and fill it in.');
    }
    const attempts = Math.max(1, num(env.MONGO_CONNECT_RETRIES, 6));
    const options = buildOptions(env);
    watchConnection(m.connection, log);

    let lastErr;
    for (let i = 1; i <= attempts; i++) {
      try {
        await m.connect(uri, options);
        return;
      } catch (err) {
        lastErr = err;
        // message only: the full error object can carry the connection string
        log.error(`[db] connection attempt ${i}/${attempts} failed:`, err && err.message);
        if (i < attempts) await sleep(Math.min(1000 * 2 ** (i - 1), 10000));
      }
    }
    throw lastErr;
  };
}

const connectDB = createConnect();

module.exports = connectDB;
module.exports.createConnect = createConnect;
module.exports.buildOptions = buildOptions;
