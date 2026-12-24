'use strict';
/* Owner, 2026-12-22: «لما بعمل من جانب الموبايل اسكرول بلاقي المتصفح قفل، بمعنى المنصة بتقفل، في حين أن أي ويب سايت لما بعمل اسكرول جانبي من حافة الموبايل بيطلع للصفحة اللي قبلها
   في التسلسل لحد ما يوصل للصفحة الرئيسية وتكون المحاولة الأخيرة هي خروج كامل من المنصة».
   Measured here in real Chromium with the browser's own history (page.goBack / goForward are the Back button and the edge swipe):
   (1) from a page deep in the trail, Back takes one step at a time (perfume › the page of its card › home) and only from the home page does the next Back leave the platform;
   (2) an open menu or sheet is closed by Back before the page moves, and one the visitor closed himself leaves no dead Back press behind;
   (3) the trail's own «الرئيسية» leaves nothing behind, and Forward changes nothing the page shows;
   (4) a link to a place on the page (the menu's logo) adds no entry of its own to the history;
   (5) the editor's preview does not touch the history at all. */
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./harness.js');

const pw = H.loadPlaywright();
let browser, server;
test.before(async () => { server = await H.startServer(); browser = await pw.chromium.launch({ args: ['--no-sandbox'] }); });
test.after(async () => { if (browser) await browser.close(); if (server) await server.stop(); });

const id = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const S1 = id(1);
const ITEMS = [];
for (let i = 0; i < 6; i++) ITEMS.push({ k: 'M' + i, name: 'عطر رجالي ' + String.fromCharCode(0x0623 + i), gender: 'men', brand: 'ماركة', price: 500 - i * 10 });
const P = {}, SZ = {}, SP = {};
ITEMS.forEach((it, i) => { P[it.k] = id(100 + i * 10); SZ[it.k] = id(101 + i * 10); SP[it.k] = id(102 + i * 10); });
const offer = (it) => ({ product_size_id: SZ[it.k], product_id: P[it.k], store_product_id: SP[it.k], store_id: S1, store_name: 'متجر ألف', price: it.price, currency: 'EGP', stock_quantity: 5, price_includes_tax: true, price_includes_shipping: false, price_basis: 'price', old_price: null, offer_kind: null });
const TABLES = {
  public_brands: [{ name: 'ماركة', slug: 'brand' }],
  public_stores: [{ id: S1, name: 'متجر ألف', short_description: '' }],
  public_products: ITEMS.map((it) => ({ id: P[it.k], name: it.name, brand_name: it.brand, sales_count: 0, views_count: 0, search_count: 0, average_rating: null, reviews_count: 0, short_description: '', official_description: '', composition: '', gender: it.gender })),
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
    return route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify(TABLES[url.pathname.replace('/rest/v1/', '')] || []) });
  });
};

async function openHome(width) {
  const { context } = await H.openContext(browser, server, width || H.WIDTHS[0]);
  await withCatalog(context);
  const page = await context.newPage();
  await page.goto(H.SITE + '/', { waitUntil: 'load' });
  await page.waitForFunction((n) => window.ElanDesignLayer && ElanDesignLayer.current() !== null && typeof PERFUMES !== 'undefined' && PERFUMES.length === n && DATA_READY, ITEMS.length, { timeout: 15000 });
  await H.quiet(page);
  return { context, page };
}

