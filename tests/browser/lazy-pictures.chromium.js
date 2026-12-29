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

/* ---- the pages of a pager: a card the visitor swipes to has its picture, however far along the pager it is ----
   Owner, 2026-12-26: «لاحظت أن صور كروت السكاشن وإعلان العطر لا تظهر». Measured on the live site (GitHub runner, phone-sized Chromium, 20 Mbit/s): the section cards paint about two seconds after they come
   on screen, but in the two pagers of perfume cards the pages after the first stayed white and still waiting (data-elan-lazy-bg) ten seconds after a real swipe had brought them to the middle. */
const PAGER_REFS = REFS.slice(0, 5);
const PAGER_PICS = PAGER_REFS.map((r, i) => '/media/uploads/2026/' + String(i + 20).repeat(10).slice(0, 19) + 'p.png');
async function pagerPage(context, mode) {
  mode = mode || 'pager';
  const track = mode === 'pager' ? '.elan-pager-track' : '.elan-car-track';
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
  const design = { version: 1, blocks: PAGER_REFS.map((ref, i) => ({ id: 'x-p' + i, type: 'smart', ref, kind: 'perfume', image: PAGER_PICS[i], group: 'g-pager', style: { align: 'center', size: 'md' } })), order: ['brands'].concat(PAGER_REFS.map((r, i) => 'x-p' + i), ['master']), groups: { 'g-pager': { mode, rows: 1 } } };
  await context.route('**/design/home.json', (route) => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'cache-control': 'no-store' }, body: JSON.stringify(design) }));
  /* the pager is far down the page (as the owner's two are: 2000 and 8000 px down), so it comes near only when the visitor scrolls to it */
  await context.addInitScript(() => {
    /* as soon as the document has its <html>: the page is wired before DOMContentLoaded when the design is at hand, and a carousel that looks near on a page not yet tall is what this checks against */
    const put = () => { if (!document.documentElement) return false; const st = document.createElement('style'); st.textContent = '#brands{min-height:2600px!important}'; document.documentElement.appendChild(st); return true; };
    if (!put()) { const mo = new MutationObserver(() => { if (put()) mo.disconnect(); }); mo.observe(document, { childList: true }); }
  });
  const page = await context.newPage();
  const seen = watchMedia(page);
  await page.goto(H.SITE + '/', { waitUntil: 'load' });
  await page.waitForFunction((t) => document.querySelectorAll(t + ' .elan-smartcard').length >= 5, track, { timeout: 15000 });
  await H.quiet(page);
  return { page, seen };
}
const pagerState = () => {
  const t = document.querySelector('.elan-pager-track'), tr = t.getBoundingClientRect();
  return { y: tr.top + tr.height / 2, cards: Array.from(t.children).map((c) => { const r = c.getBoundingClientRect(); return { id: c.getAttribute('data-elan-id'), left: Math.round(r.left), lazy: !!c.getAttribute('data-elan-lazy-bg'), bg: /url\(/.test(c.style.backgroundImage || '') }; }) };
};

test('a pager page that a finger swipes to has its picture (not a white card left waiting), and each picture is asked for once, with the address the design gave it', async () => {
  const { context } = await H.openContext(browser, server, PHONE);
  const { page, seen } = await pagerPage(context);
  const farAtOpen = await page.evaluate(() => document.querySelectorAll('.elan-pager-track [data-elan-lazy-bg]').length);
  assert.ok(farAtOpen >= 4, 'the pager is far down, so its pictures are not asked for yet: ' + farAtOpen);
  await page.evaluate(() => { document.documentElement.style.scrollBehavior = 'auto'; document.querySelector('.elan-pager-track').scrollIntoView({ block: 'center', behavior: 'instant' }); });
  await H.quiet(page);
  const first = await page.evaluate(pagerState);
  assert.equal(first.cards.length, 5, 'the five cards are the pages of one pager: ' + JSON.stringify(first));
  assert.ok(first.cards[0].bg && !first.cards[0].lazy, 'the first page has its picture: ' + JSON.stringify(first.cards[0]));
  for (let n = 1; n < 5; n++) {
    await H.settled(page, () => document.querySelector('.elan-pager-track').scrollLeft);   // the last swipe has glided to its stop
    await H.touchSwipe(page, 90, first.y, 200, 12, 24);
    /* the card in the middle after the swipe: a white card still waiting for its picture is the owner's report */
    await page.waitForFunction((k) => { const c = document.querySelector('.elan-pager-track').children[k]; const r = c.getBoundingClientRect(); return Math.abs(r.left - 27) < 30 && !c.getAttribute('data-elan-lazy-bg') && /url\(/.test(c.style.backgroundImage || ''); }, n, { timeout: 4000 }).catch(() => {});
    /* the page was within 30px of the middle when the wait ended: let the glide reach its stop before reading it (on a busy CI machine it read -3 against 27 mid-glide, the same card a moment before the stop) */
    await H.settled(page, () => document.querySelector('.elan-pager-track').scrollLeft);
    const now = await page.evaluate(pagerState);
    const mid = now.cards[n];
    assert.ok(Math.abs(mid.left - 27) < 30, 'swipe ' + n + ' brought page ' + (n + 1) + ' to the middle: ' + JSON.stringify(now));
    assert.ok(mid.bg && !mid.lazy, 'swipe ' + n + ': the page in the middle has its picture and is not still waiting: ' + JSON.stringify(now));
  }
  for (const u of PAGER_PICS) assert.equal(seen.filter((x) => x === u).length, 1, 'asked for exactly once: ' + u);
  await context.close();
});

/* ---- a carousel far down the page keeps its pictures back, like a pager and a banner do ----
   Found on 27 Dec 2026: the saved design's two pagers and its section cards had become carousels (focus, hero, centre), and a carousel's paint() asked for its front card and two each side the moment it
   was wired, wherever it was on the page: a phone asked for 33 of the design's 52 pictures (2–4 MB each) at open, the owner's complaint of 20–21 Dec back again. */
for (const mode of ['focus', 'hero', 'center']) {
  test('a ' + mode + ' carousel far down the page asks for no picture at open, and each card has its picture, once, when the visitor gets there', async () => {
    const { context } = await H.openContext(browser, server, PHONE);
    const { page, seen } = await pagerPage(context, mode);
    const track = '.elan-car-track';
    assert.equal(await page.evaluate((t) => document.querySelectorAll(t).length, track), 1, 'the group is a carousel (' + mode + ')');
    assert.deepEqual(seen.filter((u) => PAGER_PICS.includes(u)), [], 'the carousel is far down, so none of its pictures is asked for at open');
    const farAtOpen = await page.evaluate((t) => document.querySelectorAll(t + ' [data-elan-lazy-bg]').length, track);
    assert.ok(farAtOpen >= 5, 'its cards keep their picture back: ' + farAtOpen);
    await page.evaluate((t) => { document.documentElement.style.scrollBehavior = 'auto'; document.querySelector(t).scrollIntoView({ block: 'center', behavior: 'instant' }); }, track);
    await H.quiet(page);
    for (let i = 0; i < 40 && !PAGER_PICS.every((u) => seen.includes(u)); i++) await page.waitForTimeout(100);
    for (const u of PAGER_PICS) assert.equal(seen.filter((x) => x === u).length, 1, 'once the visitor is there it asked for ' + u + ', once, with the address the design gave it');
    await context.close();
  });
}

/* ---- the strips of Notes and Occasions keep their pictures back while they are far down the page ----
   Found on 28 Dec 2026, a step after the carousels: loopStrip (design-layer.js) puts the strip on its real first card the moment it is wired and woke that card and two each side whatever
   the strip's place on the page, so a phone asked for ten pictures (2–4 MB each) of Notes and Occasions, a screen and a half below the window, at open. The strip is woken by the page's picture
   watch (strip.__elanOpen) once it is near, like a carousel. A made-up design gives the cards of both strips a picture; #brands is pushed tall so that they are far down however the real page is. */
test('the strips of Notes and Occasions ask for no picture at open while they are far down, and the card in the middle has its picture, once, when the visitor gets there', async () => {
  const { context } = await H.openContext(browser, server, PHONE);
  await context.addInitScript(() => {
    const put = () => { if (!document.documentElement) return false; const st = document.createElement('style'); st.textContent = '#brands{min-height:2600px!important}'; document.documentElement.appendChild(st); return true; };
    if (!put()) { const mo = new MutationObserver(() => { if (put()) mo.disconnect(); }); mo.observe(document, { childList: true }); }
  });
  /* the pictures answer like the real ones (a picture the browser keeps, as /media/ says: cache a year): the harness's own answer is a 404, which is never kept, and a copy of a card
     (the loop's) asking for the same address would count as a second request that the real site never makes */
  const dot = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  await context.route('**/media/uploads/2026/*s.png', (route) => route.fulfill({ status: 200, contentType: 'image/png', headers: { 'cache-control': 'public, max-age=31536000, immutable' }, body: dot }));
  const first = await context.newPage();
  await first.goto(H.SITE + '/', { waitUntil: 'load' });
  await first.waitForFunction(() => window.ElanDesignLayer && document.querySelectorAll('#notes .strip .card, #occ .strip .card').length >= 6, null, { timeout: 15000 });
  await H.quiet(first);
  const ids = await first.evaluate(() => {
    const L = ElanDesignLayer, out = [];
    Array.from(document.querySelectorAll('#notes .strip .card:not([data-elan-clone]), #occ .strip .card:not([data-elan-clone])')).forEach((c) => { const e = L.elements().find((x) => x.el === c); if (e) out.push(e.id); });
    return out;
  });
  await first.close();
  assert.ok(ids.length >= 6, 'both strips have their cards: ' + ids.length);
  const PICS = ids.map((x, i) => '/media/uploads/2026/' + String(i + 30).repeat(10).slice(0, 19) + 's.png');
  const design = { version: 1, edits: { all: {} } };
  ids.forEach((x, i) => { design.edits.all[x] = { style: { media: PICS[i] } }; });
  await context.route('**/design/home.json', (route) => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'cache-control': 'no-store' }, body: JSON.stringify(design) }));
  const page = await context.newPage();
  const seen = watchMedia(page);
  await page.goto(H.SITE + '/', { waitUntil: 'load' });
  await page.waitForFunction(() => document.querySelectorAll('#notes .strip .card[data-elan-clone]').length >= 2 && document.querySelectorAll('#occ .strip .card[data-elan-clone]').length >= 2, null, { timeout: 15000 });
  await H.quiet(page);
  const far = await page.evaluate(() => ['notes', 'occ'].map((s) => Math.round(document.querySelector('#' + s + ' .strip').getBoundingClientRect().top + scrollY)));
  assert.ok(far.every((y) => y > 844 + 900 + 200), 'both strips are well below the window and its margin: ' + far);
  assert.deepEqual(seen.filter((u) => PICS.includes(u)), [], 'the strips are far down, so none of their pictures is asked for at open');
  assert.ok(await page.evaluate(() => document.querySelectorAll('#notes .strip [data-elan-lazy-bg], #occ .strip [data-elan-lazy-bg]').length) >= 6, 'their cards keep their picture back');
  for (const sec of ['notes', 'occ']) {
    await page.evaluate((s) => { document.documentElement.style.scrollBehavior = 'auto'; document.querySelector('#' + s + ' .strip').scrollIntoView({ block: 'center', behavior: 'instant' }); }, sec);
    await H.quiet(page);
    const mid = await page.evaluate((s) => {
      const strip = document.querySelector('#' + s + ' .strip'), sr = strip.getBoundingClientRect(), mx = sr.left + sr.width / 2;
      let best = null, bd = 1e9; Array.from(strip.children).filter((c) => c.classList.contains('card')).forEach((c) => { const r = c.getBoundingClientRect(), d = Math.abs(r.left + r.width / 2 - mx); if (d < bd) { bd = d; best = c; } });
      const o = best.__elanOf || best, bg = getComputedStyle(o).backgroundImage;
      return { copy: best.hasAttribute('data-elan-clone'), bg };
    }, sec);
    assert.ok(!mid.copy, 'the strip stands on a real card');
    const got = PICS.filter((u) => seen.includes(u));
    assert.ok(got.length >= 1, 'the strip of #' + sec + ' is near now: the card in the middle (and its neighbours) have asked for their picture');
    assert.ok(/\/media\/uploads\//.test(mid.bg), 'the card in the middle of #' + sec + ' shows its picture: ' + mid.bg);
  }
  for (const u of PICS) assert.ok(seen.filter((x) => x === u).length <= 1, u + ' is asked for at most once');
  await context.close();
});

