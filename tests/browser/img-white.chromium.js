'use strict';
/* «الصور بخلفية بيضاء» (owner, 6 Dec 2026), in a real Chromium: a store's picture that sits on a flat light studio backdrop is shown on white, on the card and on the product page;
   a picture that is already white, transparent, dark, tinted or busy is left exactly as the store sent it; a picture from a host that was not checked is never touched or even asked for.
   The pictures are made here (a flat backdrop with a dark "bottle" in the middle) and served from the real CDN address, so the page's own request path is the one under test.
   What is measured is the pixel the visitor sees (a screenshot), not an attribute. */
const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const H = require('./harness.js');

const pw = H.loadPlaywright();

let browser, server;
test.before(async () => { server = await H.startServer(); browser = await pw.chromium.launch({ args: ['--no-sandbox'] }); });
test.after(async () => { if (browser) await browser.close(); if (server) await server.stop(); });

/* ---- a tiny PNG writer: pixel(x, y) -> [r, g, b, a] ---- */
const CRC = (() => { const t = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = CRC[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, crc]); };
function png(w, h, pixel) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 4 + 1)] = 0; for (let x = 0; x < w; x++) { const p = pixel(x, y), o = y * (w * 4 + 1) + 1 + x * 4; raw[o] = p[0]; raw[o + 1] = p[1]; raw[o + 2] = p[2]; raw[o + 3] = p[3]; } }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const W = 96, HT = 120;
const BOTTLE = [30, 78, 30, 100];                    // x0, x1, y0, y1 of the dark "bottle"
const BOTTLE_RGB = [40, 30, 25];
const inBottle = (x, y) => x >= BOTTLE[0] && x < BOTTLE[1] && y >= BOTTLE[2] && y < BOTTLE[3];
const onBackdrop = (rgb) => (x, y) => (inBottle(x, y) ? [...BOTTLE_RGB, 255] : [...rgb, 255]);
const FIXTURES = {
  gray: png(W, HT, onBackdrop([239, 239, 239])),                       // Afnan's studio grey
  beige: png(W, HT, onBackdrop([232, 219, 205])),                      // Amouage's cream
  white: png(W, HT, onBackdrop([255, 255, 255])),
  pink: png(W, HT, onBackdrop([255, 205, 225])),                       // a light but coloured backdrop is a choice: not touched
  busy: png(W, HT, (x, y) => (((x >> 3) + (y >> 3)) % 2 ? [245, 245, 245, 255] : [195, 195, 195, 255])),   // a scene, not a backdrop
  clear: png(W, HT, (x, y) => (inBottle(x, y) ? [...BOTTLE_RGB, 255] : [0, 0, 0, 0]))
};

const id = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const S1 = id(1);
const KEYS = ['gray', 'beige', 'white', 'pink', 'busy', 'clear'];   // six: a strip on the home page shows at most six cards (a dark backdrop is covered by the unit test)
const P = {}, SZ = {}, SP = {};
KEYS.forEach((k, i) => { P[k] = id(100 + i * 10); SZ[k] = id(101 + i * 10); SP[k] = id(102 + i * 10); });
const NAME = (k) => 'عطر ' + k;
const offer = (k) => ({ product_size_id: SZ[k], product_id: P[k], store_product_id: SP[k], store_id: S1, store_name: 'متجر ألف', price: 100, currency: 'EGP', stock_quantity: 5, price_includes_tax: true, price_includes_shipping: false, last_synced_at: null, is_available: true, sync_status: 'synced', store_status: 'active', is_new_arrival: true, is_coming_soon: false, is_catalog_bestseller: false, commission_rate: 10, priority_rank: 100 });
const product = (k) => ({ id: P[k], name: NAME(k), brand_name: 'ماركة', sales_count: 0, views_count: 0, search_count: 0, average_rating: null, reviews_count: 0, short_description: '', official_description: '', composition: '', gender: 'unisex' });
const CDN = 'https://cdn.shopify.com/s/files/1/fixtures/';
const tables = (urlOf) => {
  const rows = KEYS.map(offer);
  return {
    public_brands: [{ name: 'ماركة', slug: 'brand' }],
    public_stores: [{ id: S1, name: 'متجر ألف', short_description: '' }],
    public_products: KEYS.map(product),
    product_sizes: KEYS.map((k) => ({ id: SZ[k], size_label: '100 مل', size_ml: 100, product_id: P[k] })),
    product_images: KEYS.map((k) => ({ product_id: P[k], image_url: urlOf(k), is_primary: true })),
    catalog_platform_offers: rows,
    catalog_eligible_offers: rows,
    catalog_coming_soon_announcements: []
  };
};

