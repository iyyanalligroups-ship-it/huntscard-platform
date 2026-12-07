const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const { requestId, accessLog, VALID_ID } = require('../utils/requestId');

function start(env, lines) {
  const app = express();
  app.use(requestId);
  app.use(accessLog({ env, write: (l) => lines.push(l) }));
  app.get('/ping', (req, res) => res.json({ id: req.id }));
  app.get('/boom', (req, res) => res.status(500).json({ error: 'x' }));
  return new Promise((resolve) => {
    const server = app.listen(0, () => resolve({ server, port: server.address().port }));
  });
}

function get(port, path, headers = {}) {
  return new Promise((resolve, reject) => {
    http.get({ port, path, headers, agent: false }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    }).on('error', reject);
  });
}

const settle = () => new Promise((r) => setTimeout(r, 30));

test('a request without an ID gets a new 12-character one in the header', async () => {
  const { server, port } = await start({ NODE_ENV: 'production' }, []);
  const r = await get(port, '/ping');
  server.close();
  assert.match(r.headers['x-request-id'], /^[a-f0-9]{12}$/);
  assert.equal(JSON.parse(r.body).id, r.headers['x-request-id']);
});

test('a clean incoming ID is reused', async () => {
  const { server, port } = await start({ NODE_ENV: 'production' }, []);
  const r = await get(port, '/ping', { 'x-request-id': 'abc-12345.XYZ' });
  server.close();
  assert.equal(r.headers['x-request-id'], 'abc-12345.XYZ');
});

test('a bad incoming ID (spaces, too short, too long, new line) is replaced', async () => {
  assert.equal(VALID_ID.test('has space here'), false);
  assert.equal(VALID_ID.test('short'), false);
  assert.equal(VALID_ID.test('a'.repeat(65)), false);
  assert.equal(VALID_ID.test('good_id-123'), true);
  const { server, port } = await start({ NODE_ENV: 'production' }, []);
  const r = await get(port, '/ping', { 'x-request-id': 'has space here' });
  server.close();
  assert.match(r.headers['x-request-id'], /^[a-f0-9]{12}$/);
});

test('production log line is JSON with the id and without the query string', async () => {
  const lines = [];
  const { server, port } = await start({ NODE_ENV: 'production' }, lines);
  const r = await get(port, '/ping?token=SECRET123&file=a.pdf');
  await settle();
  server.close();
  assert.equal(lines.length, 1);
  const row = JSON.parse(lines[0]);
  assert.equal(row.id, r.headers['x-request-id']);
  assert.equal(row.method, 'GET');
  assert.equal(row.path, '/ping');
  assert.equal(row.status, 200);
  assert.equal(typeof row.ms, 'number');
  assert.ok(!Number.isNaN(Date.parse(row.time)));
  assert.ok(!lines[0].includes('SECRET123') && !lines[0].includes('a.pdf'));
});

test('an error status is written to the log line', async () => {
  const lines = [];
  const { server, port } = await start({ NODE_ENV: 'production' }, lines);
  await get(port, '/boom');
  await settle();
  server.close();
  assert.equal(JSON.parse(lines[0]).status, 500);
});

test('development log line is readable, starts with the id, and also has no query string', async () => {
  const lines = [];
  const { server, port } = await start({ NODE_ENV: 'development' }, lines);
  const r = await get(port, '/ping?secret=1');
  await settle();
  server.close();
  assert.ok(lines[0].startsWith(`${r.headers['x-request-id']} GET /ping 200 - `), lines[0]);
  assert.ok(!lines[0].includes('secret'));
});

test('LOG_FORMAT=json gives JSON lines without NODE_ENV=production, LOG_FORMAT=text overrides production', async () => {
  const a = [];
  const s1 = await start({ LOG_FORMAT: 'json' }, a);
  await get(s1.port, '/ping');
  await settle();
  s1.server.close();
  assert.equal(JSON.parse(a[0]).path, '/ping');

  const b = [];
  const s2 = await start({ NODE_ENV: 'production', LOG_FORMAT: 'text' }, b);
  await get(s2.port, '/ping');
  await settle();
  s2.server.close();
  assert.throws(() => JSON.parse(b[0]));
});

test('every request gets its own id', async () => {
  const { server, port } = await start({ NODE_ENV: 'production' }, []);
  const a = await get(port, '/ping');
  const b = await get(port, '/ping');
  server.close();
  assert.notEqual(a.headers['x-request-id'], b.headers['x-request-id']);
});
