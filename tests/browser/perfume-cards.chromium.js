'use strict';
/* «إنشاء كارت عطر» (owner, 2026-12-05): the perfumes the owner picked from the filters, drawn as the platform's own perfume cards
   (picture, price, favourites, cart; pressing one opens that perfume's page), in one row, in rows with a number of cards in each, or in a
   horizontal strip with a number of cards showing. Built here as a design of our own, so nothing depends on what the owner saved.
   What is guarded, on the page:
   - the cards are the real ones (`.card.pf` with a price, a favourites button and a cart button) and pressing one opens the perfume's page;
   - one row holds every card in a single line, rows hold `per` cards in a line, a strip shows `per` cards and the rest are a swipe away;
   - a card is ALWAYS the platform's card width (owner, 7 Dec: blocks came out squeezed, a strip of 6 on a phone gave each card a sixth of the width), whatever the number of cards in a line (up to 20) and the screen;
   - a block with nothing to show is not on a visitor's page. */
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./harness.js');

const pw = H.loadPlaywright();
let browser, server;
test.before(async () => { server = await H.startServer(); browser = await pw.chromium.launch({ args: ['--no-sandbox'] }); });
test.after(async () => { if (browser) await browser.close(); if (server) await server.stop(); });

const id = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const S1 = id(1);
const ITEMS = ['A', 'B', 'C', 'D', 'E', 'F', 'G'].map((k, i) => ({ k, name: 'عطر ' + k + k, gender: i % 2 ? 'women' : 'men' }));
const P = {}, SZ = {}, SP = {};
ITEMS.forEach((it, i) => { P[it.k] = id(10 + i * 10); SZ[it.k] = id(11 + i * 10); SP[it.k] = id(12 + i * 10); });
const offer = (it) => ({ product_size_id: SZ[it.k], product_id: P[it.k], store_product_id: SP[it.k], store_id: S1, store_name: 'متجر ألف', price: 100, currency: 'EGP', stock_quantity: 5, price_includes_tax: true, price_includes_shipping: false });
const sizes = (keys) => keys.map((k) => SZ[k]);
/* the sections the blocks point to (what editor_sections / editor_section_items answer) */
const SECTIONS = [
  { id: id(901), element_id: 'x-four01', name: 'أربعة', selection_mode: 'manual', filters: {}, items: sizes(['A', 'B', 'C', 'D']) },
  { id: id(902), element_id: 'x-three1', name: 'ثلاثة', selection_mode: 'manual', filters: {}, items: sizes(['A', 'B', 'C']) },
  { id: id(903), element_id: 'x-seven1', name: 'سبعة', selection_mode: 'manual', filters: {}, items: sizes(['A', 'B', 'C', 'D', 'E', 'F', 'G']) },
  { id: id(904), element_id: 'x-gone01', name: 'غير موجود', selection_mode: 'manual', filters: {}, items: [id(999)] }
];
const TABLES = {
  public_brands: [{ name: 'ماركة', slug: 'brand' }],
  public_stores: [{ id: S1, name: 'متجر ألف', short_description: '' }],
  public_products: ITEMS.map((it) => ({ id: P[it.k], name: it.name, brand_name: 'ماركة', sales_count: 0, views_count: 0, search_count: 0, average_rating: null, reviews_count: 0, short_description: '', official_description: '', composition: '', gender: it.gender })),
  product_sizes: ITEMS.map((it) => ({ id: SZ[it.k], size_label: '100 مل', size_ml: 100, product_id: P[it.k] })),
  catalog_platform_offers: ITEMS.map(offer),
  catalog_eligible_offers: ITEMS.map((it) => Object.assign(offer(it), { is_new_arrival: false, is_coming_soon: false }))
};
const withCatalog = async (context) => {
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
  await context.route('**/rest/v1/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname !== 'sbgdtuqfrnfeggkwqtrw.supabase.co') return route.fallback();
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const table = url.pathname.replace('/rest/v1/', '');
    let rows = TABLES[table] || [];
    if (table === 'editor_sections') { const ref = (url.searchParams.get('element_id') || '').replace(/^eq\./, ''); rows = SECTIONS.filter((s) => s.element_id === ref).map(({ id: i, name, selection_mode, filters }) => ({ id: i, name, selection_mode, filters })); }
    if (table === 'editor_section_items') { const sid = (url.searchParams.get('section_id') || '').replace(/^eq\./, ''); const s = SECTIONS.filter((x) => x.id === sid)[0]; rows = s ? s.items.map((p) => ({ product_size_id: p })) : []; }
    return route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify(rows) });
  });
};

