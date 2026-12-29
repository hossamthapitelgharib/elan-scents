'use strict';
/* Owner, 2026-12-29, on the page of a perfume: «the first part is called the fragrance family, not the notes; the add-to-cart button is black and does not fit; give the quantity a + and a −;
   and the picture, when I press it, opens bigger apart from the page and closes with an X, like the big platforms».
   Measured here in real Chromium on the real product page (go('prod|…')):
   (1) the first part of the page is «العائلة العطرية» (and «Fragrance family» in English), still holding the notes the store gave;
   (2) the add-to-cart button is the gold of the platform's own buttons (the gradient of .btn), with white words, and no longer the dark brown;
   (3) the quantity has a − and a +: one step each, never under 1, never over what the store has, the − off at 1 and the + off at the most, typing out of range is brought back, and the number the cart takes is the one shown;
   (4) the picture opens bigger over the page: bigger than it is on the page, the X in view, the page behind keeps its place, the X, Escape, a tap outside and the back button of the phone all close it, a tap on the picture takes it to twice the size and again brings it back. */
const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const H = require('./harness.js');

const pw = H.loadPlaywright();
let browser, server;
test.before(async () => { server = await H.startServer(); browser = await pw.chromium.launch({ args: ['--no-sandbox'] }); });
test.after(async () => { if (browser) await browser.close(); if (server) await server.stop(); });

/* ---- a tiny PNG writer (a square, white, with a dark "bottle" in the middle) ---- */
const CRC = (() => { const t = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = CRC[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, crc]); };
function png(w, h, pixel) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 4 + 1)] = 0; for (let x = 0; x < w; x++) { const p = pixel(x, y), o = y * (w * 4 + 1) + 1 + x * 4; raw[o] = p[0]; raw[o + 1] = p[1]; raw[o + 2] = p[2]; raw[o + 3] = 255; } }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const BOTTLE = png(1200, 1200, (x, y) => (x > 450 && x < 750 && y > 270 && y < 990 ? [40, 30, 25] : [255, 255, 255]));   // as large as the stores' pictures are
const CDN = 'https://cdn.shopify.com/s/files/1/fixtures/';

const id = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const S1 = id(1);
const ITEMS = [
  { k: 'A', name: 'عطر خمسة', stock: 5, img: true, notes: ['amber', 'oud'] },     // five in stock, a picture
  { k: 'B', name: 'عطر واحد', stock: 1, img: false, notes: [] },                   // one left, no picture
  { k: 'C', name: 'عطر بلا سقف', stock: null, img: false, notes: [] }              // the store gave no number: no ceiling
];
const P = {}, SZ = {}, SP = {};
ITEMS.forEach((it, i) => { P[it.k] = id(100 + i * 10); SZ[it.k] = id(101 + i * 10); SP[it.k] = id(102 + i * 10); });
const offer = (it) => ({ product_size_id: SZ[it.k], product_id: P[it.k], store_product_id: SP[it.k], store_id: S1, store_name: 'متجر ألف', price: 500, currency: 'EGP', stock_quantity: it.stock, price_includes_tax: true, price_includes_shipping: false, is_new_arrival: false, is_coming_soon: false });
const TABLES = {
  public_brands: [{ name: 'ماركة', slug: 'brand' }],
  public_stores: [{ id: S1, name: 'متجر ألف', short_description: '' }],
  public_products: ITEMS.map((it) => ({ id: P[it.k], name: it.name, brand_name: 'ماركة', gender: 'men', sales_count: 0, views_count: 0, search_count: 0, average_rating: null, reviews_count: 0, short_description: '', official_description: 'وصف المتجر', composition: '' })),
  product_sizes: ITEMS.map((it) => ({ id: SZ[it.k], size_label: '75 مل', size_ml: 75, product_id: P[it.k] })),
  product_images: ITEMS.filter((it) => it.img).map((it) => ({ product_id: P[it.k], image_url: CDN + it.k + '.png', is_primary: true })),
  catalog_platform_offers: ITEMS.map(offer),
  catalog_eligible_offers: ITEMS.map(offer),
  categories: [{ id: 1, key: 'men', name: 'رجالي' }, { id: 2, key: 'women', name: 'نسائي' }, { id: 3, key: 'unisex', name: 'للجنسين' }],
  occasions: [{ id: 11, key: 'gift', name: 'هدية' }],
  aromatic_notes: [{ id: 21, key: 'amber', name: 'عنبري' }, { id: 22, key: 'oud', name: 'عود' }],
  product_notes: [{ product_id: P.A, note_id: 21 }, { product_id: P.A, note_id: 22 }]
};

