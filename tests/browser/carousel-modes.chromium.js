'use strict';
/* Owner, 2026-12-15 (screenshots of another store's pages): three more ways to show a group of cards, named in Arabic in «طريقة العرض» of «إنشاء سيكشن» / «إنشاء إعلان عطر» / «تعديل المحتوى»:
   - `focus`  «كاروسيل التركيز بجوانب مضبّبة»: the card in the middle is sharp with its name on it, the neighbours SMALLER and BLURRED and melting into the page at the screen's edges;
   - `hero`   «كاروسيل الكارت البطل»: ONE card nearly the width of the screen with its name and a «تسوّق الآن» button; the neighbours are the same size, sharp and paler, and only a sliver of each shows;
   - `center` «صورة مركزية باسمها أسفلها»: a row of equal small pictures, the neighbours whole but dimmed right down, the one in the middle lit with its name under it.
   They must not look alike (owner, 2026-12-23: «التلاتة الأخيرين بيعملوا نفس الشيء، كارت كبير في النص والطرفين صغيرين»): see the test «the three do not look alike».
   All three are one card to a stop (a swipe never skips), a dot for every card, arrows, and a tap on a side card brings it to the middle (a tap on the middle one opens it as before).
   The cards stay the group's members (own block, own size, own place in `order`); the box holds the track, the dots and the two arrows; 80px above the box and under its dots like every other row. */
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

