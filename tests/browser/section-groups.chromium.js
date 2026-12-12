'use strict';
/* Owner, 2026-11-30: «إنشاء سيكشن» and «إنشاء كارت عطر» can make several cards together, as a grid of rows or as one strip, and the cards made together are ONE group:
   - inside it the cards are the platform's own distance apart, across and down (--cg: the gap between the perfumes of a strip and of the page of all perfumes);
   - between the group and the section above it and the one below it there are 80px (--elan-gap-y), seen edge to seen edge, like every other row of the page;
   - every card stays its own block: its own picture, its own size (a card the owner resizes on its own keeps its own shape), its own place in `order`;
   - a card whose section is gone leaves the page, and a group left with nobody takes its box away.
   Built here as a design of our own (the group lives in `groups`, the cards name it in `group`), so nothing depends on what the owner saved. */
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./harness.js');

const pw = H.loadPlaywright();
let browser, server;
test.before(async () => { server = await H.startServer(); browser = await pw.chromium.launch({ args: ['--no-sandbox'] }); });
test.after(async () => { if (browser) await browser.close(); if (server) await server.stop(); });

const id = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const S1 = id(1);
const ITEMS = [{ k: 'A', name: 'عطر ألف', gender: 'men' }, { k: 'B', name: 'عطر باء', gender: 'men' }, { k: 'C', name: 'عطر جيم', gender: 'women' }];
const P = {}, SZ = {}, SP = {};
ITEMS.forEach((it, i) => { P[it.k] = id(10 + i * 10); SZ[it.k] = id(11 + i * 10); SP[it.k] = id(12 + i * 10); });
const offer = (it) => ({ product_size_id: SZ[it.k], product_id: P[it.k], store_product_id: SP[it.k], store_id: S1, store_name: 'متجر ألف', price: 100, currency: 'EGP', stock_quantity: 5, price_includes_tax: true, price_includes_shipping: false });
const SECTIONS = ['x-sa', 'x-sb', 'x-sc', 'x-sd', 'x-p1', 'x-p2', 'x-p3'].map((ref, i) => ({ id: id(900 + i), element_id: ref, name: 'سيكشن ' + ref, selection_mode: 'manual', filters: {}, items: [SZ.A, SZ.B] }));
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

const PIC = 'https://sbgdtuqfrnfeggkwqtrw.supabase.co/storage/v1/object/public/site-media/uploads/2026/aaaaaaaaaaaaaaaaaaaa.png';   // a card with no picture or video is empty and a visitor does not see it, so each of these carries one
const card = (bid, ref, kind, group) => Object.assign({ id: bid, type: 'smart', ref, kind: kind || 'section', image: PIC, style: { align: 'center', size: 'md' } }, group ? { group } : {});
/* four section cards as two rows of 1:1, then three perfume cards as a strip, between the built-in sections */
const DESIGN = (extra) => Object.assign({
  version: 1,
  blocks: [card('x-a', 'x-sa', 'section', 'g-grid'), card('x-b', 'x-sb', 'section', 'g-grid'), card('x-c', 'x-sc', 'section', 'g-grid'), card('x-d', 'x-sd', 'section', 'g-grid'),
    card('x-e', 'x-p1', 'perfume', 'g-strip'), card('x-f', 'x-p2', 'perfume', 'g-strip'), card('x-g', 'x-p3', 'perfume', 'g-strip')],
  order: ['brands', 'offers', 'x-a', 'x-b', 'x-c', 'x-d', 'new', 'cats', 'x-e', 'x-f', 'x-g', 'master', 'notes', 'occ', 'soon', 'stores'],
  groups: { 'g-grid': { mode: 'grid', rows: 2, ratio: [1, 1] }, 'g-strip': { mode: 'strip', rows: 1, ratio: [4, 5] } }
}, extra || {});

