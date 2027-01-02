'use strict';
/* «وصل حديثًا» (owner, 1 Dec 2026), in a real Chromium with a Supabase that answers a small catalog.
   The section is the latest releases that reached a store and are really on sale (price, size, stock, brand): a perfume a store itself calls new, in any wording, that no other store
   offers or ever offered. The database judges that and sends the flag (`is_new_arrival`) already judged, so the page only shows what is flagged. With nothing flagged a visitor does not see
   the section at all: no title, no empty strip, no «awaiting» sentence, and the menu has no entry for it. The owner's editor shows it faded so it can still be moved.
   The section also appears and disappears while the page is open (the catalog refreshes), taking its room with it and leaving none behind. */
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./harness.js');

const pw = H.loadPlaywright();

let browser, server;
test.before(async () => { server = await H.startServer(); browser = await pw.chromium.launch({ args: ['--no-sandbox'] }); });
test.after(async () => { if (browser) await browser.close(); if (server) await server.stop(); });

const id = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const S1 = id(1);
const P = { A: id(10), B: id(20), C: id(30), D: id(40) };
const SZ = { A: id(11), B: id(21), C: id(31), D: id(41) };
const SP = { A: id(12), B: id(22), C: id(32) };
const NAMES = { A: 'عطر ألف', B: 'عطر باء', C: 'عطر جيم', D: 'عطر دال' };   // D is on sale nowhere: a store can only announce it
const offer = (k, isNew) => ({ product_size_id: SZ[k], product_id: P[k], store_product_id: SP[k], store_id: S1, store_name: 'متجر ألف', price: 100, currency: 'EGP', stock_quantity: 5, price_includes_tax: true, price_includes_shipping: false, last_synced_at: null, is_available: true, sync_status: 'synced', store_status: 'active', is_new_arrival: !!isNew, is_coming_soon: false, is_catalog_bestseller: false, commission_rate: 10, priority_rank: 100 });
const product = (k) => ({ id: P[k], name: NAMES[k], brand_name: 'ماركة', sales_count: 0, views_count: 0, search_count: 0, average_rating: null, reviews_count: 0, short_description: '', official_description: '', composition: '', gender: 'unisex' });
const tables = (newKeys, announced) => {
  const rows = ['A', 'B', 'C'].map((k) => offer(k, newKeys.indexOf(k) > -1));
  return {
    public_brands: [{ name: 'ماركة', slug: 'brand' }],
    public_stores: [{ id: S1, name: 'متجر ألف', short_description: '' }],
    public_products: ['A', 'B', 'C', 'D'].map(product),
    product_sizes: ['A', 'B', 'C', 'D'].map((k) => ({ id: SZ[k], size_label: '100 مل', size_ml: 100, product_id: P[k] })),
    catalog_platform_offers: rows,
    catalog_eligible_offers: rows,
    catalog_coming_soon_announcements: announced ? [{ product_size_id: SZ.D, product_id: P.D, store_id: S1, store_name: 'متجر ألف', stock_unknown: true }] : []
  };
};

async function openStore(size, newKeys, editing, announced) {
  const { context } = await H.openContext(browser, server, size);
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
  const box = { T: tables(newKeys, announced) };
  await context.route('**/rest/v1/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname !== 'uvzpgctcyjjajmxgfdtf.supabase.co') return route.fallback();
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    return route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify(box.T[url.pathname.replace('/rest/v1/', '')] || []) });
  });
  const errors = []; const page = await context.newPage(); H.watchErrors(page, errors);
  await page.goto(H.SITE + '/', { waitUntil: 'load' });
  await page.waitForFunction(() => typeof PERFUMES !== 'undefined' && PERFUMES.length === 3 && DATA_READY === true, null, { timeout: 15000 });
  if (editing) await page.evaluate(() => document.documentElement.classList.add('elan-editing'));   // what edit-boot.js does for the owner's editor
  await H.quiet(page);
  return { context, page, errors, box };
}
const state = (page) => page.evaluate(() => {
  const s = document.getElementById('new');
  const cs = s && getComputedStyle(s);
  return {
    exists: !!s, display: cs && cs.display, opacity: cs && cs.opacity, height: s ? Math.round(s.getBoundingClientRect().height) : -1,
    cards: s ? [...s.querySelectorAll('.card h4')].map((h) => h.textContent.trim()) : [],
    text: s ? s.textContent : '',
    menu: [...document.querySelectorAll('#menu a[data-go]')].map((a) => a.getAttribute('data-go')),
    pageHeight: document.documentElement.scrollHeight,
    sideScroll: document.documentElement.scrollWidth > window.innerWidth + 1
  };
});
/* the page re-reads the catalog, as it does on its own every few minutes */
const refetch = async (page, box, newKeys, announced) => {
  box.T = tables(newKeys, announced);
  await page.evaluate(() => loadData());
  await H.quiet(page);
};