const block = (bid, ref, layout, per) => ({ id: bid, type: 'smart', ref, kind: 'perfumes', layout, per, style: { align: 'center', size: 'md' } });
async function openHome(size, blocks) {
  const { context } = await H.openContext(browser, server, size);
  await withCatalog(context);
  const page = await context.newPage();
  const errors = []; H.watchErrors(page, errors);
  await page.goto(H.SITE + '/', { waitUntil: 'load' });
  await page.waitForFunction(() => window.ElanDesignLayer && ElanDesignLayer.current() !== null && typeof PERFUMES !== 'undefined' && PERFUMES.length === 7 && DATA_READY, null, { timeout: 15000 });
  await page.evaluate((d) => ElanDesignLayer.set(d), { version: 1, blocks, order: blocks.map((b) => b.id), edits: { all: {} } });
  await page.waitForFunction(() => document.querySelector('.elan-pcards .card.pf'), null, { timeout: 8000 });
  await H.quiet(page);
  return { context, page, errors };
}
/* where the cards of one block are, relative to the block's own box */
const lay = (page, bid) => page.evaluate((b) => {
  /* the platform's card width and gap in pixels: a custom property holds `45.5vw`, so it is measured on a box that uses it */
  const probe = (name) => { const d = document.createElement('div'); d.style.cssText = 'position:absolute;visibility:hidden;height:1px;width:var(' + name + ')'; document.body.appendChild(d); const w = d.getBoundingClientRect().width; d.remove(); return w; };
  const root = document.querySelector('[data-elan-id="' + b + '"]'), grid = root.querySelector('.section-perfume-grid'), g = grid.getBoundingClientRect();
  const cards = Array.from(grid.querySelectorAll(':scope > .card.pf')).map((c) => { const r = c.getBoundingClientRect(); return { l: Math.round(r.left), r: Math.round(r.right), t: Math.round(r.top), w: Math.round(r.width), b: Math.round(r.bottom) }; });
  const rows = Array.from(new Set(cards.map((c) => c.t))).length;
  const cs = getComputedStyle(grid), first = grid.firstElementChild, last = grid.lastElementChild;
  return { cards, rows, grid: { l: Math.round(g.left), r: Math.round(g.right), w: Math.round(g.width) }, scrolls: grid.scrollWidth > grid.clientWidth + 2, scrollLeft: grid.scrollLeft, dir: cs.direction, justify: cs.justifyContent, snap: cs.scrollSnapType, padding: cs.padding, margins: { firstStart: getComputedStyle(first).marginInlineStart, firstEnd: getComputedStyle(first).marginInlineEnd, lastStart: getComputedStyle(last).marginInlineStart, lastEnd: getComputedStyle(last).marginInlineEnd }, cols: getComputedStyle(root).getPropertyValue('--cols').trim(), vw: Math.round(document.getElementById('main').getBoundingClientRect().width), cw: probe('--cw'), gap: probe('--cg') };
}, bid);

/* the platform's card width where the block is made of rows: on a phone the platform's own grid gives each of its two columns half the width (not 45.5vw, which counts the scrollbar of a desktop window); a strip and everywhere else it is --cw */
const want = (l, rowsBlock) => (rowsBlock && l.vw < 680 ? (l.grid.w - l.gap) / 2 : l.cw);

