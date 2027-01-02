'use strict';
/* Owner, 2026-12-15 (screenshots of another store's pages): three more ways to show a group of cards, named in Arabic in «طريقة العرض» of «إنشاء سيكشن» / «إنشاء إعلان عطر» / «تعديل المحتوى».
   **Measured on the owner's screenshots on 2026-12-23** (a phone 1189px wide; «هل اللي انت نفذتهم همه دول»): in the pictures the three share the idea, a big card in the middle and smaller ones at its sides,
   and differ in how big the middle one is, how small and how blurred the sides are, and how far they go behind it:
   - `focus`  «كاروسيل التركيز بجوانب مضبّبة»: the middle card is 58% of the screen (3:2), the sides .86 and BLURRED, stacked BEHIND it (only a third of each shows), the name at the bottom, centred, on every card;
   - `hero`   «كاروسيل الكارت البطل»: 74% of the screen (4:5), the sides .78 and SHARP, a short step apart so a sliver of each shows at the edge, the name at the bottom right of every card (no button);
   - `center` «صورة مركزية باسمها أسفلها»: 53% (16:9), the sides .55 and BLURRED at the very edges of the screen, the name UNDER the picture.
   All three are one card to a stop (a swipe never skips), a dot for every card, and a tap on a side card brings it to the middle (a tap on the middle one opens it as before).
   **No round arrows at the sides (owner 2026-12-23 09:36: «ألغى الاسهم اللى فى الاجناب»)**: the finger, the dots and a tap on a side card are the ways to turn; the box holds the track and the dots only.
   The cards stay the group's members (own block, own size, own place in `order`); 80px above the box and under its dots like every other row.
   **28 Dec 2026 (the owner tried the three on his phone):** the middle card is 74% of the screen in all three; the dimming of the sides of focus is .78 (it was .5, «غامق قوي قوي»); the sides of center are sharp and whole
   (the 9px blur read as a dark smudge, «ألغى التعتيم»); and the name of the card in front is UNDER its picture in all three («اسم الكارت مش مكتوب أسفل الكارت»); a swipe is not fought while the finger is down; and a card that was
   opened and come back to is still the one in front, in the middle, and opens when tapped. */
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
    if (url.hostname !== 'uvzpgctcyjjajmxgfdtf.supabase.co') return route.fallback();
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const table = url.pathname.replace('/rest/v1/', '');
    let rows = TABLES[table] || [];
    if (table === 'editor_sections') { const ref = (url.searchParams.get('element_id') || '').replace(/^eq\./, ''); rows = SECTIONS.filter((s) => s.element_id === ref).map(({ id: i, name, selection_mode, filters }) => ({ id: i, name, selection_mode, filters })); }
    if (table === 'editor_section_items') { const sid = (url.searchParams.get('section_id') || '').replace(/^eq\./, ''); const s = SECTIONS.filter((x) => x.id === sid)[0]; rows = s ? s.items.map((p) => ({ product_size_id: p })) : []; }
    return route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify(rows) });
  });
};