for (const size of H.WIDTHS) {
  test('at ' + size.width + 'px with no perfume flagged new the section is not on the page, its entry is not in the menu, and nothing awaits', async () => {
    const { context, page, errors } = await openStore(size, []);
    try {
      const s = await state(page);
      assert.equal(s.display, 'none', 'hidden: no title and no empty strip');
      assert.equal(s.height, 0);
      assert.ok(!/بانتظار|Awaiting/.test(s.text), 'no «awaiting» sentence is written in it');
      assert.ok(s.menu.indexOf('sec|new') === -1, 'the menu does not offer an empty page: ' + s.menu.join(' '));
      assert.ok(s.menu.indexOf('sec|offers') > -1 && s.menu.indexOf('sec|brands') > -1, 'the other entries are still there');
      assert.equal(s.sideScroll, false);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  test('at ' + size.width + 'px the section shows exactly the perfumes flagged new, and the menu entry opens a page of them', async () => {
    const { context, page, errors } = await openStore(size, ['A', 'C']);
    try {
      const s = await state(page);
      assert.notEqual(s.display, 'none');
      assert.ok(s.height > 100, 'it has its cards');
      assert.deepEqual(s.cards.slice().sort(), [NAMES.A, NAMES.C].sort(), 'only the flagged perfumes, not the others on sale');
      assert.ok(s.menu.indexOf('sec|new') > -1, 'the menu has «وصل حديثًا»');
      assert.equal(s.sideScroll, false);
      await page.evaluate(() => go('sec|new'));
      await H.quiet(page);
      const names = await page.evaluate(() => [...document.querySelectorAll('#view .card.pf h4, #view .card h4')].map((h) => h.textContent.trim()));
      assert.ok(names.indexOf(NAMES.A) > -1 && names.indexOf(NAMES.C) > -1 && names.indexOf(NAMES.B) === -1, 'the page lists the new perfumes only: ' + names.join(' | '));
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  test('at ' + size.width + 'px the section appears and disappears while the page is open, and takes its room with it', async () => {
    const { context, page, errors, box } = await openStore(size, []);
    try {
      const before = await state(page);
      assert.equal(before.display, 'none');
      await refetch(page, box, ['B']);
      const shown = await state(page);
      assert.notEqual(shown.display, 'none', 'a store flags a perfume: the section comes');
      assert.deepEqual(shown.cards, [NAMES.B]);
      assert.ok(shown.menu.indexOf('sec|new') > -1, 'and its menu entry comes with it');
      assert.ok(shown.pageHeight >= before.pageHeight + shown.height - 2, 'the page grew by the section: ' + before.pageHeight + ' → ' + shown.pageHeight + ' (section ' + shown.height + ')');
      assert.equal(shown.sideScroll, false);
      await refetch(page, box, []);
      const gone = await state(page);
      assert.equal(gone.display, 'none', 'the store takes it out of its new section: the section leaves');
      assert.ok(gone.menu.indexOf('sec|new') === -1, 'and its menu entry');
      assert.ok(Math.abs(gone.pageHeight - before.pageHeight) <= 2, 'leaving gives the room back, no hole: ' + before.pageHeight + ' vs ' + gone.pageHeight);
      assert.equal(gone.sideScroll, false);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });
}

/* owner, 1 Dec 2026: «لما قريبا يظهر ميكسرش الصفحة والعناصر اللي تحته تتحرك لتستوعب السيكشن تلقائي… ونحافظ على المسافات البينية بين السكاشن»: whichever of the two sections is on the page, and
   whichever way the page got there (it loaded so, or the catalog changed under it), the way from the last card of a section to the title of the next one is the same for every pair. The
   made-up design has no offsets: only what the stylesheet gives each section is measured (the owner's saved offsets are his, and never pinned by a test). */
const gaps = (page) => page.evaluate(() => {
  const out = [], secs = Array.from(document.querySelectorAll('#main > section')).filter((e) => e.id !== 'brands' && getComputedStyle(e).display !== 'none');
  for (let i = 1; i < secs.length; i++) {
    const h = secs[i].querySelector('h3'); if (!h || getComputedStyle(h).display === 'none') continue;
    let low = -1; secs[i - 1].querySelectorAll('.card, .empty, .pf, .ph, .strip-dots').forEach((e) => { const b = e.getBoundingClientRect(), cs = getComputedStyle(e); if (b.width > 4 && b.height > 4 && cs.visibility !== 'hidden' && cs.display !== 'none') low = Math.max(low, b.bottom + scrollY); });
    if (low < 0) continue;
    const rg = document.createRange(); rg.selectNodeContents(h);
    out.push({ from: secs[i - 1].id, to: secs[i].id, gap: Math.round((rg.getBoundingClientRect().top + scrollY - low) * 10) / 10 });
  }
  return { out, shown: secs.map((e) => e.id), sideScroll: document.documentElement.scrollWidth > window.innerWidth + 1 };
});
const even = (g, why) => {
  const v = g.out.map((x) => x.gap), min = Math.min(...v), max = Math.max(...v);
  assert.ok(g.out.length >= 4, why + ': enough pairs were measured: ' + JSON.stringify(g));
  assert.ok(max - min <= 2.5, why + ': every gap is the same (within 2.5px): ' + JSON.stringify(g));
  assert.ok(max <= 70, why + ': and none is wide: ' + JSON.stringify(g));
  assert.equal(g.sideScroll, false, why + ': the page does not scroll sideways');
};

for (const size of H.WIDTHS) {
  test('at ' + size.width + 'px the gaps between the sections are the same with «وصل حديثًا» and «قريبًا» on the page or not, as loaded and as the catalog changes under the page', async () => {
    const { context, page, errors, box } = await openStore(size, [], false, false);
    try {
      const neutral = () => page.evaluate(() => { ElanDesignLayer.set({ version: 1, edits: { all: {} } }); });
      await neutral(); await H.quiet(page);
      let g = await gaps(page);
      assert.ok(g.shown.indexOf('new') === -1 && g.shown.indexOf('soon') === -1, 'neither is on the page: ' + g.shown.join());
      even(g, 'neither');
      for (const [newKeys, announced, label] of [[['A'], false, 'new only'], [['A'], true, 'new and soon'], [[], true, 'soon only'], [['B'], true, 'new and soon again'], [[], false, 'neither again']]) {
        await refetch(page, box, newKeys, announced); await neutral(); await H.quiet(page);
        g = await gaps(page);
        assert.equal(g.shown.indexOf('new') > -1, newKeys.length > 0, label + ': «وصل حديثًا» is on the page exactly when something is new: ' + g.shown.join());
        assert.equal(g.shown.indexOf('soon') > -1, announced, label + ': «قريبًا» is on the page exactly when a store announces: ' + g.shown.join());
        even(g, label);
      }
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });
}

test('the owner\'s editor shows the section even with nothing new, faded, so it can still be moved', async () => {
  const { context, page } = await openStore(H.WIDTHS[0], [], true);
  try {
    const s = await state(page);
    assert.notEqual(s.display, 'none');
    assert.ok(Number(s.opacity) < 1, 'faded: ' + s.opacity);
    assert.ok(!/بانتظار|Awaiting/.test(s.text), 'and still no «awaiting» sentence');
  } finally { await context.close(); }
});