/* What the page shows: is it an inner page, how deep is the trail, what is open on top of it. */
const shown = (page) => page.evaluate(() => {
  const s = document.getElementById('sheet'), m = document.getElementById('menu');
  return {
    inner: document.body.classList.contains('inner'),
    trail: Array.from(document.querySelectorAll('#view .bc a, #view .bc b')).map((e) => e.textContent.trim()),
    sheet: !!(s && !s.hasAttribute('hidden')), menu: !!(m && m.classList.contains('open')), hash: location.hash
  };
});
/* The history holds what the page shows: its top entry says the same depth and the same «something is open». A Back press made before this is true is made while the history is still moving. */
const inSync = (page) => page.waitForFunction(() => {
  const s = document.getElementById('sheet'), m = document.getElementById('menu');
  const open = !!((s && !s.hasAttribute('hidden')) || (m && m.classList.contains('open')));
  const st = history.state && history.state.elan === 1 ? history.state : { d: 0, o: 0 };
  return st.d === TH.depth() && !!st.o === open;
}, null, { timeout: 5000 });
const press = (page, sel) => page.evaluate((q) => document.querySelector(q).click(), sel);
const waitShown = (page, fn, arg) => page.waitForFunction(fn, arg, { timeout: 5000 });
const leftThePlatform = async (page) => { await page.goBack(); assert.equal(page.url(), 'about:blank', 'the last Back leaves the platform'); };

test('Back goes one step at a time through the trail, and only from the home page does it leave the platform', async () => {
  const { context, page } = await openHome();
  try {
    assert.equal(await page.evaluate(() => TH.on), true, 'the history follows the trail');
    await press(page, '#cats .card.art');                                  // home › a category
    await waitShown(page, () => document.body.classList.contains('inner') && !!document.querySelector('#view .card.pf'));
    assert.equal((await shown(page)).trail.length, 2);
    await press(page, '#view .card.pf');                                   // home › the category › a perfume
    await waitShown(page, () => document.querySelectorAll('#view .bc a, #view .bc b').length === 3);
    await inSync(page);
    assert.equal(await page.evaluate(() => history.state.d), 2, 'each step of the trail is an entry of the history');

    await page.goBack();                                                   // the perfume → the page of the category
    await waitShown(page, () => document.querySelectorAll('#view .bc a, #view .bc b').length === 2);
    let now = await shown(page);
    assert.ok(now.inner && now.trail.length === 2, 'one step back: the page of the category: ' + JSON.stringify(now));
    await page.goBack();                                                   // → the home page
    await waitShown(page, () => !document.body.classList.contains('inner'));
    now = await shown(page);
    assert.equal(now.inner, false, 'one more: the home page');
    assert.equal(page.url().startsWith(H.SITE), true, 'still on the platform');
    await leftThePlatform(page);                                           // only now does Back leave
  } finally { await context.close(); }
});

test('an open menu or sheet is closed by Back before the page moves, and one the visitor closed himself leaves no dead Back press', async () => {
  const { context, page } = await openHome();
  try {
    /* on an inner page: the menu, then the cart sheet */
    await press(page, '#cats .card.art');
    await waitShown(page, () => document.body.classList.contains('inner') && !!document.querySelector('#view .card.pf'));
    await inSync(page);
    await press(page, '#mb');
    await waitShown(page, () => document.getElementById('menu').classList.contains('open'));
    await inSync(page);
    await page.goBack();
    await waitShown(page, () => !document.getElementById('menu').classList.contains('open'));
    let now = await shown(page);
    assert.ok(now.inner && now.trail.length === 2 && !now.menu, 'Back closed the menu and the page stayed: ' + JSON.stringify(now));
    await page.evaluate(() => sheet('cart'));
    await waitShown(page, () => !document.getElementById('sheet').hasAttribute('hidden'));
    await inSync(page);
    await page.goBack();
    await waitShown(page, () => document.getElementById('sheet').hasAttribute('hidden'));
    now = await shown(page);
    assert.ok(now.inner && now.trail.length === 2 && !now.sheet, 'Back closed the sheet and the page stayed: ' + JSON.stringify(now));
    await page.goBack();
    await waitShown(page, () => !document.body.classList.contains('inner'));

    /* at the home page: the visitor opens the menu and shuts it with the button; the next Back must leave at once */
    await press(page, '#mb');
    await waitShown(page, () => document.getElementById('menu').classList.contains('open'));
    await inSync(page);
    await press(page, '#mb');
    await waitShown(page, () => !document.getElementById('menu').classList.contains('open'));
    await inSync(page);
    await leftThePlatform(page);
  } finally { await context.close(); }
});

