'use strict';
/* Owner, 2026-12-18 changed the trail (page-trail.chromium.js is its test): a card opens الرئيسية › the card, with none of the steps in between («الفئات»، «البراندات»…); the steps this file still
   pins are the ones that stand (the place «الرئيسية» returns to, the cards of the hub pages, the sizes and pictures of the cards). The words below about «الرئيسية › الفئات › رجالي» are the owner's of 26 Nov, replaced by this.
   Owner, 2026-11-26: «لما ادخل سيكشن أو كارت وأطلع منه بالضغط على الرئيسية في تسلسل الدخول بلاقيها ترميني بره عند الهيرو وليس عند السيكشن أو الكارت اللي أنا ضغطت عليه...
   وكروت الفئات لما أضغط على كارت مثلا رجالي وأدخله يكون تسلسل الدخول الرئيسية ثم الفئات ثم رجالي، ولما أضغط على الفئات تفتح صفحة فيها كروت الفئات، ونفس الكلام على كروت المناسبات وكروت النوتات العطرية».
   Measured here in real Chromium at the three widths:
   (1) «الرئيسية» of the trail returns to the place the visitor left the home page from (the section or the card he pressed), after a card, after the menu (the page is frozen under it, scrollY reads 0),
       and after moving from one inner page to another (which must not overwrite the place with the top of the page); the place is read from the page, never from a number;
   (2) the trail of a category / occasion / note is الرئيسية › the section › the item, and the section is a page of its own cards (one per item, as on the home page), the item opens its perfumes;
   (3) the Categories cards of the home page link by position (col|cats|0: the owner's saved edits are keyed to that text) and still open «رجالي» with the men's perfumes, not a page called «0» with nothing in it;
   (4) owner, 2026-11-26 14:03 and 18:01: the page of the Categories / Occasions / Notes and the page of the Brands show the cards of the home page AS THEY ARE DRAWN NOW (the size and the picture or logo the owner gave each one in the
       editor), not new cards drawn from the page's own defaults (they showed the very first size and the first pictures, and the brand cards no logo at all). The page's cards are compared with the home page's cards read from the
       home page itself, never with a number (the owner changes sizes and pictures from the editor). */
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./harness.js');

const pw = H.loadPlaywright();
let browser, server;
test.before(async () => { server = await H.startServer(); browser = await pw.chromium.launch({ args: ['--no-sandbox'] }); });
test.after(async () => { if (browser) await browser.close(); if (server) await server.stop(); });

const trail = (page) => page.evaluate(() => Array.from(document.querySelectorAll('#view .bc a, #view .bc b')).map((e) => e.textContent.trim()));
/* What a card shows, read from the card itself: its link, its words, the picture or video it draws (its own background, or the img / video inside it) and the frame it has. */
const shape = (c) => {
  const r = c.getBoundingClientRect(), h = c.querySelector('h4');
  return {
    go: c.dataset.go, text: h ? h.textContent.trim() : '',
    media: [c.style.backgroundImage].concat(Array.from(c.querySelectorAll('img, video')).map((e) => e.getAttribute('src') || '')).join('|'),
    sized: !!c.style.width, w: Math.round(r.width), h: Math.round(r.height)
  };
};
const shapes = (page, selector) => page.evaluate((a) => { const f = new Function('return ' + a.fn)(); return Array.from(document.querySelectorAll(a.sel)).filter((c) => getComputedStyle(c).display !== 'none').map(f); }, { sel: selector, fn: shape.toString() });
async function openHome(size, setup) {
  const { context } = await H.openContext(browser, server, size);
  if (setup) await setup(context);
  const page = await context.newPage();
  await page.goto(H.SITE + '/', { waitUntil: 'load' });
  await page.waitForFunction(() => window.ElanDesignLayer && ElanDesignLayer.current() !== null && typeof document.getElementById('mb').onclick === 'function', null, { timeout: 15000 });   // (the store script has built the page and the menu button works: a click before that is lost)
  await H.quiet(page);
  return { context, page };
}
/* A card of the home page brought to the middle of the window (the page scrolls smoothly by its stylesheet: instant here), its place and the place of the page measured. */
const showCard = (page, selector) => page.evaluate((s) => {
  document.documentElement.style.scrollBehavior = 'auto';
  const c = document.querySelector(s); c.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
  const r = c.getBoundingClientRect();
  return { y: scrollY, top: r.top, x: Math.min(Math.max(r.left + r.width / 2, 6), innerWidth - 6), cy: r.top + r.height / 2 };
}, selector);
const homeBack = async (page) => {
  await page.click('#view .bc a[data-bc="0"]');
  await page.waitForFunction(() => !document.body.classList.contains('inner'), null, { timeout: 4000 });
  await page.waitForTimeout(150);   // (the page must not slide anywhere after it is shown: an animation, if it existed, would still be moving here)
};