for (const size of H.WIDTHS) {
  test('at ' + size.width + 'px the perfumes the owner picked are the platform\'s own perfume cards, in one row, in rows and in a strip (owner, 5 Dec)', async () => {
    const { context, page, errors } = await openHome(size, [block('x-rows', 'x-four01', 'rows', 2), block('x-one', 'x-three1', 'row', 2), block('x-strip', 'x-seven1', 'strip', 3)]);
    try {
      /* the cards are the real ones: price, favourites, cart; the name and the brand */
      const anatomy = await page.evaluate(() => Array.from(document.querySelectorAll('[data-elan-id="x-rows"] .card.pf')).map((c) => ({ go: c.getAttribute('data-go'), price: !!c.querySelector('.price'), fav: !!c.querySelector('.favb[data-fav]'), cart: !!c.querySelector('.cartb[data-add]'), name: (c.querySelector('h4') || {}).textContent, pic: !!c.querySelector('.pim') })));
      assert.equal(anatomy.length, 4, 'four perfumes, four cards: ' + JSON.stringify(anatomy));
      anatomy.forEach((a) => { assert.match(a.go, /^prod\|/, 'pressing a card opens a perfume page: ' + JSON.stringify(a)); assert.ok(a.price && a.fav && a.cart && a.pic && a.name, 'price, favourites, cart, picture and name are on the card: ' + JSON.stringify(a)); });

      const rows = await lay(page, 'x-rows');
      assert.equal(rows.cards.length, 4); assert.equal(rows.rows, 2, 'four cards, two in a line: two lines: ' + JSON.stringify(rows));
      assert.equal(rows.cards.filter((c) => c.t === rows.cards[0].t).length, 2, 'two in the first line');
      assert.ok(Math.max.apply(null, rows.cards.map((c) => c.w)) - Math.min.apply(null, rows.cards.map((c) => c.w)) <= 1, 'one width for all of them: ' + JSON.stringify(rows.cards));

      const one = await lay(page, 'x-one');
      assert.equal(one.cards.length, 3); assert.equal(one.rows, 1, 'one row holds every card in a single line: ' + JSON.stringify(one));
      assert.ok(Math.max.apply(null, one.cards.map((c) => c.w)) - Math.min.apply(null, one.cards.map((c) => c.w)) <= 1, 'equal widths');
      const need = 3 * one.cw + 2 * (one.gap || 0);
      if (one.grid.w + 2 >= need) assert.ok(!one.scrolls, 'they all fit, so nothing to swipe: ' + JSON.stringify(one)); else assert.ok(one.scrolls, 'they do not all fit (a phone), so the row swipes: ' + JSON.stringify(one));

      const strip = await lay(page, 'x-strip');
      assert.equal(strip.cards.length, 7, 'every perfume is in the strip: ' + JSON.stringify(strip)); assert.equal(strip.rows, 1, 'in one line');
      assert.ok(strip.cards[0].l >= strip.grid.l - 2 && strip.cards[0].r <= strip.grid.r + 2, 'at the initial RTL scroll position the first card is visible at the logical start, not clipped beyond the right edge: ' + JSON.stringify({ first: strip.cards[0], grid: strip.grid }));
      const inside = strip.cards.filter((c) => c.l >= strip.grid.l - 2 && c.r <= strip.grid.r + 2).length;
      const fit = Math.min(3, Math.floor((strip.grid.w + strip.gap) / (strip.cw + strip.gap) + 0.01));
      assert.equal(inside, fit, 'as many show at once as the number the owner chose (3) allows at this width, the rest are a swipe away: ' + JSON.stringify(strip));
      assert.ok(strip.scrolls, 'the strip scrolls sideways');
      assert.ok(Math.max.apply(null, strip.cards.map((c) => c.w)) - Math.min.apply(null, strip.cards.map((c) => c.w)) <= 1, 'one width for the cards of the strip');

      /* a card is the platform's card, always: the same width as every perfume card of the page, in all three ways of laying them out */
      [rows, one, strip].forEach((l, i) => l.cards.forEach((c) => assert.ok(Math.abs(c.w - want(l, i === 0)) <= 1.5, 'the card is ' + want(l, i === 0) + 'px wide, the platform\'s card width: ' + JSON.stringify(c))));

      /* the block is centred where there is room, and a phone's two cards fill its width */
      if (size.width >= 680) assert.ok(Math.abs((rows.grid.l + rows.grid.r) / 2 - rows.vw / 2) <= 3, 'on a wide screen the block is centred: ' + JSON.stringify(rows.grid));
      else assert.ok(rows.grid.w >= rows.vw * 0.88, 'on a phone the two cards share the width: ' + JSON.stringify(rows.grid));

      /* pressing a card opens that perfume's own page */
      await page.evaluate(() => document.querySelector('[data-elan-id="x-rows"] .card.pf .pbody').click());
      await page.waitForFunction(() => document.body.classList.contains('inner') && document.querySelector('#view .bc b'), null, { timeout: 5000 });
      const crumb = await page.evaluate(() => document.querySelector('#view .bc b').textContent.trim());
      assert.match(crumb, /^عطر [A-G]{2}$/, 'the perfume page opened: ' + crumb);
      assert.deepEqual(errors.filter((e) => !/Failed to load resource|net::ERR/.test(String(e))), [], 'no page errors');
    } finally { await context.close(); }
  });
}

/* owner, 7 Dec 2026: «بلوكات كارت العطر نزلت مضغوطة وليس بالأبعاد التلقائية لباقي كروت عطر المنصة» and «الحد الأقصى ٢٠ بدل ٦»: a block saved with a strip of 6 on a phone gave every card a sixth of the width.
   Now the card is the platform's card whatever the number is (up to 20), and what does not fit on the screen is a swipe away. */