async function openStore(size, urlOf) {
  const { context } = await H.openContext(browser, server, size);
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
  const box = { T: tables(urlOf || ((k) => CDN + k + '.png?v=1')) };
  const probes = [], asked = [];
  await context.route('**/rest/v1/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname !== 'sbgdtuqfrnfeggkwqtrw.supabase.co') return route.fallback();
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    return route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify(box.T[url.pathname.replace('/rest/v1/', '')] || []) });
  });
  // the stores' real CDN address: it answers with CORS headers like cdn.shopify.com does; another host answers without them
  await context.route(/^https:\/\/(cdn\.shopify\.com|other-cdn\.example)\//, async (route) => {
    const url = new URL(route.request().url());
    const name = /\/([a-z]+)\.png$/.exec(url.pathname);
    const body = name && FIXTURES[name[1]];
    asked.push(url.hostname + url.pathname + (url.searchParams.has('width') ? '?width=' + url.searchParams.get('width') : ''));
    if (url.searchParams.get('width') === '48') probes.push(url.hostname + url.pathname);
    if (!body) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ status: 200, contentType: 'image/png', headers: url.hostname === 'cdn.shopify.com' ? { 'access-control-allow-origin': '*' } : {}, body });
  });
  const errors = []; const page = await context.newPage(); H.watchErrors(page, errors);
  await page.goto(H.SITE + '/', { waitUntil: 'load' });
  await page.waitForFunction((n) => typeof PERFUMES !== 'undefined' && PERFUMES.length === n && DATA_READY === true, KEYS.length, { timeout: 15000 });
  await H.quiet(page);
  return { context, page, errors, box, probes, asked };
}

/* The colour the visitor sees at a point inside an element, from a real screenshot (the screenshot is read back through a canvas of the page itself, which a data: address does not taint). */
async function seen(page, handle, fx, fy) {
  const bb = await handle.boundingBox();
  const x = Math.round(bb.x + bb.width * fx), y = Math.round(bb.y + (fy < 1 ? bb.height * fy : fy));
  const shot = await page.screenshot({ clip: { x, y, width: 3, height: 2 } });
  return page.evaluate(async (b64) => {
    const im = new Image(); im.src = 'data:image/png;base64,' + b64; await im.decode();
    const c = document.createElement('canvas'); c.width = im.width; c.height = im.height;
    const g = c.getContext('2d'); g.drawImage(im, 0, 0);
    const d = g.getImageData(0, 0, 1, 1).data;
    return [d[0], d[1], d[2]];
  }, shot.toString('base64'));
}
const card = (page, k) => page.locator('.card.pf', { hasText: NAME(k) }).first();
async function ready(page, handle) {
  await handle.scrollIntoViewIfNeeded();
  await handle.evaluate((img) => new Promise((r) => (img.complete && img.naturalWidth ? r() : img.addEventListener('load', r, { once: true }))));
  await page.waitForFunction((el) => el.hasAttribute('data-white'), await handle.elementHandle(), { timeout: 8000 });
  await page.waitForTimeout(60);   // the filter is written in the same turn as the attribute; one frame to paint it
}
const near = (rgb, v, tol) => rgb.every((c) => Math.abs(c - v) <= tol);

