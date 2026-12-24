'use strict';
/* Owner, 2026-12-20: «تحميل الصور على الكروت تقيل في فتح المتصفح، ولاحظت أن صور قديمة جدًا كانت مرفوعة على كروت الفئات بتظهر في تحميل المنصة عند فتح المتصفح».
   Two things, measured in real Chromium on a phone:
   1. Opening the home page used to ask for EVERY picture of the design at once (44 files, about 77 MB), two times over. Now a picture the design puts on an element is asked for when that element comes near
      the screen (design-layer.js: setBackground / pictureWatch). It is the same URL, byte for byte: nothing is resized, recompressed or swapped, and the owner's quality rule (17–19 Dec) stands.
   2. The built-in pictures of the cards used to show for a moment at the first paint, before the saved design (fetched a moment later) put the owner's pictures on the cards.
      They now wait behind html.elan-art-wait until the design is painted (hero-early.js, released by ElanArtReady). On 22 Dec the owner had the old pictures of the Categories, Occasions and Notes
      cards deleted for good, so what still waits is the drawing of the two Bundles & Offers cards and the picture behind Masterpieces.
   Built on the design file the site serves plus six banners of our own at the very end of the page with made-up picture addresses, so nothing here depends on what the owner has saved. */
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./harness.js');

const pw = H.loadPlaywright();
let browser, server;
test.before(async () => { server = await H.startServer(); browser = await pw.chromium.launch({ args: ['--no-sandbox'] }); });
test.after(async () => { if (browser) await browser.close(); if (server) await server.stop(); });

const PHONE = { width: 390, height: 844 };
const FAR = [1, 2, 3, 4, 5, 6].map((n) => ({ id: 'x-far' + n, url: '/media/uploads/2026/' + String(n).repeat(20).slice(0, 20) + '.png' }));

/* the real design file the site serves + the six banners at the end of the page */
async function withDesign(context, opts) {
  const base = await (await fetch(server.local + '/design/home.json')).json();
  const order = (base.order || []).concat(FAR.map((f) => f.id));
  const design = Object.assign({}, base, {
    blocks: (base.blocks || []).concat(FAR.map((f) => ({ id: f.id, type: 'banner', image: f.url, style: { align: 'center', size: 'md' } }))),
    order
  });
  await context.route('**/design/home.json', async (route) => {
    if (opts && opts.delay) await new Promise((r) => setTimeout(r, opts.delay));
    return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'cache-control': 'no-store' }, body: JSON.stringify(design) });
  });
  return base;
}

/* every /media/ request the page makes, in order */
function watchMedia(page) {
  const seen = [];
  page.on('request', (r) => { const u = new URL(r.url()); if (u.pathname.startsWith('/media/')) seen.push(u.pathname + u.search); });
  return seen;
}

const heroOf = (base) => { const e = (base.edits && base.edits.all) || {}; return e.hero && e.hero.style && e.hero.style.media; };

test('on a phone, the pictures far down the page are not asked for at open, and come (the same URL) when they get near the screen', async () => {
  const { context } = await H.openContext(browser, server, PHONE);
  const base = await withDesign(context);
  const page = await context.newPage();
  const errors = []; H.watchErrors(page, errors);
  const seen = watchMedia(page);
  await page.goto(H.SITE + '/', { waitUntil: 'load' });
  await page.waitForFunction(() => window.ElanDesignLayer && ElanDesignLayer.current() !== null && document.querySelectorAll('.elan-banner').length >= 6, null, { timeout: 15000 });
  await H.quiet(page);

  /* the six far banners are on the page and know their picture, but nothing has asked for it */
  const held = await page.evaluate(() => Array.from(document.querySelectorAll('.elan-banner[data-elan-lazy-bg]')).map((e) => e.getAttribute('data-elan-lazy-bg')));
  assert.ok(held.length >= FAR.length, 'every far banner holds its picture back: ' + JSON.stringify(held));
  for (const f of FAR) {
    assert.ok(held.includes(f.url), 'the banner keeps the very address the design gave it (' + f.url + ')');
    assert.ok(!seen.includes(f.url), 'not asked for at open: ' + f.url);
  }
  /* what is on the first screen is not held back */
  const hero = heroOf(base);
  if (hero) assert.ok(seen.some((s) => s === hero || s.startsWith(hero.split('?')[0])), 'the hero picture is asked for at once: ' + hero);

  /* the owner's complaint, in numbers: the design has many pictures and the open asks for a small part of them */
  const designed = new Set(JSON.stringify(base).match(/\/media\/uploads\/[A-Za-z0-9_./-]+/g) || []);
  const atOpen = new Set(seen.filter((s) => s.startsWith('/media/')));
  assert.ok(designed.size >= 10, 'the design has pictures to hold back (' + designed.size + ')');
  assert.ok(atOpen.size < designed.size * 0.6, 'open asks for ' + atOpen.size + ' of the ' + designed.size + ' pictures of the design, not for all of them');

  /* scrolling down brings each one when it gets near, with the same address and nothing added to it */
  const full = await page.evaluate(() => document.documentElement.scrollHeight);
  for (let y = 0; y <= full; y += 500) { await page.evaluate((v) => window.scrollTo(0, v), y); await page.waitForTimeout(60); }
  await page.waitForFunction((urls) => urls.every((u) => !document.querySelector('[data-elan-lazy-bg="' + u + '"]')), FAR.map((f) => f.url), { timeout: 8000 });
  for (const f of FAR) assert.ok(seen.includes(f.url), 'asked for after scrolling to it, with the same address: ' + f.url + ' in ' + JSON.stringify(seen.slice(-8)));
  /* and nothing that is not in the design was asked for, nor with a size or a quality in the address */
  for (const s of seen) assert.ok(!s.includes('?'), 'no query on a picture address (no resizing, no recompression): ' + s);
  assert.deepEqual(errors, [], 'no page error: ' + errors.join(' | '));
  await context.close();
});

