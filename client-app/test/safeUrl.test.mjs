import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { cleanProfileLinks, isWebLink, hasBlockedScheme } from '../src/lib/safeUrl.js';

test('web links, empty values and bare values are kept', () => {
  for (const ok of ['https://instagram.com/me', 'http://example.com', '', undefined, null, 'instagram.com/me', 'john_doe', 'example.com:8080/x']) {
    assert.equal(isWebLink(ok), true, String(ok));
  }
});

test('javascript:, data:, vbscript:, file: and other schemes are not web links, however they are written', () => {
  for (const bad of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'java\tscript:alert(1)', 'java\nscript:alert(1)', ' javascript:alert(1)', 'data:text/html,x', 'vbscript:x', 'file:///etc/passwd', 'mailto:a@b.c', 'ftp://x', 5, {}]) {
    assert.equal(isWebLink(bad), false, JSON.stringify(bad));
  }
});

test('cleanProfileLinks blanks unsafe link fields and keeps everything else', () => {
  const p = { clientId: 'A1', fullName: 'Ann', bio: 'javascript: is a language', instagramUrl: 'javascript:alert(1)', twitterUrl: 'https://x.com/a', portfolioUrl: 'data:text/html,x', huntsworldUrl: '', googleMapsUrl: 'vbscript:x' };
  const c = cleanProfileLinks(p);
  assert.equal(c.instagramUrl, '');
  assert.equal(c.portfolioUrl, '');
  assert.equal(c.googleMapsUrl, '');
  assert.equal(c.twitterUrl, 'https://x.com/a');
  assert.equal(c.bio, 'javascript: is a language', 'free text is not a link');
  assert.equal(c.fullName, 'Ann');
  assert.equal(p.instagramUrl, 'javascript:alert(1)', 'the original object is not changed');
});

test('custom fields lose only script-capable schemes (an address like "Door no: 5" stays)', () => {
  const c = cleanProfileLinks({ customAttributes: { map: 'javascript:alert(1)', site: 'https://a.com', address: 'Door no: 5, Chennai', phone: '+91 98765 43210', mail: 'a@b.com', tel: 'tel:+919876543210' } });
  assert.equal(c.customAttributes.map, '');
  assert.equal(c.customAttributes.site, 'https://a.com');
  assert.equal(c.customAttributes.address, 'Door no: 5, Chennai');
  assert.equal(c.customAttributes.phone, '+91 98765 43210');
  assert.equal(c.customAttributes.mail, 'a@b.com');
  assert.equal(c.customAttributes.tel, 'tel:+919876543210');
  assert.equal(hasBlockedScheme('Chennai:600001'), false, 'a place name with a colon is not a scheme we block');
});

test('things that are not a profile object pass through unchanged', () => {
  assert.equal(cleanProfileLinks(null), null);
  assert.equal(cleanProfileLinks(undefined), undefined);
  assert.deepEqual(cleanProfileLinks([1]), [1]);
  assert.equal(cleanProfileLinks('x'), 'x');
});

test('both ways the apps load a profile (their own and the public card page) go through the cleaner', () => {
  const api = fs.readFileSync(new URL('../src/api.js', import.meta.url), 'utf8');
  assert.match(api, /getProfile: \(\) => request\('\/api\/profile\/me'\)\.then\(cleanProfileLinks\)/);
  assert.match(api, /api\/public\/profile\/[^\n]*\.then\(cleanProfileLinks\)/);
});
