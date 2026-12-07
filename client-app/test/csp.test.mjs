import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const conf = fs.readFileSync(new URL('../deploy/csp-report-only.conf.example', import.meta.url), 'utf8');
const policy = (conf.match(/add_header Content-Security-Policy-Report-Only "([^"]+)"/) || [])[1] || '';
const directive = (name) => (policy.split(';').map((d) => d.trim()).find((d) => d.startsWith(`${name} `)) || '');

test('the CSP example has a policy and the main protections', () => {
  assert.ok(policy, 'policy line found');
  assert.match(directive('default-src'), /'self'/);
  assert.match(directive('object-src'), /'none'/);
  assert.match(directive('base-uri'), /'self'/);
  assert.match(directive('frame-ancestors'), /'none'/);
});

test('scripts may not run inline or through eval: no unsafe-inline / unsafe-eval in script-src', () => {
  const s = directive('script-src');
  assert.ok(s);
  assert.ok(!/'unsafe-inline'|'unsafe-eval'/.test(s)); // 'wasm-unsafe-eval' (WebAssembly only) is allowed on purpose
});

test('every inline event handler in index.html is allowed by a hash in the policy (so enforcing it will not break the font loading)', () => {
  const handlers = [...html.matchAll(/\son[a-z]+="([^"]*)"/g)].map((m) => m[1]);
  assert.ok(handlers.length >= 1, 'the font loader handler is expected');
  const attr = directive('script-src-attr');
  for (const code of handlers) {
    const hash = crypto.createHash('sha256').update(code).digest('base64');
    assert.ok(attr.includes(`'sha256-${hash}'`), `handler ${JSON.stringify(code)} needs 'sha256-${hash}' in script-src-attr`);
  }
});

test('index.html has no inline script that would run (only the module script and data blocks)', () => {
  const scripts = [...html.matchAll(/<script\b([^>]*)>/g)].map((m) => m[1]);
  for (const attrs of scripts) {
    assert.ok(/\ssrc=|type="application\/ld\+json"/.test(` ${attrs}`), `inline script: <script${attrs}>`);
  }
});

test('the origins the site really loads are in the policy', () => {
  assert.match(directive('script-src'), /googletagmanager\.com/);
  assert.match(directive('script-src'), /connect\.facebook\.net/);
  assert.match(directive('script-src'), /checkout\.razorpay\.com/);
  assert.match(directive('style-src'), /fonts\.googleapis\.com/);
  assert.match(directive('font-src'), /fonts\.gstatic\.com/);
  assert.match(directive('connect-src'), /https:\/\/api\.huntstag\.com/);
  assert.match(directive('frame-src'), /youtube/);
});