for (const size of H.WIDTHS) {
  test('at ' + size.width + 'px «الرئيسية» of the trail returns to the card the visitor pressed, not to the hero', async () => {
    const { context, page } = await openHome(size);
    try {
      const at = await showCard(page, '#occ .card[data-go^="col|occ|"]:not([data-elan-clone])');
      assert.ok(at.y > 300, 'the card is down the page: ' + at.y);
      await page.mouse.click(at.x, at.cy);
      await page.waitForFunction(() => document.body.classList.contains('inner'), null, { timeout: 4000 });
      assert.equal((await trail(page)).length, 2, 'a card of the occasions opened its own page, الرئيسية › the card, with no step in between: ' + (await trail(page)).join(' › '));
      assert.equal(await page.evaluate(() => scrollY), 0, 'the inner page is shown from its top');
      await homeBack(page);
      const back = await page.evaluate(() => { const r = document.querySelector('#occ .card[data-go^="col|occ|"]:not([data-elan-clone])').getBoundingClientRect(); return { y: scrollY, top: r.top }; });
      assert.ok(Math.abs(back.y - at.y) <= 2, 'the page is where it was (not at the hero): ' + back.y + ' against ' + at.y);
      assert.ok(Math.abs(back.top - at.top) <= 2, 'and the card is where it was in the window: ' + back.top.toFixed(1) + ' against ' + at.top.toFixed(1));
    } finally { await context.close(); }
  });

  test('at ' + size.width + 'px the place is kept through the menu (the page is frozen under it) and through inner pages', async () => {
    const { context, page } = await openHome(size);
    try {
      const at = await showCard(page, '#occ .card[data-go^="col|occ|"]:not([data-elan-clone])');
      await page.click('#mb');
      await page.waitForFunction(() => document.body.classList.contains('sheet-open'), null, { timeout: 4000 });
      assert.equal(await page.evaluate(() => scrollY), 0, 'the page is held still under the menu: scrollY reads 0 there');
      await page.click('#menu [data-go="sec|occ"]');
      await page.waitForFunction(() => document.body.classList.contains('inner') && !document.body.classList.contains('sheet-open'), null, { timeout: 4000 });
      assert.deepEqual(await trail(page), ['الرئيسية', (await trail(page))[1]], 'the menu opened the page of the occasions');
      await homeBack(page);
      assert.ok(Math.abs(await page.evaluate(() => scrollY) - at.y) <= 2, 'after the menu, «الرئيسية» returns to where he was, not to the hero');
      /* home → the page of the occasions → a card → «مناسبات» of the trail → a card → «الرئيسية»: moving between inner pages did not overwrite the place with the top of the page */
      await page.evaluate(() => go('sec|occ'));
      await page.click('#view .taxo-grid .card:first-child');
      await page.click('#view .bc a[data-bc="1"]');
      await page.click('#view .taxo-grid .card:nth-child(2)');
      assert.equal((await trail(page)).length, 3);
      await homeBack(page);
      assert.ok(Math.abs(await page.evaluate(() => scrollY) - at.y) <= 2, 'and after three inner pages it is still the place he left the home page from');
    } finally { await context.close(); }
  });

  for (const [group, menu] of [['cats', 'الفئات'], ['occ', 'مناسبات'], ['notes', 'نوتات عطرية']]) {
    test('at ' + size.width + 'px «' + menu + '» is a page of its own cards (the home page\'s cards as drawn now), and a card is الرئيسية › ' + menu + ' › the card', async () => {
      const { context, page } = await openHome(size);
      try {
        const home = await shapes(page, '#main #' + group + ' .card:not([data-elan-clone])');   // the strips of Notes and Occasions hold copies of their cards for the loop (design-layer.js loopStrip)
        await page.evaluate((g) => go('sec|' + g), group);
        assert.deepEqual(await trail(page), ['الرئيسية', menu], 'the trail of the page of the section');
        const cards = await shapes(page, '#view .taxo-grid .card');
        assert.ok(home.length >= 3, 'the home page has the cards of this section: ' + home.length);
        assert.deepEqual(cards.map((c) => [c.go, c.text, c.media]), home.map((c) => [c.go, c.text, c.media]), 'one card per card of the home page, with its link, its words and the picture it has there');
        cards.forEach((c, i) => {
          if (home[i].sized) assert.ok(Math.abs(c.w - home[i].w) <= 1 && Math.abs(c.h - home[i].h) <= 1, 'a card the owner sized in the editor has the same frame on its page: ' + JSON.stringify([c, home[i]]));
          else assert.ok(c.w > 150 && c.h > 100, 'a card of the page is a card: ' + JSON.stringify(c));
        });
        assert.equal(await page.evaluate(() => document.querySelectorAll('#view .section-perfume-grid').length), 0, 'the page of the section is not a heap of perfumes');
        await page.click('#view .taxo-grid .card:nth-child(2)');
        const item = (await trail(page))[2];
        assert.deepEqual(await trail(page), ['الرئيسية', menu, item], 'the trail of an item: the section in the middle, the item at the end');
        assert.ok(item && !/^\d+$/.test(item), 'the item is called by its name, not by its position: ' + item);
        assert.equal(await page.evaluate(() => document.querySelectorAll('#view .taxo-grid').length), 0, 'the page of an item is the page of its perfumes');
        await page.click('#view .bc a[data-bc="1"]');
        assert.deepEqual(await trail(page), ['الرئيسية', menu], 'pressing the section in the trail opens the page of its cards');
        assert.equal(await page.evaluate(() => document.querySelectorAll('#view .taxo-grid .card').length), await page.evaluate((g) => document.querySelectorAll('#main #' + g + ' .card:not([data-elan-clone])').length, group));
      } finally { await context.close(); }
    });
  }
}

