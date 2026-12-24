'use strict';
/* Owner, 2026-12-18: «في تسلسل دخول الصفحات… بالضغط على كارت فئة رجالي يكون التسلسل الرئيسية ثم رجالي، وعند الضغط على كارت عطر داخل صفحة رجالي يكون التسلسل الرئيسية ثم رجالي ثم اسم العطر،
   وبالضغط على رجالي أرجع لنفس الصفحة اللي دخلت منها بالضغط على كارت العطر ويوقف عند نفس كارت العطر اللي ضغطت عليه، وبالضغط على الرئيسية أرجع لنفس كارت فئة رجالي اللي دخلت منه، ونفس الشيء لأي كارت
   أضغط عليه وأفتحه (النوتات، المناسبات، ماستر بيسيز وأقسامه الداخلية، كروت البراندات، وصفحات السكاشن)».
   Measured here in real Chromium at three widths, against a catalog that is long enough to scroll:
   (1) a card of the home page opens الرئيسية › the card (no «الفئات» / «البراندات» step in between), a perfume inside it adds only its name;
   (2) «رجالي» in the trail is the same page as it was left (the filters the visitor chose and the place on the page: the card he pressed is where it was in the window), and «الرئيسية» is the same card of the home page;
   (3) the same for the card of an occasion, a note, a brand, Masterpieces and the page of a section's card;
   (4) the hub page of a section (go('sec|cats')) stays a step when the visitor came through it, and a perfume after a perfume does not make the trail deeper;
   (5) the places and the filters are read from the page, never compared with a number. */
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./harness.js');

const pw = H.loadPlaywright();
let browser, server;
test.before(async () => { server = await H.startServer(); browser = await pw.chromium.launch({ args: ['--no-sandbox'] }); });
test.after(async () => { if (browser) await browser.close(); if (server) await server.stop(); });

