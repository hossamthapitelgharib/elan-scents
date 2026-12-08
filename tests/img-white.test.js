'use strict';
/* The decision behind the white backdrop of store pictures (img-white.js): which pictures are brought to white and which are left exactly as the store sent them.
   Owner, 2026-12-06: store images on a unified white background, following the stores' catalogs with instant updates. The browser file tests/browser/img-white.chromium.js
   runs the real page; these are the quick checks of the rules themselves, with thresholds that were set on the real pictures of the two linked stores (scripts/store-image-bg-survey.js). */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const W = require('../img-white.js');

/* A w x h picture of one flat colour, with a dark block in the middle, as RGBA bytes. */
function picture(w, h, bg, opts) {
  opts = opts || {};
  const d = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    const inside = x > w / 3 && x < (2 * w) / 3 && y > h / 4 && y < (3 * h) / 4;
    const c = inside ? [20, 20, 20] : bg;
    d[i] = c[0]; d[i + 1] = c[1]; d[i + 2] = c[2]; d[i + 3] = opts.clear && !inside ? 0 : 255;
  }
  return d;
}
const decide = (bg, opts) => W.analyse(picture(48, 60, bg, opts), 48, 60);

test('a flat light grey or cream studio backdrop is brought to white, and the colour that is scaled is the backdrop\'s own', () => {
  for (const bg of [[239, 239, 239], [232, 219, 205], [244, 242, 238], [225, 225, 228]]) {
    const r = decide(bg);
    assert.equal(r.action, 'whiten', bg + ' is a plain studio backdrop');
    assert.deepEqual([r.r, r.g, r.b], bg, 'the median of the border is the backdrop');
  }
});

test('a picture that is already white, or does not have a plain light backdrop, is left exactly as the store sent it', () => {
  assert.equal(decide([255, 255, 255]).why, 'already-white');
  assert.equal(decide([252, 252, 252]).why, 'already-white', 'within 4 of white is white');
  assert.equal(decide([60, 60, 60]).why, 'dark', 'a dark backdrop is a design choice of the store');
  assert.equal(decide([255, 205, 225]).why, 'tinted', 'a pink or blue backdrop is a colour, not a studio grey');
  assert.equal(decide([200, 220, 245]).why, 'tinted');
  assert.equal(decide([239, 239, 239], { clear: true }).why, 'transparent', 'a cut-out is already see-through, the card behind it is white');
  assert.equal(decide([60, 60, 60]).action, 'keep');
  assert.equal(decide([255, 205, 225]).action, 'keep');
});

test('a busy border (a scene, a gradient, a table) is left alone, and a product touching one edge does not stop a plain backdrop from being whitened', () => {
  const w = 48, h = 60, d = picture(w, h, [239, 239, 239]);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if ((x + y) % 2) { const i = (y * w + x) * 4; d[i] = 30; d[i + 1] = 90; d[i + 2] = 160; }
  assert.equal(W.analyse(d, w, h).why, 'not-flat');
  const e = picture(w, h, [239, 239, 239]);
  for (let y = 0; y < h; y++) { const i = y * w * 4; e[i] = e[i + 1] = e[i + 2] = 20; }   // the bottle's shadow on the left edge: one column of 48 (14% of the border)
  assert.equal(W.analyse(e, w, h).action, 'whiten', 'one touched edge is within the share a plain backdrop is allowed to miss');
});

test('only the stores\' own picture host is read, at 48 pixels, and the size the page asked for is not part of a picture\'s identity', () => {
  const cdn = 'https://cdn.shopify.com/s/files/1/0001/products/a.jpg?v=12';
  assert.match(W.probeUrl(cdn + '&width=480'), /^https:\/\/cdn\.shopify\.com\/.*[?&]width=48(&|$)/);
  assert.doesNotMatch(W.probeUrl(cdn + '&width=480&height=600'), /height=/);
  assert.equal(W.probeUrl('https://example-store.test/a.jpg'), '', 'a host nobody checked for CORS headers is never read');
  assert.equal(W.probeUrl('data:image/png;base64,AAAA'), '');
  assert.equal(W.probeUrl('javascript:alert(1)'), '');
  assert.equal(W.pictureKey(cdn + '&width=480'), W.pictureKey(cdn + '&width=900'), 'every size of one picture shares one reading');
  assert.notEqual(W.pictureKey(cdn), W.pictureKey(cdn.replace('a.jpg', 'b.jpg')));
});

test('the script touches product pictures only: the card picture and the product page picture, never banners, section cards or the hero', () => {
  assert.equal(W.SELECTOR, '.card.pf .pim img, .pdi img');
});

test('it is an external file loaded by the storefront, cached like the other shared scripts, and written without inline handlers or eval', () => {
  const index = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.match(index, /<script src="\/img-white\.js\?v=dev"><\/script>/, 'the source carries ?v=dev, the real number is put in when the page is served');
  const vercel = JSON.parse(fs.readFileSync(path.join(root, 'vercel.json'), 'utf8'));
  assert.ok(vercel.headers.some((r) => /img-white\.js/.test(r.source)), 'img-white.js is in the immutable cache rule');
  const src = fs.readFileSync(path.join(root, 'img-white.js'), 'utf8');
  assert.doesNotMatch(src, /(^|[^.\w])eval\s*\(|new\s+Function\s*\(|innerHTML|\.on(click|load\s*=\s*['"])/);
  assert.doesNotMatch(src, /localStorage|sessionStorage|fetch\(|XMLHttpRequest/, 'it reads a picture through an <img>, stores nothing, and sends nothing anywhere');
});