/* The Categories cards of the home page link by position (the owner's saved edits are keyed to the text col|cats|0) and the page they open goes by key. */
const id = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const S1 = id(1);
const ITEMS = [{ k: 'A', name: 'عطر رجالي أول', gender: 'men' }, { k: 'B', name: 'عطر رجالي ثان', gender: 'men' }, { k: 'C', name: 'عطر نسائي أول', gender: 'women' }];
const P = {}, SZ = {}, SP = {};
ITEMS.forEach((it, i) => { P[it.k] = id(10 + i * 10); SZ[it.k] = id(11 + i * 10); SP[it.k] = id(12 + i * 10); });
const offer = (it) => ({ product_size_id: SZ[it.k], product_id: P[it.k], store_product_id: SP[it.k], store_id: S1, store_name: 'متجر ألف', price: 100, currency: 'EGP', stock_quantity: 5, price_includes_tax: true, price_includes_shipping: false });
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
    return route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify(TABLES[url.pathname.replace('/rest/v1/', '')] || []) });
  });
};

for (const size of [H.WIDTHS[0], H.WIDTHS[2]]) {
  test('at ' + size.width + 'px the home page card «رجالي» opens «رجالي» with the men\'s perfumes (الرئيسية › رجالي), and the page of «الفئات» is a step only when the visitor came through it', async () => {
    const { context, page } = await openHome(size, withCatalog);
    try {
      await page.waitForFunction(() => typeof PERFUMES !== 'undefined' && PERFUMES.length === 3, null, { timeout: 15000 });
      const at = await showCard(page, '#cats .card[data-go="col|cats|0"]');
      await page.mouse.click(at.x, at.cy);
      await page.waitForFunction(() => document.body.classList.contains('inner'), null, { timeout: 4000 });
      assert.deepEqual(await trail(page), ['الرئيسية', 'رجالي'], 'the title of the page is the category, not its position, and no «الفئات» step in between (owner, 18 Dec)');
      const shown = await page.evaluate(() => Array.from(document.querySelectorAll('#res .card.pf')).map((c) => c.innerText));
      assert.equal(shown.length, 2, 'the two men\'s perfumes, not an empty page: ' + shown.length);
      assert.ok(shown.every((t) => /رجالي/.test(t)) && !shown.some((t) => /نسائي/.test(t)), 'and only them');
      await homeBack(page);
      assert.ok(Math.abs(await page.evaluate(() => scrollY) - at.y) <= 2, 'and «الرئيسية» returns to the card of the home page the visitor pressed');
      /* through the page of «الفئات» (the menu) the page is a step of the trail */
      await page.evaluate(() => go('sec|cats'));
      assert.equal(await page.evaluate(() => document.querySelectorAll('#view .taxo-grid .card').length), 3, '«الفئات» opens the three cards of the categories');
      await page.click('#view .taxo-grid .card:nth-child(2)');
      assert.deepEqual(await trail(page), ['الرئيسية', 'الفئات', 'نسائي']);
      assert.equal(await page.evaluate(() => document.querySelectorAll('#res .card.pf').length), 1, 'the women\'s perfume');
      await page.click('#view .bc a[data-bc="1"]');
      assert.equal(await page.evaluate(() => document.querySelectorAll('#view .taxo-grid .card').length), 3, 'pressing «الفئات» in the trail opens its cards');
    } finally { await context.close(); }
  });
}