for (const size of H.WIDTHS) {
  test('at ' + size.width + 'px a flat grey or cream studio backdrop is shown white on the card, the bottle is still dark, and the page is not touched anywhere else', async () => {
    const { context, page, errors } = await openStore(size);
    try {
      for (const k of ['gray', 'beige']) {
        const img = card(page, k).locator('.pim img');
        await ready(page, img);
        assert.equal(await img.getAttribute('data-white'), 'on', k + ' is judged a backdrop');
        const edge = await seen(page, img, 0.5, 4);
        assert.ok(near(edge, 255, 2), k + ': the backdrop is white to the eye, got ' + edge);
        const mid = await seen(page, img, 0.5, 0.5);
        assert.ok(mid.every((c) => c < 90), k + ': the bottle is still dark, got ' + mid);
      }
      const all = await page.evaluate(() => [...document.querySelectorAll('img[data-white]')].every((i) => i.matches('.card.pf .pim img, .pdi img')));
      assert.ok(all, 'only product pictures carry the mark: the owner\'s banners, category cards and hero are never touched');
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  test('at ' + size.width + 'px pictures that are not a plain light backdrop stay exactly as the store sent them', async () => {
    const { context, page, errors } = await openStore(size);
    try {
      const expectWhy = { white: 'already-white', pink: 'tinted', busy: 'not-flat', clear: 'transparent' };
      const baseline = {};
      for (const k of Object.keys(expectWhy)) {
        const img = card(page, k).locator('.pim img');
        await ready(page, img);
        assert.equal(await img.getAttribute('data-white'), expectWhy[k], k + ' is left alone because: ' + expectWhy[k]);
        assert.equal(await img.evaluate((i) => i.style.filter), '', k + ' has no filter');
        baseline[k] = await seen(page, img, 0.5, 4);
      }
      assert.ok(near(baseline.white, 255, 1), 'white stays white');
      assert.ok(Math.abs(baseline.pink[0] - 255) <= 2 && Math.abs(baseline.pink[1] - 205) <= 2 && Math.abs(baseline.pink[2] - 225) <= 2, 'a pink backdrop keeps its colour, got ' + baseline.pink);
      assert.ok(near(baseline.clear, 255, 1), 'a transparent picture sits on the card\'s own white');
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });
}

test('the product page picture is brought to white too', async () => {
  const { context, page, errors } = await openStore(H.WIDTHS[2]);
  try {
    await card(page, 'gray').click();
    const img = page.locator('.pdi img').first();
    await img.waitFor({ timeout: 8000 });
    await ready(page, img);
    assert.equal(await img.getAttribute('data-white'), 'on');
    const edge = await seen(page, img, 0.5, 4);
    assert.ok(near(edge, 255, 2), 'the product page backdrop is white, got ' + edge);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('one reading serves every size of the same picture, and only the stores\' CDN is asked for a tiny copy', async () => {
  const { context, page, probes } = await openStore(H.WIDTHS[2]);
  try {
    for (const k of ['gray', 'beige']) await ready(page, card(page, k).locator('.pim img'));
    await card(page, 'gray').click();
    await ready(page, page.locator('.pdi img').first());
    const grayProbes = probes.filter((p) => /gray\.png$/.test(p));
    assert.equal(grayProbes.length, 1, 'the card (480px) and the page (900px) copies of one picture were read once, not twice: ' + grayProbes.length);
  } finally { await context.close(); }
});

test('a picture from a host nobody checked is not read, not asked for a copy, and not touched', async () => {
  const { context, page, probes, errors } = await openStore(H.WIDTHS[2], (k) => 'https://other-cdn.example/p/' + k + '.png');
  try {
    const img = card(page, 'gray').locator('.pim img');
    await ready(page, img);
    assert.equal(await img.getAttribute('data-white'), 'host');
    assert.equal(await img.evaluate((i) => i.style.filter), '');
    assert.equal(probes.length, 0, 'no tiny copy was requested from another host');
    const edge = await seen(page, img, 0.5, 4);
    assert.ok(near(edge, 239, 2), 'the picture shows as the store sent it, got ' + edge);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('when the store changes a picture the page follows it: a new address is read again, in the same card, without a reload', async () => {
  const { context, page, errors } = await openStore(H.WIDTHS[2]);
  try {
    const img = card(page, 'gray').locator('.pim img');
    await ready(page, img);
    assert.equal(await img.getAttribute('data-white'), 'on');
    // the store replaces the picture with an already-white one: the page's own element gets the new address
    await img.evaluate((i, u) => { i.src = u; }, CDN + 'white.png?v=2');
    await page.waitForFunction((el) => el.getAttribute('data-white') === 'already-white', await img.elementHandle(), { timeout: 8000 });
    assert.equal(await img.evaluate((i) => i.style.filter), '', 'the old filter is gone');
    // and back to a grey one
    await img.evaluate((i, u) => { i.src = u; }, CDN + 'gray.png?v=3');
    await page.waitForFunction((el) => el.getAttribute('data-white') === 'on', await img.elementHandle(), { timeout: 8000 });
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('a catalog refresh that swaps the pictures is handled the same way (cards are drawn again)', async () => {
  const { context, page, box, errors } = await openStore(H.WIDTHS[2], (k) => CDN + 'white.png?v=1');
  try {
    let img = card(page, 'gray').locator('.pim img');
    await ready(page, img);
    assert.equal(await img.getAttribute('data-white'), 'already-white');
    box.T = tables((k) => CDN + 'gray.png?v=9');
    await page.evaluate(() => loadData());
    await H.quiet(page);
    img = card(page, 'gray').locator('.pim img');
    await ready(page, img);
    assert.equal(await img.getAttribute('data-white'), 'on');
    const edge = await seen(page, img, 0.5, 4);
    assert.ok(near(edge, 255, 2), 'the new picture is white too, got ' + edge);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});