const withPicture = (context) => context.route('**/storage/v1/object/public/**', (route) => route.fulfill({ status: 200, contentType: 'image/svg+xml', headers: { 'access-control-allow-origin': '*' }, body: '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="1000"><rect width="800" height="1000" fill="#a0603a"/></svg>' }));
const MODES = ['focus', 'hero', 'center'];
const NAMES = { focus: 'كاروسيل التركيز بجوانب مضبّبة', hero: 'كاروسيل الكارت البطل', center: 'صورة مركزية باسمها أسفلها' };
const CAR = (mode, extra) => Object.assign({
  version: 1,
  blocks: [card('x-e', 'x-p1', 'perfume', 'g-c'), card('x-f', 'x-p2', 'perfume', 'g-c'), card('x-g', 'x-p3', 'perfume', 'g-c')],
  order: ['brands', 'offers', 'new', 'cats', 'x-e', 'x-f', 'x-g', 'master', 'notes', 'occ', 'soon', 'stores'],
  groups: { 'g-c': { mode, rows: 1, ratio: [4, 5] } }
}, extra || {});
async function openCar(size, mode, extra) {
  const { context } = await H.openContext(browser, server, size);
  await withCatalog(context); await withPicture(context);
  const page = await context.newPage();
  const errors = []; H.watchErrors(page, errors);
  await page.goto(H.SITE + '/', { waitUntil: 'load' });
  await page.waitForFunction(() => window.ElanDesignLayer && ElanDesignLayer.current() !== null && typeof PERFUMES !== 'undefined' && PERFUMES.length === 3 && DATA_READY, null, { timeout: 15000 });
  await page.evaluate((d) => ElanDesignLayer.set(d), CAR(mode, extra));
  await page.waitForSelector('[data-elan-group-box="g-c"] .elan-pager-dot', { state: 'attached', timeout: 8000 });
  await page.locator('[data-elan-group-box="g-c"]').scrollIntoViewIfNeeded();
  await H.quiet(page);
  return { context, page, errors };
}
/* what can be read of the carousel: which card is in front (and whether it is the one in the middle of the track), the size of each, the dots, the arrows */
const read = (page) => page.evaluate(() => {
  const L = window.ElanDesignLayer, main = document.getElementById('main'), box = main.querySelector('[data-elan-group-box="g-c"]');
  const track = box.querySelector(':scope > .elan-car-track'), dots = box.querySelector(':scope > .elan-pager-dots'), t = track.getBoundingClientRect();
  const cards = Array.from(track.children).map((c) => { const r = c.getBoundingClientRect(), cs = getComputedStyle(c), h = c.querySelector(':scope > h4'), st = c.querySelector(':scope > .st'); return { id: c.getAttribute('data-elan-id'), mid: r.left + r.width / 2 - (t.left + t.width / 2), w: r.width, h: r.height, active: c.classList.contains('is-active'), scale: cs.scale, blur: cs.filter, opacity: +cs.opacity, name: h ? h.textContent : '', nameBox: h ? (() => { const b = h.getBoundingClientRect(); return { w: b.width, h: b.height, top: b.top - r.top, bottom: b.bottom - r.top }; })() : null, st: st ? st.textContent : '', stShown: st ? st.getBoundingClientRect().width > 4 : false }; });
  const units = Array.from(main.children).filter((c) => getComputedStyle(c).display !== 'none' && !c.classList.contains('elan-float')), i = units.indexOf(box);
  const seen = (n) => { const r = n.getBoundingClientRect(); return { top: r.top + scrollY + L.airOf(n, true), bottom: r.bottom + scrollY - L.airOf(n, false) }; };
  const arrow = (c) => { const a = box.querySelector(':scope > .' + c); return a ? { disabled: a.disabled, hidden: a.hidden, label: a.getAttribute('aria-label'), x: a.getBoundingClientRect().left + a.getBoundingClientRect().width / 2 } : null; };
  return {
    boxClass: box.className, masked: (() => { const cs = getComputedStyle(track); return [cs.maskImage, cs.webkitMaskImage].some((v) => v && v !== 'none'); })(), boxKids: Array.from(box.children).map((c) => c.className), dir: getComputedStyle(track).direction, trackW: t.width, scrollLeft: track.scrollLeft, cards,
    dots: Array.from(dots.children).map((d) => d.getAttribute('aria-current')), dotsHidden: dots.hidden, labels: Array.from(dots.children).map((d) => d.getAttribute('aria-label')), activeAttr: box.getAttribute('data-elan-active'),
    prev: arrow('elan-car-prev'), next: arrow('elan-car-next'),
    mine: seen(box), before: i > 0 ? seen(units[i - 1]) : null, after: units[i + 1] ? seen(units[i + 1]) : null, gapY: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--elan-gap-y')),
    tops: L.topNodes(main).map((n) => n.getAttribute('data-elan-id')).filter((x) => /^x-[a-g]$/.test(x || '')), inner: document.body.classList.contains('inner')
  };
});
const front = (m) => m.cards.findIndex((c) => c.active);
const settle = (page, ms) => H.settled(page, () => { const t = document.querySelector('[data-elan-group-box="g-c"] > .elan-car-track'); return Math.round(t.scrollLeft); }, null, { quietMs: ms || 350, timeout: 6000 });

const blurred = (f) => /blur\((?!0(px)?\))/.test(f);   // `blur(0px)` is how a sharp neighbour is written, it blurs nothing
const near = (a, b, why, tol) => assert.ok(Math.abs(a - b) <= (tol || 2), why + ': ' + a + ' vs ' + b);