async function openHome(size, design) {
  const { context } = await H.openContext(browser, server, size);
  await withCatalog(context);
  const page = await context.newPage();
  const errors = []; H.watchErrors(page, errors);
  await page.goto(H.SITE + '/', { waitUntil: 'load' });
  await page.waitForFunction(() => window.ElanDesignLayer && ElanDesignLayer.current() !== null && typeof PERFUMES !== 'undefined' && PERFUMES.length === 3 && DATA_READY, null, { timeout: 15000 });
  await page.evaluate((d) => ElanDesignLayer.set(d), design || DESIGN());
  await page.waitForFunction(() => document.querySelectorAll('.elan-smartcard h4').length && Array.from(document.querySelectorAll('.elan-smartcard h4')).every((h) => h.textContent !== ''), null, { timeout: 8000 });
  await H.quiet(page);
  return { context, page, errors };
}
const near = (a, b, why) => assert.ok(Math.abs(a - b) <= 1, why + ': ' + a + ' vs ' + b);
/* the boxes of a group's cards, the platform's two gaps, and what can be SEEN of the group and its neighbours (the page's own measure, airOf) */
const measure = (page, gid) => page.evaluate((g) => {
  const L = window.ElanDesignLayer, main = document.getElementById('main'), at = (n) => { const r = n.getBoundingClientRect(); return { id: n.getAttribute('data-elan-id') || n.id, left: r.left, right: r.right, top: r.top + scrollY, bottom: r.bottom + scrollY, w: r.width, h: r.height }; };
  const box = main.querySelector('[data-elan-group-box="' + g + '"]');
  const probe = document.createElement('div'); probe.style.cssText = 'position:absolute;visibility:hidden;width:var(--cg)'; document.body.appendChild(probe);
  const cg = probe.getBoundingClientRect().width; probe.remove();
  const gapY = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--elan-gap-y'));
  const units = Array.from(main.children).filter((c) => getComputedStyle(c).display !== 'none' && !c.classList.contains('elan-float'));
  const i = units.indexOf(box), seen = (n) => ({ top: at(n).top + L.airOf(n, true), bottom: at(n).bottom - L.airOf(n, false) });
  return { exists: !!box, cards: box ? Array.from(box.children).map(at) : [], box: box ? at(box) : null, cg, gapY, prev: i > 0 ? seen(units[i - 1]) : null, mine: box ? seen(box) : null, next: i >= 0 && units[i + 1] ? seen(units[i + 1]) : null, scrolls: box ? box.scrollWidth > box.clientWidth + 1 : false, top: Array.from(main.children).filter((c) => c.getAttribute('data-elan-id')).map((c) => c.getAttribute('data-elan-id')) };
}, gid);