async function openProduct(size, key) {
  const { context } = await H.openContext(browser, server, size);
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
  await context.route('**/rest/v1/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname !== 'uvzpgctcyjjajmxgfdtf.supabase.co') return route.fallback();
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    return route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify(TABLES[url.pathname.replace('/rest/v1/', '')] || []) });
  });
  const asked = [];
  await context.route(/^https:\/\/cdn\.shopify\.com\//, (route) => { asked.push(route.request().url()); return route.fulfill({ status: 200, contentType: 'image/png', headers: { 'access-control-allow-origin': '*' }, body: BOTTLE }); });
  const errors = [];
  const page = await context.newPage(); H.watchErrors(page, errors);
  await page.goto(H.SITE + '/', { waitUntil: 'load' });
  await page.waitForFunction((n) => typeof PERFUMES !== 'undefined' && PERFUMES.length === n && DATA_READY, ITEMS.length, { timeout: 15000 });
  await H.quiet(page);
  await page.evaluate((n) => go('prod|' + PERFUMES.filter((x) => x.pn === n)[0].id), ITEMS.filter((it) => it.k === key)[0].name);
  await page.waitForSelector('#view .pd', { timeout: 10000 });
  await H.quiet(page);
  return { context, page, asked, errors };
}
const qty = (page) => page.evaluate(() => { const i = document.getElementById('qty'), a = document.querySelector('[data-qstep="-1"]'), b = document.querySelector('[data-qstep="1"]'); return { v: i.value, less: a.disabled, more: b.disabled }; });