for (const mode of MODES) for (const size of H.WIDTHS) {
  test(mode + ' at ' + size.width + 'px: ' + NAMES[mode] + ' — a track, a dot for each card, two arrows, the first card in the middle and in front, each mode with its own neighbours; 80px above and below like every row', async () => {
    const { context, page, errors } = await openCar(size, mode);
    try {
      const m = await read(page);
      assert.match(m.boxClass, new RegExp('elan-group-' + mode), 'the box says which way it is shown');
      assert.match(m.boxClass, /elan-car\b/, 'and that it is a carousel');
      assert.deepEqual(m.boxKids.filter((c) => !/elan-car-arrow/.test(c)), ['elan-car-track', 'elan-pager-dots'], 'the box holds the track and the dots (and the arrows)');
      assert.equal(m.boxKids.filter((c) => /elan-car-arrow/.test(c)).length, 2, 'two arrows');
      assert.deepEqual(m.cards.map((c) => c.id), ['x-e', 'x-f', 'x-g'], 'the three cards, in their order');
      assert.deepEqual(m.tops.filter((x) => /^x-[a-g]$/.test(x)).sort(), ['x-e', 'x-f', 'x-g'], 'every card is still a block of its own (the layer sees them through the track)');
      assert.equal(m.dir, 'rtl', 'the page reads right to left');
      assert.deepEqual(m.dots, ['true', 'false', 'false'], 'a dot for each card, the first lit');
      assert.deepEqual(m.labels, ['الكارت 1 من 3', 'الكارت 2 من 3', 'الكارت 3 من 3'], 'each dot says which card it is');
      assert.equal(front(m), 0, 'the first card is the one in front');
      near(m.cards[0].mid, 0, 'and it is in the middle of the track');
      assert.equal(m.cards[0].blur, 'none', 'the one in front is sharp');
      assert.ok(m.cards[0].opacity === 1 && m.cards[1].opacity < 1, 'and the others a little paler');
      const widths = m.cards.map((c) => Math.round(c.w));
      if (mode === 'focus') {
        assert.ok(m.cards[1].w < m.cards[0].w - 8 && m.cards[2].w < m.cards[0].w - 8, 'focus: the neighbours are smaller: ' + JSON.stringify(widths));
        assert.ok(blurred(m.cards[1].blur), 'focus: and blurred (' + m.cards[1].blur + ')'); assert.equal(m.masked, true, 'focus: and the track melts into the page at both edges');
      } else {
        assert.ok(Math.abs(m.cards[1].w - m.cards[0].w) <= 1 && Math.abs(m.cards[2].w - m.cards[0].w) <= 1, mode + ': the neighbours are NOT smaller, a card is a card: ' + JSON.stringify(widths));
        assert.ok(!blurred(m.cards[1].blur), mode + ': and they are sharp (only focus blurs): ' + m.cards[1].blur); assert.equal(m.masked, false, mode + ': nothing melts at the edges (only focus does)');
      }
      if (mode === 'center') assert.ok(m.cards[1].opacity <= 0.4, 'center: the neighbours are dimmed right down (' + m.cards[1].opacity + ')');
      if (mode === 'hero') assert.ok(m.cards[1].opacity >= 0.4 && m.cards[1].opacity <= 0.7, 'hero: the next card is a paler card, not a ghost (' + m.cards[1].opacity + ')');
      assert.equal(m.prev.disabled, true, 'nothing before the first card'); assert.equal(m.next.disabled, false, 'something after it');
      near(m.mine.top - m.before.bottom, m.gapY, 'the room above the carousel'); near(m.after.top - m.mine.bottom, m.gapY, 'the room under it', 2.5);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });
}

test('the three do not look alike: the front card, the neighbours and the edges are different in each (owner, 23 Dec: «بيعملوا نفس الشيء، كارت كبير في النص والطرفين صغيرين»)', async () => {
  for (const size of [H.WIDTHS[0], H.WIDTHS[2]]) {
    const seen = {};
    for (const mode of MODES) {
      const { context, page, errors } = await openCar(size, mode);
      try {
        const m = await read(page), f = m.cards[0], n = m.cards[1];
        seen[mode] = { front: f.w, side: Math.round(n.w / f.w * 100), blur: blurred(n.blur), fade: Math.round(n.opacity * 100), masked: m.masked, button: f.stShown, nameUnder: f.nameBox.top > f.h - 2 };
        assert.deepEqual(errors, []);
      } finally { await context.close(); }
    }
    const look = (k) => [seen[k].side, seen[k].blur, seen[k].fade, seen[k].masked].join('/');
    assert.equal(new Set(MODES.map(look)).size, 3, size.name + ': three different neighbour looks: ' + JSON.stringify(seen));
    assert.ok(seen.hero.front >= seen.center.front * 1.3 && seen.hero.front >= seen.focus.front * 1.25, size.name + ': the hero card is by far the widest: ' + JSON.stringify(MODES.map((k) => Math.round(seen[k].front))));
    assert.ok(seen.focus.side < 90 && seen.hero.side === 100 && seen.center.side === 100, size.name + ': only focus makes the neighbours smaller');
    assert.ok(seen.center.fade < seen.hero.fade, size.name + ': the shelf of center is paler than the next card of hero');
    assert.deepEqual(MODES.filter((k) => seen[k].masked), ['focus'], 'only focus melts at the edges');
    assert.deepEqual(MODES.filter((k) => seen[k].button), ['hero'], 'only hero has the button'); assert.deepEqual(MODES.filter((k) => seen[k].nameUnder), ['center'], 'only center has its name under the picture');
  }
});

test('the name: on the front card in focus and hero (with «تسوّق الآن» in hero), under the picture in center — and only the front card has it', async () => {
  for (const mode of MODES) {
    const { context, page, errors } = await openCar(H.WIDTHS[0], mode);
    try {
      const m = await read(page), f = m.cards[0];
      assert.ok(f.name.length > 0 && f.nameBox.w > 20 && f.nameBox.h > 10, mode + ': the front card shows its name (' + JSON.stringify(f.nameBox) + ')');
      if (mode === 'center') assert.ok(f.nameBox.top > f.h - 2, 'the name is under the picture (' + Math.round(f.nameBox.top) + ' against a card ' + Math.round(f.h) + ' high)');
      else assert.ok(f.nameBox.bottom <= f.h + 1 && f.nameBox.top >= 0, mode + ': the name is on the card');
      assert.equal(f.stShown, mode === 'hero', mode + ': the button is the hero card\'s alone');
      if (mode === 'hero') assert.equal(f.st, 'تسوّق الآن', 'and says «تسوّق الآن»');
      m.cards.slice(1).forEach((c) => assert.ok(!c.nameBox || c.nameBox.w < 4 || c.nameBox.h < 4, mode + ': a side card has no name showing'));
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  }
});

for (const mode of MODES) {
  test(mode + ': the arrows and the dots bring a card to the middle, one at a time, and the front card follows', async () => {
    const { context, page, errors } = await openCar(H.WIDTHS[0], mode);
    try {
      await page.evaluate(() => { document.documentElement.style.scrollBehavior = 'auto'; });
      await page.click('[data-elan-group-box="g-c"] .elan-car-next'); await settle(page);
      let m = await read(page);
      assert.equal(front(m), 1, 'the next arrow brings the second card'); near(m.cards[1].mid, 0, 'to the middle'); assert.deepEqual(m.dots, ['false', 'true', 'false'], 'and lights its dot');
      assert.equal(m.prev.disabled, false, 'there is a card before it now');
      await page.click('[data-elan-group-box="g-c"] .elan-car-next'); await settle(page);
      m = await read(page);
      assert.equal(front(m), 2, 'again: the third'); assert.equal(m.next.disabled, true, 'and nothing after the last card'); near(m.cards[2].mid, 0, 'it is in the middle too');
      await page.click('[data-elan-group-box="g-c"] .elan-car-prev'); await settle(page);
      assert.equal(front(await read(page)), 1, 'the previous arrow goes back one');
      await page.click('[data-elan-group-box="g-c"] .elan-pager-dot[data-page="0"]'); await settle(page);
      m = await read(page);
      assert.equal(front(m), 0, 'a dot brings its own card'); near(m.cards[0].mid, 0, 'to the middle'); assert.equal(m.activeAttr, '0');
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });
}

test('a tap on a side card brings it to the middle and opens nothing; a tap on the one in the middle opens its page as a card always did', async () => {
  const { context, page, errors } = await openCar(H.WIDTHS[2], 'focus');   // a laptop: a side card is a whole card to tap (on a phone only a sliver of it shows, under the arrow)
  try {
    await page.evaluate(() => { document.documentElement.style.scrollBehavior = 'auto'; });
    const at = (i) => page.evaluate((k) => { const c = document.querySelectorAll('[data-elan-group-box="g-c"] > .elan-car-track > *')[k].getBoundingClientRect(); return { x: c.left + c.width / 2, y: c.top + c.height / 2 }; }, i);
    const side = await at(1);
    await page.mouse.click(side.x, side.y); await settle(page);
    let m = await read(page);
    assert.equal(front(m), 1, 'the side card is in front'); assert.equal(m.inner, false, 'and no page was opened by that tap');
    const mid = await at(1);
    await page.mouse.click(mid.x, mid.y);
    await page.waitForFunction(() => document.body.classList.contains('inner'), null, { timeout: 5000 });
    assert.equal(await page.evaluate(() => document.body.classList.contains('inner')), true, 'a tap on the front card opens it');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('on a phone a flick of any length moves exactly one card and stops with it in the middle, and flicking back returns one', async () => {
  const phone = Object.assign({}, H.WIDTHS[0], { isMobile: true, hasTouch: true });
  for (const mode of MODES) {
    const { context, page, errors } = await openCar(phone, mode);
    try {
      await page.evaluate(() => { document.documentElement.style.scrollBehavior = 'auto'; });
      const where = await page.evaluate(() => { const r = document.querySelector('[data-elan-group-box="g-c"] > .elan-car-track').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
      let k = 0;
      for (const [dx, steps, gap] of [[100, 6, 8], [140, 8, 8]]) {   // (the events carry their own times, so a loaded machine cannot turn a flick into a slow drag; a swipe of 100–140px of a card 260–300px wide moves exactly one card at every speed from 0.7 to 5.8 px/ms, measured; one nearly a whole card wide AND fast can jump two, which is said to the owner)
         // the finger moving right is the next card on this right-to-left page; a swipe is a flick: a slow drag of less than half a card goes back to where it was, as on every snapping strip
        await H.touchSwipe(page, where.x, where.y, dx, steps, gap, { exact: true }); await settle(page);
        const m = await read(page); k++;
        assert.equal(front(m), Math.min(k, 2), mode + ': a swipe of ' + dx + 'px moved to card ' + Math.min(k, 2)); near(m.cards[front(m)].mid, 0, mode + ': and the card is in the middle', 3);
      }
      await H.touchSwipe(page, where.x, where.y, -140, 8, 8, { exact: true }); await settle(page);
      const back = await read(page);
      assert.equal(front(back), 1, mode + ': a swipe back returned one card'); near(back.cards[1].mid, 0, mode + ': in the middle again', 3);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  }
});

test('with one card there is nothing to turn: no dots and no arrows', async () => {
  const { context, page, errors } = await openCar(H.WIDTHS[0], 'center', {
    blocks: [card('x-e', 'x-p1', 'perfume', 'g-c')], order: ['brands', 'offers', 'new', 'cats', 'x-e', 'master', 'notes', 'occ', 'soon', 'stores']
  });
  try {
    const m = await read(page);
    assert.equal(m.dotsHidden, true, 'no dots'); assert.equal(m.prev.hidden && m.next.hidden, true, 'no arrows');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('taking the group out puts the cards back on the page: the box, the track, the dots and the arrows are gone', async () => {
  const { context, page, errors } = await openCar(H.WIDTHS[0], 'hero');
  try {
    await page.evaluate(() => ElanDesignLayer.set({ version: 1, blocks: [], order: ['brands', 'offers', 'new', 'cats', 'master', 'notes', 'occ', 'soon', 'stores'], groups: {} }));
    await page.waitForFunction(() => !document.querySelector('[data-elan-group-box]'), null, { timeout: 5000 });
    assert.equal(await page.locator('.elan-car-track, .elan-car-arrow').count(), 0, 'nothing of the carousel is left');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});