for (const size of H.WIDTHS) {
  test('at ' + size.width + 'px a grid group of four makes two rows of two: the cards are --cg apart across and down, all 1:1 and the same size, with 80px above and below the group', async () => {
    const { context, page, errors } = await openHome(size);
    try {
      const m = await measure(page, 'g-grid');
      assert.ok(m.exists, 'the group is one box on the page');
      assert.deepEqual(m.cards.map((c) => c.id), ['x-a', 'x-b', 'x-c', 'x-d'], 'its four cards, in the order they have');
      assert.ok(m.cg > 0 && m.gapY === 80, 'the platform\'s two gaps: ' + JSON.stringify([m.cg, m.gapY]));
      const [a, b, c, d] = m.cards;
      assert.ok(Math.abs(a.top - b.top) <= 1 && Math.abs(c.top - d.top) <= 1, 'two cards in each row');
      assert.ok(c.top > a.top, 'the second row is under the first');
      near(Math.abs(a.left - b.left) - a.w, m.cg, 'the gap across is --cg');
      near(c.top - a.bottom, m.cg, 'the gap down is --cg too');
      m.cards.forEach((x) => { near(x.w, a.w, 'the same width'); near(x.h, x.w, 'a 1:1 card'); });
      near(m.mine.top - m.prev.bottom, m.gapY, 'the room above the group');
      near(m.next.top - m.mine.bottom, m.gapY, 'the room under the group');
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  test('at ' + size.width + 'px a strip group is one row of cards --cg apart, with 80px above and below; on a phone it scrolls sideways', async () => {
    const { context, page, errors } = await openHome(size);
    try {
      const m = await measure(page, 'g-strip');
      assert.ok(m.exists); assert.deepEqual(m.cards.map((c) => c.id), ['x-e', 'x-f', 'x-g']);
      const row = m.cards.slice().sort((p, q) => p.left - q.left);
      row.forEach((x) => { near(x.top, row[0].top, 'one line'); near(x.w, row[0].w, 'the same width'); near(x.h, x.w * 5 / 4, 'the shape the group was made with (4:5)'); });
      near(row[1].left - row[0].right, m.cg, 'the first gap is --cg'); near(row[2].left - row[1].right, m.cg, 'and so is the second');
      near(m.mine.top - m.prev.bottom, m.gapY, 'the room above the strip');
      near(m.next.top - m.mine.bottom, m.gapY, 'the room under the strip');
      if (size.width < 500) assert.equal(m.scrolls, true, 'three cards do not fit a phone: the strip scrolls');
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });
}

test('a card keeps its own block inside the group: a size the owner gave it alone is its own shape, the others keep the group\'s, and the page order is untouched', async () => {
  const d = DESIGN({ edits: { all: { 'x-b': { w: 200, h: 300 } } } });
  const { context, page, errors } = await openHome(H.WIDTHS[0], d);
  try {
    const m = await measure(page, 'g-grid');
    const by = Object.fromEntries(m.cards.map((c) => [c.id, c]));
    near(by['x-b'].h, by['x-b'].w * 3 / 2, 'the resized card is 2:3'); near(by['x-a'].h, by['x-a'].w, 'the others are still 1:1');
    near(by['x-b'].w, by['x-a'].w, 'and it still takes the column\'s width');
    assert.deepEqual(m.top.filter((x) => /^x-[a-d]$/.test(x)), [], 'the cards are inside the box, not top-level children of the page');
    assert.deepEqual(await page.evaluate(() => ElanDesignLayer.topNodes(document.getElementById('main')).map((n) => n.getAttribute('data-elan-id')).filter((x) => /^x-[a-d]$/.test(x))), ['x-a', 'x-b', 'x-c', 'x-d'], 'the editor still lists them one by one, in page order');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('taking the groups out of the design puts every card back on the page by itself, and a group whose cards are all gone leaves no empty box', async () => {
  const { context, page, errors } = await openHome(H.WIDTHS[0]);
  try {
    assert.equal(await page.locator('[data-elan-group-box]').count(), 2);
    await page.evaluate(() => { const d = JSON.parse(JSON.stringify(ElanDesignLayer.current())); delete d.groups; d.blocks.forEach((b) => delete b.group); ElanDesignLayer.set(d); });
    await H.quiet(page);
    assert.equal(await page.locator('[data-elan-group-box]').count(), 0, 'no box left');
    assert.equal(await page.evaluate(() => Array.from(document.getElementById('main').children).filter((c) => /^x-[a-g]$/.test(c.getAttribute('data-elan-id') || '')).length), 7, 'the seven cards are on the page again');
    /* a group whose only card has no section: the card leaves, and the box with it */
    const gone = DESIGN(); gone.blocks = [card('x-z', 'x-nobody', 'section', 'g-lone')]; gone.order = ['brands', 'x-z', 'offers']; gone.groups = { 'g-lone': { mode: 'grid', rows: 1 } };
    await page.evaluate((x) => ElanDesignLayer.set(x), gone);
    await page.waitForTimeout(600);   // the answer "no such section" arrives from the network: nothing on the page tells when
    assert.equal(await page.locator('[data-elan-group-box]').count(), 0, 'the empty box is gone');
    assert.equal(await page.locator('[data-elan-id="x-z"]').count(), 0, 'and so is the card');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

/* Owner, 2026-12-07: «صفحات كاملة بتمرير أفقي مع نقاط ترقيم» next to the strip in «إنشاء سيكشن» and «إنشاء إعلان عطر»: a PAGER is one card to a full page, swiped sideways, and a dot under the track for every page.
   The cards stay the group's members (own block, own place in `order`); the box holds the track (the cards) and the dots; 80px above the box and under its dots like every other row. */
const PAGER = (extra) => Object.assign({
  version: 1,
  blocks: [card('x-e', 'x-p1', 'perfume', 'g-pg'), card('x-f', 'x-p2', 'perfume', 'g-pg'), card('x-g', 'x-p3', 'perfume', 'g-pg')],
  order: ['brands', 'offers', 'new', 'cats', 'x-e', 'x-f', 'x-g', 'master', 'notes', 'occ', 'soon', 'stores'],
  groups: { 'g-pg': { mode: 'pager', rows: 1, ratio: [4, 5] } }
}, extra || {});
const pager = (page) => page.evaluate(() => {
  const L = window.ElanDesignLayer, main = document.getElementById('main'), box = main.querySelector('[data-elan-group-box="g-pg"]');
  if (!box) return { exists: false };
  const track = box.querySelector(':scope > .elan-pager-track'), dots = box.querySelector(':scope > .elan-pager-dots'), t = track.getBoundingClientRect();
  const cards = Array.from(track.children).map((c) => { const r = c.getBoundingClientRect(); return { id: c.getAttribute('data-elan-id'), left: r.left - t.left, w: r.width, h: r.height }; });
  const units = Array.from(main.children).filter((c) => getComputedStyle(c).display !== 'none' && !c.classList.contains('elan-float')), i = units.indexOf(box);
  const seen = (n) => { const r = n.getBoundingClientRect(); return { top: r.top + scrollY + L.airOf(n, true), bottom: r.bottom + scrollY - L.airOf(n, false) }; };
  return {
    exists: true, boxKids: Array.from(box.children).map((c) => c.className), trackW: t.width, cards, dir: getComputedStyle(track).direction, scrollLeft: track.scrollLeft,
    dots: Array.from(dots.children).map((d) => d.getAttribute('aria-current')), dotsHidden: dots.hidden, labels: Array.from(dots.children).map((d) => d.getAttribute('aria-label')),
    mine: seen(box), prev: i > 0 ? seen(units[i - 1]) : null, next: units[i + 1] ? seen(units[i + 1]) : null, gapY: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--elan-gap-y')),
    tops: L.topNodes(main).map((n) => n.getAttribute('data-elan-id')).filter((x) => /^x-[a-g]$/.test(x || ''))
  };
});

for (const size of H.WIDTHS) {
  test('at ' + size.width + 'px a pager group is one card to a full page with a dot for every page, and a tap on a dot brings its page (owner, 7 Dec)', async () => {
    const { context, page, errors } = await openHome(size, PAGER());
    try {
      const m = await pager(page);
      m.scrollLeft = m.scrollLeft || 0;
      assert.ok(m.exists, 'the group is one box on the page');
      assert.deepEqual(m.boxKids, ['elan-pager-track', 'elan-pager-dots'], 'the box holds the track and the dots');
      assert.deepEqual(m.cards.map((c) => c.id), ['x-e', 'x-f', 'x-g'], 'the cards are in the track, in their order');
      assert.deepEqual(m.tops, ['x-e', 'x-f', 'x-g'], 'and the editor still lists them one by one');
      /* a page is as wide as the track: the card is at most 340 wide, in the middle of its page, the 4:5 the group was made with */
      m.cards.forEach((c) => {
        near(c.w, Math.min(340, m.trackW), 'the card is the page\'s width up to 340');
        near(c.h, c.w * 5 / 4, 'the shape the group was made with (4:5)');
      });
      const first = m.cards[0], second = m.cards[1];
      near(Math.abs(second.left - first.left), m.trackW, 'the next card is exactly one page away');
      near(first.left + first.w / 2, m.trackW / 2, 'a card is in the middle of its page');
      near(m.scrollLeft, 0, 'and the track starts on the first page');
      assert.deepEqual(m.dots, ['true', 'false', 'false'], 'three pages, the first one lit');
      assert.deepEqual(m.labels, ['الصفحة 1 من 3', 'الصفحة 2 من 3', 'الصفحة 3 من 3']);
      near(m.mine.top - m.prev.bottom, m.gapY, 'the room above the group');
      near(m.next.top - m.mine.bottom, m.gapY, 'the room under the dots');

      await page.click('[data-elan-group-box="g-pg"] .elan-pager-dot[data-page="2"]');
      /* the dot lights as soon as the page it is passing is the nearest one, so wait for the swipe to land (it is animated) */
      await page.waitForFunction(() => { const d = document.querySelectorAll('.elan-pager-dot'), t = document.querySelector('.elan-pager-track'); return d[2] && d[2].getAttribute('aria-current') === 'true' && Math.abs(Math.abs(t.scrollLeft) - 2 * t.clientWidth) < 2; }, null, { timeout: 5000 });
      const after = await pager(page);
      assert.deepEqual(after.dots, ['false', 'false', 'true'], 'the third dot is lit');
      assert.ok(Math.abs(Math.abs(after.scrollLeft) - 2 * after.trackW) <= 3, 'the track is on the third page: ' + after.scrollLeft + ' vs ' + 2 * after.trackW);
      assert.ok(Math.abs(after.cards[2].left + after.cards[2].w / 2 - after.trackW / 2) <= 3, 'and its card is in the middle of the track (a pixel or two off is the swipe landing on a fraction)');
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });
}

test('a pager loses a dot with the card that leaves, with one card left it has no dots, and taking the group out puts the cards back on the page', async () => {
  const d = PAGER(); d.blocks.push(card('x-z', 'x-nobody', 'perfume', 'g-pg')); d.order.splice(d.order.indexOf('x-g') + 1, 0, 'x-z');
  const { context, page, errors } = await openHome(H.WIDTHS[0], d);
  try {
    await page.waitForFunction(() => !document.querySelector('[data-elan-id="x-z"]'), null, { timeout: 5000 });
    await page.waitForFunction(() => document.querySelectorAll('.elan-pager-dot').length === 3, null, { timeout: 3000 });   // the card with no section is gone, so is its dot
    assert.equal(await page.locator('.elan-pager-dot').count(), 3);
    /* the way back: no groups, every card on the page again, no box left */
    await page.evaluate(() => { const x = JSON.parse(JSON.stringify(ElanDesignLayer.current())); delete x.groups; x.blocks.forEach((b) => delete b.group); ElanDesignLayer.set(x); });
    await H.quiet(page);
    assert.equal(await page.locator('[data-elan-group-box]').count(), 0, 'no box left');
    assert.equal(await page.evaluate(() => Array.from(document.getElementById('main').children).filter((c) => /^x-[e-g]$/.test(c.getAttribute('data-elan-id') || '')).length), 3, 'the cards are on the page again');
    /* a pager of one card has nothing to page */
    const one = PAGER(); one.blocks = [card('x-e', 'x-p1', 'perfume', 'g-pg')]; one.order = ['brands', 'x-e', 'offers'];
    await page.evaluate((x) => ElanDesignLayer.set(x), one);
    await page.waitForSelector('.elan-pager-dots', { state: 'attached', timeout: 4000 });
    assert.equal(await page.evaluate(() => document.querySelector('.elan-pager-dots').hidden), true, 'one page: the dots are not shown');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

/* Owner, 2026-12-06/11: «الكروت الأربعة (g-sections) أحيانًا بتظهر فوق بعض لما أفتح». His four section cards have no picture yet: each starts blank (hidden) until the page knows the section holds perfumes,
   then it is shown plain. The group was built only from cards that were visible at that moment, so when the page was painted before the sections were read the box was never made and the cards
   stood one under the other, full width, until something repainted the page. The grid must be there as soon as the cards are shown, however late the sections arrive. */
const BARE = () => { const d = DESIGN(); d.blocks.forEach((b) => { delete b.image; }); return d; };
for (const size of [H.WIDTHS[0], H.WIDTHS[H.WIDTHS.length - 1]]) {
  test('at ' + size.width + 'px four cards with no picture yet still end up as two rows of two, not one under the other, even when their sections arrive late', async () => {
    const { context } = await H.openContext(browser, server, size);
    await withCatalog(context);
    /* the sections are answered late, after the page has been painted with the saved design */
    await context.route('**/rest/v1/editor_sections*', async (route) => { await new Promise((r) => setTimeout(r, 700)); return route.fallback(); });
    const page = await context.newPage();
    const errors = []; H.watchErrors(page, errors);
    try {
      await page.goto(H.SITE + '/', { waitUntil: 'load' });
      await page.waitForFunction(() => window.ElanDesignLayer && ElanDesignLayer.current() !== null && typeof PERFUMES !== 'undefined' && PERFUMES.length === 3 && DATA_READY, null, { timeout: 15000 });
      await page.evaluate((d) => ElanDesignLayer.set(d), BARE());
      await page.waitForFunction(() => document.querySelectorAll('.elan-smartcard.elan-plain').length === 7, null, { timeout: 10000 });
      await H.quiet(page);
      const m = await measure(page, 'g-grid');
      assert.ok(m.exists, 'the four plain cards are one group box, not four blocks one under the other');
      assert.deepEqual(m.cards.map((c) => c.id), ['x-a', 'x-b', 'x-c', 'x-d']);
      const [a, b, c] = m.cards;
      assert.ok(Math.abs(a.top - b.top) <= 1, 'two cards in the first row');
      assert.ok(c.top > a.top, 'and the second row under it');
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });
}

/* Owner, 2026-12-12: «السكاشن الأربعة فرطت تاني بقت ورى بعض، وكذلك إعلان عطر بدل كروت بنقط». The page paints itself again whenever the catalogue finishes loading; if a visitor had already opened an inner page
   (a card, a brand, the list of everything) that repaint undid the groups and, with the home page hidden, never built them again, so he found every card one under the other when he came back through «الرئيسية». */
for (const size of [H.WIDTHS[0], H.WIDTHS[2]]) {
  test('at ' + size.width + 'px the groups survive a repaint of the page while an inner page is open, and the gaps are the same when the visitor comes back', async () => {
    const { context, page, errors } = await openHome(size);
    try {
      const before = await measure(page, 'g-grid'), beforeStrip = await measure(page, 'g-strip');
      await page.evaluate(() => go('sec|all'));
      await page.waitForSelector('#res .card');
      await page.evaluate(() => window.render());   // the catalogue arrives, the page is painted again, the home page is hidden
      const held = await page.evaluate(() => ({ boxes: Array.from(document.querySelectorAll('#main [data-elan-group-box]')).map((b) => b.getAttribute('data-elan-group-box') + ':' + b.querySelectorAll('[data-elan-id]').length), loose: Array.from(document.getElementById('main').children).filter((c) => c.getAttribute && c.getAttribute('data-elan-group')).length }));
      assert.deepEqual(held.boxes.sort(), ['g-grid:4', 'g-strip:3'], 'the groups are built again while the inner page is open');
      assert.equal(held.loose, 0, 'no card of a group is left loose on the page');
      await page.evaluate(() => { document.querySelector('#view .bc a').click(); });
      await page.waitForFunction(() => !document.body.classList.contains('inner'));
      await H.quiet(page);
      const after = await measure(page, 'g-grid'), afterStrip = await measure(page, 'g-strip');
      assert.ok(after.exists && afterStrip.exists, 'both groups are boxes on the home page');
      assert.deepEqual(after.cards.map((c) => c.id), ['x-a', 'x-b', 'x-c', 'x-d']);
      assert.deepEqual(afterStrip.cards.map((c) => c.id), ['x-e', 'x-f', 'x-g']);
      const [a, b, c] = after.cards;
      assert.ok(Math.abs(a.top - b.top) <= 1 && c.top > a.top, 'two rows of two again, not four in a column');
      near(after.mine.top - after.prev.bottom, after.gapY, 'the room above the grid is the platform\'s 80px');
      near(after.next.top - after.mine.bottom, after.gapY, 'the room under the grid');
      near(afterStrip.mine.top - afterStrip.prev.bottom, afterStrip.gapY, 'the room above the strip');
      near(afterStrip.next.top - afterStrip.mine.bottom, afterStrip.gapY, 'the room under the strip');
      near(after.mine.bottom - after.mine.top, before.mine.bottom - before.mine.top, 'the grid is as tall as before');
      near(afterStrip.mine.bottom - afterStrip.mine.top, beforeStrip.mine.bottom - beforeStrip.mine.top, 'the strip is as tall as before');
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });
}
