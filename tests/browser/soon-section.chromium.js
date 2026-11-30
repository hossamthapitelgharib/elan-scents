'use strict';
/* «قريبًا» / «إصدارات مرتقب وصولها» (owner, 30 Nov 2026), in a real Chromium with a Supabase that answers a small catalog:
   the section is on the home page only while at least one store announces a NEW perfume: one that no store sells now (at any size; the database decides, and the page checks the same
   at the perfume, not only at the size) and that the platform never showed before (the database's memory). With nothing to announce a visitor does not see the section at all,
   no title and no empty strip; the editor shows it faded so the owner can still move it. */
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./harness.js');

const pw = H.loadPlaywright();

let browser, server;
test.before(async () => { server = await H.startServer(); browser = await pw.chromium.launch({ args: ['--no-sandbox'] }); });
test.after(async () => { if (browser) await browser.close(); if (server) await server.stop(); });

const id = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const S1 = id(1);
const P = { A: id(10), B: id(20) };
const SZ = { A100: id(11), A50: id(12), B100: id(21) };
const SPA = id(13);
const NAMES = { A: 'عطر ألف', B: 'عطر باء' };
const offer = { product_size_id: SZ.A100, product_id: P.A, store_product_id: SPA, store_id: S1, store_name: 'متجر ألف', price: 100, currency: 'EGP', stock_quantity: 5, price_includes_tax: true, price_includes_shipping: false, last_synced_at: null, is_available: true, sync_status: 'synced', store_status: 'active', is_new_arrival: false, is_coming_soon: false, is_catalog_bestseller: false, commission_rate: 10, priority_rank: 100 };
const ann = (size, product) => ({ product_size_id: size, product_id: product, store_id: S1, store_name: 'متجر ألف', stock_unknown: true });
const product = (k) => ({ id: P[k], name: NAMES[k], brand_name: 'ماركة', sales_count: 0, views_count: 0, search_count: 0, average_rating: null, reviews_count: 0, short_description: '', official_description: '', composition: '', gender: 'unisex' });
const tables = (announcements) => ({
  public_brands: [{ name: 'ماركة', slug: 'brand' }],
  public_stores: [{ id: S1, name: 'متجر ألف', short_description: '' }],
  public_products: [product('A'), product('B')],
  product_sizes: [{ id: SZ.A100, size_label: '100 مل', size_ml: 100, product_id: P.A }, { id: SZ.A50, size_label: '50 مل', size_ml: 50, product_id: P.A }, { id: SZ.B100, size_label: '100 مل', size_ml: 100, product_id: P.B }],
  catalog_platform_offers: [offer],
  catalog_eligible_offers: [offer],
  catalog_coming_soon_announcements: announcements
});

async function openStore(size, announcements, editing) {
  const { context } = await H.openContext(browser, server, size);
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
  const T = tables(announcements);
  await context.route('**/rest/v1/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname !== 'sbgdtuqfrnfeggkwqtrw.supabase.co') return route.fallback();
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    return route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify(T[url.pathname.replace('/rest/v1/', '')] || []) });
  });
  const errors = []; const page = await context.newPage(); H.watchErrors(page, errors);
  await page.goto(H.SITE + '/', { waitUntil: 'load' });
  await page.waitForFunction(() => typeof PERFUMES !== 'undefined' && PERFUMES.length === 1 && DATA_READY === true, null, { timeout: 15000 });
  if (editing) await page.evaluate(() => document.documentElement.classList.add('elan-editing'));   // what edit-boot.js does for the owner's editor
  await H.quiet(page);
  return { context, page, errors };
}
const state = (page) => page.evaluate(() => {
  const s = document.getElementById('soon');
  const cs = s && getComputedStyle(s);
  return { exists: !!s, display: cs && cs.display, opacity: cs && cs.opacity, height: s ? Math.round(s.getBoundingClientRect().height) : -1, cards: s ? [...s.querySelectorAll('.card h4')].map((h) => h.textContent.trim()) : [],
    announced: ANNOUNCEMENTS.map((a) => a.pn), sideScroll: document.documentElement.scrollWidth > window.innerWidth + 1 };
});

for (const size of H.WIDTHS) {
  test('at ' + size.width + 'px the «قريبًا» section is not on the page for a visitor while no store announces a new perfume', async () => {
    const { context, page, errors } = await openStore(size, []);
    try {
      const s = await state(page);
      assert.equal(s.display, 'none', 'hidden: no title and no empty strip');
      assert.equal(s.height, 0);
      assert.equal(s.sideScroll, false);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  test('at ' + size.width + 'px the section is on the page, with the new perfume, once a store announces one', async () => {
    const { context, page, errors } = await openStore(size, [ann(SZ.B100, P.B)]);
    try {
      const s = await state(page);
      assert.notEqual(s.display, 'none');
      assert.ok(s.height > 100, 'it has its card');
      assert.deepEqual(s.cards, [NAMES.B]);
      assert.equal(s.sideScroll, false);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });
}

test('an announcement for another size of a perfume that is on sale is not an announcement (the database already refuses it; the page checks the perfume, not only the size)', async () => {
  const { context, page, errors } = await openStore(H.WIDTHS[0], [ann(SZ.A50, P.A)]);
  try {
    const s = await state(page);
    assert.deepEqual(s.announced, [], 'the perfume is on sale at 100 ml: its 50 ml is not new');
    assert.equal(s.display, 'none');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('the owner\'s editor shows the section even with nothing to announce, faded, so it can still be moved', async () => {
  const { context, page } = await openStore(H.WIDTHS[0], [], true);
  try {
    const s = await state(page);
    assert.notEqual(s.display, 'none');
    assert.ok(Number(s.opacity) < 1, 'faded: ' + s.opacity);
  } finally { await context.close(); }
});