const id = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const S1 = id(1);
/* 20 men's perfumes of two brands (10 each), 3 women's, so that a page of «رجالي» is long and a brand filter changes it. */
const ITEMS = [];
for (let i = 0; i < 20; i++) ITEMS.push({ k: 'M' + i, name: 'عطر رجالي ' + String.fromCharCode(0x0623 + i), gender: 'men', brand: i % 2 ? 'ماركة' : 'براند', price: 500 - i * 10 });
for (let i = 0; i < 3; i++) ITEMS.push({ k: 'W' + i, name: 'عطر نسائي ' + String.fromCharCode(0x0623 + i), gender: 'women', brand: 'ماركة', price: 90 - i });
const P = {}, SZ = {}, SP = {};
ITEMS.forEach((it, i) => { P[it.k] = id(100 + i * 10); SZ[it.k] = id(101 + i * 10); SP[it.k] = id(102 + i * 10); });
const offer = (it) => ({ product_size_id: SZ[it.k], product_id: P[it.k], store_product_id: SP[it.k], store_id: S1, store_name: 'متجر ألف', price: it.price, currency: 'EGP', stock_quantity: 5, price_includes_tax: true, price_includes_shipping: false });
const TABLES = {
  public_brands: [{ name: 'ماركة', slug: 'brand' }, { name: 'براند', slug: 'brand2' }],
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

const trail = (page) => page.evaluate(() => Array.from(document.querySelectorAll('#view .bc a, #view .bc b')).map((e) => e.textContent.trim()));
async function openHome(size) {
  const { context } = await H.openContext(browser, server, size);
  await withCatalog(context);
  const page = await context.newPage();
  await page.goto(H.SITE + '/', { waitUntil: 'load' });
  await page.waitForFunction((n) => window.ElanDesignLayer && ElanDesignLayer.current() !== null && typeof PERFUMES !== 'undefined' && PERFUMES.length === n && DATA_READY, ITEMS.length, { timeout: 15000 });
  await H.quiet(page);
  return { context, page };
}
/* A card of the home page brought to the middle of the window (instant: the page scrolls smoothly in its own style); its place measured. */
const showCard = (page, selector) => page.evaluate((s) => {
  document.documentElement.style.scrollBehavior = 'auto';
  const c = document.querySelector(s); c.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
  const r = c.getBoundingClientRect();
  return { y: scrollY, x: Math.min(Math.max(r.left + r.width / 2, 6), innerWidth - 6), cy: r.top + r.height / 2 };
}, selector);
const waitInner = (page) => page.waitForFunction(() => document.body.classList.contains('inner'), null, { timeout: 4000 });
/* The n-th perfume card of the page, brought to the middle of the window: its name, its place in the window and the place of the page. */
const pickCard = (page, n) => page.evaluate((i) => {
  document.documentElement.style.scrollBehavior = 'auto';
  const c = document.querySelectorAll('#res .card.pf')[i]; c.scrollIntoView({ block: 'center', behavior: 'instant' });
  const r = c.getBoundingClientRect();
  return { name: c.querySelector('h4').textContent.trim(), top: r.top, y: scrollY, x: Math.min(Math.max(r.left + r.width / 2, 6), innerWidth - 6), cy: r.top + r.height / 2 };
}, n);
const cardNow = (page, name) => page.evaluate((n) => {
  const c = Array.from(document.querySelectorAll('#res .card.pf')).filter((e) => e.querySelector('h4').textContent.trim() === n)[0];
  return c ? { top: c.getBoundingClientRect().top, y: scrollY } : null;
}, name);

for (const size of H.WIDTHS) {
  test('at ' + size.width + 'px a category card is الرئيسية › رجالي; the perfume adds its name; «رجالي» comes back to the same filters and the same perfume; «الرئيسية» to the same card', async () => {
    const { context, page } = await openHome(size);
    try {
      const at = await showCard(page, '#cats .card[data-go="col|cats|0"]');
      await page.mouse.click(at.x, at.cy);
      await waitInner(page);
      assert.deepEqual(await trail(page), ['الرئيسية', 'رجالي'], 'no «الفئات» step in between');
      assert.equal(await page.evaluate(() => document.querySelectorAll('#res .card.pf').length), 20, 'the men\'s perfumes, all of them');
      await page.click('#view .filter-head');   // (the panel of the filters is closed until it is pressed)
      await page.selectOption('select[data-k="br"]', { label: 'ماركة' });
      assert.equal(await page.evaluate(() => document.querySelectorAll('#res .card.pf').length), 10, 'the brand filter keeps ten');
      const pick = await pickCard(page, 6);
      assert.ok(pick.y > 200, 'the page is scrolled down to the perfume: ' + pick.y);
      await page.mouse.click(pick.x, pick.cy);
      await page.waitForFunction(() => document.querySelectorAll('#view .bc a, #view .bc b').length === 3, null, { timeout: 4000 });
      assert.deepEqual(await trail(page), ['الرئيسية', 'رجالي', pick.name], 'the trail of the perfume: the category in the middle, the perfume at the end');
      await page.click('#view .bc a[data-bc="1"]');
      assert.deepEqual(await trail(page), ['الرئيسية', 'رجالي']);
      assert.equal(await page.evaluate(() => document.querySelector('.filter-panel').open), true, 'the panel is open as he left it');
      assert.equal(await page.evaluate(() => document.querySelector('select[data-k="br"]').value), 'ماركة', 'the filter the visitor chose is still chosen');
      assert.equal(await page.evaluate(() => document.querySelectorAll('#res .card.pf').length), 10, 'and the page shows what it showed');
      const back = await cardNow(page, pick.name);
      assert.ok(back, 'the perfume he pressed is on the page');
      assert.ok(Math.abs(back.y - pick.y) <= 2, 'the page is where it was: ' + back.y + ' against ' + pick.y);
      assert.ok(Math.abs(back.top - pick.top) <= 2, 'and the perfume he pressed is where it was in the window: ' + back.top.toFixed(1) + ' against ' + pick.top.toFixed(1));
      /* again: the step keeps what it is left with each time */
      const second = await pickCard(page, 2);
      await page.mouse.click(second.x, second.cy);
      await page.waitForFunction(() => document.querySelectorAll('#view .bc a, #view .bc b').length === 3, null, { timeout: 4000 });
      await page.click('#view .bc a[data-bc="1"]');
      const again = await cardNow(page, second.name);
      assert.ok(again && Math.abs(again.top - second.top) <= 2, 'the second time it stops at the second perfume');
      /* «الرئيسية» is the card of the home page */
      await page.click('#view .bc a[data-bc="0"]');
      await page.waitForFunction(() => !document.body.classList.contains('inner'), null, { timeout: 4000 });
      await page.waitForTimeout(150);   // (a slide, if there were one, would still be moving here)
      assert.ok(Math.abs(await page.evaluate(() => scrollY) - at.y) <= 2, 'the card of the home page the visitor pressed, not the hero');
    } finally { await context.close(); }
  });
}

for (const size of [H.WIDTHS[0], H.WIDTHS[2]]) {
  for (const [group, label] of [['occ', 'a card of the occasions'], ['notes', 'a card of the notes']]) {
    test('at ' + size.width + 'px ' + label + ' is الرئيسية › its name, and «الرئيسية» comes back to it', async () => {
      const { context, page } = await openHome(size);
      try {
        const sel = '#' + group + ' .card[data-go^="col|' + group + '|"]';
        const at = await showCard(page, sel);
        await page.mouse.click(at.x, at.cy);
        await waitInner(page);
        const t = await trail(page);
        assert.equal(t.length, 2, 'two steps: ' + t.join(' › '));
        assert.equal(t[0], 'الرئيسية');
        assert.ok(t[1] && !/^\d+$/.test(t[1]), 'called by its name, not by its position: ' + t[1]);
        await page.click('#view .bc a[data-bc="0"]');
        await page.waitForFunction(() => !document.body.classList.contains('inner'), null, { timeout: 4000 });
        await page.waitForTimeout(150);
        assert.ok(Math.abs(await page.evaluate(() => scrollY) - at.y) <= 2, 'the same card of the home page');
      } finally { await context.close(); }
    });
  }

  test('at ' + size.width + 'px a brand card is الرئيسية › the brand, a perfume adds its name, and the brand comes back to the same perfume', async () => {
    const { context, page } = await openHome(size);
    try {
      const sel = '#brands .card.brandc[data-go^="brand|"]';
      await page.waitForSelector(sel, { timeout: 10000 });
      const at = await showCard(page, sel);
      const go = await page.evaluate((s) => document.querySelector(s).dataset.go, sel);
      await page.mouse.click(at.x, at.cy);
      await waitInner(page);
      const t = await trail(page);
      assert.equal(t.length, 2, 'no «البراندات» step in between: ' + t.join(' › '));
      assert.equal(t[1], go.split('|')[1]);
      const pick = await pickCard(page, 3);
      await page.mouse.click(pick.x, pick.cy);
      await page.waitForFunction(() => document.querySelectorAll('#view .bc a, #view .bc b').length === 3, null, { timeout: 4000 });
      assert.deepEqual(await trail(page), ['الرئيسية', t[1], pick.name]);
      await page.click('#view .bc a[data-bc="1"]');
      const back = await cardNow(page, pick.name);
      assert.ok(back && Math.abs(back.top - pick.top) <= 2, 'it stops at the perfume he pressed');
    } finally { await context.close(); }
  });

  test('at ' + size.width + 'px a hub page stays a step when the visitor came through it, and a perfume after a perfume does not make the trail deeper', async () => {
    const { context, page } = await openHome(size);
    try {
      await page.evaluate(() => go('sec|cats'));
      assert.deepEqual(await trail(page), ['الرئيسية', 'الفئات']);
      await page.click('#view .taxo-grid .card[data-go="col|cats|men"], #view .taxo-grid .card:first-child');
      assert.deepEqual(await trail(page), ['الرئيسية', 'الفئات', 'رجالي'], 'through the hub the hub is a step');
      const pick = await pickCard(page, 1);
      await page.mouse.click(pick.x, pick.cy);
      await page.waitForFunction(() => document.querySelectorAll('#view .bc a, #view .bc b').length === 4, null, { timeout: 4000 });
      /* a perfume opened from the page of a perfume replaces it (the trail of a perfume page is not a history of perfumes) */
      await page.evaluate((s) => go('prod|' + s, document.querySelector('#view .bc')), (await page.evaluate(() => PERFUMES.filter((p) => p.gender === 'women')[0].id)));
      const t = await trail(page);
      assert.equal(t.length, 4, 'still four steps: ' + t.join(' › '));
      assert.deepEqual(t.slice(0, 3), ['الرئيسية', 'الفئات', 'رجالي']);
      await page.click('#view .bc a[data-bc="2"]');
      assert.deepEqual(await trail(page), ['الرئيسية', 'الفئات', 'رجالي']);
      assert.equal(await page.evaluate(() => document.querySelectorAll('#res .card.pf').length), 20);
      await page.click('#view .bc a[data-bc="1"]');
      assert.deepEqual(await trail(page), ['الرئيسية', 'الفئات']);
    } finally { await context.close(); }
  });

  test('at ' + size.width + 'px Masterpieces is الرئيسية › MASTERPIECES and its chip is still chosen when the visitor comes back from a perfume', async () => {
    const { context, page } = await openHome(size);
    try {
      const sel = '[data-go="sec|master"]';
      await page.waitForSelector(sel, { state: 'attached', timeout: 10000 });
      await showCard(page, sel);
      await page.evaluate((s) => document.querySelector(s).click(), sel);   // (the owner's saved offsets can put this card partly outside a narrow window: a click of the element itself, which is what a press on it does)
      await waitInner(page);
      assert.deepEqual(await trail(page), ['الرئيسية', 'MASTERPIECES']);
      await page.click('#view .chip[data-ind="views"]');
      assert.equal(await page.evaluate(() => document.querySelector('#view .chip.on') && document.querySelector('#view .chip.on').dataset.ind), 'views');
      await page.evaluate(() => go('prod|' + PERFUMES[0].id, document.querySelector('#view .bc')));
      assert.equal((await trail(page)).length, 3);
      await page.click('#view .bc a[data-bc="1"]');
      assert.equal(await page.evaluate(() => document.querySelector('#view .chip.on') && document.querySelector('#view .chip.on').dataset.ind), 'views', 'the chip the visitor chose is still on');
    } finally { await context.close(); }
  });
}

/* Nothing in the page (the menu, the header, a sheet) is a card of the page: it starts a new trail from the home page. */
test('a perfume opened from outside the page (the quick search, the menu) starts a trail from the home page', async () => {
  const { context, page } = await openHome(H.WIDTHS[0]);
  try {
    await page.evaluate(() => go('sec|cats'));
    await page.click('#view .taxo-grid .card:first-child');
    assert.equal((await trail(page)).length, 3);
    await page.evaluate(() => go('prod|' + PERFUMES[0].id));
    assert.equal((await trail(page)).length, 2, 'الرئيسية › the perfume (a link outside the page does not add itself to the trail of the page): ' + (await trail(page)).join(' › '));
  } finally { await context.close(); }
});