for (const size of H.WIDTHS) {
  test('at ' + size.width + 'px a big number of cards in a line never squeezes a card: they stay the platform\'s card, and the line swipes (owner, 7 Dec)', async () => {
    const { context, page, errors } = await openHome(size, [block('x-s6', 'x-seven1', 'strip', 6), block('x-s20', 'x-seven1', 'strip', 20), block('x-r20', 'x-seven1', 'rows', 20), block('x-o20', 'x-seven1', 'row', 20)]);
    try {
      for (const bid of ['x-s6', 'x-s20', 'x-r20', 'x-o20']) {
        const l = await lay(page, bid);
        assert.equal(l.cards.length, 7, bid + ' holds every perfume');
        l.cards.forEach((c) => assert.ok(Math.abs(c.w - want(l, bid === 'x-r20')) <= 1.5, bid + ': a card is ' + want(l, bid === 'x-r20') + 'px wide (the platform\'s), not ' + c.w + ': ' + JSON.stringify(l)));
        assert.ok(l.grid.r - l.grid.l <= l.vw + 1, bid + ': the block does not run out of the page');
        if (bid !== 'x-r20') {
          assert.equal(l.rows, 1, bid + ': one line');
          const all = 7 * l.cw + 6 * l.gap;
          assert.equal(l.scrolls, all > l.grid.w + 2, bid + ': swipes exactly when the seven do not fit the width: ' + JSON.stringify(l));
        } else {
          const perLine = l.vw < 680 ? 2 : Math.floor((l.grid.w + l.gap) / (l.cw + l.gap) + 0.01);
          assert.equal(l.cards.filter((c) => c.t === l.cards[0].t).length, Math.min(7, Math.max(1, perLine)), bid + ': as many a line as the width holds');
        }
      }
      assert.deepEqual(errors.filter((e) => !/Failed to load resource|net::ERR/.test(String(e))), [], 'no page errors');
    } finally { await context.close(); }
  });
}

test('the cart and favourites buttons of these cards work like every other perfume card', async () => {
  const { context, page } = await openHome(H.WIDTHS[0], [block('x-rows', 'x-four01', 'rows', 2)]);
  try {
    const first = '[data-elan-id="x-rows"] .card.pf';
    const before = await page.evaluate(() => ({ cart: document.querySelector('button[data-sheet="cart"]').getAttribute('data-n'), fav: document.querySelector('button[data-sheet="fav"]').getAttribute('data-n') }));
    await page.click(first + ' .favb');
    await page.click(first + ' .cartb');
    await page.waitForFunction((b) => document.querySelector('button[data-sheet="fav"]').getAttribute('data-n') !== b.fav, before, { timeout: 3000 });
    const after = await page.evaluate(() => ({ fav: document.querySelector('button[data-sheet="fav"]').getAttribute('data-n'), on: document.querySelector('[data-elan-id="x-rows"] .favb').classList.contains('on') }));
    assert.equal(after.fav, '1', 'the heart counts it: ' + JSON.stringify(after)); assert.ok(after.on, 'and the card\'s heart is on');
    assert.ok(await page.evaluate(() => !!document.querySelector('[data-elan-id="x-rows"] .cartb.in')), 'the cart button shows it is in the cart');
  } finally { await context.close(); }
});

test('a block whose perfumes are not for sale is not on a visitor\'s page, and a block whose section is gone leaves it', async () => {
  const { context, page } = await openHome(H.WIDTHS[0], [block('x-rows', 'x-four01', 'rows', 2), block('x-empty', 'x-gone01', 'rows', 2), block('x-lost', 'x-nothere', 'strip', 2)]);
  try {
    await page.waitForFunction(() => { const e = document.querySelector('[data-elan-id="x-empty"]'); return !e || getComputedStyle(e).display === 'none'; }, null, { timeout: 5000 });
    const s = await page.evaluate(() => ({ shown: getComputedStyle(document.querySelector('[data-elan-id="x-rows"]')).display !== 'none', empty: (() => { const e = document.querySelector('[data-elan-id="x-empty"]'); return !e || getComputedStyle(e).display === 'none'; })(), lost: !document.querySelector('[data-elan-id="x-lost"]') }));
    assert.deepEqual(s, { shown: true, empty: true, lost: true }, JSON.stringify(s));
  } finally { await context.close(); }
});
