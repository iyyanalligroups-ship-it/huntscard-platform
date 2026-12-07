const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const { createHealthHandler, createShutdown, state } = require('../utils/lifecycle');

const quiet = { log() {}, error() {} };
const servers = [];
test.after(() => { for (const s of servers) s.close(); });

const fakeMongoose = ({ readyState = 1, ping = async () => ({ ok: 1 }) } = {}) => ({
  connection: { readyState, db: { admin: () => ({ ping }) }, close: async () => {} },
});

function start(handler) {
  const app = express();
  app.get('/health', handler);
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => { servers.push(server); resolve({ server, port: server.address().port }); });
  });
}

function get(port) {
  return new Promise((resolve, reject) => {
    http.get({ port, path: '/health', agent: false }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: JSON.parse(body) }));
    }).on('error', reject);
  });
}

test('MongoDB answers: 200 with ok:true (the old field), status ok, db up, never cached', async () => {
  const { port } = await start(createHealthHandler({ mongoose: fakeMongoose(), state: { shuttingDown: false } }));
  const r = await get(port);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true, status: 'ok', db: 'up' });
  assert.equal(r.headers['cache-control'], 'no-store');
});

test('MongoDB not connected: 503, ok:false', async () => {
  const { port } = await start(createHealthHandler({ mongoose: fakeMongoose({ readyState: 0 }), state: { shuttingDown: false } }));
  const r = await get(port);
  assert.equal(r.status, 503);
  assert.deepEqual(r.body, { ok: false, status: 'degraded', db: 'down' });
});

test('ping fails: 503', async () => {
  const mongoose = fakeMongoose({ ping: async () => { throw new Error('boom'); } });
  const { port } = await start(createHealthHandler({ mongoose, state: { shuttingDown: false } }));
  assert.equal((await get(port)).status, 503);
});

test('ping hangs: 503 after the short timeout, not after minutes', async () => {
  const mongoose = fakeMongoose({ ping: () => new Promise(() => {}) }); // never answers
  const { port } = await start(createHealthHandler({ mongoose, state: { shuttingDown: false }, pingMs: 50 }));
  const t = Date.now();
  const r = await get(port);
  assert.equal(r.status, 503);
  assert.equal(r.body.db, 'down');
  assert.ok(Date.now() - t < 1500, 'answered quickly');
});

test('while shutting down: 503 shutting_down, and MongoDB is not asked', async () => {
  let pinged = 0;
  const mongoose = fakeMongoose({ ping: async () => { pinged++; return {}; } });
  const { port } = await start(createHealthHandler({ mongoose, state: { shuttingDown: true } }));
  const r = await get(port);
  assert.equal(r.status, 503);
  assert.deepEqual(r.body, { ok: false, status: 'shutting_down', db: 'unknown' });
  assert.equal(pinged, 0);
});

test('the answer shows nothing else (no host, version or error text)', async () => {
  const mongoose = fakeMongoose({ ping: async () => { throw new Error('connect ECONNREFUSED 10.0.0.5:27017 user=secret'); } });
  const { port } = await start(createHealthHandler({ mongoose, state: { shuttingDown: false } }));
  const r = await get(port);
  assert.deepEqual(Object.keys(r.body).sort(), ['db', 'ok', 'status']);
  assert.ok(!JSON.stringify(r.body).includes('10.0.0.5'));
});

test('a real shutdown flips /health from 200 to 503 (shared state with the default handler)', async () => {
  state.shuttingDown = false;
  const { server, port } = await start(createHealthHandler({ mongoose: fakeMongoose() })); // default state, like server.js
  assert.equal((await get(port)).status, 200);

  const exits = [];
  const shutdown = createShutdown({ server: { close: (cb) => cb() }, mongoose: fakeMongoose(), log: quiet, exit: (c) => exits.push(c) });
  await shutdown('SIGTERM'); // uses the same default state
  const r = await get(port);
  assert.equal(r.status, 503);
  assert.equal(r.body.status, 'shutting_down');
  assert.deepEqual(exits, [0]);
  state.shuttingDown = false;
});