test('the first part of the page is the fragrance family (it was the notes), in both languages, and still holds what the store gave', async () => {
  const { context, page, errors } = await openProduct(H.WIDTHS[0], 'A');
  try {
    const first = () => page.evaluate(() => { const s = document.querySelector('#view .pdx .pds'); return { id: s.id, label: s.querySelector('.pdsh span:last-child').textContent.trim(), tags: Array.from(s.querySelectorAll('.tg')).map((t) => t.textContent.trim()) }; });
    const ar = await first();
    assert.equal(ar.id, 'pds-notes');
    assert.equal(ar.label, 'العائلة العطرية');
    assert.deepEqual(ar.tags, ['عنبري', 'عود'], 'the notes the store gave are still there');
    await page.click('#lg');
    await page.waitForFunction(() => document.documentElement.lang === 'en');
    await page.waitForFunction(() => document.querySelector('#view .pdx .pds .pdsh span:last-child').textContent.trim() === 'Fragrance family', null, { timeout: 5000 });
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('the add-to-cart button wears the gold of the platform\'s own buttons with white words, not the dark brown', async () => {
  const { context, page } = await openProduct(H.WIDTHS[0], 'A');
  try {
    const b = await page.evaluate(() => {
      const btn = document.querySelector('#view .pdadd'), cs = getComputedStyle(btn), ref = document.createElement('button'); ref.className = 'btn'; document.body.appendChild(ref);
      const rs = getComputedStyle(ref), out = { bg: cs.backgroundImage, refBg: rs.backgroundImage, color: cs.color, radius: parseFloat(cs.borderTopLeftRadius), h: Math.round(btn.getBoundingClientRect().height), w: Math.round(btn.getBoundingClientRect().width), parentW: Math.round(btn.parentNode.getBoundingClientRect().width - 28), flat: cs.backgroundColor };
      ref.remove(); return out;
    });
    assert.match(b.bg, /linear-gradient/, 'a gradient, like .btn');
    assert.equal(b.bg, b.refBg, 'the very gradient of the platform\'s .btn');
    assert.equal(b.color, 'rgb(255, 255, 255)');
    assert.ok(b.radius >= 24, 'a pill like the other buttons: ' + b.radius);
    assert.ok(b.h >= 44 && b.h <= 56, 'a finger-sized button: ' + b.h);
    assert.ok(Math.abs(b.w - b.parentW) <= 2, 'as wide as the buy box: ' + b.w + ' / ' + b.parentW);
    assert.notEqual(b.flat, 'rgb(43, 36, 24)');
  } finally { await context.close(); }
});

test('the quantity has a − and a +: a step each, never under 1, never over the stock; typing is brought back; the cart takes the number shown', async () => {
  const { context, page } = await openProduct(H.WIDTHS[0], 'A');
  try {
    assert.deepEqual(await qty(page), { v: '1', less: true, more: false }, 'at 1 the − is off');
    const box = await page.evaluate(() => { const r = (s) => document.querySelector(s).getBoundingClientRect(); const a = r('[data-qstep="-1"]'), b = r('[data-qstep="1"]'), i = r('#qty'); return { aw: a.width, ah: a.height, bw: b.width, i: [i.left, i.right], a: a.left, b: b.left }; });
    assert.ok(box.aw >= 36 && box.ah >= 36 && box.bw >= 36, 'both are buttons a finger can hit: ' + JSON.stringify(box));
    assert.ok(box.a < box.i[0] && box.b > box.i[1] - 1, 'the number stands between them');
    await page.click('[data-qstep="1"]');
    assert.deepEqual(await qty(page), { v: '2', less: false, more: false });
    await page.click('[data-qstep="-1"]');
    assert.deepEqual(await qty(page), { v: '1', less: true, more: false });
    for (let i = 0; i < 8; i++) { if (!(await qty(page)).more) await page.click('[data-qstep="1"]'); }
    assert.deepEqual(await qty(page), { v: '5', less: false, more: true }, 'five in stock: the + is off at five and the number stops there');
    await page.fill('#qty', '99'); await page.dispatchEvent('#qty', 'change');
    assert.deepEqual(await qty(page), { v: '5', less: false, more: true }, 'typed over the stock: brought back to the stock');
    await page.fill('#qty', '0'); await page.dispatchEvent('#qty', 'change');
    assert.deepEqual(await qty(page), { v: '1', less: true, more: false }, 'typed under one: brought back to one');
    await page.click('[data-qstep="1"]'); await page.click('[data-qstep="1"]');
    await page.click('#view .pdadd');
    const cart = await page.evaluate(() => JSON.parse(localStorage.getItem('elan_cart') || '[]'));
    assert.equal(cart.length, 1, 'one line in the cart');
    assert.equal(+(cart[0].q || cart[0].qty || cart[0].quantity), 3, 'three, the number that was shown: ' + JSON.stringify(cart));
  } finally { await context.close(); }
});

test('one in stock keeps both buttons off; a perfume with no number from the store has no ceiling for the +', async () => {
  const one = await openProduct(H.WIDTHS[0], 'B');
  try { assert.deepEqual(await qty(one.page), { v: '1', less: true, more: true }); } finally { await one.context.close(); }
  const open = await openProduct(H.WIDTHS[0], 'C');
  try {
    for (let i = 0; i < 12; i++) await open.page.click('[data-qstep="1"]');
    assert.deepEqual(await qty(open.page), { v: '13', less: false, more: false }, 'no ceiling the store did not give');
  } finally { await open.context.close(); }
});

for (const size of [H.WIDTHS[0], H.WIDTHS[2]]) {
  test('at ' + size.width + 'px the picture opens bigger over the page, with an X, and every way out gives the page back where it was', async () => {
    const { context, page, asked, errors } = await openProduct(size, 'A');
    try {
      await page.evaluate(() => { document.documentElement.style.scrollBehavior = 'auto'; scrollTo(0, 120); });
      await H.quiet(page);
      const y0 = await page.evaluate(() => scrollY);
      assert.ok(y0 > 60, 'the page is scrolled a little: ' + y0);
      const small = await page.evaluate(() => Math.round(document.querySelector('#view .pdi img').getBoundingClientRect().width));
      const view = () => page.evaluate(() => {
        const s = document.getElementById('sheet'), b = document.getElementById('sheetB'), im = s.querySelector('.zoomimg'), x = s.querySelector('.sheet-close'), xr = x && x.getBoundingClientRect();
        return { open: !s.hidden, kind: s.dataset.kind, locked: document.body.classList.contains('sheet-open'), w: im ? Math.round(im.getBoundingClientRect().width) : 0, src: im ? im.getAttribute('src') : '', zoomed: b.classList.contains('zoomed'), x: xr ? { t: Math.round(xr.top), l: Math.round(xr.left), w: Math.round(xr.width) } : null, vw: innerWidth, vh: innerHeight };
      });
      assert.equal((await view()).open, false, 'closed to begin with');
      await page.click('#view .pdi img');
      await page.waitForFunction(() => { const s = document.getElementById('sheet'); const im = s && s.querySelector('.zoomimg'); return s && !s.hidden && im && im.complete && im.naturalWidth > 0; }, null, { timeout: 8000 });
      let v = await view();
      assert.equal(v.kind, 'zoom');
      assert.ok(v.locked, 'the page behind is held');
      assert.ok(v.w > small, 'bigger than on the page: ' + v.w + ' against ' + small);
      assert.ok(v.w >= Math.min(v.vw, 800) * 0.9, 'it fills the screen it has (a phone) or a good panel of it: ' + v.w + ' of ' + v.vw);
      assert.match(v.src, /cdn\.shopify\.com\/.*A\.png\?width=1400$/, 'a bigger copy from the store\'s own CDN: ' + v.src);
      assert.ok(v.x && v.x.w >= 30 && v.x.t >= 0 && v.x.l >= 0 && v.x.l + v.x.w <= v.vw && v.x.t + v.x.w <= v.vh, 'the X is on the screen: ' + JSON.stringify(v.x));
      assert.ok(asked.some((u) => /width=1400/.test(u)));
      /* a tap on the picture: twice the size, and again: back */
      await page.click('#sheet .zoomimg');
      v = await view();
      assert.equal(v.zoomed, true);
      assert.ok(v.w > small * 1.8, 'about twice: ' + v.w);
      await page.click('#sheet .sheet-close');
      v = await view();
      assert.equal(v.open, false, 'the X closes it');
      assert.equal(await page.evaluate(() => scrollY), y0, 'and the page is where it was');
      await page.evaluate(() => { document.querySelector('#view .pdi img').focus(); }); await page.keyboard.press('Enter');
      assert.equal((await view()).open, true, 'the picture opens from the keyboard too');
      assert.equal((await view()).zoomed, false, 'it opens at its first size, not at the size the last one was left at');
      await page.keyboard.press('Escape');
      assert.equal((await view()).open, false, 'Escape closes it');
      assert.equal(await page.evaluate(() => scrollY), y0);
      await page.click('#view .pdi img');
      await page.waitForFunction(() => !document.getElementById('sheet').hidden);
      await page.goBack();
      await page.waitForFunction(() => document.getElementById('sheet').hidden, null, { timeout: 5000 });
      assert.equal(await page.evaluate(() => !!document.querySelector('#view .pd') && document.body.classList.contains('inner')), true, 'the back button of the phone closes the picture and stays on the page of the perfume');
      assert.equal(await page.evaluate(() => scrollY), y0, 'where it was');
      if (size.width >= 700) {
        await page.click('#view .pdi img');
        await page.waitForFunction(() => !document.getElementById('sheet').hidden);
        await page.mouse.click(6, 6);
        assert.equal((await view()).open, false, 'a tap outside the picture closes it');
      }
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });
}

test('a perfume with no picture has nothing to open', async () => {
  const { context, page } = await openProduct(H.WIDTHS[0], 'B');
  try { assert.equal(await page.evaluate(() => document.querySelectorAll('#view [data-zoom]').length), 0); } finally { await context.close(); }
});