test('a picture that is already near the screen at open is shown at once, and each picture is asked for once', async () => {
  const { context } = await H.openContext(browser, server, PHONE);
  await withDesign(context);
  const page = await context.newPage();
  const seen = watchMedia(page);
  await page.goto(H.SITE + '/', { waitUntil: 'load' });
  await page.waitForFunction(() => window.ElanDesignLayer && ElanDesignLayer.current() !== null && document.querySelectorAll('.elan-banner').length >= 6, null, { timeout: 15000 });
  await H.quiet(page);
  const full = await page.evaluate(() => document.documentElement.scrollHeight);
  for (let y = 0; y <= full; y += 500) { await page.evaluate((v) => window.scrollTo(0, v), y); await page.waitForTimeout(60); }
  await page.waitForTimeout(400);
  for (const f of FAR) assert.equal(seen.filter((s) => s === f.url).length, 1, 'asked for exactly once: ' + f.url);
  await context.close();
});

test('the editor keeps loading every picture at once (the owner works on the whole page)', async () => {
  const { context } = await H.openContext(browser, server, PHONE);
  await withDesign(context);
  /* the editor shows the store in a frame of its own page (guest-identity.js only calls a page "editor preview" when it is framed), so the test frames it the same way */
  await context.route('**/__editor-host', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><iframe id="f" src="/?elan_editor=1" style="width:390px;height:844px;border:0"></iframe>' }));
  const page = await context.newPage();
  const seen = watchMedia(page);
  await page.goto(H.SITE + '/__editor-host', { waitUntil: 'load' });
  let frame = null;
  for (let i = 0; i < 100 && !frame; i++) {
    frame = page.frames().find((f) => f.url().includes('elan_editor=1')) || null;
    if (frame && !(await frame.evaluate(() => window.ELAN_EDITOR_PREVIEW === true && !!window.ElanDesignLayer && ElanDesignLayer.current() !== null && document.querySelectorAll('.elan-banner').length >= 6).catch(() => false))) frame = null;
    if (!frame) await page.waitForTimeout(150);
  }
  assert.ok(frame, 'the framed store is in editor mode and has painted the design');
  await page.waitForTimeout(500);
  for (const f of FAR) assert.ok(seen.includes(f.url), 'in the editor it is asked for at open: ' + f.url);
  assert.equal(await frame.evaluate(() => document.querySelectorAll('[data-elan-lazy-bg]').length), 0, 'nothing is held back in the editor');
  await context.close();
});

/* ---- a strip of cards: once it is near the screen its cards come one by one, not all together ---- */
const id = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const S1 = id(1), PA = id(10), SA = id(11), SPA = id(12);
const REFS = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l'].map((c) => 'x-s' + c);   // twelve narrow cards: the strip is about six screens wide
const SECTIONS = REFS.map((ref, i) => ({ id: id(900 + i), element_id: ref, name: 'سيكشن ' + ref, selection_mode: 'manual', filters: {}, items: [SA] }));
const CATALOG = {
  public_brands: [{ name: 'ماركة', slug: 'brand' }],
  public_stores: [{ id: S1, name: 'متجر ألف', short_description: '' }],
  public_products: [{ id: PA, name: 'عطر ألف', brand_name: 'ماركة', sales_count: 0, views_count: 0, search_count: 0, average_rating: null, reviews_count: 0, short_description: '', official_description: '', composition: '', gender: 'men' }],
  product_sizes: [{ id: SA, size_label: '100 مل', size_ml: 100, product_id: PA }],
  catalog_platform_offers: [{ product_size_id: SA, product_id: PA, store_product_id: SPA, store_id: S1, store_name: 'متجر ألف', price: 100, currency: 'EGP', stock_quantity: 5, price_includes_tax: true, price_includes_shipping: false }],
  catalog_eligible_offers: [{ product_size_id: SA, product_id: PA, store_product_id: SPA, store_id: S1, store_name: 'متجر ألف', price: 100, currency: 'EGP', stock_quantity: 5, price_includes_tax: true, price_includes_shipping: false, is_new_arrival: false, is_coming_soon: false }]
};
const CARD_PICS = REFS.map((ref, i) => '/media/uploads/2026/' + String(i + 10).repeat(10).slice(0, 19) + 'c.png');

test('the cards of a strip ask for their picture one by one (the cards on show and the next one or two), and the rest when the visitor swipes towards them', async () => {
  const { context } = await H.openContext(browser, server, PHONE);
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
  await context.route('**/rest/v1/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname !== 'uvzpgctcyjjajmxgfdtf.supabase.co') return route.fallback();
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const table = url.pathname.replace('/rest/v1/', '');
    let rows = CATALOG[table] || [];
    if (table === 'editor_sections') { const ref = (url.searchParams.get('element_id') || '').replace(/^eq\./, ''); rows = SECTIONS.filter((x) => x.element_id === ref).map(({ id: i, name, selection_mode, filters }) => ({ id: i, name, selection_mode, filters })); }
    if (table === 'editor_section_items') { const sid = (url.searchParams.get('section_id') || '').replace(/^eq\./, ''); const x = SECTIONS.filter((y) => y.id === sid)[0]; rows = x ? x.items.map((p) => ({ product_size_id: p })) : []; }
    return route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify(rows) });
  });
  const design = { version: 1, blocks: REFS.map((ref, i) => ({ id: 'x-c' + i, type: 'smart', ref, kind: 'section', image: CARD_PICS[i], group: 'g-strip', style: { align: 'center', size: 'md' } })), order: ['brands'].concat(REFS.map((r, i) => 'x-c' + i), ['master']), groups: { 'g-strip': { mode: 'strip', rows: 1, ratio: [4, 5] } } };
  await context.route('**/design/home.json', (route) => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'cache-control': 'no-store' }, body: JSON.stringify(design) }));
  const page = await context.newPage();
  const seen = watchMedia(page);
  await page.goto(H.SITE + '/', { waitUntil: 'load' });
  await page.waitForFunction(() => document.querySelectorAll('.elan-smartcard').length >= 12 && document.querySelector('.elan-group'), null, { timeout: 15000 });
  await H.quiet(page);
  const mine = () => seen.filter((u) => CARD_PICS.includes(u));
  const strip = await page.evaluate(() => { const g = document.querySelector('.elan-group'); const cs = Array.from(g.querySelectorAll('.elan-smartcard')); return { cards: cs.length, w: g.clientWidth, sw: g.scrollWidth, cw: Math.round(cs[0].getBoundingClientRect().width), ox: getComputedStyle(g).overflowX }; });
  assert.equal(strip.cards, 12, 'the twelve cards are in one strip: ' + JSON.stringify(strip));
  assert.ok(strip.sw > strip.w * 2, 'the strip is wider than the screen, so most of its cards are off to the side: ' + JSON.stringify(strip));

  /* the strip is on the first screens, so it is near: its first cards have their pictures, the ones far along its length do not */
  assert.ok(new Set(mine()).size >= 1, 'the card on show has its picture: ' + JSON.stringify(mine()));
  assert.ok(new Set(mine()).size <= 7, 'not every card of the strip at once: ' + JSON.stringify(mine()));
  assert.ok(!mine().includes(CARD_PICS[11]) && !mine().includes(CARD_PICS[10]), 'the last cards of the strip are not asked for at open');
  const held = await page.evaluate(() => document.querySelectorAll('.elan-group [data-elan-lazy-bg]').length);
  assert.ok(held >= 4, 'the far cards keep their picture back: ' + held);

  /* swiping to the end brings the rest, each with the address the design gave it, once */
  /* a card at a time, the way a finger moves along a strip (a jump from one end to the other skips the cards between, which then ask when the visitor comes back past them) */
  const total = await page.evaluate(() => document.querySelectorAll('.elan-group .elan-smartcard').length);
  for (let i = 0; i < total; i++) { await page.evaluate((k) => { document.documentElement.style.scrollBehavior = 'auto'; document.querySelectorAll('.elan-group .elan-smartcard')[k].scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'instant' }); }, i); await page.waitForTimeout(50); }
  await page.waitForFunction(() => !document.querySelector('.elan-group [data-elan-lazy-bg]'), null, { timeout: 8000 });
  for (const u of CARD_PICS) assert.equal(seen.filter((x) => x === u).length, 1, 'asked for exactly once, with the same address: ' + u);
  await context.close();
});

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const artOf = () => { const el = document.querySelector('#offers .card.art .artbg svg'); return el ? getComputedStyle(el).visibility : 'none'; };

