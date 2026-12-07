// Graceful shutdown tests. Fakes only (no database, no network except one local test server).
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { EventEmitter } = require('node:events');
const { createShutdown, installProcessHandlers } = require('../utils/lifecycle');

const quiet = { log() {}, error() {} };

function setup(over = {}) {
  const calls = [];
  const server = { close: (cb) => { calls.push('server.close'); cb(); }, closeIdleConnections: () => calls.push('idle') };
  const mongoose = { connection: { close: async () => { calls.push('mongo.close'); } } };
  const exits = [];
  const shutdown = createShutdown({
    server, mongoose, log: quiet, state: { shuttingDown: false },
    exit: (c) => exits.push(c), ...over,
  });
  return { calls, exits, shutdown, server, mongoose };
}

test('shutdown closes server then MongoDB and exits 0', async () => {
  const { calls, exits, shutdown } = setup();
  await shutdown('SIGTERM');
  assert.deepEqual(calls, ['idle', 'server.close', 'mongo.close']);
  assert.deepEqual(exits, [0]);
});

test('the before-hook (backup timer) runs first, and its failure does not stop the shutdown', async () => {
  const order = [];
  const a = setup({ before: async () => { order.push('before'); } });
  await a.shutdown('SIGTERM');
  assert.equal(order[0], 'before');
  assert.deepEqual(a.exits, [0]);

  const b = setup({ before: async () => { throw new Error('timer'); } });
  await b.shutdown('SIGTERM');
  assert.deepEqual(b.calls, ['idle', 'server.close', 'mongo.close']);
  assert.deepEqual(b.exits, [0]);
});

test('a second signal while shutting down is ignored', async () => {
  const { exits, shutdown } = setup();
  await Promise.all([shutdown('SIGTERM'), shutdown('SIGINT')]);
  assert.deepEqual(exits, [0]);
});

test('crash exit code 1 is kept, and a MongoDB close error also gives 1', async () => {
  const a = setup();
  await a.shutdown('uncaughtException', 1);
  assert.deepEqual(a.exits, [1]);
  const b = setup({ mongoose: { connection: { close: async () => { throw new Error('boom'); } } } });
  await b.shutdown('SIGTERM');
  assert.deepEqual(b.exits, [1]);
});

test('flush runs before exit and its failure does not stop the exit', async () => {
  let flushed = false;
  const a = setup({ flush: async () => { flushed = true; } });
  await a.shutdown('SIGTERM');
  assert.equal(flushed, true);
  const b = setup({ flush: async () => { throw new Error('x'); } });
  await b.shutdown('SIGTERM');
  assert.deepEqual(b.exits, [0]);
});

test('forces exit 1 when closing hangs past the timeout', async () => {
  const exits = [];
  const server = { close: () => {} }; // never calls back
  const shutdown = createShutdown({
    server, mongoose: { connection: { close: async () => {} } }, log: quiet,
    state: { shuttingDown: false }, exit: (c) => exits.push(c), timeoutMs: 30,
  });
  shutdown('SIGTERM');
  await new Promise((r) => setTimeout(r, 80));
  assert.deepEqual(exits, [1]);
});

test('installProcessHandlers wires signals and crashes to shutdown', () => {
  const proc = new EventEmitter();
  const seen = [];
  installProcessHandlers({ shutdown: (r, c) => seen.push([r, c]), proc, log: quiet });
  proc.emit('SIGTERM');
  proc.emit('SIGINT');
  proc.emit('unhandledRejection', new Error('r'));
  proc.emit('uncaughtException', new Error('e'));
  assert.deepEqual(seen, [
    ['SIGTERM', undefined], ['SIGINT', undefined],
    ['unhandledRejection', 1], ['uncaughtException', 1],
  ]);
});

test('a request that is already running finishes with 200 before the process exits (real http server)', async () => {
  const events = []; // the order things happen on the server side
  const server = http.createServer((req, res) => {
    res.on('finish', () => events.push('response sent'));
    setTimeout(() => res.end('done'), 150);
  });
  await new Promise((r) => server.listen(0, r));
  const port = server.address().port;
  const exits = [];
  const shutdown = createShutdown({
    server, mongoose: { connection: { close: async () => {} } }, log: quiet,
    state: { shuttingDown: false }, exit: (c) => { exits.push(c); events.push('exit'); }, timeoutMs: 2000,
  });

  const response = new Promise((resolve, reject) => {
    http.get({ port, path: '/', agent: false }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode, body }));
    }).on('error', reject);
  });
  await new Promise((r) => setTimeout(r, 40)); // the request is now inside the handler
  const down = shutdown('SIGTERM');
  const out = await response;
  await down;

  assert.equal(out.status, 200);
  assert.equal(out.body, 'done');
  assert.deepEqual(events, ['response sent', 'exit'], 'the process must exit only after the running request was answered');
  assert.deepEqual(exits, [0]);
});

test('after shutdown starts, new connections are refused (real http server)', async () => {
  const server = http.createServer((req, res) => res.end('ok'));
  await new Promise((r) => server.listen(0, r));
  const port = server.address().port;
  const shutdown = createShutdown({
    server, mongoose: { connection: { close: async () => {} } }, log: quiet,
    state: { shuttingDown: false }, exit: () => {}, timeoutMs: 2000,
  });
  await shutdown('SIGTERM');
  const err = await new Promise((resolve) => {
    http.get({ port, path: '/', agent: false }, () => resolve(null)).on('error', resolve);
  });
  assert.ok(err && /ECONNREFUSED/.test(err.code || err.message));
});