test('a product opened from a sheet takes the sheet\'s place in the history, and Back from it goes home, not to a sheet that is no longer there', async () => {
  const { context, page } = await openHome();
  try {
    await page.evaluate(() => sheet('cart'));
    await waitShown(page, () => !document.getElementById('sheet').hasAttribute('hidden'));
    await inSync(page);
    /* the visitor opens a page while the sheet is open (as a link inside the sheet does): the sheet is shut and the page opens */
    await page.evaluate(() => { closeSheet(); go('col|cats|0'); });
    await waitShown(page, () => document.body.classList.contains('inner'));
    await inSync(page);
    await page.goBack();
    await waitShown(page, () => !document.body.classList.contains('inner'));
    const now = await shown(page);
    assert.ok(!now.inner && !now.sheet, 'Back from the page: the home page, with no sheet: ' + JSON.stringify(now));
    await leftThePlatform(page);
  } finally { await context.close(); }
});

test('the trail\'s «الرئيسية» leaves nothing behind (the next Back leaves the platform), and Forward changes nothing the page shows', async () => {
  const { context, page } = await openHome();
  try {
    await press(page, '#cats .card.art');
    await waitShown(page, () => document.body.classList.contains('inner') && !!document.querySelector('#view .card.pf'));
    await press(page, '#view .card.pf');
    await waitShown(page, () => document.querySelectorAll('#view .bc a, #view .bc b').length === 3);
    await inSync(page);
    await press(page, '#view .bc a[data-bc="0"]');                         // «الرئيسية» of the trail
    await waitShown(page, () => !document.body.classList.contains('inner'));
    await inSync(page);
    assert.equal(await page.evaluate(() => (history.state && history.state.d) || 0), 0, 'the entries of the pages that were left are off the history\'s top');

    /* Forward lands on an entry that is not what the page shows: the page keeps its own word */
    await page.goForward();
    await page.waitForTimeout(300);                                       // a Forward that is turned back is the history moving, not something the page shows; nothing to wait for but its end
    await inSync(page);
    const now = await shown(page);
    assert.equal(now.inner, false, 'Forward did not bring a page back: ' + JSON.stringify(now));
    await leftThePlatform(page);
  } finally { await context.close(); }
});

test('a link to a place on the page (the menu\'s logo) adds no entry to the history: one Back from there still leaves the platform', async () => {
  const { context, page } = await openHome();
  try {
    await press(page, '#mb');
    await waitShown(page, () => document.getElementById('menu').classList.contains('open'));
    await inSync(page);
    await press(page, '#menu a.mlogo');
    await waitShown(page, () => !document.getElementById('menu').classList.contains('open'));
    await inSync(page);
    assert.equal((await shown(page)).hash, '', 'the address did not take a «#»');
    await leftThePlatform(page);
  } finally { await context.close(); }
});

test('the editor\'s preview does not touch the history', async () => {
  const { context } = await H.openContext(browser, server, H.WIDTHS[0]);
  await withCatalog(context);
  await context.route('**/__editor-host', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><iframe id="f" src="/?elan_editor=1" style="width:390px;height:800px"></iframe>' }));
  try {
    const page = await context.newPage();
    await page.goto(H.SITE + '/__editor-host', { waitUntil: 'load' });
    const frame = await (async () => { for (let i = 0; i < 60; i++) { const f = page.frames().find((x) => x !== page.mainFrame()); if (f) return f; await page.waitForTimeout(100); } throw new Error('no frame'); })();
    await frame.waitForFunction(() => window.ELAN_EDITOR_PREVIEW === true && typeof go === 'function' && typeof TH !== 'undefined', null, { timeout: 15000 });
    assert.equal(await frame.evaluate(() => TH.on), false, 'the history is not followed in the preview');
    const before = await frame.evaluate(() => history.length);
    await frame.evaluate(() => go('col|cats|0'));
    await frame.waitForFunction(() => document.body.classList.contains('inner'), null, { timeout: 5000 });
    assert.equal(await frame.evaluate(() => history.length), before, 'no entry was added');
    assert.equal(await frame.evaluate(() => history.state), null);
  } finally { await context.close(); }
});
