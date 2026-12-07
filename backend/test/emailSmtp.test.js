const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');

// These tests use the REAL nodemailer against a tiny fake SMTP server on this machine (no real mail is ever sent).
function fresh(mod) { delete require.cache[require.resolve(mod)]; return require(mod); }
function quiet() { const o = { log: console.log, error: console.error, warn: console.warn }; console.log = console.error = console.warn = () => {}; return () => Object.assign(console, o); }

// Enough SMTP to accept one message and keep it.
function fakeSmtp() {
  const messages = [];
  const server = net.createServer((sock) => {
    let inData = false; let buf = ''; let data = '';
    sock.write('220 fake ESMTP\r\n');
    sock.on('data', (chunk) => {
      buf += chunk.toString('latin1');
      let i;
      while (inData ? (i = buf.indexOf('\r\n.\r\n')) !== -1 : (i = buf.indexOf('\r\n')) !== -1) {
        if (inData) { data += buf.slice(0, i); buf = buf.slice(i + 5); inData = false; messages.push(data); data = ''; sock.write('250 queued\r\n'); continue; }
        const line = buf.slice(0, i); buf = buf.slice(i + 2);
        const cmd = line.toUpperCase();
        if (cmd.startsWith('EHLO') || cmd.startsWith('HELO')) sock.write('250-fake\r\n250 AUTH PLAIN LOGIN\r\n');
        else if (cmd.startsWith('AUTH PLAIN')) sock.write('235 ok\r\n');
        else if (cmd.startsWith('AUTH LOGIN')) sock.write('334 VXNlcm5hbWU6\r\n');
        else if (cmd.startsWith('MAIL') || cmd.startsWith('RCPT') || cmd.startsWith('RSET')) sock.write('250 ok\r\n');
        else if (cmd === 'DATA') { inData = true; sock.write('354 go\r\n'); }
        else if (cmd.startsWith('QUIT')) { sock.write('221 bye\r\n'); sock.end(); }
        else sock.write('250 ok\r\n');
      }
    });
    sock.on('error', () => {});
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ server, messages, port: server.address().port })));
}

function useEnv(port, extra = {}) {
  const keys = { APP_EMAIL: 'app@example.test', APP_PASSWORD: 'x', SMTP_HOST: '127.0.0.1', SMTP_PORT: String(port), SMTP_SECURE: 'false', ...extra };
  const old = {};
  for (const k of Object.keys(keys)) { old[k] = process.env[k]; process.env[k] = keys[k]; }
  return () => { for (const k of Object.keys(keys)) { if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k]; } };
}

test('a real send through nodemailer: sender name, recipient, subject, text, html and reply-to all arrive', async () => {
  const { server, messages, port } = await fakeSmtp();
  const restoreEnv = useEnv(port); const restore = quiet();
  try {
    fresh('../utils/outbound');
    const { sendEmail } = fresh('../utils/email');
    await sendEmail('person@example.test', 'Your code is 123456', { text: 'plain body', html: '<p>html body</p>', replyTo: 'support@example.test' });
    assert.equal(messages.length, 1);
    const m = messages[0];
    assert.match(m, /^From: .*HuntsTAG.*<app@example\.test>/mi);
    assert.match(m, /^To: person@example\.test/mi);
    assert.match(m, /^Subject: Your code is 123456/mi);
    assert.match(m, /^Reply-To: support@example\.test/mi);
    assert.match(m, /plain body/);
    assert.match(m, /<p>html body<\/p>/);
  } finally { restore(); restoreEnv(); server.close(); }
});

test('a plain-string body is sent as text', async () => {
  const { server, messages, port } = await fakeSmtp();
  const restoreEnv = useEnv(port); const restore = quiet();
  try {
    fresh('../utils/outbound');
    await fresh('../utils/email').sendEmail('a@example.test', 'Hi', 'just text');
    assert.equal(messages.length, 1);
    assert.match(messages[0], /just text/);
  } finally { restore(); restoreEnv(); server.close(); }
});

test('a mail server that is down never throws, and after 5 failures the "mail" breaker opens', async () => {
  const dead = await new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); }); // a port nobody listens on
  const restoreEnv = useEnv(dead, { SMTP_TIMEOUT_MS: '2000' }); const restore = quiet();
  try {
    const out = fresh('../utils/outbound');
    const { sendEmail } = fresh('../utils/email');
    for (let i = 0; i < 8; i++) await sendEmail('a@example.test', 's', 'b');
    assert.equal(out.getBreaker('mail').state(), 'open');
  } finally { restore(); restoreEnv(); }
});

test('a mail server that accepts the connection but never answers is given up on after the timeout (not forever)', async () => {
  const socks = [];
  const hang = net.createServer((sock) => { socks.push(sock); sock.on('error', () => {}); /* never writes a greeting */ });
  await new Promise((r) => hang.listen(0, '127.0.0.1', r));
  const restoreEnv = useEnv(hang.address().port, { SMTP_TIMEOUT_MS: '300' }); const restore = quiet();
  try {
    fresh('../utils/outbound');
    const { sendEmail } = fresh('../utils/email');
    const t0 = Date.now();
    await sendEmail('a@example.test', 's', 'b'); // must return, not hang
    assert.ok(Date.now() - t0 < 5000, `took ${Date.now() - t0} ms`);
  } finally { restore(); restoreEnv(); socks.forEach((x) => x.destroy()); hang.close(); }
});

test('SMTP_SECURE defaults to secure (Zoho port 465); only the word false turns it off', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'utils', 'email.js'), 'utf8');
  assert.ok(src.includes("secure: process.env.SMTP_SECURE !== 'false'"));
});
