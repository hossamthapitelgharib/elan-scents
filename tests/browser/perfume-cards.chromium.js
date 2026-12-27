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
const { png } = require('./png.js');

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
    if (url.hostname !== 'uvzpgctcyjjajmxgfdtf.supabase.co') return route.fallback();
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const table = url.pathname.replace('/rest/v1/', '');
    let rows = TABLES[table] || [];
    if (table === 'editor_sections') { const ref = (url.searchParams.get('element_id') || '').replace(/^eq\./, ''); rows = SECTIONS.filter((s) => s.element_id === ref).map(({ id: i, name, selection_mode, filters }) => ({ id: i, name, selection_mode, filters })); }
    if (table === 'editor_section_items') { const sid = (url.searchParams.get('section_id') || '').replace(/^eq\./, ''); const s = SECTIONS.filter((x) => x.id === sid)[0]; rows = s ? s.items.map((p) => ({ product_size_id: p })) : []; }
    return route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify(rows) });
  });
};

const block = (bid, ref, layout, per) => ({ id: bid, type: 'smart', ref, kind: 'perfumes', layout, per, style: { align: 'center', size: 'md' } });
async function openHome(size, blocks, prep) {
  const { context } = await H.openContext(browser, server, size);
  await withCatalog(context);
  if (prep) await prep(context);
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

/* «بطاقات زجاجية على خلفية صورة» (`glass`, owner 15 Dec 2026, made over 27 Dec from his six screenshots; our colours, our pictures): the picked perfumes' cards in a strip over a picture or a video the owner puts
   behind them, EACH CARD a pane of frosted glass. What is guarded, on the page, at the three widths:
   - the picture fills the block's frame (no crop, no second blurred copy, no dark veil over the photo), the photo shows above the cards, and a block with no picture is a light grey-white panel, never beige and never hidden;
   - the cards are still the platform's own cards at the platform's card width (a strip); each is frosted (a blur of its own, white words) while the block is near the screen, and the tray under them is only a holder (no frost);
   - the strip shows `per` cards and a sliver of the next, and there are NO arrows (owner, 23 Dec 21:29: «مفيش أسهم نهائي»): it is swiped, and its last card can be reached;
   - words stay readable on the worst photo (white), a title of the owner's stands over the photo, and a video behind the cards is a muted looping video that fills the frame like a picture. */
const glassFacts = (page, bid) => page.evaluate((b) => {
  const root = document.querySelector('[data-elan-id="' + b + '"]'), rect = (n) => { if (!n) return null; const r = n.getBoundingClientRect(); return { l: Math.round(r.left), r: Math.round(r.right), t: Math.round(r.top), b: Math.round(r.bottom), w: Math.round(r.width), h: Math.round(r.height) }; };
  const bg = root.querySelector(':scope > .elan-glass-bg'), tray = root.querySelector(':scope > .elan-glass-tray'), grid = root.querySelector('.section-perfume-grid'), cs = (n) => getComputedStyle(n);
  const cards = Array.from(grid.querySelectorAll(':scope > .card.pf'));
  const arrows = Array.from(root.querySelectorAll('.elan-car-arrow, .elan-car-prev, .elan-car-next')).map((a) => a.className);
  return {
    cls: root.className, layout: root.getAttribute('data-elan-layout'), glass: root.getAttribute('data-elan-glass'), media: root.getAttribute('data-elan-media'), display: cs(root).display, rootBg: cs(root).backgroundImage, rootRadius: cs(root).borderRadius,
    root: rect(root), bg: bg && { tag: bg.tagName, rect: rect(bg), image: cs(bg).backgroundImage, size: cs(bg).backgroundSize, fit: cs(bg).objectFit, src: bg.getAttribute('src'), muted: bg.muted, loop: bg.loop, filter: cs(bg).filter, backdrop: cs(bg).backdropFilter },
    tray: tray && { rect: rect(tray), backdrop: cs(tray).backdropFilter || cs(tray).webkitBackdropFilter, pos: cs(tray).position }, grid: rect(grid), gridScrolls: grid.scrollWidth > grid.clientWidth + 2, count: cards.length,
    cardBackdrops: Array.from(new Set(cards.map((c) => cs(c).backdropFilter || 'none'))), cardFilters: Array.from(new Set(cards.map((c) => cs(c).filter))), cardW: cards.length ? Math.round(cards[0].getBoundingClientRect().width) : 0,
    lastCard: cards.length ? rect(cards[cards.length - 1]) : null, firstCard: cards.length ? rect(cards[0]) : null, arrows, veil: Array.from(root.querySelectorAll('*')).some((n) => /rgba?\(\s*(?:[0-3]?\d)\s*,\s*(?:[0-3]?\d)\s*,\s*(?:[0-3]?\d)\s*,\s*0?\.[3-9]/.test(cs(n).backgroundColor) && n.getBoundingClientRect().width > root.getBoundingClientRect().width * 0.9)
  };
}, bid);
/* the owner's finger: move the strip to its far end (the strip is RTL, its end is at the negative side) and say where the last card is */
const toEnd = (page, bid) => page.evaluate(async (b) => {
  const g = document.querySelector('[data-elan-id="' + b + '"] .section-perfume-grid'), rtl = getComputedStyle(g).direction === 'rtl';
  g.scrollTo({ left: rtl ? -g.scrollWidth : g.scrollWidth, behavior: 'instant' });
  await new Promise((r) => setTimeout(r, 150));
  return Math.abs(g.scrollLeft);
}, bid);

for (const size of H.WIDTHS) {
  test('at ' + size.width + 'px the glass layout puts the platform\'s perfume cards on a frosted tray over the owner\'s picture; no arrows, the strip is swiped (owner, 15 and 23 Dec)', async () => {
    const PIC = '/assets/hero-poster.jpg', MOV = '/assets/hero.mp4';
    const { context, page, errors } = await openHome(size, [
      Object.assign(block('x-gl', 'x-seven1', 'glass', 3), { image: PIC }),
      block('x-gn', 'x-three1', 'glass', 3),
      Object.assign(block('x-gv', 'x-four01', 'glass', 2), { video: MOV })
    ]);
    try {
      const f = await glassFacts(page, 'x-gl'), l = await lay(page, 'x-gl');
      assert.match(f.cls, /\belan-glass\b/); assert.equal(f.layout, 'strip', 'the glass cards ARE a strip: the same scrolling, the same card width'); assert.equal(f.glass, '1'); assert.equal(f.media, 'image'); assert.notEqual(f.display, 'none');
      assert.equal(f.count, 7, 'every perfume is a card');
      /* the picture fills the frame, as every picture the owner gives an element does (no crop), and nothing dark or blurred is laid over it */
      assert.ok(f.bg && f.bg.tag === 'DIV' && /hero-poster\.jpg/.test(f.bg.image), 'the picture is behind the cards: ' + JSON.stringify(f.bg));
      assert.equal(f.bg.size, '100% 100%', 'it fills the frame');
      ['l', 'r', 't', 'b'].forEach((k) => assert.ok(Math.abs(f.bg.rect[k] - f.root[k]) <= 1, 'the picture covers the whole block (' + k + '): ' + JSON.stringify({ bg: f.bg.rect, root: f.root })));
      assert.equal(f.bg.filter, 'none', 'no blurred copy of the picture'); assert.equal(f.veil, false, 'no dark veil over it');
      /* the photo shows above the cards and at their sides; the tray only holds them */
      assert.ok(f.tray.rect.t - f.root.t >= 80, 'the photo shows above the cards: ' + JSON.stringify({ tray: f.tray.rect, root: f.root }));
      assert.ok(f.tray.rect.l - f.root.l >= 8 && f.root.r - f.tray.rect.r >= 8, 'and at their sides: ' + JSON.stringify({ tray: f.tray.rect, root: f.root }));
      assert.ok(f.grid.l >= f.tray.rect.l && f.grid.r <= f.tray.rect.r, 'the cards are inside the tray');
      /* the frost is each card's own (27 Dec: «كل كارت زجاج مصنفر»), on while the block is near the screen; the tray is no pane */
      assert.ok(f.tray.backdrop === 'none' || f.tray.backdrop === '', 'the tray carries no frost: ' + f.tray.backdrop);
      await page.evaluate(() => document.querySelector('[data-elan-id="x-gl"]').scrollIntoView({ block: 'center' }));
      await page.waitForFunction(() => document.querySelector('[data-elan-id="x-gl"]').classList.contains('elan-glass-live'), null, { timeout: 5000 });
      const live = await glassFacts(page, 'x-gl');
      assert.equal(live.cardBackdrops.length, 1, 'every card has the same frost'); assert.match(live.cardBackdrops[0], /blur\(16px\)/, 'each card blurs the picture behind it: ' + live.cardBackdrops);
      assert.deepEqual(live.cardFilters, ['none'], 'a card is not filtered itself');
      /* the cards are the platform's own, never wider than the platform's card (and never narrowed: the number does not squeeze a card) */
      assert.ok(Math.abs(f.cardW - l.cw) <= 1.5, 'a card is the platform\'s card width (' + l.cw + '): ' + f.cardW);
      /* seven cards do not fit three at a time: the strip scrolls, and there is no arrow on it (owner, 23 Dec 21:29) */
      assert.equal(f.gridScrolls, true);
      assert.deepEqual(f.arrows, [], 'no arrows in the glass layout');
      assert.ok(f.firstCard.l >= f.grid.l - 2 && f.firstCard.r <= f.grid.r + 2, 'the first card is in view at the start (RTL): ' + JSON.stringify({ first: f.firstCard, grid: f.grid }));
      /* the cards move and the tray does not; the last card can be reached */
      const moved = await toEnd(page, 'x-gl');
      assert.ok(moved > 0, 'the strip scrolls to its end');
      assert.equal(Math.round((await glassFacts(page, 'x-gl')).tray.rect.l), f.tray.rect.l, 'the tray stayed put while the cards moved');
      const last = await glassFacts(page, 'x-gl');
      assert.ok(last.lastCard.l >= last.grid.l - 2 && last.lastCard.r <= last.grid.r + 2, 'the last card is fully in view at the end: ' + JSON.stringify({ last: last.lastCard, grid: last.grid }));

      /* no picture yet: a light grey-white panel, not hidden, not beige */
      const n = await glassFacts(page, 'x-gn');
      assert.notEqual(n.display, 'none', 'the block is on the page without a picture'); assert.equal(n.bg, null, 'no picture layer'); assert.equal(n.media, null);
      assert.match(n.rootBg, /linear-gradient/, 'a soft panel stands in for the picture: ' + n.rootBg);
      assert.ok(!/246,\s*236,\s*212/.test(n.rootBg), 'and it is not beige');
      assert.deepEqual(n.arrows, [], 'and no arrows here either');

      /* a video behind the cards: a muted looping video that fills the frame */
      const v = await glassFacts(page, 'x-gv');
      assert.equal(v.media, 'video'); assert.ok(v.bg && v.bg.tag === 'VIDEO', 'a video layer: ' + JSON.stringify(v.bg)); assert.match(v.bg.src, /hero\.mp4$/);
      assert.equal(v.bg.muted, true); assert.equal(v.bg.loop, true); assert.equal(v.bg.fit, 'fill', 'it fills the frame without cropping');
      ['l', 'r', 't', 'b'].forEach((k) => assert.ok(Math.abs(v.bg.rect[k] - v.root[k]) <= 1, 'the video covers the whole block (' + k + ')'));
      assert.deepEqual(errors.filter((e) => !/Failed to load resource|net::ERR/.test(String(e))), [], 'no page errors');
    } finally { await context.close(); }
  });
}

/* each glass card is a PANE (27 Dec 2026, the owner's six screenshots: «كل كارت زجاج مصنفر فوق الصورة»), measured on the page at the three widths:
   - the card's own fill is a translucent tint (not the white the page's card rule gives every card) and it blurs what is behind it while the block is near the screen; far from the screen the block is flat (the blur
     is the cost of a swipe on a weak phone, so it is switched on only where it can be seen);
   - its words are readable on the WORST photo, a white one: measured on the drawn pixels, not guessed;
   - with one card showing, a sliver of the next one is at the edge (a visitor sees there is more), and a title of the owner's stands over the photo, above the cards; without a title there is none. */
const PHOTO = png(900, 600, (x, y) => { const t = x / 900, u = y / 600; return [Math.round(40 + 120 * t), Math.round(70 + 100 * (1 - u)), Math.round(120 + 100 * u), 255]; });
const WHITE = png(900, 600, () => [255, 255, 255, 255]);
const servePhotos = async (ctx) => {
  await ctx.route('**/assets/gl-photo.png', (r) => r.fulfill({ status: 200, contentType: 'image/png', body: PHOTO }));
  await ctx.route('**/assets/gl-white.png', (r) => r.fulfill({ status: 200, contentType: 'image/png', body: WHITE }));
};
const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };

for (const size of H.WIDTHS) {
  test('at ' + size.width + 'px each glass card is a frosted pane that stays readable on a white photo, shows a sliver of the next card and a title over the photo (owner, 27 Dec)', async () => {
    const { context, page, errors } = await openHome(size, [
      Object.assign(block('x-pk', 'x-four01', 'glass', 1), { image: '/assets/gl-white.png', title: { ar: '٤ عطور بسعر ١' } }),
      Object.assign(block('x-pt', 'x-seven1', 'glass', 2), { image: '/assets/gl-photo.png' })
    ], servePhotos);
    try {
      await page.evaluate(() => document.querySelector('[data-elan-id="x-pk"]').scrollIntoView({ block: 'center' }));
      await page.waitForFunction(() => document.querySelector('[data-elan-id="x-pk"]').classList.contains('elan-glass-live'), null, { timeout: 5000 });
      await page.waitForFunction(() => /\/gl-white\.png/.test(getComputedStyle(document.querySelector('[data-elan-id="x-pk"] .elan-glass-bg')).backgroundImage), null, { timeout: 8000 });
      await H.quiet(page);
      const k = await page.evaluate(() => {
        const root = document.querySelector('[data-elan-id="x-pk"]'), cs = (n) => getComputedStyle(n), rect = (n) => { const r = n.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width }; };
        const card = root.querySelector('.card.pf'), grid = root.querySelector('.section-perfume-grid'), tray = root.querySelector('.elan-glass-tray'), title = root.querySelector('.elan-glass-title');
        const second = root.querySelectorAll('.card.pf')[1], g = rect(grid), s = rect(second);
        return {
          cardBg: cs(card).backgroundColor, cardBlur: cs(card).backdropFilter, cardRadius: cs(card).borderTopLeftRadius, cardColor: cs(card).color,
          tray: { bg: cs(tray).backgroundColor, border: cs(tray).borderTopWidth, blur: cs(tray).backdropFilter },
          title: title && { text: title.textContent, color: cs(title).color, role: title.getAttribute('role'), r: rect(title), tag: title.tagName },
          trayTop: rect(tray).t, rootTop: rect(root).t, sliver: Math.min(s.r, g.r) - Math.max(s.l, g.l), cards: root.querySelectorAll('.card.pf').length,
          ink: { name: cs(card.querySelector('h4')).color, meta: cs(card.querySelector('.pmeta')).color, price: cs(card.querySelector('.price')).color },
          other: { hasTitle: !!document.querySelector('[data-elan-id="x-pt"] .elan-glass-title') }
        };
      });
      assert.equal(k.cards, 4);
      /* a pane: the page's white card rule is beaten (it has two ids in it), the fill is a translucent tint and the picture behind is blurred */
      const tint = /rgba\((\d+), (\d+), (\d+), ([\d.]+)\)/.exec(k.cardBg);
      assert.ok(tint && +tint[4] > 0.2 && +tint[4] < 0.8, 'the card is a translucent tint, not the page\'s white: ' + k.cardBg);
      assert.match(k.cardBlur, /blur\(16px\)/, 'it blurs what is behind it: ' + k.cardBlur);
      assert.equal(k.cardRadius, '22px', 'its corners are its own');
      assert.equal(k.cardColor, 'rgb(255, 255, 255)', 'its words are white');
      assert.ok(k.tray.blur === 'none' && k.tray.bg === 'rgba(0, 0, 0, 0)' && k.tray.border === '0px', 'the tray is only a holder: ' + JSON.stringify(k.tray));
      /* the owner's title: his words, white, a heading, over the photo and above the cards */
      assert.ok(k.title, 'the title is there'); assert.equal(k.title.text, '٤ عطور بسعر ١'); assert.equal(k.title.color, 'rgb(255, 255, 255)'); assert.equal(k.title.role, 'heading'); assert.equal(k.title.tag, 'DIV', 'not an h3: the page\'s section-title rules are not its');
      assert.ok(k.title.r.t >= k.rootTop && k.title.r.b <= k.trayTop + 1, 'the title stands on the photo, above the cards: ' + JSON.stringify({ title: k.title.r, trayTop: k.trayTop, rootTop: k.rootTop }));
      assert.equal(k.other.hasTitle, false, 'a block with no title has none');
      /* one card shows and a sliver of the next is at the edge (between a corner of it and the whole of it) */
      assert.ok(k.sliver >= 18 && k.sliver <= 52, 'a sliver of the second card shows at the edge: ' + k.sliver + 'px');
      /* readable on the worst photo: the card's own drawn pixels (its text-free body), against the words' colours */
      const png64 = (await page.locator('[data-elan-id="x-pk"] .card.pf .pbody').first().screenshot()).toString('base64');
      const bgs = await page.evaluate(async (b64) => {
        const im = new Image(); im.src = 'data:image/png;base64,' + b64; await im.decode();
        const c = document.createElement('canvas'); c.width = im.width; c.height = im.height; const x = c.getContext('2d'); x.drawImage(im, 0, 0);
        const d = x.getImageData(0, 0, im.width, im.height).data, px = []; for (let i = 0; i < d.length; i += 4 * 7) px.push([d[i], d[i + 1], d[i + 2]]);
        px.sort((a, b) => (a[0] + a[1] + a[2]) - (b[0] + b[1] + b[2]));
        return px[Math.floor(px.length * 0.8)];   // the lighter end of the pane (text is lighter than the pane, so the 80th percentile of the pane's own pixels is its lightest plain part)
      }, png64);
      const over = (fg, a) => [0, 1, 2].map((i) => Math.round(fg[i] * a + bgs[i] * (1 - a)));
      const rgba = (t) => { const m = /rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)/.exec(t); return { c: [+m[1], +m[2], +m[3]], a: m[4] === undefined ? 1 : +m[4] }; };
      const nm = rgba(k.ink.name), mt = rgba(k.ink.meta), pr = rgba(k.ink.price);
      assert.ok(ratio(over(nm.c, nm.a), bgs) >= 4.5, 'the name reads on the pane over a white photo (' + ratio(over(nm.c, nm.a), bgs).toFixed(2) + ':1, pane ' + bgs + ')');
      assert.ok(ratio(over(pr.c, pr.a), bgs) >= 4.5, 'the price reads (' + ratio(over(pr.c, pr.a), bgs).toFixed(2) + ':1)');
      assert.ok(ratio(over(mt.c, mt.a), bgs) >= 4.5, 'the brand and size read (' + ratio(over(mt.c, mt.a), bgs).toFixed(2) + ':1)');
      assert.deepEqual(errors.filter((e) => !/Failed to load resource|net::ERR/.test(String(e))), [], 'no page errors');
    } finally { await context.close(); }
  });
}

