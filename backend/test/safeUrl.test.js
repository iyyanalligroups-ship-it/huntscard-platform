const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { checkLink, checkLinkFields } = require('../utils/safeUrl');

test('normal http and https links are accepted as typed', () => {
  assert.deepEqual(checkLink('https://instagram.com/name'), { ok: true, value: 'https://instagram.com/name' });
  assert.deepEqual(checkLink('http://example.com/a?b=1#c'), { ok: true, value: 'http://example.com/a?b=1#c' });
  assert.deepEqual(checkLink('  https://x.com/me  '), { ok: true, value: 'https://x.com/me' });
});

test('a link without http(s):// gets https:// (and host:port is not mistaken for a scheme)', () => {
  assert.equal(checkLink('instagram.com/name').value, 'https://instagram.com/name');
  assert.equal(checkLink('example.com:8080/p').value, 'https://example.com:8080/p');
});

test('empty clears the field; a bare handle is left as typed (harmless, not a script)', () => {
  assert.deepEqual(checkLink(''), { ok: true, value: '' });
  assert.deepEqual(checkLink('   '), { ok: true, value: '' });
  assert.deepEqual(checkLink(undefined), { ok: true, value: '' });
  assert.equal(checkLink('john_doe').value, 'john_doe');
});

test('script-capable and other schemes are refused, in any letter case', () => {
  for (const bad of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,<script>1</script>', 'vbscript:x', 'file:///etc/passwd', 'blob:https://x/1', 'ftp://x.com', 'mailto:a@b.c', 'about:blank']) {
    const r = checkLink(bad);
    assert.equal(r.ok, false, bad);
    assert.match(r.reason, /http/);
  }
});

test('tricks that hide the scheme are refused: control characters, line breaks, leading spaces', () => {
  for (const bad of ['java\tscript:alert(1)', 'java\nscript:alert(1)', 'javascript\u0000:x', '\u0001javascript:x', ' \n javascript:alert(1)']) {
    assert.equal(checkLink(bad).ok, false, JSON.stringify(bad));
  }
});

test('not text, no host, or too long is refused', () => {
  assert.equal(checkLink(5).ok, false);
  assert.equal(checkLink({ $ne: 1 }).ok, false);
  assert.equal(checkLink(['https://a.com']).ok, false);
  assert.equal(checkLink('https://').ok, false);
  assert.equal(checkLink('https:///x').ok, false);
  assert.equal(checkLink('https://a.com/' + 'x'.repeat(2100)).ok, false);
});

test('checkLinkFields cleans the present fields, skips the absent ones and names the first bad field', () => {
  const ok = checkLinkFields({ instagramUrl: 'instagram.com/a', bio: 'x' }, ['instagramUrl', 'twitterUrl']);
  assert.deepEqual(ok, { values: { instagramUrl: 'https://instagram.com/a' }, error: null });
  const bad = checkLinkFields({ instagramUrl: 'https://ok.com', portfolioUrl: 'javascript:alert(1)' }, ['instagramUrl', 'portfolioUrl'], { portfolioUrl: 'The portfolio link' });
  assert.equal(bad.error, 'The portfolio link must start with http:// or https://.');
});

test('the profile save, the admin edit and the vCard use these checks', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'routes', f), 'utf8');
  const profile = read('profile.js');
  assert.ok(profile.includes('checkLinkFields(updates, LINK_FIELDS, LINK_LABELS)'));
  for (const f of ['googleMapsUrl', 'instagramUrl', 'twitterUrl', 'portfolioUrl', 'huntsworldUrl']) assert.ok(profile.includes(`'${f}'`));
  assert.ok(profile.includes("a.type === 'url'"), 'custom fields of type url are checked too');
  assert.ok(read('admin.js').includes("require('../utils/safeUrl').checkLinkFields"));
  assert.ok(read('public.js').includes('const vc = '), 'vCard values lose line breaks');
});