const PIC = 'https://uvzpgctcyjjajmxgfdtf.supabase.co/storage/v1/object/public/site-media/uploads/2026/aaaaaaaaaaaaaaaaaaaa.png';   // a card with no picture or video is empty and a visitor does not see it, so each of these carries one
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
/* what can be read of the carousel: which card is in front (and whether it is the one in the middle of the track), the size of each, the dots, and whether any arrow is left */
const read = (page) => page.evaluate(() => {
  const L = window.ElanDesignLayer, main = document.getElementById('main'), box = main.querySelector('[data-elan-group-box="g-c"]');
  const track = box.querySelector(':scope > .elan-car-track'), dots = box.querySelector(':scope > .elan-pager-dots'), t = track.getBoundingClientRect();
  const cards = Array.from(track.children).filter((c) => !c.hasAttribute('data-elan-clone')).map((c) => { const r = c.getBoundingClientRect(), cs = getComputedStyle(c), h = c.querySelector(':scope > h4'), st = c.querySelector(':scope > .st'); return { id: c.getAttribute('data-elan-id'), mid: r.left + r.width / 2 - (t.left + t.width / 2), w: r.width, h: r.height, active: c.classList.contains('is-active'), scale: cs.scale, blur: cs.filter, opacity: +cs.opacity, z: parseInt(cs.zIndex, 10) || 0, blurPx: parseFloat((cs.filter.match(/blur\(([\d.]+)px/) || [])[1]) || 0, hasName: !!(h && h.getBoundingClientRect().width > 20 && h.getBoundingClientRect().height > 10), name: h ? h.textContent : '', nameBox: h ? (() => { const b = h.getBoundingClientRect(); return { w: b.width, h: b.height, top: b.top - r.top, bottom: b.bottom - r.top, left: b.left - r.left, right: b.right - r.left }; })() : null, st: st ? st.textContent : '', stShown: st ? st.getBoundingClientRect().width > 4 : false }; });
  const units = Array.from(main.children).filter((c) => getComputedStyle(c).display !== 'none' && !c.classList.contains('elan-float')), i = units.indexOf(box);
  const seen = (n) => { const r = n.getBoundingClientRect(); return { top: r.top + scrollY + L.airOf(n, true), bottom: r.bottom + scrollY - L.airOf(n, false) }; };
  return {
    boxClass: box.className, boxKids: Array.from(box.children).map((c) => c.className), dir: getComputedStyle(track).direction, trackW: t.width, scrollLeft: track.scrollLeft, cards,
    dots: Array.from(dots.children).map((d) => d.getAttribute('aria-current')), dotsHidden: dots.hidden, labels: Array.from(dots.children).map((d) => d.getAttribute('aria-label')), activeAttr: box.getAttribute('data-elan-active'),
    arrows: box.querySelectorAll('.elan-car-arrow').length,
    mine: seen(box), before: i > 0 ? seen(units[i - 1]) : null, after: units[i + 1] ? seen(units[i + 1]) : null, gapY: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--elan-gap-y')),
    tops: L.topNodes(main).map((n) => n.getAttribute('data-elan-id')).filter((x) => /^x-[a-g]$/.test(x || '')), inner: document.body.classList.contains('inner')
  };
});
const front = (m) => m.cards.findIndex((c) => c.active);
const settle = (page, ms) => H.settled(page, () => { const t = document.querySelector('[data-elan-group-box="g-c"] > .elan-car-track'); return Math.round(t.scrollLeft); }, null, { quietMs: ms || 350, timeout: 6000 });

const blurred = (f) => /blur\((?!0(px)?\))/.test(f);   // `blur(0px)` is how a sharp neighbour is written, it blurs nothing
/* a swipe that ends on a copy of a card is put back on the real one a moment after the track is still (160ms after the finger leaves): wait for that too */
const recentred = async (page) => { await settle(page); await page.waitForFunction(() => { const a = document.querySelector('[data-elan-group-box="g-c"] > .elan-car-track > .is-active'); return !!a && !a.hasAttribute('data-elan-clone'); }, null, { timeout: 4000 }); await settle(page, 200); };
const near = (a, b, why, tol) => assert.ok(Math.abs(a - b) <= (tol || 2), why + ': ' + a + ' vs ' + b);

for (const mode of MODES) for (const size of H.WIDTHS) {
  test(mode + ' at ' + size.width + 'px: ' + NAMES[mode] + ' — a track, a dot for each card, no arrows, the first card in the middle and in front, its sides as in the screenshots of the owner; 80px above and below like every row', async () => {
    const { context, page, errors } = await openCar(size, mode);
    try {
      const m = await read(page);
      assert.match(m.boxClass, new RegExp('elan-group-' + mode), 'the box says which way it is shown');
      assert.match(m.boxClass, /elan-car\b/, 'and that it is a carousel');
      assert.deepEqual(m.boxKids, ['elan-car-track', 'elan-pager-dots'], 'the box holds the track and the dots, and nothing else');
      assert.equal(m.arrows, 0, 'no round arrows at the sides (owner 23 Dec)');
      assert.deepEqual(m.cards.map((c) => c.id), ['x-e', 'x-f', 'x-g'], 'the three cards, in their order');
      assert.deepEqual(m.tops.filter((x) => /^x-[a-g]$/.test(x)).sort(), ['x-e', 'x-f', 'x-g'], 'every card is still a block of its own (the layer sees them through the track)');
      assert.equal(m.dir, 'rtl', 'the page reads right to left');
      assert.deepEqual(m.dots, ['true', 'false', 'false'], 'a dot for each card, the first lit');
      assert.deepEqual(m.labels, ['الكارت 1 من 3', 'الكارت 2 من 3', 'الكارت 3 من 3'], 'each dot says which card it is');
      assert.equal(front(m), 0, 'the first card is the one in front');
      near(m.cards[0].mid, 0, 'and it is in the middle of the track');
      assert.equal(m.cards[0].blur, 'none', 'the one in front is sharp');
      assert.equal(m.cards[0].opacity, 1, 'and whole');
      const side = Math.round(m.cards[1].w / m.cards[0].w * 100) / 100, step = Math.round(Math.abs(m.cards[1].mid - m.cards[0].mid) / m.cards[0].w * 100) / 100;
      assert.ok(Math.abs(m.cards[2].w - m.cards[1].w) <= 1, mode + ': every card at the side has the same size');
      assert.equal(m.cards[1].opacity, 1, mode + ': and is whole, not faded (owner 28 Dec: «ألغى التعتيم»): ' + m.cards[1].opacity);
      assert.ok(m.cards[0].z > m.cards[1].z && m.cards[1].z >= m.cards[2].z, mode + ': the nearer to the middle, the nearer to the eye: ' + JSON.stringify(m.cards.map((c) => c.z)));
      const LOOK = { focus: { side: [0.82, 0.9], step: [0.8, 0.92], blurred: true }, hero: { side: [0.74, 0.82], step: [0.85, 1.0], blurred: false }, center: { side: [0.98, 1.02], step: [1.0, 1.12], blurred: false } }[mode];
      assert.ok(side >= LOOK.side[0] && side <= LOOK.side[1], mode + ': the sides are ' + LOOK.side.join('–') + ' of the middle card (' + side + ')');
      assert.ok(step >= LOOK.step[0] && step <= LOOK.step[1], mode + ': the step from one card to the next is ' + LOOK.step.join('–') + ' of its width (' + step + ')');
      assert.equal(blurred(m.cards[1].blur), LOOK.blurred, mode + ': the sides ' + (LOOK.blurred ? 'are blurred' : 'are sharp') + ' (' + m.cards[1].blur + ')');
      /* owner 25 Dec: «تعتيم الكارت اليمين والكارت الشمال» (the sides dark), 28 Dec «التعتيم غامق قوي قوي» (.78), 30 Dec «شديد قوي وغامق جدًا» (.92 with blur 5px) and 31 Dec «خفف تعتيم كروت الجانبية»:
         the sides of focus are BLURRED a little (3px) and not darkened at all; the others keep their sides' own brightness */
      const bright = parseFloat((m.cards[1].blur.match(/brightness\(([\d.]+)\)/) || [])[1] || '1');
      assert.equal(bright, 1, mode + ': the sides are not darkened at all (' + m.cards[1].blur + ')');
      if (mode === 'focus') assert.ok(m.cards[1].blurPx >= 2 && m.cards[1].blurPx <= 4, 'focus: the sides are blurred a little, 3px (' + m.cards[1].blur + ')');
      if (mode === 'center') assert.ok(Math.abs(m.cards[1].w - m.cards[0].w) <= 1, 'center: all the cards are one size, like the strips of notes and occasions (owner, 25 Dec)');
      near(m.mine.top - m.before.bottom, m.gapY, 'the room above the carousel'); near(m.after.top - m.mine.bottom, m.gapY, 'the room under it', 2.5);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });
}

test('the three have the middle card of the same size, 74% of a phone, and differ in their sides: .86 blurred, dimmed and tucked behind / .78 sharp / the same size as the middle one and sharp (owner, 23 and 25 Dec; the size and the sharpness 28 Dec)', async () => {
  for (const size of [H.WIDTHS[0], H.WIDTHS[2]]) {
    const seen = {};
    for (const mode of MODES) {
      const { context, page, errors } = await openCar(size, mode);
      try {
        const m = await read(page), f = m.cards[0], n = m.cards[1];
        seen[mode] = { front: f.w, side: n.w / f.w, step: Math.abs(n.mid - f.mid) / f.w, blur: blurred(n.blur), blurPx: n.blurPx, button: f.stShown, nameUnder: f.nameBox.top > f.h - 2 };
        assert.deepEqual(errors, []);
      } finally { await context.close(); }
    }
    assert.ok(seen.focus.side > seen.hero.side && seen.center.side > 0.98 && seen.center.side < 1.02, size.name + ': focus .86, hero .78, and center all one size (owner, 25 Dec): ' + JSON.stringify(MODES.map((k) => +seen[k].side.toFixed(2))));
    const tucked = (k) => seen[k].step - seen[k].side / 2 - 0.5 < 0;   // the inner edge of the side card is behind the middle card
    assert.deepEqual(MODES.filter(tucked), ['focus'], size.name + ': only focus tucks its sides behind the middle card, and the step of each is about a card (hero .94, center 1.04, focus .88: one swipe is one card as in the strips of Notes, owner 31 Dec): ' + JSON.stringify(MODES.map((k) => +seen[k].step.toFixed(2))));
    assert.deepEqual(MODES.filter((k) => seen[k].blur), ['focus'], size.name + ': only focus blurs its sides (owner 28 Dec: the sides of center are not dimmed)');
    assert.deepEqual(MODES.filter((k) => seen[k].button), [], 'no mode has a button'); assert.deepEqual(MODES.filter((k) => seen[k].nameUnder), ['focus', 'hero', 'center'], 'the name is under the picture in all three (owner 28 Dec)');
    const w = (k) => seen[k].front;
    assert.ok(Math.abs(w('focus') - w('hero')) <= 1 && Math.abs(w('center') - w('hero')) <= 1, size.name + ': the middle card is the same size in the three: ' + JSON.stringify(MODES.map(w)));
    if (size === H.WIDTHS[0]) MODES.forEach((k) => assert.ok(Math.abs(seen[k].front / size.width - 0.74) <= 0.02, size.name + ' ' + k + ': the middle card is 74% of the screen, the size of hero\'s (' + (seen[k].front / size.width).toFixed(3) + ')'));
  }
});

test('the name (owner 28 Dec: «اسم الكارت مش مكتوب أسفل الكارت»): UNDER the picture of the card in front, centred, on one line, in all three — a card at the side shows none, and there is no button anywhere', async () => {
  for (const mode of MODES) {
    const { context, page, errors } = await openCar(H.WIDTHS[0], mode);
    try {
      const m = await read(page), f = m.cards[0];
      assert.ok(f.name.length > 0 && f.nameBox.w > 20 && f.nameBox.h > 10, mode + ': the front card shows its name (' + JSON.stringify(f.nameBox) + ')');
      assert.ok(f.nameBox.top > f.h - 2, mode + ': the name is under the picture, not on it (' + Math.round(f.nameBox.top) + ' against a card ' + Math.round(f.h) + ' high)');
      assert.ok(Math.abs((f.nameBox.left + f.nameBox.right) / 2 - f.w / 2) <= f.w * 0.08, mode + ': the name is centred under the card');
      m.cards.slice(1).forEach((c) => assert.equal(c.hasName, false, mode + ': a side card has no name showing'));
      const r = await page.evaluate(() => { const c = document.querySelector('[data-elan-group-box="g-c"] > .elan-car-track > .is-active'), h = c.querySelector(':scope > h4'), t = c.parentNode, hb = h.getBoundingClientRect(), tb = t.getBoundingClientRect(); return { lines: Math.round(hb.height / parseFloat(getComputedStyle(h).lineHeight)), inTrack: hb.bottom <= tb.bottom + 0.5, scrolls: t.scrollHeight > t.clientHeight + 1 }; });
      assert.ok(r.lines === 1 && r.inTrack && !r.scrolls, mode + ': one line, inside the room the track leaves, and the track does not scroll up and down: ' + JSON.stringify(r));
      assert.equal(f.stShown, false, mode + ': no button on any card (the hero\'s «تسوّق الآن» is deleted)');
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  }
});

for (const mode of MODES) test(mode + ': a card the owner gave a size still shows its name under the picture (it was clipped away on the owner\'s phone: center 24 Dec, then focus and hero 30 Dec, when the live site showed no name under them)', async () => {
  const { context, page, errors } = await openCar(H.WIDTHS[0], mode, { edits: { all: { 'x-e': { w: 340, h: 510 }, 'x-f': { w: 340, h: 510 }, 'x-g': { w: 340, h: 510 } } } });
  try {
    await page.waitForFunction(() => { const c = document.querySelector('[data-elan-group-box="g-c"] .is-active'); return c && c.getBoundingClientRect().height / c.getBoundingClientRect().width > 1.4; }, null, { timeout: 5000 });
    await H.quiet(page);
    const r = await page.evaluate(() => {
      const c = document.querySelector('[data-elan-group-box="g-c"] .is-active'), h = c.querySelector(':scope > h4'), b = h.getBoundingClientRect(), k = c.getBoundingClientRect();
      const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
      return { overflow: getComputedStyle(c).overflow, under: b.top >= k.bottom - 1, cardH: Math.round(k.height), ratio: +(k.height / k.width).toFixed(2), seen: !!hit && (hit === h || h.contains(hit)), name: h.textContent };
    });
    assert.ok(r.ratio > 1.4 && r.ratio < 1.6, 'the card has the shape the owner gave it (2:3): ' + JSON.stringify(r));
    assert.notEqual(r.overflow, 'hidden', 'the card does not clip what is written under its picture: ' + JSON.stringify(r));
    assert.ok(r.under && r.seen, 'the name is under the picture and nothing hides it: ' + JSON.stringify(r));
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

for (const mode of MODES) {
  test(mode + ': the dots bring a card to the middle, and the front card follows', async () => {
    const { context, page, errors } = await openCar(H.WIDTHS[0], mode);
    try {
      await page.evaluate(() => { document.documentElement.style.scrollBehavior = 'auto'; });
      await page.click('[data-elan-group-box="g-c"] .elan-pager-dot[data-page="2"]'); await settle(page);
      let m = await read(page);
      assert.equal(front(m), 2, 'a dot brings its own card'); near(m.cards[2].mid, 0, 'to the middle'); assert.deepEqual(m.dots, ['false', 'false', 'true'], 'and lights itself'); assert.equal(m.activeAttr, '2');
      await page.click('[data-elan-group-box="g-c"] .elan-pager-dot[data-page="0"]'); await settle(page);
      m = await read(page);
      assert.equal(front(m), 0, 'and back to the first'); near(m.cards[0].mid, 0, 'in the middle'); assert.equal(m.activeAttr, '0');
      assert.equal(m.arrows, 0, 'still no arrows');
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });
}

test('a tap on a side card brings it to the middle and opens nothing; a tap on the one in the middle opens its page as a card always did', async () => {
  const { context, page, errors } = await openCar(H.WIDTHS[2], 'focus');   // a laptop: a side card is a whole card to tap (on a phone only a sliver of it shows)
  try {
    await page.evaluate(() => { document.documentElement.style.scrollBehavior = 'auto'; });
    /* the point of card k that is not under the card in front: the middle of the part of it that shows (in focus the side cards are tucked behind the middle one, so their own centre is under it) */
    const at = (i) => page.evaluate((k) => { const all = document.querySelectorAll('[data-elan-group-box="g-c"] > .elan-car-track > :not([data-elan-clone])'), n = all[k], c = n.getBoundingClientRect(), f = document.querySelector('[data-elan-group-box="g-c"] > .elan-car-track > .is-active').getBoundingClientRect(), left = c.left + c.width / 2 < f.left + f.width / 2; return { x: n.classList.contains('is-active') ? c.left + c.width / 2 : (left ? (c.left + f.left) / 2 : (c.right + f.right) / 2), y: c.top + c.height / 2 }; }, i);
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
      /* the loop (owner, 25 Dec): past the last card comes the first again, and before the first the last, with no stop and no blank beside the front card */
      await H.touchSwipe(page, where.x, where.y, 140, 8, 8, { exact: true }); await recentred(page);
      await H.touchSwipe(page, where.x, where.y, 140, 8, 8, { exact: true }); await recentred(page);
      const wrapped = await read(page);
      assert.equal(front(wrapped), 0, mode + ': after the last card the first one comes again'); near(wrapped.cards[0].mid, 0, mode + ': in the middle', 3);
      assert.deepEqual(wrapped.dots, ['true', 'false', 'false'], mode + ': and its dot is the lit one');
      await H.touchSwipe(page, where.x, where.y, -140, 8, 8, { exact: true }); await recentred(page);
      const before = await read(page);
      assert.equal(front(before), 2, mode + ': and before the first card comes the last one'); near(before.cards[2].mid, 0, mode + ': in the middle', 3);
      const room = await page.evaluate(() => { const t = document.querySelector('[data-elan-group-box="g-c"] > .elan-car-track'), a = t.querySelector(':scope > .is-active'), tr = t.getBoundingClientRect(), r = a.getBoundingClientRect(); const side = Array.from(t.children).filter((x) => x !== a).map((x) => x.getBoundingClientRect()).filter((x) => x.right > tr.left && x.left < tr.right); return { left: side.some((x) => x.left + x.width / 2 < r.left), right: side.some((x) => x.left + x.width / 2 > r.right) }; });
      assert.deepEqual(room, { left: true, right: true }, mode + ': there is a card on each side of the one in front, never a blank');
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  }
});

/* Owner, 2 Jan 2027: «سحب كروت التصميم الأول والثاني سيئة… الكارت لما تسحبه ويجي الدور على اللي في النص بياخد وقت طويل جدًا». The card in front used to be settled only after the track had stopped and 90ms more
   (measured with the processor slowed 4×: the new card reached its full size 800ms after the finger left, 330ms after the track had stopped); it takes the front the moment it crosses the middle, while the track
   is still gliding, and the jump back off a copy (which follows a swipe that ended on one) moves the front to the real card in the same instant, so the card does not blink. Read from the frames of the page itself,
   so it does not depend on how fast the machine is: what is asserted is the ORDER (the front moves before the track is at rest), not a number of milliseconds. */
test('the card that crosses the middle takes the front while the track is still gliding, and the jump back off a copy does not make it blink (owner, 2 Jan 2027)', async () => {
  const phone = Object.assign({}, H.WIDTHS[0], { isMobile: true, hasTouch: true });
  for (const mode of MODES) {
    const { context, page, errors } = await openCar(phone, mode);
    try {
      await page.evaluate(() => { document.documentElement.style.scrollBehavior = 'auto'; });
      const where = await page.evaluate(() => { const r = document.querySelector('[data-elan-group-box="g-c"] > .elan-car-track').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
      /* first a swipe back from the first card (it lands on the copy of the last one, and the track is put back afterwards), then one forward from the last (onto the copy of the first) */
      for (const [dx, want] of [[-140, 2], [140, 0]]) {
        await page.evaluate(() => {
          const t = document.querySelector('[data-elan-group-box="g-c"] > .elan-car-track'), rec = window.__glide = { frames: [], stop: false };
          const n = () => t.children.length / 3;
          const loop = () => {
            const kids = Array.from(t.children), a = kids.findIndex((k) => k.classList.contains('is-active')), s = a < 0 ? 1 : parseFloat(getComputedStyle(kids[a]).scale);
            rec.frames.push({ t: performance.now(), sl: t.scrollLeft, front: a < 0 ? -1 : a % n(), sc: isNaN(s) ? 1 : s });
            if (!rec.stop) requestAnimationFrame(loop);
          };
          requestAnimationFrame(loop);
        });
        await H.touchSwipe(page, where.x, where.y, dx, 8, 8, { exact: true });
        await page.waitForTimeout(1300);
        const f = await page.evaluate(() => { window.__glide.stop = true; return window.__glide.frames; });
        const at0 = f[0].front, move = f.findIndex((x) => x.front !== at0 && x.front >= 0);
        assert.ok(move > 0, mode + ': the card in front changed (from ' + at0 + ')');
        assert.equal(f[move].front, want, mode + ': to the card the swipe was for');
        let rest = -1; for (let k = move; k + 5 < f.length; k++) if (f.slice(k, k + 6).every((x) => Math.abs(x.sl - f[k].sl) < 0.3)) { rest = k; break; }
        assert.ok(rest > move, mode + ': the track came to rest after that');
        assert.ok(f[rest].t - f[move].t >= 60, mode + ': the card took the front while the track was still gliding, not after it had stopped (' + Math.round(f[rest].t - f[move].t) + 'ms before the rest)');
        /* once it is at its full size it stays so through the jump back onto the real card */
        const full = f.findIndex((x, k) => k >= move && x.sc >= 0.995);
        assert.ok(full >= 0, mode + ': the card in front reached its full size');
        const dip = f.slice(full).filter((x) => x.sc < 0.995 || x.front < 0);
        assert.deepEqual(dip, [], mode + ': and never shrank again (no blink when the track is put back off a copy)');
      }
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  }
});

test('the loop: the cards stand three times in the track, the copies are for the eye only, and the editor shows the cards once (owner, 25 Dec)', async () => {
  const { context, page, errors } = await openCar(H.WIDTHS[0], 'hero');
  try {
    const r = await page.evaluate(() => {
      const t = document.querySelector('[data-elan-group-box="g-c"] > .elan-car-track'), kids = Array.from(t.children), real = kids.filter((c) => !c.hasAttribute('data-elan-clone')), twins = kids.filter((c) => c.hasAttribute('data-elan-clone'));
      return { all: kids.length, real: real.length, twins: twins.length, order: kids.map((c) => c.hasAttribute('data-elan-clone') ? 'c' : 'o').join(''), hidden: twins.every((c) => c.getAttribute('aria-hidden') === 'true'),
        identity: twins.some((c) => c.hasAttribute('data-elan-id') || c.querySelector('[data-elan-id]')), names: twins.map((c) => c.querySelector('h4').textContent), own: real.map((c) => c.querySelector('h4').textContent), go: twins.map((c) => c.getAttribute('data-go')), ownGo: real.map((c) => c.getAttribute('data-go')),
        bg: twins.map((c) => c.style.backgroundImage), ownBg: real.map((c) => c.style.backgroundImage), ids: document.querySelectorAll('#main [data-elan-id^="x-"]').length };
    });
    assert.equal(r.order, 'cccoooccc', 'a copy of the set before the real cards and one after: ' + r.order);
    assert.equal(r.hidden, true, 'a copy is hidden from a screen reader'); assert.equal(r.identity, false, 'and has no identity of the editor, so nothing paints or lists it as an element');
    assert.deepEqual(r.names, r.own.concat(r.own), 'each copy says the name of its original'); assert.deepEqual(r.go, r.ownGo.concat(r.ownGo), 'and opens the same page');
    assert.deepEqual(r.bg, r.ownBg.concat(r.ownBg), 'and has its original\'s picture'); assert.equal(r.ids, 3, 'the page has still only its three cards as elements');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
  /* in the editor the cards are there once (nothing to scroll past, nothing to edit twice) */
  const ed = await H.openContext(browser, server, H.WIDTHS[0]);
  try {
    await withCatalog(ed.context); await withPicture(ed.context);
    const page2 = await ed.context.newPage();
    await page2.goto(H.SITE + '/', { waitUntil: 'load' });
    await page2.waitForFunction(() => window.ElanDesignLayer && ElanDesignLayer.current() !== null && typeof PERFUMES !== 'undefined' && PERFUMES.length === 3 && DATA_READY, null, { timeout: 15000 });
    await page2.evaluate(() => document.documentElement.classList.add('elan-editing'));
    await page2.evaluate((d) => ElanDesignLayer.set(d, { editing: true }), CAR('hero'));
    await page2.waitForSelector('[data-elan-group-box="g-c"] .elan-pager-dot', { state: 'attached', timeout: 8000 });
    assert.equal(await page2.evaluate(() => document.querySelector('[data-elan-group-box="g-c"] > .elan-car-track').children.length), 3, 'the editor shows the three cards once');
  } finally { await ed.context.close(); }
});

test('with one card there is nothing to turn: no dots', async () => {
  const { context, page, errors } = await openCar(H.WIDTHS[0], 'center', {
    blocks: [card('x-e', 'x-p1', 'perfume', 'g-c')], order: ['brands', 'offers', 'new', 'cats', 'x-e', 'master', 'notes', 'occ', 'soon', 'stores']
  });
  try {
    const m = await read(page);
    assert.equal(m.dotsHidden, true, 'no dots'); assert.equal(m.arrows, 0, 'and no arrows');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('taking the group out puts the cards back on the page: the box, the track and the dots are gone', async () => {
  const { context, page, errors } = await openCar(H.WIDTHS[0], 'hero');
  try {
    await page.evaluate(() => ElanDesignLayer.set({ version: 1, blocks: [], order: ['brands', 'offers', 'new', 'cats', 'master', 'notes', 'occ', 'soon', 'stores'], groups: {} }));
    await page.waitForFunction(() => !document.querySelector('[data-elan-group-box]'), null, { timeout: 5000 });
    assert.equal(await page.locator('.elan-car-track, .elan-car-arrow').count(), 0, 'nothing of the carousel is left');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

/* «الزجاجة خارجة من الإطار» (owner, 27 Dec 2026, from his screenshot of a reference site): in the `center` carousel a PNG with a transparent margin, the bottle drawn rising above the photo's frame, shows as it was
   drawn. The card with a picture is only that picture: no white behind it, no ring or shadow round its box, no clipping; what is transparent in the PNG is the page. A card with no picture keeps its white panel.
   The picture here is made up: transparent all over but a green frame (the lower two thirds) and a red bottle that starts well ABOVE the frame and goes down into it. */
const BOTTLE_PNG = png(400, 500, (x, y) => {
  if (x >= 160 && x < 240 && y >= 20 && y < 300) return [200, 30, 30, 255];      // the bottle, from 4% to 60% of the height
  if (x >= 20 && x < 380 && y >= 150 && y < 480) return [0, 160, 80, 255];       // the frame, from 30% of the height down
  return [0, 0, 0, 0];
});
test('a transparent PNG in the centre carousel shows as drawn: the bottle rises above its frame over the page, with no white box behind it (owner, 27 Dec)', async () => {
  const { context } = await H.openContext(browser, server, H.WIDTHS[0]);
  await withCatalog(context);
  await context.route('**/storage/v1/object/public/**', (route) => route.fulfill({ status: 200, contentType: 'image/png', headers: { 'access-control-allow-origin': '*' }, body: BOTTLE_PNG }));
  const page = await context.newPage();
  try {
    await page.goto(H.SITE + '/', { waitUntil: 'load' });
    await page.waitForFunction(() => window.ElanDesignLayer && ElanDesignLayer.current() !== null && typeof PERFUMES !== 'undefined' && PERFUMES.length === 3 && DATA_READY, null, { timeout: 15000 });
    const bare = Object.assign(card('x-g', 'x-p3', 'perfume', 'g-c'), { image: undefined }); delete bare.image;
    await page.evaluate((d) => ElanDesignLayer.set(d), CAR('center', { blocks: [card('x-e', 'x-p1', 'perfume', 'g-c'), card('x-f', 'x-p2', 'perfume', 'g-c'), bare] }));
    await page.waitForSelector('[data-elan-group-box="g-c"] .elan-pager-dot', { state: 'attached', timeout: 8000 });
    /* (not a locator: the page may rebuild the group box once more while the cards are joining it, and a locator waiting on the old box fails with «not attached to the DOM») */
    await page.evaluate(() => document.querySelector('[data-elan-group-box="g-c"]').scrollIntoView({ block: 'center' }));
    await page.waitForFunction(() => { const a = document.querySelector('[data-elan-group-box="g-c"] .elan-smartcard.is-active'); return a && /storage/.test(getComputedStyle(a).backgroundImage); }, null, { timeout: 10000 });
    await H.quiet(page);
    const f = await page.evaluate(() => {
      const box = document.querySelector('[data-elan-group-box="g-c"]'), a = box.querySelector('.elan-smartcard.is-active'), cs = getComputedStyle(a), r = a.getBoundingClientRect();
      const plain = Array.from(box.querySelectorAll('.elan-car-track > .elan-smartcard:not([data-elan-clone])')).filter((c) => c.classList.contains('elan-plain')).map((c) => getComputedStyle(c).backgroundColor);
      return { bg: cs.backgroundColor, shadow: cs.boxShadow, overflow: cs.overflow, size: cs.backgroundSize, rect: { l: r.left, t: r.top, w: r.width, h: r.height }, plain, vw: innerWidth };
    });
    assert.equal(f.bg, 'rgba(0, 0, 0, 0)', 'no white behind the picture: ' + f.bg); assert.equal(f.shadow, 'none', 'no ring or shadow round the box'); assert.equal(f.overflow, 'visible', 'nothing is clipped');
    assert.equal(f.size, '100% 100%', 'the picture fills the card, as every picture does');
    assert.ok(f.plain.length >= 1 && f.plain.every((c) => c === 'rgb(255, 255, 255)'), 'a card with no picture keeps its white panel: ' + JSON.stringify(f.plain));
    /* what is DRAWN: the page above the card, the transparent corner of the card, the bottle above the frame, the frame */
    const clip = { x: Math.max(0, Math.floor(f.rect.l - 4)), y: Math.max(0, Math.floor(f.rect.t - 14)), width: Math.ceil(f.rect.w + 8), height: Math.ceil(f.rect.h + 20) };
    const shot = (await page.screenshot({ clip })).toString('base64');
    const px = await page.evaluate(async ({ b64, rect, clip: c }) => {
      const im = new Image(); im.src = 'data:image/png;base64,' + b64; await im.decode();
      const cv = document.createElement('canvas'); cv.width = im.width; cv.height = im.height; const x = cv.getContext('2d'); x.drawImage(im, 0, 0);
      const sc = im.width / c.width, at = (fx, fy) => Array.from(x.getImageData(Math.round((rect.l - c.x + fx * rect.w) * sc), Math.round((rect.t - c.y + fy * rect.h) * sc), 1, 1).data).slice(0, 3);
      return { above: at(0.5, -0.02), corner: at(0.05, 0.05), bottle: at(0.5, 0.12), frame: at(0.15, 0.7) };
    }, { b64: shot, rect: f.rect, clip });
    const near = (a, b, d) => a.every((v, i) => Math.abs(v - b[i]) <= (d || 6));
    assert.ok(near(px.corner, px.above), 'the transparent corner of the card is the page itself (not white, not a box): corner ' + px.corner + ', page ' + px.above);
    assert.ok(near(px.bottle, [200, 30, 30], 14), 'the bottle is drawn ABOVE the frame, over the page: ' + px.bottle);
    assert.ok(near(px.frame, [0, 160, 80], 14), 'and the frame below it: ' + px.frame);
  } finally { await context.close(); }
});

test('a drag of a card and a quarter is followed by the track as far as the finger goes and then glides on in the same direction to a card in the middle, never back (owner 28, 30 and 31 Dec: «عند سحب الكارت بيمرر الكروت ويرجع الكارت اللي عليه دور الظهور», «خليها زي النوتات»)', async () => {
  const phone = Object.assign({}, H.WIDTHS[0], { isMobile: true, hasTouch: true });
  for (const mode of MODES) {
    const { context, page, errors } = await openCar(phone, mode);
    try {
      await page.evaluate(() => { document.documentElement.style.scrollBehavior = 'auto'; });
      const where = await page.evaluate(() => {
        const t = document.querySelector('[data-elan-group-box="g-c"] > .elan-car-track'), r = t.getBoundingClientRect(), cs = Array.from(t.children).filter((c) => c.getBoundingClientRect().width > 0);
        const mid = (n) => n.getBoundingClientRect().left + n.getBoundingClientRect().width / 2, a = t.querySelector(':scope > .is-active'), at = cs.indexOf(a);
        window.__rec = []; window.__up = false; window.__writes = 0;
        t.addEventListener('scroll', () => window.__rec.push([t.scrollLeft, window.__up]), { passive: true });
        t.addEventListener('touchend', () => { window.__up = true; }, { passive: true });
        const st = t.scrollTo; t.scrollTo = function () { window.__writes++; return st.apply(this, arguments); };   // the page does not pull the scroll position itself while the finger is down (it is what shook the cards)
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, step: Math.abs(mid(cs[at + 1]) - mid(a)), setW: r.width };
      });
      const drag = Math.round(where.step * 1.25);
      await H.touchSwipe(page, where.x, where.y, drag, 26, 14, { exact: true });
      await recentred(page);
      const rec = await page.evaluate(() => window.__rec), writes = await page.evaluate(() => window.__writes);
      /* the loop puts the track back by a whole set of cards with an instant jump once it has stopped: that one is not a movement of the finger or of the glide */
      const moves = []; for (let i = 1; i < rec.length; i++) { const d = rec[i][0] - rec[i - 1][0]; if (Math.abs(d) < where.step * 2.2 && Math.abs(d) > 0.4) moves.push([d, rec[i][1]]); }
      const sign = Math.sign(moves[0][0]), against = moves.filter(([d]) => Math.sign(d) !== sign).length;
      const fingerMoved = moves.filter(([, up]) => !up).reduce((a, [d]) => a + Math.abs(d), 0), total = moves.reduce((a, [d]) => a + d * sign, 0);
      assert.ok(fingerMoved > where.step * 1.1, mode + ': the track went along with the finger past the next card (' + Math.round(fingerMoved) + 'px of a step of ' + Math.round(where.step) + ')');
      assert.ok(against <= 1, mode + ': and never stepped back against the finger or the glide (' + against + ' reversals in ' + moves.length + ' moves)');
      assert.ok(total > where.step * 0.9 && total < where.step * 2.1, mode + ': it came to rest one or two cards on in the direction of the swipe (' + Math.round(total / where.step * 100) / 100 + ' steps)');
      assert.equal(writes, 0, mode + ': and the page wrote no scroll position of its own while the finger moved (' + writes + ')');
      const m = await read(page);
      near(m.cards[front(m)].mid, 0, mode + ': the card in front is in the middle', 3);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  }
});

test('a card that was opened is still the one in front, in the middle, and opens when tapped, after coming back to the home page (owner 28 Dec: «الكروت كلها مقاس واحد ونفس الكارت لا يقبل الضغط والفتح»)', async () => {
  const phone = Object.assign({}, H.WIDTHS[0], { isMobile: true, hasTouch: true });
  for (const mode of MODES) for (const back of ['browser', 'crumb', 'repainted', 'scrolled-hidden']) {
    const { context, page, errors } = await openCar(phone, mode);
    try {
      await page.evaluate(() => { document.documentElement.style.scrollBehavior = 'auto'; });
      const where = await page.evaluate(() => { const r = document.querySelector('[data-elan-group-box="g-c"] > .elan-car-track').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
      await H.touchSwipe(page, where.x, where.y, 140, 8, 8, { exact: true }); await settle(page);
      const m0 = await read(page); assert.equal(front(m0), 1, mode + ': the second card is in front before it is opened');
      await page.mouse.click(where.x, where.y);
      await page.waitForFunction(() => document.body.classList.contains('inner'), null, { timeout: 5000 });
      if (back === 'repainted') await page.evaluate(() => ElanDesignLayer.apply());   // the page painted again under the open page (the catalogue finishing a reload, say): its carousels are built while hidden
      /* a swipe that ended a moment before the tap: the track's own timers (the loop's put-back, the dots' paint) run while the home is hidden and every card measures 0; the first card (a copy of it, far off) used to take the front */
      if (back === 'scrolled-hidden') { await page.evaluate(() => { const t = document.querySelector('[data-elan-group-box="g-c"] > .elan-car-track'); t.dispatchEvent(new Event('scroll')); }); await page.waitForTimeout(450); }
      if (back === 'browser') await page.goBack(); else await page.click('[data-bc="0"]');
      await page.waitForFunction(() => !document.body.classList.contains('inner'), null, { timeout: 5000 });
      await H.quiet(page);
      await page.waitForFunction(() => { const a = document.querySelector('[data-elan-group-box="g-c"] > .elan-car-track > .is-active'); return !!a && a.getBoundingClientRect().width > 0; }, null, { timeout: 4000 });
      await settle(page, 250);
      const m = await read(page);
      const tag = mode + ' / back by the ' + back + ': ';
      assert.equal(front(m), 1, tag + 'the card that was opened is the one in front again');
      near(m.cards[1].mid, 0, tag + 'in the middle', 3);
      assert.equal(m.cards.filter((c) => c.active).length, 1, tag + 'and it is the only one');
      if (mode !== 'center') assert.ok(m.cards[0].w < m.cards[1].w - 5, tag + 'the cards at its sides are smaller than it, as before (' + m.cards.map((c) => Math.round(c.w)) + ')');
      assert.deepEqual(m.dots, ['false', 'true', 'false'], tag + 'its dot is the lit one');
      const at = await page.evaluate(() => { const r = document.querySelector('[data-elan-group-box="g-c"] > .elan-car-track > .is-active').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
      await page.mouse.click(at.x, at.y);
      await page.waitForFunction(() => document.body.classList.contains('inner'), null, { timeout: 5000 });
      assert.deepEqual(errors, [], tag + 'no errors');
    } finally { await context.close(); }
  }
});