test('the frost of the glass cards is switched on only while the block is near the screen (owner, 27 Dec: a blurred card costs a swipe on a weak phone)', async () => {
  const { context, page } = await openHome(H.WIDTHS[0], [Object.assign(block('x-far', 'x-four01', 'glass', 2), { image: '/assets/gl-photo.png' })], servePhotos);
  try {
    const facts = () => page.evaluate(() => { const root = document.querySelector('[data-elan-id="x-far"]'), c = getComputedStyle(root.querySelector('.card.pf')); return { live: root.classList.contains('elan-glass-live'), blur: c.backdropFilter, bg: c.backgroundColor }; });
    await page.evaluate(() => { const root = document.querySelector('[data-elan-id="x-far"]'), sp = document.createElement('div'); sp.style.cssText = 'height:4000px'; root.parentNode.insertBefore(sp, root); window.scrollTo(0, 0); });
    await page.waitForFunction(() => !document.querySelector('[data-elan-id="x-far"]').classList.contains('elan-glass-live'), null, { timeout: 5000 });
    const far = await facts();
    assert.equal(far.blur, 'none', 'far from the screen the card carries no blur: ' + JSON.stringify(far)); assert.match(far.bg, /rgba\(20, 24, 36, 0\.64\)/, 'it is the same tint, flat and a little denser: ' + far.bg);
    await page.evaluate(() => document.querySelector('[data-elan-id="x-far"]').scrollIntoView({ block: 'center' }));
    await page.waitForFunction(() => document.querySelector('[data-elan-id="x-far"]').classList.contains('elan-glass-live'), null, { timeout: 5000 });
    assert.match((await facts()).blur, /blur\(16px\)/, 'on the screen the blur is on');
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForFunction(() => !document.querySelector('[data-elan-id="x-far"]').classList.contains('elan-glass-live'), null, { timeout: 5000 });
    assert.equal((await facts()).blur, 'none', 'and off again when it leaves');
  } finally { await context.close(); }
});