/* The owner's real design (design/home.json: rows, groups, 59 edits) on a made-up catalogue: a card of the design that has a picture must never end up with neither the picture nor the wait for it.
   The page puts an element's style back to a snapshot in several places (rows undone and built again, an edit taken off), and a snapshot taken while the picture was only waiting held `background-image:
   none`: put back over a picture that had come, and the wait forgotten, the card stayed white for good (owner, 26 Dec 2026: «صور كروت السكاشن وإعلان العطر لا تظهر»). */
test('no card of the saved design ends up white: it has its picture or is waiting for it, before and after the page is painted again, and a pager page swiped to gets its picture', async () => {
  const { context } = await H.openContext(browser, server, PHONE);
  const base = await (await fetch(server.local + '/design/home.json')).json();
  const smart = base.blocks.filter((b) => b.type === 'smart' && b.image);
  const refs = Array.from(new Set(base.blocks.filter((b) => b.type === 'smart').map((b) => b.ref)));
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
  const sections = refs.map((ref, i) => ({ id: id(700 + i), element_id: ref, name: 'سيكشن ' + ref, selection_mode: 'manual', filters: {}, items: [SA] }));
  await context.route('**/rest/v1/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname !== 'uvzpgctcyjjajmxgfdtf.supabase.co') return route.fallback();
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const table = url.pathname.replace('/rest/v1/', '');
    let rows = CATALOG[table] || [];
    if (table === 'editor_sections') { const ref = (url.searchParams.get('element_id') || '').replace(/^eq\./, ''); rows = sections.filter((x) => x.element_id === ref).map(({ id: i, name, selection_mode, filters }) => ({ id: i, name, selection_mode, filters })); }
    if (table === 'editor_section_items') { const sid = (url.searchParams.get('section_id') || '').replace(/^eq\./, ''); const x = sections.filter((y) => y.id === sid)[0]; rows = x ? x.items.map((p) => ({ product_size_id: p })) : []; }
    return route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify(rows) });
  });
  const page = await context.newPage();
  await page.goto(H.SITE + '/', { waitUntil: 'load' });
  await page.waitForFunction((n) => document.querySelectorAll('.elan-smartcard').length >= n, smart.filter((b) => b.kind !== 'perfumes').length, { timeout: 15000 });
  await page.waitForFunction((ids) => ids.every((x) => document.querySelector('[data-elan-id="' + x + '"]')), smart.filter((b) => b.kind === 'perfumes').map((b) => b.id), { timeout: 15000 });
  await H.quiet(page);
  /* where a card keeps its picture: on the card itself, except the glass cards of «إنشاء كارت عطر», whose picture lies behind the cards on a layer of its own (.elan-glass-bg) — the owner made one on 29 Dec 2026 and the design now has it */
  const lost = () => page.evaluate((want) => want.filter((b) => { const c = document.querySelector('.elan-smartcard[data-elan-id="' + b.id + '"], .elan-smart[data-elan-id="' + b.id + '"]'); if (!c) return true; const o = c.querySelector(':scope > .elan-glass-bg') || c; return !(/url\(/.test(o.style.backgroundImage || '') || o.getAttribute('data-elan-lazy-bg')); }).map((b) => b.id), smart.map((b) => ({ id: b.id })));
  assert.deepEqual(await lost(), [], 'at open every card with a picture has it or is waiting for it');
  /* down the whole page and back, a screen at a time, the way a visitor reads it */
  const total = await page.evaluate(() => document.documentElement.scrollHeight);
  for (let y = 0; y < total; y += 300) { await page.evaluate((v) => { document.documentElement.style.scrollBehavior = 'auto'; scrollTo(0, v); }, y); await page.waitForTimeout(40); }
  await H.quiet(page);
  assert.deepEqual(await lost(), [], 'after scrolling the page, none of them has lost its picture');
  /* the page painted again (the catalogue finishing, a resize, the design arriving again): the pictures are still there */
  await page.setViewportSize({ width: 360, height: 800 });
  await H.quiet(page);
  await page.setViewportSize({ width: PHONE.width, height: PHONE.height });
  await H.quiet(page);
  assert.deepEqual(await lost(), [], 'after the page was painted again none of them has lost its picture');
  /* every pager: a real swipe to each page, whose picture then comes */
  const pagers = await page.evaluate(() => document.querySelectorAll('.elan-pager-track').length);   // (as many as the owner's design has: from 27 Dec his groups are carousels and it has none, and he may choose them again; the pager of a made-up design is the test above)
  for (let i = 0; i < pagers; i++) {
    await page.evaluate((k) => { document.documentElement.style.scrollBehavior = 'auto'; const t = document.querySelectorAll('.elan-pager-track')[k]; scrollTo(0, t.getBoundingClientRect().top + scrollY - 150); }, i);
    await H.quiet(page);
    const y = await page.evaluate((k) => { const r = document.querySelectorAll('.elan-pager-track')[k].getBoundingClientRect(); return r.top + r.height / 2; }, i);
    const cards = await page.evaluate((k) => Array.from(document.querySelectorAll('.elan-pager-track')[k].children).map((c) => ({ id: c.getAttribute('data-elan-id'), pic: c.getAttribute('data-elan-media') === 'image' })), i);
    for (let n = 1; n < cards.length; n++) {
      await H.settled(page, (k) => document.querySelectorAll('.elan-pager-track')[k].scrollLeft, i);
      await H.touchSwipe(page, 90, y, 200, 12, 24);
      if (!cards[n].pic) continue;
      await page.waitForFunction((a) => { const c = document.querySelector('.elan-smartcard[data-elan-id="' + a + '"]'); return c && /url\(/.test(c.style.backgroundImage || '') && !c.getAttribute('data-elan-lazy-bg'); }, cards[n].id, { timeout: 4000 }).catch(() => {});
      const st = await page.evaluate((a) => { const c = document.querySelector('.elan-smartcard[data-elan-id="' + a + '"]'); return { left: Math.round(c.getBoundingClientRect().left), bg: /url\(/.test(c.style.backgroundImage || ''), lazy: !!c.getAttribute('data-elan-lazy-bg') }; }, cards[n].id);
      assert.ok(st.bg && !st.lazy, 'pager ' + i + ', page ' + (n + 1) + ' (' + cards[n].id + ') has its picture once the visitor is on it: ' + JSON.stringify(st));
    }
  }
  assert.deepEqual(await lost(), [], 'in the end none of them has lost its picture');
  await context.close();
});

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