test('the built-in card pictures wait for the saved design: hidden while it is on its way, released once it is painted', async () => {
  const { context } = await H.openContext(browser, server, PHONE);
  /* a design with nothing in it, slow to arrive: nothing else can hide the built-in pictures, so what is seen is the wait itself */
  await context.route('**/design/home.json', async (route) => { await new Promise((r) => setTimeout(r, 1800)); return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ version: 1, blocks: [] }) }); });
  const page = await context.newPage();
  await page.goto(H.SITE + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('#offers .card.art .artbg svg'), null, { timeout: 8000 });
  const during = await page.evaluate(() => ({ waiting: document.documentElement.classList.contains('elan-art-wait'), visibility: (() => { const el = document.querySelector('#offers .card.art .artbg svg'); return getComputedStyle(el).visibility; })(), masterBg: getComputedStyle(document.querySelector('.cb > .card.msel') || document.body).backgroundImage }));
  assert.equal(during.waiting, true, 'the page waits for the design');
  assert.equal(during.visibility, 'hidden', 'the built-in drawing of a Bundles & Offers card is not shown while it waits (the Categories, Occasions and Notes cards have none any more: owner, 22 Dec)');
  assert.equal(during.masterBg, 'none', 'nor the built-in picture behind Masterpieces');
  /* the design arrives and is painted: the wait is over and the cards have their pictures */
  await page.waitForFunction(() => !document.documentElement.classList.contains('elan-art-wait'), null, { timeout: 10000 });
  assert.equal(await page.evaluate(artOf), 'visible', 'released once the design is painted');
  assert.notEqual(await page.evaluate(() => getComputedStyle(document.querySelector('.cb > .card.msel')).backgroundImage), 'none', 'Masterpieces has its picture back');
  await context.close();
});

