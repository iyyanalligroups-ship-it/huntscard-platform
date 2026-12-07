const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const connectDB = require('../db');
const { createConnect, buildOptions } = connectDB;

function fakeMongoose(failTimes = 0) {
  const calls = [];
  const connection = new EventEmitter();
  let n = 0;
  return {
    calls, connection,
    connect: async (uri, options) => {
      calls.push({ uri, options });
      n += 1;
      if (n <= failTimes) throw new Error('ECONNREFUSED 127.0.0.1:27017');
      connection.emit('connected');
    },
  };
}

const quietLog = () => {
  const lines = { log: [], warn: [], error: [] };
  return { lines, log: (...a) => lines.log.push(a.join(' ')), warn: (...a) => lines.warn.push(a.join(' ')), error: (...a) => lines.error.push(a.join(' ')) };
};

const noSleep = () => { const waits = []; const fn = async (ms) => { waits.push(ms); }; fn.waits = waits; return fn; };
const URI = { MONGODB_URI: 'mongodb://example/db' };

test('default options: timeouts, a pool limit and idle clean-up', () => {
  assert.deepEqual(buildOptions({}), {
    serverSelectionTimeoutMS: 10000, connectTimeoutMS: 10000, socketTimeoutMS: 300000,
    maxPoolSize: 50, minPoolSize: 2, maxIdleTimeMS: 60000,
  });
});

test('options can be changed by environment variables; bad values fall back to the defaults', () => {
  const o = buildOptions({ MONGO_POOL_SIZE: '20', MONGO_SOCKET_TIMEOUT_MS: '9000', MONGO_SERVER_SELECTION_MS: 'abc', MONGO_MIN_POOL_SIZE: '-5' });
  assert.equal(o.maxPoolSize, 20);
  assert.equal(o.socketTimeoutMS, 9000);
  assert.equal(o.serverSelectionTimeoutMS, 10000);
  assert.equal(o.minPoolSize, 2);
});

test('a missing MONGODB_URI is refused with a clear message', async () => {
  const connect = createConnect({ mongoose: fakeMongoose(), env: {}, log: quietLog() });
  await assert.rejects(connect(), /MONGODB_URI/);
});

test('connects at once and passes the options to the driver', async () => {
  const m = fakeMongoose();
  const l = quietLog();
  await createConnect({ mongoose: m, env: URI, log: l, sleep: noSleep() })();
  assert.equal(m.calls.length, 1);
  assert.equal(m.calls[0].options.maxPoolSize, 50);
  assert.ok(l.lines.log.some((x) => x.includes('connected to MongoDB')));
});

test('start-up retries: fails twice, succeeds on the 3rd attempt, waiting 1s then 2s', async () => {
  const m = fakeMongoose(2);
  const l = quietLog();
  const sleep = noSleep();
  await createConnect({ mongoose: m, env: URI, log: l, sleep })();
  assert.equal(m.calls.length, 3);
  assert.deepEqual(sleep.waits, [1000, 2000]);
  assert.equal(l.lines.error.length, 2);
});

test('gives up after the configured attempts and throws the last error (no endless loop)', async () => {
  const m = fakeMongoose(99);
  const sleep = noSleep();
  const connect = createConnect({ mongoose: m, env: { ...URI, MONGO_CONNECT_RETRIES: '3' }, log: quietLog(), sleep });
  await assert.rejects(connect(), /ECONNREFUSED/);
  assert.equal(m.calls.length, 3);
  assert.equal(sleep.waits.length, 2);
});

test('the wait between attempts is capped at 10 seconds', async () => {
  const m = fakeMongoose(99);
  const sleep = noSleep();
  await assert.rejects(createConnect({ mongoose: m, env: { ...URI, MONGO_CONNECT_RETRIES: '8' }, log: quietLog(), sleep })());
  assert.equal(Math.max(...sleep.waits), 10000);
});

test('drops and reconnects are logged, and the log never shows the connection string', async () => {
  const m = fakeMongoose(1);
  const l = quietLog();
  await createConnect({ mongoose: m, env: { MONGODB_URI: 'mongodb://user:SECRETPASS@host/db' }, log: l, sleep: noSleep() })();
  m.connection.emit('disconnected');
  m.connection.emit('reconnected');
  m.connection.emit('error', new Error('socket closed'));
  assert.ok(l.lines.warn.some((x) => x.includes('disconnected')));
  assert.ok(l.lines.log.some((x) => x.includes('reconnected')));
  assert.ok(l.lines.error.some((x) => x.includes('socket closed')));
  assert.ok(!JSON.stringify(l.lines).includes('SECRETPASS'));
});

test('a disconnect during shutdown is logged as a normal close, not as a warning', async () => {
  const lifecycle = require('../utils/lifecycle');
  const m = fakeMongoose();
  const l = quietLog();
  await createConnect({ mongoose: m, env: URI, log: l, sleep: noSleep() })();
  lifecycle.state.shuttingDown = true;
  try {
    m.connection.emit('disconnected');
  } finally {
    lifecycle.state.shuttingDown = false;
  }
  assert.equal(l.lines.warn.length, 0);
  assert.ok(l.lines.log.some((x) => x.includes('closed for shutdown')));
});