/* A card the owner sized, moved and gave a picture in the editor: its page shows it with that frame and that picture, and nothing of the editor's own marks or of the move (the offsets, the stacking, data-elan-*)
   that belong to the card of the home page alone. Built here as a design of our own, so it does not depend on what the owner saved. */
for (const size of [H.WIDTHS[0], H.WIDTHS[2]]) {
  test('at ' + size.width + 'px the page of «الفئات» shows a category card with the size and the picture the owner gave it, and without its offsets and editor marks', async () => {
    const { context, page } = await openHome(size);
    try {
      await page.evaluate(() => {
        const card = document.querySelector('#cats .card');
        const entry = ElanDesignLayer.elements().find((e) => e.el === card);
        const edits = { all: {} }; edits.all[entry.id] = { w: 300, h: 210, dx: 25, dy: 18, style: { media: '/assets/growthmark.png' } };
        ElanDesignLayer.set({ version: 1, edits });
      });
      await H.quiet(page);
      const home = await page.evaluate(() => { const c = document.querySelector('#cats .card'), r = c.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), moved: c.style.transform !== '' || c.style.position === 'relative' && (c.style.top !== '' || c.style.left !== ''), media: c.style.backgroundImage + '|' + Array.from(c.querySelectorAll('img')).map((i) => i.getAttribute('src')).join('|') }; });
      assert.ok(Math.abs(home.w - 300) <= 1 && Math.abs(home.h - 210) <= 1, 'the card of the home page has the size we gave it: ' + JSON.stringify(home));
      assert.match(home.media, /growthmark/, 'and the picture we gave it: ' + home.media);
      await page.evaluate(() => go('sec|cats'));
      const pg = await page.evaluate(() => {
        const g = document.querySelector('#view .taxo-grid'), c = g.querySelector('.card'), r = c.getBoundingClientRect();
        return { w: Math.round(r.width), h: Math.round(r.height), n: g.querySelectorAll('.card').length, transform: c.style.transform, zIndex: c.style.zIndex, marks: g.querySelectorAll('[data-elan-id], [data-elan-edited]').length, media: c.style.backgroundImage + '|' + Array.from(c.querySelectorAll('img')).map((i) => i.getAttribute('src')).join('|') };
      });
      assert.ok(Math.abs(pg.w - 300) <= 1 && Math.abs(pg.h - 210) <= 1, 'the card of its page has the same frame (not the first size the platform was built with): ' + JSON.stringify(pg));
      assert.equal(pg.media, home.media, 'and the same picture (not the first picture uploaded to the card)');
      assert.equal(pg.n, 3, 'the three categories');
      assert.equal(pg.transform, '', 'the move the owner gave the card on the home page is not carried to its page');
      assert.equal(pg.zIndex, '', 'nor its stacking');
      assert.equal(pg.marks, 0, 'and no mark of the editor stays on the copies (a click on them would otherwise be taken for an edit of the home page\'s card)');
      assert.equal(await page.evaluate(() => document.querySelectorAll('#cats .card').length), 3, 'the cards of the home page are still there, each once');
    } finally { await context.close(); }
  });
}

