'use strict';
/* Owner, 2026-12-18: the filter of the section page «سحر الخليج بين يديك» is search, brand, store, sort, categories, notes, occasions (no «باقات», no «عروض»); the sort is called «الترتيب», is the dearest first
   until a choice is made and has two choices only (price low to high, newest; no «الأكثر صلة»); the pages a category, a note and an occasion card open have a panel of their own, each without its own kind
   (category: search, brand, store, sort, notes, occasion; note: …sort, category, occasion; occasion: …sort, category, notes). A perfume the stores give no gender to is in «للجنسين» (owner, 19 Dec).
   Measured here in real Chromium: the order of the elements, what the sort holds and does, the pages' results, and that every panel is one tidy grid that fits the window at three widths. */
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./harness.js');

const pw = H.loadPlaywright();
let browser, server;
test.before(async () => { server = await H.startServer(); browser = await pw.chromium.launch({ args: ['--no-sandbox'] }); });
test.after(async () => { if (browser) await browser.close(); if (server) await server.stop(); });

const id = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const S1 = id(1);
/* prices and arrival dates chosen so that the three orders are three different orders: dearest first C A B D; newest first A C B D... (A 15 Dec, C 10 Dec, B 1 Dec, D 1 Nov); cheapest first D B A C */
const ITEMS = [
  { k: 'A', name: 'عطر ألف', gender: 'men', brand: 'ماركة', price: 300, at: '2026-12-15T10:00:00Z' },
  { k: 'B', name: 'عطر باء', gender: 'women', brand: 'براند', price: 200, at: '2026-12-01T10:00:00Z' },
  { k: 'C', name: 'عطر جيم بلا فئة', gender: null, brand: 'ماركة', price: 400, at: '2026-12-10T10:00:00Z' },
  { k: 'D', name: 'عطر دال', gender: 'men', brand: 'براند', price: 100, at: '2026-11-01T10:00:00Z' }
];
const P = {}, SZ = {}, SP = {};
ITEMS.forEach((it, i) => { P[it.k] = id(100 + i * 10); SZ[it.k] = id(101 + i * 10); SP[it.k] = id(102 + i * 10); });
const offer = (it) => ({ product_size_id: SZ[it.k], product_id: P[it.k], store_product_id: SP[it.k], store_id: S1, store_name: 'متجر ألف', price: it.price, currency: 'EGP', stock_quantity: 5, price_includes_tax: true, price_includes_shipping: false });
const TABLES = {
  public_brands: [{ name: 'ماركة', slug: 'brand' }, { name: 'براند', slug: 'brand2' }],
  public_stores: [{ id: S1, name: 'متجر ألف', short_description: '' }],
  public_products: ITEMS.map((it) => ({ id: P[it.k], name: it.name, brand_name: it.brand, sales_count: 0, views_count: 0, search_count: 0, average_rating: null, reviews_count: 0, short_description: '', official_description: '', composition: '', gender: it.gender })),
  product_sizes: ITEMS.map((it) => ({ id: SZ[it.k], size_label: '100 مل', size_ml: 100, product_id: P[it.k], created_at: it.at })),
  catalog_platform_offers: ITEMS.map(offer),
  catalog_eligible_offers: ITEMS.map((it) => Object.assign(offer(it), { is_new_arrival: false, is_coming_soon: false }))
};
const withCatalog = async (context) => {
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
  await context.route('**/rest/v1/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname !== 'uvzpgctcyjjajmxgfdtf.supabase.co') return route.fallback();
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    return route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify(TABLES[url.pathname.replace('/rest/v1/', '')] || []) });
  });
};
async function openHome(size) {
  const { context } = await H.openContext(browser, server, size);
  await withCatalog(context);
  const page = await context.newPage();
  await page.goto(H.SITE + '/', { waitUntil: 'load' });
  await page.waitForFunction((n) => window.ElanDesignLayer && ElanDesignLayer.current() !== null && typeof PERFUMES !== 'undefined' && PERFUMES.length === n && DATA_READY, ITEMS.length, { timeout: 15000 });
  await H.quiet(page);
  return { context, page };
}
const names = (page) => page.evaluate(() => Array.from(document.querySelectorAll('#res .card.pf')).map((c) => c.querySelector('h4').textContent.trim()));
const openPanel = (page) => page.click('#view .filter-head');

const PAGES = [
  { label: 'the section page «سحر الخليج بين يديك»', go: 'sec|all', order: ['br', 'st', 'sort', 'cat', 'nt', 'oc'], words: ['البراند', 'المتجر', 'الترتيب', 'الفئات', 'النوتات', 'المناسبات'] },
  { label: 'the page of a category card', go: 'col|cats|0', order: ['br', 'st', 'sort', 'nt', 'oc'], words: ['البراند', 'المتجر', 'الترتيب', 'النوتات', 'المناسبات'] },
  { label: 'the page of a note card', go: 'col|notes|3', order: ['br', 'st', 'sort', 'cat', 'oc'], words: ['البراند', 'المتجر', 'الترتيب', 'الفئات', 'المناسبات'] },
  { label: 'the page of an occasion card', go: 'col|occ|1', order: ['br', 'st', 'sort', 'cat', 'nt'], words: ['البراند', 'المتجر', 'الترتيب', 'الفئات', 'النوتات'] }
];