test('a glass block opens a perfume page from its card, and the cart and heart work on it like on any perfume card', async () => {
  const { context, page } = await openHome(H.WIDTHS[1], [Object.assign(block('x-gl', 'x-four01', 'glass', 4), { image: '/assets/hero-poster.jpg' })]);
  try {
    const first = '[data-elan-id="x-gl"] .card.pf';
    await page.click(first + ' .favb');
    await page.waitForFunction(() => document.querySelector('button[data-sheet="fav"]').getAttribute('data-n') === '1', null, { timeout: 3000 });
    assert.ok(await page.evaluate((s) => document.querySelector(s + ' .favb').classList.contains('on'), first), 'the heart is on');
    await page.click(first + ' .cartb');
    assert.ok(await page.evaluate(() => !!document.querySelector('[data-elan-id="x-gl"] .cartb.in')), 'the cart button shows it is in the cart');
    await page.evaluate((s) => document.querySelector(s + ' .pbody').click(), first);
    await page.waitForFunction(() => document.body.classList.contains('inner') && document.querySelector('#view .bc b'), null, { timeout: 5000 });
    assert.match(await page.evaluate(() => document.querySelector('#view .bc b').textContent.trim()), /^عطر [A-G]{2}$/, 'the perfume page opened');
  } finally { await context.close(); }
});