test('with the real design arriving late the cards show the owner\'s pictures, and the old built-in ones are never what is seen first', async () => {
  const { context } = await H.openContext(browser, server, PHONE);
  await context.route('**/media/uploads/**', (route) => route.fulfill({ status: 200, contentType: 'image/png', body: PNG }));
  await withDesign(context, { delay: 1500 });
  const page = await context.newPage();
  const shots = [];
  await page.goto(H.SITE + '/', { waitUntil: 'domcontentloaded' });
  const t0 = Date.now();
  while (Date.now() - t0 < 4500) { shots.push(await page.evaluate(() => { const el = document.querySelector('#offers .card.art .artbg svg'); return el ? { v: getComputedStyle(el).visibility, waiting: document.documentElement.classList.contains('elan-art-wait') } : null; })); await page.waitForTimeout(100); }
  const early = shots.filter(Boolean).filter((x) => x.waiting);   // the looks taken while the page was still waiting for the design
  assert.ok(early.length > 0, 'the built-in drawings were on the page while the design was on its way');
  assert.ok(early.every((x) => x.v === 'hidden'), 'and every time they were looked at they were hidden: ' + JSON.stringify(early.filter((x) => x.v !== 'hidden').slice(0, 2)));
  await page.waitForFunction(() => !document.documentElement.classList.contains('elan-art-wait'), null, { timeout: 8000 });
  await context.close();
});

test('with no saved design at all the cards still get their pictures (the wait is never a blank page)', async () => {
  const { context } = await H.openContext(browser, server, PHONE);
  await context.route('**/design/home.json', (route) => route.fulfill({ status: 404, contentType: 'application/json', body: '{}' }));
  const page = await context.newPage();
  await page.goto(H.SITE + '/', { waitUntil: 'load' });
  await page.waitForFunction(() => !document.documentElement.classList.contains('elan-art-wait'), null, { timeout: 10000 });
  assert.equal(await page.evaluate(artOf), 'visible', 'the built-in picture shows');
  await context.close();
});