for (const size of H.WIDTHS) {
  for (const pg of PAGES) {
    test('at ' + size.width + 'px ' + pg.label + ' has the owner\'s elements in his order, one tidy grid that fits, and a sort of two choices', async () => {
      const { context, page } = await openHome(size);
      try {
        await page.evaluate((g) => go(g), pg.go);
        await openPanel(page);
        const r = await page.evaluate(() => {
          const box = (e) => { const b = e.getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, h: Math.round(b.height * 10) / 10 }; };
          const fp = document.querySelector('.filter-panel'), grid = document.querySelector('.filter-panel .filter-grid');
          const cells = Array.from(grid.querySelectorAll('select'));
          const sort = grid.querySelector('select[data-k="sort"]');
          return {
            order: cells.map((c) => c.dataset.k), labels: cells.map((c) => c.getAttribute('aria-label')),
            kinds: fp.querySelectorAll('[data-okind], .kind-row').length, search: !!fp.querySelector('input[data-k="q"]'),
            sortOptions: Array.from(sort.options).map((o) => o.textContent.trim()), sortValue: sort.value,
            panel: box(fp), cells: cells.map(box), wide: document.documentElement.scrollWidth <= document.documentElement.clientWidth,
            words: fp.textContent, removed: fp.querySelectorAll('[data-k="min"], [data-k="max"], [data-k="size"], input[type="number"]').length
          };
        });
        assert.deepEqual(r.order, pg.order, 'the elements in the owner\'s order (the search is the box above them)');
        assert.equal(r.search, true, 'and the search comes first');
        assert.deepEqual(r.labels, pg.words, 'each element is named by its word');
        assert.equal(r.kinds, 0, 'no «باقات» and no «عروض»');
        assert.equal(r.removed, 0, 'no price and no size');
        assert.doesNotMatch(r.words, /الأكثر صلة|الكل/, 'no «الأكثر صلة», no «الكل»');
        assert.deepEqual(r.sortOptions, ['الترتيب', 'السعر: من الأقل للأعلى', 'الأحدث'], 'the sort shows its own name before a choice (the default, the dearest first) and holds two choices');
        assert.equal(r.sortValue, '0');
        assert.ok(r.wide, 'no sideways scroll');
        assert.equal(new Set(r.cells.map((c) => c.h)).size, 1, 'every element is the same height: ' + r.cells.map((c) => c.h).join(' '));
        for (const c of r.cells) assert.ok(c.l >= r.panel.l - 1 && c.r <= r.panel.r + 1, 'no element sticks out of the panel: ' + JSON.stringify([c, r.panel]));
        const rows = new Set(r.cells.map((c) => Math.round(c.t))).size;
        assert.ok(rows <= 2, 'at most two rows: ' + rows);
      } finally { await context.close(); }
    });
  }
}

test('«الترتيب»: the dearest first by default, the cheapest first or the newest first by choice, and the reset goes back to the default', async () => {
  const { context, page } = await openHome(H.WIDTHS[0]);
  try {
    await page.evaluate(() => go('sec|all'));
    await openPanel(page);
    assert.deepEqual(await names(page), ['عطر جيم بلا فئة', 'عطر ألف', 'عطر باء', 'عطر دال'], 'dearest first before any choice');
    await page.selectOption('select[data-k="sort"]', { label: 'السعر: من الأقل للأعلى' });
    assert.deepEqual(await names(page), ['عطر دال', 'عطر باء', 'عطر ألف', 'عطر جيم بلا فئة'], 'cheapest first');
    await page.selectOption('select[data-k="sort"]', { label: 'الأحدث' });
    assert.deepEqual(await names(page), ['عطر ألف', 'عطر جيم بلا فئة', 'عطر باء', 'عطر دال'], 'the newest arrival first (the day the size reached the platform)');
    assert.equal(await page.evaluate(() => document.querySelector('select[data-k="sort"]').classList.contains('has')), true, 'a chosen sort is gold');
    await page.click('[data-filter-reset]');
    assert.deepEqual(await names(page), ['عطر جيم بلا فئة', 'عطر ألف', 'عطر باء', 'عطر دال'], 'the reset goes back to the dearest first');
  } finally { await context.close(); }
});

test('the page of a category card holds every perfume of it, and a perfume the stores give no gender to is in «للجنسين» (not on the men\'s or the women\'s page)', async () => {
  const { context, page } = await openHome(H.WIDTHS[0]);
  try {
    await page.evaluate(() => go('col|cats|0'));
    assert.deepEqual(await names(page), ['عطر ألف', 'عطر دال'], 'men: its two, the dearest first');
    await page.evaluate(() => go('col|cats|1'));
    assert.deepEqual(await names(page), ['عطر باء'], 'women');
    await page.evaluate(() => go('col|cats|2'));
    assert.deepEqual(await names(page), ['عطر جيم بلا فئة'], 'the perfume with no gender in the stores\' words is in «للجنسين»');
    await openPanel(page);
    await page.selectOption('select[data-k="br"]', { label: 'ماركة' });
    assert.deepEqual(await names(page), ['عطر جيم بلا فئة'], 'the brand filter of the category page works');
  } finally { await context.close(); }
});