/* The page of the Brands shows the brand cards of the home page: the logo the owner gave each one, on the white card, the whole logo (never stretched). */
for (const size of H.WIDTHS) {
  test('at ' + size.width + 'px the page of «البراندات» shows each brand card with the logo it has on the home page', async () => {
    const { context, page } = await openHome(size, withCatalog);
    try {
      await page.waitForFunction(() => document.querySelectorAll('#main #brands .card.brandc').length === 1, null, { timeout: 15000 });
      await page.evaluate(() => {
        const card = document.querySelector('#brands .card.brandc');
        const entry = ElanDesignLayer.elements().find((e) => e.el === card);
        const edits = { all: {} }; edits.all[entry.id] = { style: { media: '/assets/growthmark.png' } };
        ElanDesignLayer.set({ version: 1, edits });
      });
      await H.quiet(page);
      const read = (sel) => page.evaluate((s) => Array.from(document.querySelectorAll(s)).map((c) => ({ go: c.dataset.go, bg: c.style.backgroundImage, size: c.style.backgroundSize, name: (c.querySelector('h4') || {}).textContent, marks: c.hasAttribute('data-elan-id') || c.hasAttribute('data-elan-edited') })), sel);
      const home = await read('#main #brands .card.brandc');
      assert.match(home[0].bg, /growthmark/, 'the card of the home page has its logo: ' + JSON.stringify(home));
      await page.evaluate(() => go('sec|brands'));
      assert.deepEqual(await trail(page), ['الرئيسية', 'البراندات']);
      const pg = await read('#view .grid .card.brandc');
      assert.equal(pg.length, home.length, 'one card per brand');
      assert.equal(pg[0].bg, home[0].bg, 'the logo of the home page is on the card of the brands page (it showed no logo at all)');
      assert.equal(pg[0].size, 'contain', 'the whole logo shows on the white card, never stretched');
      assert.equal(pg[0].go, home[0].go);
      assert.equal(pg[0].name, home[0].name, 'the name stays in the card (hidden from the visitor, read by the screen reader)');
      assert.equal(pg.filter((c) => c.marks).length, 0, 'no editor mark on the copy');
      await page.click('#view .grid .card.brandc');
      assert.deepEqual((await trail(page)).slice(0, 2), ['الرئيسية', 'البراندات'], 'a brand card still opens the page of that brand');
    } finally { await context.close(); }
  });
}
