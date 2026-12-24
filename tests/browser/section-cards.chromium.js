'use strict';
/* Owner, 2026-11-28: «إنشاء سيكشن» and «إنشاء كارت عطر» in the editor used to drop the perfumes straight onto the page. They make a CARD now:
   - the card of a section holds its perfumes: pressing it opens the page of that section (الرئيسية › the section's name) with its perfumes;
   - the card of a perfume is ONE perfume: pressing it is pressing the perfume's card, it opens that perfume's page;
   - the owner chooses the card's size and puts a picture or a video on it (a banner's own fields, `image` / `video` on the block); the picture or video fills the frame whole (the 21 Nov decision),
     and the card is only that picture: nothing is written on its face for a visitor or in the editor (owner, 2026-12-02), its words stay for a screen reader; with neither yet it is a plain white card with its name when it holds something (owner, 2026-12-04), and blank until that is known.
   Built here as a design of our own, so nothing depends on what the owner saved or on the sizes he picked. */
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
/* the sections the cards point to (what editor_sections / editor_section_items answer) */
const SECTIONS = [
  { id: id(901), element_id: 'x-sec01', name: 'عروض الأسبوع', selection_mode: 'manual', filters: {}, items: [SZ.A, SZ.B] },
  { id: id(902), element_id: 'x-per01', name: 'عطر ألف', selection_mode: 'manual', filters: {}, items: [SZ.A] },
  { id: id(903), element_id: 'x-per02', name: 'عطر غير موجود', selection_mode: 'manual', filters: {}, items: [id(999)] },
  { id: id(904), element_id: 'x-str01', name: 'سيكشن قديم', selection_mode: 'manual', filters: {}, items: [SZ.C] }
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

const PIC = 'https://uvzpgctcyjjajmxgfdtf.supabase.co/storage/v1/object/public/site-media/uploads/2026/aaaaaaaaaaaaaaaaaaaa.png';
const MOV = 'https://uvzpgctcyjjajmxgfdtf.supabase.co/storage/v1/object/public/site-media/uploads/2026/bbbbbbbbbbbbbbbbbbbb.mp4';
const blocks = (extra) => Object.assign({
  version: 1,
  blocks: [
    { id: 'x-card1', type: 'smart', ref: 'x-sec01', kind: 'section', image: PIC, style: { align: 'center', size: 'md' } },
    { id: 'x-card2', type: 'smart', ref: 'x-per01', kind: 'perfume', image: PIC, style: { align: 'center', size: 'md' } },
    { id: 'x-card3', type: 'smart', ref: 'x-per02', kind: 'perfume', image: PIC, style: { align: 'center', size: 'md' } },
    { id: 'x-strip', type: 'smart', ref: 'x-str01', style: { align: 'center', size: 'md' } }
  ],
  order: ['x-card1', 'x-card2', 'x-card3', 'x-strip'],
  edits: { all: {} }
}, extra || {});

async function openHome(size, design) {
  const { context } = await H.openContext(browser, server, size);
  await withCatalog(context);
  const page = await context.newPage();
  const errors = []; H.watchErrors(page, errors);
  await page.goto(H.SITE + '/', { waitUntil: 'load' });
  await page.waitForFunction(() => window.ElanDesignLayer && ElanDesignLayer.current() !== null && typeof PERFUMES !== 'undefined' && PERFUMES.length === 3 && DATA_READY, null, { timeout: 15000 });
  await page.evaluate((d) => ElanDesignLayer.set(d), design || blocks());
  await page.waitForFunction(() => document.querySelector('.elan-smartcard h4') && document.querySelector('.elan-smartcard h4').textContent !== '', null, { timeout: 8000 });
  await H.quiet(page);
  return { context, page, errors };
}
const trail = (page) => page.evaluate(() => Array.from(document.querySelectorAll('#view .bc a, #view .bc b')).map((e) => e.textContent.trim()));
const frame = (page, sel) => page.evaluate((s) => { const r = document.querySelector(s).getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; }, sel);

/* Owner, 2026-12-18: a perfume opened from the page of a section's card adds only its name (الرئيسية › the section › the perfume, with no «كل العطور» step), and the section in the trail is the same page again, with its perfumes
   (they come late, from the catalog: the page is filled before it is shown again). */
for (const size of [H.WIDTHS[0], H.WIDTHS[2]]) {
  test('at ' + size.width + 'px a perfume of the page of a section\'s card is الرئيسية › the section › the perfume, and the section comes back with its perfumes', async () => {
    const { context, page, errors } = await openHome(size);
    try {
      await page.evaluate(() => { document.documentElement.style.scrollBehavior = 'auto'; document.querySelector('.elan-smartcard[data-elan-kind="section"]').scrollIntoView({ block: 'center' }); });
      await page.click('.elan-smartcard[data-elan-kind="section"]');
      await page.waitForFunction(() => document.querySelectorAll('#view .section-perfume-grid .card').length === 2, null, { timeout: 4000 });
      const name = await page.evaluate(() => document.querySelector('#view .section-perfume-grid .card h4').textContent.trim());
      await page.click('#view .section-perfume-grid .card');
      await page.waitForFunction(() => document.querySelectorAll('#view .bc a, #view .bc b').length === 3, null, { timeout: 4000 });
      assert.deepEqual(await trail(page), ['الرئيسية', 'عروض الأسبوع', name], 'no «كل العطور» step in between');
      await page.click('#view .bc a[data-bc="1"]');
      await page.waitForFunction(() => document.querySelectorAll('#view .section-perfume-grid .card').length === 2, null, { timeout: 4000 });
      assert.deepEqual(await trail(page), ['الرئيسية', 'عروض الأسبوع']);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });
}

for (const size of [H.WIDTHS[0], H.WIDTHS[2]]) {
  test('at ' + size.width + 'px «إنشاء سيكشن» is a card (340 wide, 4:3 until the owner picks a size) that opens the page of its perfumes', async () => {
    const { context, page, errors } = await openHome(size);
    try {
      const card = await page.evaluate(() => { const c = document.querySelector('.elan-smartcard[data-elan-kind="section"]'); return { text: c.querySelector('h4').textContent, go: c.dataset.go, grid: !!c.querySelector('.section-perfume-grid'), sub: (c.querySelector('small') || {}).textContent || '' }; });
      assert.equal(card.text, 'عروض الأسبوع'); assert.equal(card.go, 'sx|x-sec01'); assert.equal(card.grid, false, 'the perfumes are not dropped on the page');
      assert.equal(card.sub, '2', 'it says how many perfumes it holds');
      const f = await frame(page, '.elan-smartcard[data-elan-kind="section"]');
      assert.ok(f.w <= 340 && f.w > 200 && Math.abs(f.w / f.h - 4 / 3) < 0.03, 'a 4:3 card: ' + JSON.stringify(f));
      await page.evaluate(() => { document.documentElement.style.scrollBehavior = 'auto'; document.querySelector('.elan-smartcard[data-elan-kind="section"]').scrollIntoView({ block: 'center' }); });
      await page.click('.elan-smartcard[data-elan-kind="section"]');
      await page.waitForFunction(() => document.body.classList.contains('inner'), null, { timeout: 4000 });
      assert.deepEqual(await trail(page), ['الرئيسية', 'عروض الأسبوع'], 'the trail names the section');
      await page.waitForFunction(() => document.querySelectorAll('#view .section-perfume-grid .card').length === 2, null, { timeout: 4000 });
      const names = await page.evaluate(() => Array.from(document.querySelectorAll('#view .section-perfume-grid .card h4')).map((h) => h.textContent.trim()));
      assert.ok(names.some((n) => /عطر ألف/.test(n)) && names.some((n) => /عطر باء/.test(n)) && names.length === 2, 'its perfumes, and only them: ' + names.join('|'));
      await page.click('#view .bc a[data-bc="0"]');
      await page.waitForFunction(() => !document.body.classList.contains('inner'), null, { timeout: 4000 });
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  test('at ' + size.width + 'px «إنشاء كارت عطر» is one perfume as a card; pressing it opens that perfume\'s page, as pressing a perfume card does', async () => {
    const { context, page, errors } = await openHome(size);
    try {
      const go = await page.evaluate(() => document.querySelector('.elan-smartcard[data-elan-kind="perfume"]').dataset.go);
      assert.equal(go, 'prod|' + SZ.A);
      await page.evaluate(() => { document.documentElement.style.scrollBehavior = 'auto'; document.querySelector('.elan-smartcard[data-elan-kind="perfume"]').scrollIntoView({ block: 'center' }); });
      await page.click('.elan-smartcard[data-elan-kind="perfume"]');
      await page.waitForFunction(() => document.body.classList.contains('inner'), null, { timeout: 4000 });
      const t = await trail(page);
      assert.equal(t[0], 'الرئيسية'); assert.equal(t[t.length - 1], 'عطر ألف', 'the page of that perfume: ' + t.join(' › '));
      assert.equal(await page.evaluate(() => document.querySelectorAll('#view .section-perfume-grid').length), 0, 'a page of one perfume, not a list');
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  test('at ' + size.width + 'px a perfume card whose perfume is not on sale is not a dead end for a visitor (hidden), and shows faded in the editor so the owner can fix it; a strip made the old way is unchanged', async () => {
    const { context, page, errors } = await openHome(size);
    try {
      const shown = await page.evaluate(() => ['x-card1', 'x-card2', 'x-card3'].map((i) => { const c = document.querySelector('[data-elan-id="' + i + '"]'); return !!c && getComputedStyle(c).display !== 'none'; }));
      assert.deepEqual(shown, [true, true, false], 'the card with nothing to open is not shown to a visitor');
      const strip = await page.evaluate(() => { const s = document.querySelector('[data-elan-id="x-strip"]'); return { card: s.classList.contains('elan-smartcard'), cards: s.querySelectorAll('.section-perfume-grid .card').length, title: (s.querySelector('h3') || {}).textContent }; });
      assert.deepEqual(strip, { card: false, cards: 1, title: 'سيكشن قديم' }, 'a smart block without a kind (a store, an occasion, a note) is still the strip of perfumes');
      await page.evaluate(() => { window.ELAN_EDITOR_PREVIEW = true; ElanDesignLayer.set(ElanDesignLayer.current()); });
      await page.waitForFunction(() => document.querySelector('[data-elan-id="x-card3"].elan-unavail-edit'), null, { timeout: 8000 });
      const report = await page.evaluate(() => ElanDesignLayer.smartReport().map((r) => [r.id, r.count]));
      assert.deepEqual(report.filter((r) => r[0] !== 'x-strip'), [['x-card1', 2], ['x-card2', 1], ['x-card3', 0]], 'the editor\'s publish check counts what each card opens');
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  test('at ' + size.width + 'px the owner\'s size is the frame and a picture or a video fills it whole; the card is only that picture, for a visitor and in the editor', async () => {
    const d = blocks({ edits: { all: { 'x-card1': { w: 200, h: 300 }, 'x-card2': { w: 280, h: 140 } } } });
    d.blocks[0].image = PIC; d.blocks[1].video = MOV;
    const { context, page, errors } = await openHome(size, d);
    try {
      const a = await page.evaluate(() => { const c = document.querySelector('[data-elan-id="x-card1"]'), r = c.getBoundingClientRect(), cs = getComputedStyle(c), h4 = c.querySelector('h4').getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), bg: c.style.backgroundImage, size: cs.backgroundSize, media: c.dataset.elanMedia, hw: Math.round(h4.width), hh: Math.round(h4.height), text: c.querySelector('h4').textContent }; });
      assert.deepEqual([a.w, a.h], [200, 300], 'the size the owner chose');
      assert.ok(a.bg.includes('aaaaaaaaaaaaaaaaaaaa.png') && a.media === 'image', 'the picture is on the card');
      assert.equal(a.size, '100% 100%', 'and fills the whole frame');
      assert.ok(a.hw <= 1 && a.hh <= 1 && a.text === 'عروض الأسبوع', 'the card is only the picture for a visitor; the name stays in the page: ' + JSON.stringify(a));
      const v = await page.evaluate(() => { const c = document.querySelector('[data-elan-id="x-card2"]'), r = c.getBoundingClientRect(), vid = c.querySelector('video.elan-bgvideo'), vr = vid && vid.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), has: !!vid, vw: vr && Math.round(vr.width), vh: vr && Math.round(vr.height), fit: vid && getComputedStyle(vid).objectFit, media: c.dataset.elanMedia }; });
      assert.deepEqual([v.w, v.h], [280, 140]); assert.equal(v.has, true); assert.equal(v.media, 'video');
      assert.deepEqual([v.vw, v.vh], [280, 140], 'the video is the size of the frame'); assert.equal(v.fit, 'fill');
      await page.evaluate(() => document.documentElement.classList.add('elan-editing'));
      const shown = await page.evaluate(() => { const c = document.querySelector('[data-elan-id="x-card1"]'), r = c.querySelector('h4').getBoundingClientRect(), after = getComputedStyle(c, '::after'); return { w: r.width, h: r.height, after: after.content + '|' + after.backgroundImage }; });
      assert.ok(shown.w <= 1 && shown.h <= 1, 'the editor does not write on the picture either: ' + JSON.stringify(shown));
      assert.ok(!/gradient/.test(shown.after), 'and puts no dark gradient over it: ' + shown.after);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  test('at ' + size.width + 'px a card with no picture and no video that holds perfumes is a plain white card with its name (a visitor sees it, no beige), one with nothing in it stays away, and a picture takes the words off again', async () => {
    const d = blocks(); delete d.blocks[0].image; delete d.blocks[1].image;   // x-card1 (a section with 2 perfumes) and x-card2 (one perfume on sale) have none; x-card3 (a perfume that is not on sale) keeps its own
    d.blocks[2].image = undefined; delete d.blocks[2].image;
    const seen = async (page, id) => page.evaluate((i) => { const c = document.querySelector('[data-elan-id="' + i + '"]'), cs = getComputedStyle(c), h = c.querySelector('h4'), hb = h.getBoundingClientRect(), st = c.querySelector('.st').getBoundingClientRect(); return { cls: c.className, display: cs.display, outline: cs.outlineStyle, bg: cs.backgroundColor, w: Math.round(c.getBoundingClientRect().width), name: h.textContent, hw: hb.width, hh: hb.height, stw: st.width, go: c.dataset.go || '' }; }, id);
    const visitor = await openHome(size, d);
    try {
      await visitor.page.waitForFunction(() => document.querySelector('[data-elan-id="x-card1"].elan-plain'), null, { timeout: 8000 });
      const a = await seen(visitor.page, 'x-card1');
      assert.notEqual(a.display, 'none', 'a visitor sees a section that holds perfumes even with no picture: ' + JSON.stringify(a));
      assert.equal(a.bg, 'rgb(255, 255, 255)', 'white, not beige'); assert.equal(a.name, 'عروض الأسبوع'); assert.ok(a.hw > 40 && a.hh > 10 && a.stw > 20, 'its name and its button are written on it: ' + JSON.stringify(a)); assert.equal(a.go, 'sx|x-sec01', 'and it opens the section');
      const p = await seen(visitor.page, 'x-card2'); assert.match(p.cls, /\belan-plain\b/); assert.notEqual(p.display, 'none', 'a perfume on sale is there too: ' + JSON.stringify(p)); assert.equal(p.go, 'prod|' + SZ.A);
      const g = await seen(visitor.page, 'x-card3'); assert.equal(g.display, 'none', 'a card with nothing to open is not a dead end: ' + JSON.stringify(g)); assert.doesNotMatch(g.cls, /\belan-plain\b/);
      assert.deepEqual(visitor.errors, []);
    } finally { await visitor.context.close(); }
    const owner = await openHome(size, d);
    try {
      await owner.page.evaluate(() => { window.ELAN_EDITOR_PREVIEW = true; document.documentElement.classList.add('elan-editing'); ElanDesignLayer.set(ElanDesignLayer.current()); });
      await owner.page.waitForFunction(() => document.querySelector('[data-elan-id="x-card1"].elan-plain'), null, { timeout: 8000 });
      const b = await seen(owner.page, 'x-card1');
      assert.notEqual(b.display, 'none'); assert.equal(b.outline, 'none', 'no dashed line inside the frame the editor draws'); assert.equal(b.bg, 'rgb(255, 255, 255)', 'white in the editor too: no beige'); assert.ok(b.w > 100, 'with a size of its own: ' + JSON.stringify(b));
      assert.ok(b.hw > 40, 'with its name on it: ' + JSON.stringify(b));
      await owner.page.evaluate(() => { const L = ElanDesignLayer, d = JSON.parse(JSON.stringify(L.current())); d.blocks[0].image = 'https://uvzpgctcyjjajmxgfdtf.supabase.co/storage/v1/object/public/site-media/uploads/2026/cccccccccccccccccccc.png'; L.set(d); });
      await owner.page.waitForFunction(() => { const c = document.querySelector('[data-elan-id="x-card1"]'); return c && !/elan-empty|elan-plain/.test(c.className) && c.dataset.elanMedia === 'image'; }, null, { timeout: 8000 });
      const c = await seen(owner.page, 'x-card1');
      assert.ok(c.hw <= 1 && c.hh <= 1, 'with the picture on it nothing is written: not the name and not «استكشف المجموعة»: ' + JSON.stringify(c));
      assert.deepEqual(owner.errors, []);
    } finally { await owner.context.close(); }
  });
}

/* In the editor: the owner puts a picture on the card of a section or of a perfume and takes it off again; the picture is saved with the block (a banner's own field), so it survives a save, and the
   kind of card survives it too. */
async function openEditor(size) {
  const { context } = await H.openContext(browser, server, size);
  await withCatalog(context);
  await H.loginAsOwner(context, server);
  const errors = []; const page = await context.newPage(); H.watchErrors(page, errors);
  await page.goto(H.SITE + '/editor', { waitUntil: 'load' });
  let fr = null;
  for (let i = 0; i < 80 && !fr; i++) {
    fr = page.frames().find((f) => f.url().includes('elan_editor=1')) || null;
    if (fr && !(await fr.evaluate(() => !!(window.ElanEditMode && document.getElementById('hero') && typeof PERFUMES !== 'undefined' && PERFUMES.length === 3 && DATA_READY)).catch(() => false))) fr = null;
    if (!fr) await page.waitForTimeout(250);
  }
  assert.ok(fr, 'the platform loaded inside the editor');
  await H.quiet(page, fr);
  return { context, page, frame: fr, errors };
}
test('in the editor a picture goes on the card of a perfume by one click and comes off again, and the saved block keeps its kind and its picture', async () => {
  const { context, page, frame: fr, errors } = await openEditor({ width: 1366, height: 860 });
  try {
    const made = await fr.evaluate(async () => (await window.ElanEditMode.execute('element.create', { kind: 'smart', ref: 'x-per01', semanticKind: 'perfume' })).elementId);
    await fr.waitForFunction((i) => { const c = document.querySelector('[data-elan-id="' + i + '"] h4'); return c && c.textContent === 'عطر ألف'; }, made, { timeout: 10000 });
    const block = () => fr.evaluate((i) => { const b = window.ElanEditMode._debug().blocks.filter((x) => x.id === i)[0]; return { kind: b.kind, image: b.image || null, video: b.video || null }; }, made);
    assert.deepEqual(await block(), { kind: 'perfume', image: null, video: null });
    const clickCard = async () => {
      const at = await fr.evaluate((i) => { document.documentElement.style.scrollBehavior = 'auto'; const c = document.querySelector('[data-elan-id="' + i + '"]'); c.scrollIntoView({ block: 'center', behavior: 'instant' }); const r = c.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, width: innerWidth }; }, made);
      await page.waitForTimeout(250);
      const box = await page.locator('iframe').first().boundingBox(), k = box.width / at.width;
      await page.mouse.click(box.x + at.x * k, box.y + at.y * k);
      await page.waitForTimeout(500);
    };
    await fr.evaluate((src) => { window.ElanEditMode.execute('media.place', { src }); }, PIC);
    await page.waitForTimeout(300);
    await clickCard();
    assert.equal((await block()).image, PIC, 'the picture is the card\'s own');
    assert.equal(await fr.evaluate((i) => document.querySelector('[data-elan-id="' + i + '"]').dataset.elanMedia, made), 'image', 'and it is on the card');
    /* saved: the design the editor writes keeps the kind and the picture (what a visitor gets after publishing) */
    const saved = await fr.evaluate((i) => { const d = window.ElanDesign.normalize(JSON.parse(JSON.stringify(window.ElanEditMode._debug())), { strict: true }); const b = (d.design || d).blocks.filter((x) => x.id === i)[0]; return b && { kind: b.kind, image: b.image }; }, made);
    assert.deepEqual(saved, { kind: 'perfume', image: PIC });
    /* a card with a picture is not given another before it is taken off */
    const refused = await fr.evaluate(async () => { try { await window.ElanEditMode.execute('media.place', { src: 'https://uvzpgctcyjjajmxgfdtf.supabase.co/storage/v1/object/public/site-media/uploads/2026/cccccccccccccccccccc.png' }); return 'placing'; } catch (e) { return e.message; } });
    assert.ok(refused === 'placing' || /فيه صورة|فيه فيديو/.test(refused), 'placing starts or says the card already has one: ' + refused);
    await fr.evaluate(() => { window.ElanEditMode.execute('placement.cancel', {}); });
    const removed = await fr.evaluate(async (i) => { const t = window.ElanEditTools.list().filter((x) => x.id === 'media_delete')[0]; return t.run({ id: i }); }, made);
    assert.deepEqual(removed, { mediaRemoved: true });
    assert.deepEqual(await block(), { kind: 'perfume', image: null, video: null }, 'the picture is gone and the card is still a card');
    assert.equal(await fr.evaluate((i) => document.querySelector('[data-elan-id="' + i + '"]').hasAttribute('data-elan-media'), made), false);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

/* Owner, 2026-12-02 (18:53): «بنشأ كارت سيكشن… برفع الصورة عليه بتغيب قوى… وبعدها النافذة تقفل ومفيش صورة تظهر على وجه السكشن» (the same 3.7 MB picture went up four times and the database holds all four, but none was ever
   put on a card). The cards «إنشاء سيكشن» makes are in a group, and the picture was refused for every card of a group, with the reason only in the small status line. The whole path is walked here the way the owner
   walks it: the picture dialog of the editor window, «من الجهاز», a file, the dialog closing, the card showing it; a second picture on the same card says so in the red message; and the frame of each card says whose it is
   (the name of the section or of the perfume) instead of «بلوك إضافي», which is how the owner knew nothing about the four frames he had made. */
test('in the editor a picture uploaded from the device lands on a card of a group, the frames carry the section and perfume names, and a refusal is said out loud', async () => {
  const { context, page, frame: fr, errors } = await openEditor({ width: 1366, height: 860 });
  try {
    const UP = 'https://uvzpgctcyjjajmxgfdtf.supabase.co/storage/v1/object/public/site-media/uploads/2026/dddddddddddddddddddd.png';
    const posted = [];
    await page.route('**/api/editor-upload', async (route) => {
      posted.push({ type: route.request().headers()['content-type'], bytes: (route.request().postDataBuffer() || Buffer.alloc(0)).length });
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, url: UP }) });
    });
    const made = await fr.evaluate(async () => await window.ElanEditMode.execute('group.create', { cards: [{ ref: 'x-sec01' }, { ref: 'x-per01' }, { ref: 'x-sec01' }], mode: 'grid', rows: 2, size: { ratio: [1, 1] } }));
    assert.equal(made.elementIds.length, 3);
    await fr.waitForFunction((i) => { const c = document.querySelector('[data-elan-id="' + i + '"] h4'); return c && c.textContent === 'عروض الأسبوع'; }, made.elementIds[0], { timeout: 10000 });
    const names = () => fr.evaluate(() => window.ElanDesignLayer.elements().reduce((m, e) => { m[e.id] = e.name; return m; }, {}));
    const n = await names();
    assert.equal(n[made.elementIds[0]], 'كارت سيكشن عروض الأسبوع', 'the frame of a section card names the section, not «بلوك إضافي»');
    await fr.waitForFunction((i) => { const c = document.querySelector('[data-elan-id="' + i + '"] h4'); return c && c.textContent === 'عطر ألف'; }, made.elementIds[1], { timeout: 10000 });
    assert.equal((await names())[made.elementIds[1]], 'كارت سيكشن عطر ألف', 'and so does the second one: a card of a group is a section card');
    const master = await fr.evaluate(() => window.ElanDesignLayer.elements().filter((e) => e.el.classList && e.el.classList.contains('msel')).map((e) => e.name));
    assert.deepEqual(master, ['كارت Masterpieces'], 'the Masterpieces card is called by its name, not «كارت ١»');
    const perfume = (await fr.evaluate(async () => (await window.ElanEditMode.execute('element.create', { kind: 'smart', ref: 'x-per01', semanticKind: 'perfume' })).elementId));
    await fr.waitForFunction((i) => { const c = document.querySelector('[data-elan-id="' + i + '"] h4'); return c && c.textContent === 'عطر ألف'; }, perfume, { timeout: 10000 });
    assert.equal((await names())[perfume], 'إعلان عطر عطر ألف', 'a perfume ad is called by its perfume (the old «كارت عطر», renamed 2 Dec / 5 Dec)');

    const first = made.elementIds[0];
    const card = () => fr.evaluate((i) => { const b = window.ElanEditMode._debug().blocks.filter((x) => x.id === i)[0], el = document.querySelector('[data-elan-id="' + i + '"]'); return { image: b.image || null, group: b.group || null, media: el && el.dataset.elanMedia || null, empty: !!el && /elan-empty-edit|elan-plain/.test(el.className) }; }, first);
    assert.deepEqual(await card(), { image: null, group: made.group, media: null, empty: true });
    const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    const pickFromDevice = async () => {
      await page.evaluate((i) => { window.elanLiveMedia({ id: i, hasMedia: false }, {}); }, first);
      await page.waitForSelector('#elanMediaDlg');
      await page.click('#elanMediaDlg button:has-text("من الجهاز")');
      await page.setInputFiles('#elanMediaDlg input[type=file]', { name: 'card.png', mimeType: 'image/png', buffer: PNG });
      await page.waitForSelector('#elanMediaDlg', { state: 'detached', timeout: 15000 });
    };
    await pickFromDevice();
    assert.equal(posted.length, 1, 'one upload'); assert.deepEqual(posted[0], { type: 'image/png', bytes: PNG.length }, 'the file went up exactly as chosen');
    await fr.waitForFunction((i) => { const e = document.querySelector('[data-elan-id="' + i + '"]'); return e && e.dataset.elanMedia === 'image'; }, first, { timeout: 8000 });
    assert.deepEqual(await card(), { image: UP, group: made.group, media: 'image', empty: false }, 'the picture is on the card, which is still in its group');
    assert.equal(await page.evaluate(() => { const e = document.getElementById('liveError'); return e ? e.textContent : ''; }), '', 'and nothing was reported as wrong');
    /* a second picture on the same card: the refusal is the red message, in words that say what to do, not a line in the status bar */
    await pickFromDevice();
    await page.waitForFunction(() => { const e = document.getElementById('liveError'); return e && /فيه صورة/.test(e.textContent); }, null, { timeout: 8000 });
    assert.equal((await card()).image, UP, 'the first picture is untouched');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

/* Owner, 2026-11-29: four section cards, each set to 1:1 in the editor, came out as tall strips on a phone («بيرفض وبيستمر على ٥:٧ تقريبا») and the rows were far apart. Cards beside each other share the
   room of the row, so the row shrinks their width; their height used to stay the pixels chosen on a wider screen (340×340 became 170×340). The shape the owner picks is the thing that must hold: the height
   follows the width. The rows sit the platform's row gap (--elan-gap-y, 80px: the owner took it back from 54px on 2026-11-30) apart; the test reads the gap from the page, so it pins the shape and the agreement, not a number. */
const SQUARE = { w: 340, h: 340 };
const fourCards = () => ({
  version: 1,
  blocks: ['c1', 'c2', 'c3', 'c4'].map((n) => ({ id: 'x-' + n, type: 'smart', kind: 'section', ref: 'x-sec01', image: PIC, style: { align: 'center', size: 'md' } })),
  order: ['x-c1', 'x-c2', 'x-c3', 'x-c4'],
  edits: { all: { 'x-c1': SQUARE, 'x-c2': Object.assign({ beside: 'x-c1' }, SQUARE), 'x-c3': SQUARE, 'x-c4': Object.assign({ beside: 'x-c3' }, SQUARE) } }
});
for (const size of H.WIDTHS) {
  test('at ' + size.width + 'px four section cards at 1:1, two to a row, stay square and the two rows are one row gap apart', async () => {
    const { context, page, errors } = await openHome(size, fourCards());
    try {
      await page.waitForTimeout(500);
      const m = await page.evaluate(() => {
        const cards = ['c1', 'c2', 'c3', 'c4'].map((n) => { const r = document.querySelector('[data-elan-id="x-' + n + '"]').getBoundingClientRect(); return { w: r.width, h: r.height, top: r.top + scrollY, bottom: r.bottom + scrollY }; });
        return { cards, gap: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--elan-gap-y')), room: document.documentElement.clientWidth, wide: document.documentElement.scrollWidth <= document.documentElement.clientWidth };
      });
      for (const c of m.cards) assert.ok(Math.abs(c.w / c.h - 1) < 0.01, 'a 1:1 card stays 1:1 whatever the row does to its width: ' + Math.round(c.w) + '×' + Math.round(c.h));
      assert.ok(m.cards[0].w <= 340.5 && m.cards[0].w > 150, 'and it is not wider than the size chosen: ' + m.cards[0].w);
      assert.ok(Math.abs(m.cards[0].top - m.cards[1].top) < 1.5 && Math.abs(m.cards[2].top - m.cards[3].top) < 1.5, 'two to a row');
      assert.ok(m.gap > 0, 'the platform defines the row gap');
      assert.ok(Math.abs(m.cards[2].top - m.cards[0].bottom - m.gap) <= 1.5, 'the second row starts one row gap (' + m.gap + 'px) under the first: ' + (m.cards[2].top - m.cards[0].bottom));
      assert.ok(m.wide, 'no sideways scroll');
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });
}

/* Owner's design, 2026-11-29 (found by `inner-trail`: «الرئيسية» of the trail brought the visitor back to a page 52px or 1300px different from the one he left): a card whose section is not there is
   taken off the page. The page is laid out again from its saved edits whenever he goes back home, and that used to bring such a card back as an empty 340px square: (1) the answer "no such section"
   can come from the cache while the card is still being built, so it was "taken off" before it was on the page and then landed there; (2) a card that had been in a row was put back by the row's
   undo even though it had left; (3) the gaps the edits measured with the card there stayed on the sections around it. Here two cards of a missing section sit in a row and one sits alone,
   between real sections: after a visit to an inner page and back, nothing of them is on the page, and the page is exactly as tall and each real card exactly where it was. */
for (const size of H.WIDTHS) {
  test('at ' + size.width + 'px a card whose section is not there stays off the page after a visit to an inner page and back (in a row or alone), and nothing moves', async () => {
    const design = {
      version: 1,
      blocks: [
        { id: 'x-gone1', type: 'smart', ref: 'x-nobody1', kind: 'section', image: PIC, style: { align: 'center', size: 'md' } },
        { id: 'x-gone2', type: 'smart', ref: 'x-nobody2', kind: 'section', image: PIC, style: { align: 'center', size: 'md' } },
        { id: 'x-real', type: 'smart', ref: 'x-sec01', kind: 'section', image: PIC, style: { align: 'center', size: 'md' } },
        { id: 'x-gone3', type: 'smart', ref: 'x-nobody3', kind: 'perfume', style: { align: 'center', size: 'md' } }
      ],
      order: ['x-gone1', 'x-gone2', 'x-real', 'x-gone3'],
      edits: { all: { 'x-gone1': { w: 300, h: 300 }, 'x-gone2': { beside: 'x-gone1', w: 300, h: 300 }, 'x-real': { w: 300, h: 300 }, 'x-gone3': { w: 300, h: 300 } } }
    };
    const { context, page } = await openHome(size, design);
    try {
      /* the card of a section that IS there takes a moment to say its name; the missing ones go once the page has asked for them (a second `set` answers from the cache, the sooner path) */
      await page.evaluate((d) => ElanDesignLayer.set(d), design);
      await page.waitForFunction(() => document.querySelectorAll('[data-elan-id^="x-gone"]').length === 0, null, { timeout: 8000 });
      await H.quiet(page);
      const read = () => page.evaluate(() => {
        document.documentElement.style.scrollBehavior = 'auto';
        const real = document.querySelector('[data-elan-id="x-real"]'), r = real.getBoundingClientRect();
        return { gone: document.querySelectorAll('[data-elan-id^="x-gone"]').length, rows: document.querySelectorAll('[data-elan-row]').length, height: document.documentElement.scrollHeight, real: Math.round((r.top + scrollY) * 10) / 10,
          next: Math.round((document.querySelector('#occ') ? document.querySelector('#occ').getBoundingClientRect().top + scrollY : -1) * 10) / 10 };
      });
      const before = await read();
      assert.equal(before.gone, 0, 'the cards of a missing section are not on the page');
      assert.equal(before.rows, 0, 'and an empty row is not left holding the room');
      await page.evaluate(() => { window.scrollTo(0, 1500); go('sec|occ'); });
      await page.waitForFunction(() => document.body.classList.contains('inner'), null, { timeout: 4000 });
      await page.click('#view .bc a[data-bc="0"]');
      await page.waitForFunction(() => !document.body.classList.contains('inner'), null, { timeout: 4000 });
      await page.waitForTimeout(300);   // (the page lays its edits out again a moment after a card leaves it: nothing the page raises an event for)
      const after = await read();
      assert.deepEqual(after, before, 'after the visit the page is the one he left: no empty card came back, and nothing moved');
    } finally { await context.close(); }
  });
}

/* The rows themselves, with real cards: a visit to an inner page undoes the rows (an inner page has its own layout of the edits), and coming back lays them out again, so the two rows of two cards
   and the gaps between them are exactly what he left (the cards used to come back as four single cards under each other, other gaps). */
for (const size of H.WIDTHS) {
  test('at ' + size.width + 'px two rows of two section cards are still two rows, in the same place, after a visit to an inner page and back (by «الرئيسية» and by the menu)', async () => {
    const { context, page } = await openHome(size, fourCards());
    try {
      await page.waitForTimeout(500);
      const read = () => page.evaluate(() => {
        document.documentElement.style.scrollBehavior = 'auto';
        return { rows: document.querySelectorAll('[data-elan-row]').length, height: document.documentElement.scrollHeight,
          cards: ['c1', 'c2', 'c3', 'c4'].map((n) => { const r = document.querySelector('[data-elan-id="x-' + n + '"]').getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top + scrollY), Math.round(r.width), Math.round(r.height)]; }) };
      });
      const before = await read();
      assert.equal(before.rows, 2);
      await page.evaluate(() => { window.scrollTo(0, 1200); go('sec|occ'); });
      await page.waitForFunction(() => document.body.classList.contains('inner'), null, { timeout: 4000 });
      await page.click('#view .bc a[data-bc="0"]');
      await page.waitForFunction(() => !document.body.classList.contains('inner'), null, { timeout: 4000 });
      await page.waitForTimeout(200);
      assert.deepEqual(await read(), before, 'back by «الرئيسية»: the same rows, the same places');
      await page.evaluate(() => go('sec|occ'));
      await page.waitForFunction(() => document.body.classList.contains('inner'), null, { timeout: 4000 });
      await page.evaluate(() => document.getElementById('menu').onclick({ target: document.body }));   // the menu's own way home (it takes the inner page off)
      await page.waitForFunction(() => !document.body.classList.contains('inner'), null, { timeout: 4000 });
      await page.waitForTimeout(200);
      assert.deepEqual(await read(), before, 'back by the menu: the same rows, the same places');
    } finally { await context.close(); }
  });
}

/* Owner, 2026-12-11: «لسه رفع الصور على الهيرو أو السكاشن أو إعلان العطر بتتحفظ في المكتبة وزمن الرفع طويل جدًا». What goes up for the face of the hero, a section, a card or a perfume ad is not recorded in the
   library (the upload says so in X-Media-Library); a banner, a picture or a video of his own still is. The picker also says how long is left once the upload is under way. */
test('nothing uploaded onto an element is recorded in the library (hero, section, card, banner, picture, video all say «skip»), and the picker tells the time left', async () => {
  const { context, page, errors } = await openEditor({ width: 1366, height: 860 });
  try {
    const UP = 'https://uvzpgctcyjjajmxgfdtf.supabase.co/storage/v1/object/public/site-media/uploads/2026/eeeeeeeeeeeeeeeeeeee.png';
    const sent = [];
    await page.route('**/api/editor-upload', async (route) => { sent.push(route.request().headers()['x-media-library'] || ''); await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, url: UP }) }); });
    const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    const upload = async (element) => {
      await page.evaluate((e) => { window.elanLiveMedia(e, {}); }, element);
      await page.waitForSelector('#elanMediaDlg');
      await page.click('#elanMediaDlg button:has-text("من الجهاز")');
      await page.setInputFiles('#elanMediaDlg input[type=file]', { name: 'p.png', mimeType: 'image/png', buffer: PNG });
      await page.waitForSelector('#elanMediaDlg', { state: 'detached', timeout: 15000 });
    };
    for (const type of ['section', 'card', 'block']) await upload({ id: 'nobody-' + type, hasMedia: false, type });
    for (const type of ['banner', 'image', 'video']) await upload({ id: 'nobody-' + type, hasMedia: false, type });
    assert.deepEqual(sent, ['skip', 'skip', 'skip', 'skip', 'skip', 'skip'], 'none of them is recorded in the library (owner, 2026-12-12)');
    /* the time left: an upload that has sent a tenth of the file after one second has about nine seconds to go, and the picker says so (a stand-in for the request, so the clock is the only thing measured) */
    await page.unroute('**/api/editor-upload');
    await page.evaluate((url) => {
      window.XMLHttpRequest = function () {
        const x = { upload: {}, open() {}, setRequestHeader() {}, withCredentials: false, send() {
          setTimeout(() => x.upload.onprogress({ lengthComputable: true, loaded: 10, total: 100 }), 1000);
          setTimeout(() => { x.status = 200; x.responseText = JSON.stringify({ ok: true, url }); x.onload(); }, 3500);
        } };
        return x;
      };
    }, UP);
    await page.evaluate(() => { window.elanLiveMedia({ id: 'nobody-eta', hasMedia: false, type: 'section' }, {}); });
    await page.waitForSelector('#elanMediaDlg');
    await page.click('#elanMediaDlg button:has-text("من الجهاز")');
    await page.setInputFiles('#elanMediaDlg input[type=file]', { name: 'slow.png', mimeType: 'image/png', buffer: PNG });
    const said = await page.waitForFunction(() => { const n = document.querySelector('#elanMediaDlg .note'), m = n && /بيترفع\.\.\. 10% \([\d.]+ ميجا\)، باقي حوالي (\d+) ثانية/.exec(n.textContent); return m ? Number(m[1]) : false; }, null, { timeout: 8000 });
    const secs = await said.jsonValue();
    assert.ok(secs >= 7 && secs <= 10, 'a tenth in one second leaves about nine seconds: ' + secs);
    await page.waitForSelector('#elanMediaDlg', { state: 'detached', timeout: 8000 });
  } finally { await context.close(); }
});

/* Owner, 2026-12-15: «بطاقات زجاجية على خلفية صورة» is a layout of «إنشاء كارت عطر». The picture or the video behind its cards is put on the way every card's is (the picture dialog, then a click on the block), and taken
   off by «حذف ميديا الكارت أو الهيرو إلى الأرشيف»; the block keeps its perfumes and its layout either way, and the design the editor saves keeps the layout and the picture. */
test('in the editor a picture goes behind the glass cards by one click and comes off again; the block keeps its perfumes and its layout', async () => {
  const { context, page, frame: fr, errors } = await openEditor({ width: 1366, height: 860 });
  try {
    const made = await fr.evaluate(async () => (await window.ElanEditMode.execute('element.create', { kind: 'smart', ref: 'x-sec01', semanticKind: 'perfumes', layout: 'glass', per: 2 })).elementId);
    await fr.waitForFunction((i) => document.querySelectorAll('[data-elan-id="' + i + '"] .elan-glass-tray .card.pf').length === 2, made, { timeout: 10000 });
    const block = () => fr.evaluate((i) => { const b = window.ElanEditMode._debug().blocks.filter((x) => x.id === i)[0]; return { kind: b.kind, layout: b.layout, image: b.image || null, video: b.video || null }; }, made);
    const facts = () => fr.evaluate((i) => { const r = document.querySelector('[data-elan-id="' + i + '"]'), bg = r.querySelector(':scope > .elan-glass-bg'); return { media: r.getAttribute('data-elan-media'), bg: bg ? getComputedStyle(bg).backgroundImage : null, cards: r.querySelectorAll('.card.pf').length }; }, made);
    assert.deepEqual(await block(), { kind: 'perfumes', layout: 'glass', image: null, video: null });
    assert.deepEqual(await facts(), { media: null, bg: null, cards: 2 }, 'a glass block with no picture yet: its two cards on the light panel');
    /* the block's top band is the photo area (above the tray): one click there picks the block */
    const click = async () => {
      const at = await fr.evaluate((i) => { document.documentElement.style.scrollBehavior = 'auto'; const c = document.querySelector('[data-elan-id="' + i + '"]'); c.scrollIntoView({ block: 'center', behavior: 'instant' }); const r = c.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + 24, width: innerWidth }; }, made);
      await page.waitForTimeout(250);   // the page scrolled under the editor's frame: let the frame's position settle before the click is aimed
      const box = await page.locator('iframe').first().boundingBox(), k = box.width / at.width;
      await page.mouse.click(box.x + at.x * k, box.y + at.y * k);
      await page.waitForTimeout(500);   // the editor reacts to the click with its own timers; there is no event to wait for
    };
    await fr.evaluate((src) => { window.ElanEditMode.execute('media.place', { src }); }, PIC);
    await page.waitForTimeout(300);
    await click();
    assert.equal((await block()).image, PIC, 'the picture is the glass block\'s own');
    const on = await facts();
    assert.equal(on.media, 'image'); assert.ok(on.bg && on.bg.includes('aaaaaaaaaaaaaaaaaaaa.png'), 'it is behind the cards: ' + on.bg); assert.equal(on.cards, 2, 'the cards are still there');
    const saved = await fr.evaluate((i) => { const d = window.ElanDesign.normalize(JSON.parse(JSON.stringify(window.ElanEditMode._debug())), { strict: true }); const b = (d.design || d).blocks.filter((x) => x.id === i)[0]; return b && { kind: b.kind, layout: b.layout, image: b.image }; }, made);
    assert.deepEqual(saved, { kind: 'perfumes', layout: 'glass', image: PIC }, 'what the editor saves keeps the layout and the picture');
    const removed = await fr.evaluate(async (i) => { const t = window.ElanEditTools.list().filter((x) => x.id === 'media_delete')[0]; return t.run({ id: i }); }, made);
    assert.deepEqual(removed, { mediaRemoved: true });
    assert.deepEqual(await block(), { kind: 'perfumes', layout: 'glass', image: null, video: null }, 'the picture is gone, the block is still glass cards');
    assert.deepEqual(await facts(), { media: null, bg: null, cards: 2 });
    assert.deepEqual(errors.filter((e) => !/Failed to load resource|net::ERR/.test(String(e))), []);
  } finally { await context.close(); }
});
