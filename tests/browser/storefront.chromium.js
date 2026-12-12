'use strict';
/* The storefront in a real Chromium at phone (390), tablet (820) and laptop (1366) widths. */
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./harness.js');

const pw = H.loadPlaywright();

let browser, server;
test.before(async () => { server = await H.startServer(); browser = await pw.chromium.launch({ args: ['--no-sandbox'] }); });
test.after(async () => { if (browser) await browser.close(); if (server) await server.stop(); });

async function visit(size) {
  const { context, problems } = await H.openContext(browser, server, size);
  const errors = []; const page = await context.newPage(); H.watchErrors(page, errors);
  await page.goto(H.SITE + '/', { waitUntil: 'load' });
  await page.waitForSelector('#hero', { state: 'attached' });
  await H.quiet(page, null, { min: 600 });
  return { context, page, errors, problems };
}

for (const size of H.WIDTHS) {
  test('storefront at ' + size.width + 'px (' + size.name + '): no page errors, no sideways scroll, the hero spans the screen', async () => {
    const { context, page, errors, problems } = await visit(size);
    try {
      assert.deepEqual(errors, [], 'the page must raise no error');
      assert.deepEqual(problems, []);
      const m = await page.evaluate(() => {
        const hero = document.getElementById('hero').getBoundingClientRect();
        /* a visitor cannot push the page sideways: the off-screen menu is clipped, not scrollable */
        document.body.scrollLeft = 120; document.documentElement.scrollLeft = 120; window.scrollTo(120, 0);
        return { inner: document.body.clientWidth, sideways: document.body.scrollLeft + document.documentElement.scrollLeft + window.scrollX, heroW: Math.round(hero.width), heroH: Math.round(hero.height), lang: document.documentElement.lang, dir: document.documentElement.dir };
      });
      assert.equal(m.sideways, 0, 'the page does not scroll sideways');
      assert.equal(m.heroW, m.inner, 'the hero takes the full width of the page (the page scrolls inside the body, so its own scrollbar is excluded)');
      assert.ok(m.heroH >= 200, 'the hero has a real height: ' + m.heroH);
      assert.equal(m.dir, 'rtl');
    } finally { await context.close(); }
  });

  test('storefront at ' + size.width + 'px: the sections follow the page order and never wider than the screen', async () => {
    const { context, page } = await visit(size);
    try {
      const sections = await page.evaluate(() => Array.from(document.querySelectorAll('#main > section[id]')).map((s) => { const r = s.getBoundingClientRect(); return { id: s.id, top: Math.round(r.top + scrollY), width: Math.round(r.width), display: getComputedStyle(s).display }; }).concat([{ id: '#client', width: document.body.clientWidth }]));
      const client = sections.pop().width;
      assert.ok(sections.length >= 3, 'the page has its sections: ' + JSON.stringify(sections.map((s) => s.id)));
      sections.filter((s) => s.display !== 'none').forEach((s) => assert.ok(s.width <= client, s.id + ' is ' + s.width + 'px wide on a ' + size.width + 'px screen'));
      const visible = sections.filter((s) => s.display !== 'none').map((s) => s.top);
      assert.deepEqual(visible, visible.slice().sort((a, b) => a - b), 'sections run top to bottom in order');
    } finally { await context.close(); }
  });
}

test('the order under the hero (owner, 5 Dec): the counters, then the brands section (its cards, no oval arrow), then «سحر الخليج بين يديك» with its arrow, then the rest, at every width and again after the page is redrawn', async () => {
  for (const size of H.WIDTHS) {
    const { context, page } = await visit(size);
    try {
      const order = () => page.evaluate(() => {
        const q = (s) => { const e = document.querySelector(s); if (!e) return null; const b = e.getBoundingClientRect(); return { top: Math.round(b.top + scrollY), bottom: Math.round(b.bottom + scrollY) }; };
        const kids = Array.from(document.getElementById('main').children).map((e) => e.id).filter(Boolean);
        return { hero: q('#hero'), stats: q('#stats'), brands: q('#brands'), intro: q('#intro'), cats: q('#cats'), kids, counters: !!document.querySelector('#stats .counters #cbn'), magic: !!document.querySelector('#intro .magic h2'), introInStats: !!document.querySelector('#stats .magic'), pill: !!document.querySelector('#brands .sub') };
      });
      for (const when of ['at load', 'after a redraw']) {
        if (when !== 'at load') { await page.evaluate(() => { BR = ['AMOUAGE', 'ARMAF', 'AFNAN']; render(); }); await page.waitForTimeout(300); }
        const o = await order(), at = (id) => o.kids.indexOf(id);
        assert.ok(o.counters && !o.introInStats, when + ': the counters are in their own block, apart from the title: ' + JSON.stringify(o));
        assert.ok(o.hero.bottom <= o.stats.top + 1 && o.stats.bottom <= o.brands.top + 1, when + ': the counters sit right under the hero and the brands right under the counters: ' + JSON.stringify(o));
        assert.ok(!o.pill, when + ': the brands section has no oval arrow (owner, 12 Dec 2026: «احذف السهم بالبيضاوي أسفل العدادات»)');
        assert.ok(at('brands') !== -1 && at('intro') === at('brands') + 1 && at('cats') > at('intro'), when + ': the title and its arrow come right after the brands, before the other sections: ' + JSON.stringify(o.kids));
        assert.ok(o.brands.bottom <= o.intro.top + 1 && o.intro.bottom <= o.cats.top + 1, when + ': and so on the page: ' + JSON.stringify(o));
        assert.ok(o.magic, when + ': «سحر الخليج بين يديك» has its title');
      }
    } finally { await context.close(); }
  }
});

test('the brands strip has no title, no gold line and no arrow and sits right under the counters; the brands pages and the all-perfumes page have no title, the breadcrumb says «البراندات» / «كل العطور»', async () => {
  const { context, page, errors } = await visit(H.WIDTHS[0]);
  try {
    /* the test server answers every catalog request with an empty list, so give the page a few brands to draw */
    await page.evaluate(() => { BR = ['AMOUAGE', 'ARMAF', 'AFNAN']; render(); });
    await page.waitForTimeout(300);
    const home = await page.evaluate(() => {
      const sec = document.getElementById('brands'), counters = document.querySelector('#stats .counters').getBoundingClientRect();
      const pill = sec.querySelector('.sub'), first = sec.querySelector('.strip .card').getBoundingClientRect();
      const others = Array.from(document.querySelectorAll('#main > section[id]')).filter((s) => s.id !== 'brands');
      return {
        title: !!sec.querySelector('h3'), cards: sec.querySelectorAll('.strip .card').length, hasArrow: !!pill, gap: Math.round(first.top - counters.bottom),
        others: others.length, othersWithTitle: others.filter((s) => s.querySelector('h3')).length
      };
    });
    assert.equal(home.title, false, 'no title (and so no gold line under it) in the brands section');
    assert.ok(home.cards >= 1 && !home.hasArrow, 'the brand icons are there and the oval arrow is not (owner, 12 Dec 2026)');
    assert.ok(home.gap >= 0 && home.gap <= 40, 'the first brand card starts right under the counters, not ' + home.gap + 'px below them');
    assert.ok(home.others >= 3 && home.othersWithTitle === home.others, 'every other section keeps its title');

    await page.evaluate(() => { go('brand|AMOUAGE'); });
    await page.waitForTimeout(600);
    const brand = await page.evaluate(() => ({ titles: document.querySelectorAll('#view h3').length, crumb: (document.querySelector('#view .bc b') || {}).textContent || '', middle: ((document.querySelector('#view .bc a[data-bc="1"]') || {}).textContent || '').trim(), filters: !!document.querySelector('#view .filter-panel') }));
    assert.equal(brand.titles, 0, 'a brand\'s own page has no title');
    assert.equal(brand.crumb, 'AMOUAGE', 'the breadcrumb still says which brand this is');
    assert.ok(brand.filters, 'the filters follow the breadcrumb');
    assert.equal(brand.middle, 'البراندات', 'on a brand\'s page the breadcrumb calls the brands section «البراندات», not its long tagline');

    await page.evaluate(() => { go('sec|brands'); });
    await page.waitForTimeout(400);
    const all = await page.evaluate(() => ({ titles: document.querySelectorAll('#view h3').length, crumb: (document.querySelector('#view .bc b') || {}).textContent || '', cards: document.querySelectorAll('#view .grid .card').length, text: document.getElementById('view').innerText }));
    assert.equal(all.titles, 0, 'the page of all brands has no title (so no gold line under it either)');
    assert.equal(all.crumb, 'البراندات', 'its breadcrumb says «البراندات»');
    assert.ok(all.cards >= 1, 'the brand cards are still there');
    assert.ok(!/للفخامة عنوان وللرقي حضور/.test(all.text), 'the tagline is nowhere on the page');

    // the inner page of «سحر الخليج بين يديك» (all perfumes): no title and no gold line, but «كل العطور» stays in the breadcrumb
    await page.evaluate(() => { go('sec|all'); });
    await page.waitForTimeout(400);
    const perfumes = await page.evaluate(() => ({ titles: document.querySelectorAll('#view h3').length, crumb: (document.querySelector('#view .bc b') || {}).textContent || '', filters: !!document.querySelector('#view .filter-panel'), text: document.getElementById('view').innerText }));
    assert.equal(perfumes.titles, 0, 'the all-perfumes page has no title (so no gold line under it either)');
    assert.equal(perfumes.crumb, 'كل العطور', 'but «كل العطور» stays in the breadcrumb');
    assert.ok(perfumes.filters, 'the filters follow the breadcrumb');

    // no inner page has a title: the breadcrumb names it, and each section is called there by its plain menu word
    const menuWord = { offers: 3, new: 4, master: 5, cats: 6, occ: 7, notes: 8, stores: 9 };
    for (const go of ['sec|offers', 'sec|new', 'sec|cats', 'sec|master', 'sec|occ', 'sec|notes', 'sec|stores', 'col|cats|0', 'store|Afnan Egypt']) {
      await page.evaluate((g) => { go(g); }, go);
      await page.waitForTimeout(300);
      const r = await page.evaluate(() => ({ titles: document.querySelectorAll('#view h3').length, crumbs: [...document.querySelectorAll('#view .bc a, #view .bc b')].map((e) => e.textContent.trim()) }));
      assert.equal(r.titles, 0, go + ': no title (and no gold line under it)');
      const second = r.crumbs[1], expected = await page.evaluate((id) => (id ? T().menu[id] : null), menuWord[go.split('|')[1]]);
      if (expected) assert.equal(second, expected, go + ': the breadcrumb calls the section «' + expected + '»');
      assert.ok(r.crumbs.length >= 2 && r.crumbs.every(Boolean), go + ': the breadcrumb names the page: ' + r.crumbs.join(' › '));
    }
    assert.deepEqual(errors, [], 'no page error');
  } finally { await context.close(); }
});

/* Owner, 12 Dec 2026: «كروت البراندات خليهم على ٣ صفوف بس على شريط عرض واحد أفقي… يحرك ٣ كروت مع بعض في الاسكرول»، «المسافة بين الصفوف زي الموجودة في صفحة البراندات مع الحفاظ على نفس حجم كل كارت». */
for (const size of H.WIDTHS) {
  test('at ' + size.width + 'px the brand cards are three rows in one strip that scrolls sideways, a column of three moves together, the card keeps its size and the rows are as far apart as on the page of Brands', async () => {
    const { context, page, errors } = await visit(size);
    try {
      await page.evaluate(() => { BR = Array.from({ length: 36 }, (_, i) => 'BRAND' + i); render(); });
      await page.waitForFunction(() => document.querySelectorAll('#brands .strip .card.brandc').length === 36);
      await H.quiet(page);
      const home = await page.evaluate(() => {
        const strip = document.querySelector('#brands .strip'), cs = getComputedStyle(strip);
        const rect = (c) => { const r = c.getBoundingClientRect(); return { l: Math.round(r.left), t: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }; };
        const cards = Array.from(strip.querySelectorAll('.card.brandc')).map(rect);
        const before = cards.slice(0, 3).map((c) => c.l);
        const max = strip.scrollWidth - strip.clientWidth, rtl = getComputedStyle(strip).direction === 'rtl';
        strip.scrollLeft = rtl ? -Math.min(max, 200) : Math.min(max, 200);
        const after = Array.from(strip.querySelectorAll('.card.brandc')).slice(0, 3).map((c) => Math.round(c.getBoundingClientRect().left));
        return { display: cs.display, rows: cs.gridTemplateRows.split(' ').length, flow: cs.gridAutoFlow, snap: cs.scrollSnapType, cards, scrollable: max, before, after, arrow: !!document.querySelector('#brands .sub') };
      });
      assert.equal(home.display, 'grid'); assert.equal(home.rows, 3, 'three rows'); assert.match(home.flow, /column/, 'filled down the columns, so the next column is the next three brands');
      assert.equal(home.arrow, false, 'no oval arrow in the brands section');
      assert.ok(home.scrollable > 100, 'many brands make the one strip scroll sideways (' + home.scrollable + 'px to scroll)');
      assert.match(home.snap, /^none/, 'no snapping: the strip is a free scroller, which is what makes it feel light');
      const col = home.cards.slice(0, 3);
      assert.equal(new Set(col.map((c) => c.l)).size, 1, 'the first three brands are one column');
      assert.equal(new Set(col.map((c) => c.t)).size, 3, 'on three different rows');
      col.forEach((c) => { assert.equal(c.w, 150, 'the card keeps its 150px width'); assert.equal(c.h, 120, 'and its 120px height'); });
      assert.ok(home.after.every((x, i) => x !== home.before[i]) && new Set(home.after).size === 1, 'when the strip scrolls the three cards of a column move together: ' + JSON.stringify(home));
      const homeGap = col[1].t - (col[0].t + col[0].h);
      await page.evaluate(() => go('sec|brands'));
      await page.waitForSelector('#view .grid .card.brandc', { state: 'attached' });
      await H.quiet(page);
      const pg = await page.evaluate(() => {
        const cs = Array.from(document.querySelectorAll('#view .grid .card.brandc')).map((c) => { const r = c.getBoundingClientRect(); return { l: Math.round(r.left), t: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }; });
        return { cs, gridGap: parseFloat(getComputedStyle(document.querySelector('#view .grid')).rowGap) };
      });
      const sameCol = pg.cs.filter((c) => c.l === pg.cs[0].l), pageGap = sameCol[1].t - (sameCol[0].t + sameCol[0].h);
      assert.ok(Math.abs(homeGap - pageGap) <= 1, 'the space between two rows of brand cards is the same on the home page (' + homeGap + 'px) and on the page of Brands (' + pageGap + 'px)');
      assert.ok(Math.abs(pg.cs[0].w / pg.cs[0].h - 1.25) < 0.02, 'a card of the page of Brands keeps its own 5:4 frame');
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });
}

test('the menu page has no lines between its items and its close button looks like the cart page\'s', async () => {
  const { context, page, errors } = await visit(H.WIDTHS[0]);
  try {
    const css = (sel) => page.evaluate((q) => { const e = document.querySelector(q), c = getComputedStyle(e), r = e.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), bg: c.backgroundColor, border: c.borderTopWidth + ' ' + c.borderTopStyle + ' ' + c.borderTopColor, radius: c.borderRadius, color: c.color, font: c.fontSize, shadow: c.boxShadow, text: e.textContent.trim() }; }, sel);
    await page.evaluate(() => document.getElementById('mb').click());
    await page.waitForTimeout(700);
    const lines = await page.evaluate(() => [...document.querySelectorAll('#menu a')].map((a) => parseFloat(getComputedStyle(a).borderBottomWidth) + parseFloat(getComputedStyle(a).borderTopWidth)));
    assert.ok(lines.length >= 10, 'the menu lists its items: ' + lines.length);
    assert.deepEqual(lines.filter((n) => n > 0), [], 'no menu item has a line above or below it');
    const menuX = await css('#menu .mx');
    await page.evaluate(() => document.querySelector('#menu .mx').click());
    await page.waitForTimeout(500);
    assert.equal(await page.evaluate(() => document.getElementById('menu').classList.contains('open')), false, 'the × closes the menu');
    await page.evaluate(() => { sheet('cart'); });
    await page.waitForTimeout(600);
    const cartX = await css('#sheet .sheet-close');
    assert.deepEqual(menuX, cartX, 'the menu\'s close button is drawn exactly like the cart page\'s');
    assert.equal(menuX.text, '\u00d7');
    assert.deepEqual(errors, [], 'no page error');
  } finally { await context.close(); }
});

test('every menu entry that is a section opens that section\'s own page; «عن Élan Scents» and «تواصل معنا» are not in the menu any more (owner, 2026-11-30)', async () => {
  const { context, page, errors } = await visit(H.WIDTHS[0]);
  try {
    const links = await page.evaluate(() => ({ pages: [...document.querySelectorAll('#menu a[data-go]')].map((a) => a.getAttribute('data-go')), anchors: [...document.querySelectorAll('#menu a[href^="#"]:not(.mlogo)')].map((a) => a.getAttribute('href')) }));
    /* «وصل حديثًا» has an entry only while a store really has a new perfume (owner, 1 Dec 2026); this page has an empty catalog, so it is not offered (tests/browser/new-arrivals-section.chromium.js covers it with one) */
    assert.deepEqual(links.pages, ['sec|all', 'sec|brands', 'sec|offers', 'sec|cats', 'sec|master', 'sec|occ', 'sec|notes', 'sec|stores'], 'the menu entries that are sections open pages');
    assert.deepEqual(links.anchors, [], 'no entry of the menu is an anchor: «عن Élan Scents» and «تواصل معنا» were taken out of the menu (they stay at the foot of the home page)');
    assert.equal(await page.evaluate(() => !!(document.getElementById('about') && document.getElementById('contact'))), true, 'the two places themselves are still on the home page');
    for (const go of links.pages) {
      await page.evaluate(() => { document.body.classList.remove('inner'); document.getElementById('mb').click(); });
      await page.waitForTimeout(400);
      await page.evaluate((g) => document.querySelector('#menu a[data-go="' + g + '"]').click(), go);
      await page.waitForTimeout(500);
      const r = await page.evaluate((g) => {
        const id = g.split('|')[1];
        return { inner: document.body.classList.contains('inner'), open: document.getElementById('menu').classList.contains('open'), crumb: ((document.querySelector('#view .bc b') || {}).textContent || '').trim(), expected: id === 'all' ? LB[lang].all2 : T().menu[{ brands: 2, offers: 3, new: 4, master: 5, cats: 6, occ: 7, notes: 8, stores: 9 }[id]] };
      }, go);
      assert.equal(r.inner, true, go + ': opens an inner page');
      assert.equal(r.open, false, go + ': the menu closes');
      assert.equal(r.crumb, r.expected, go + ': the page is the section\'s own page (breadcrumb «' + r.expected + '»)');
      assert.equal(await page.evaluate(() => document.querySelectorAll('#view h3').length), 0, go + ': and it has no title of its own');
    }
    assert.deepEqual(errors, [], 'no page error');
  } finally { await context.close(); }
});

test('Masterpieces page: the chips are the filter (no filter panel under them), each one ranks the perfumes, and the selected one is the gold of the contact form\'s send button', async () => {
  const { context, page, errors } = await visit(H.WIDTHS[0]);
  try {
    await page.evaluate(() => {
      const mk = (id, name, brand, rel, rk, ind) => { const offer = { store: 'S', storeId: 's1', storeProductId: 'sp' + id, price: 100, cur: 'EGP', avail: true, flags: ['master'], stock: 5, tax: true, ship: false }; return { id, pid: id, name, pn: name, brand, sz: '100 مل', img: '', cats: [0], occs: [0], notes: [0], rating: 0, sales: 0, views: 0, searches: 0, requests: 0, rel, rk, ts: 0, ind, sd: 's', desc: 'd', comp: 'c', platformEligibleOffer: offer, allEligibleOffers: [offer], offersByStore: { s1: offer } }; };
      /* rk = the rank the database gives each perfume per button (1 = first) */
      PERFUMES = [mk('a', 'عطر منخفض', 'X', 10, { sales: 3, views: 1, rated: 2 }, ['sales', 'views', 'rated']), mk('b', 'عطر الأعلى', 'Y', 100, { sales: 1, views: 3, rated: 1 }, ['sales', 'views', 'rated']), mk('c', 'عطر وسط', 'Y', 50, { sales: 2, views: 2 }, ['sales', 'views'])];
      go('sec|master');
    });
    await page.waitForTimeout(600);
    const names = () => page.evaluate(() => [...document.querySelectorAll('#res .card h4')].map((h) => h.textContent));
    const state = await page.evaluate(() => ({ chips: [...document.querySelectorAll('#view .chip')].map((c) => c.dataset.ind), panel: document.querySelectorAll('#view .filter-panel, #view .filter-head, #view select').length, h3: document.querySelectorAll('#view h3').length }));
    assert.deepEqual(state.chips, ['rated', 'sales', 'views', 'searches'], 'the four buttons of the page, always');
    assert.equal(state.panel, 0, 'no filter panel, no dropdowns: the chips are the filter');
    assert.equal(state.h3, 0);
    assert.deepEqual(await names(), ['عطر الأعلى', 'عطر وسط', 'عطر منخفض'], 'with no chip: the usual order (by relevance)');
    await page.click('#view .chip[data-ind="views"]');
    assert.deepEqual(await names(), ['عطر منخفض', 'عطر وسط', 'عطر الأعلى'], 'most viewed: rank 1 first');
    await page.click('#view .chip[data-ind="sales"]');
    assert.deepEqual(await names(), ['عطر الأعلى', 'عطر وسط', 'عطر منخفض'], 'best sellers: rank 1 first');
    await page.click('#view .chip[data-ind="rated"]');
    assert.deepEqual(await names(), ['عطر الأعلى', 'عطر منخفض'], 'most rated: only the perfumes that have a rating rank, the best first');
    await page.click('#view .chip[data-ind="searches"]');
    assert.deepEqual(await names(), [], 'nobody has a search rank yet: no perfumes...');
    assert.equal(await page.evaluate(() => document.querySelector('#res .empty').textContent), 'لا توجد عطور في هذا التصنيف حاليًا', '...and the page says so');
    assert.equal(await page.evaluate(() => document.querySelectorAll('#view .chip').length), 4, 'while all four buttons stay on the page');
    await page.click('#view .chip[data-ind="rated"]');
    await page.waitForTimeout(400); /* the chip fades to its selected colours over .2s */
    const paint = await page.evaluate(() => {
      const cs = (e) => { const s = getComputedStyle(e); return { bg: s.backgroundImage, color: s.color }; };
      const on = document.querySelector('#view .chip.on'), send = document.querySelector('#contact .btn'), off = document.querySelector('#view .chip:not(.on)');
      return { onCount: document.querySelectorAll('#view .chip.on').length, pressed: on.getAttribute('aria-pressed'), on: cs(on), onIcon: getComputedStyle(on.querySelector('svg')).color, send: cs(send), off: cs(off) };
    });
    assert.equal(paint.onCount, 1);
    assert.equal(paint.pressed, 'true');
    assert.equal(paint.on.bg, paint.send.bg, 'the selected chip has the same gold gradient as the «إرسال» button');
    assert.ok(/gradient/.test(paint.on.bg), 'and it is a gradient, not the old dark brown');
    assert.equal(paint.on.color, paint.send.color, 'with the same white text');
    assert.equal(paint.onIcon, paint.send.color, 'and a white icon');
    assert.ok(!/gradient/.test(paint.off.bg), 'the other chips stay plain');
    await page.click('#view .chip[data-ind="rated"]');
    assert.equal(await page.evaluate(() => document.querySelectorAll('#view .chip.on').length), 0, 'pressing the chosen chip again clears it');
    assert.equal((await names()).length, 3, 'and all the masterpieces are back');
    await page.evaluate(() => go('sec|new'));
    await page.waitForTimeout(400);
    assert.ok(await page.evaluate(() => !!document.querySelector('#view .filter-panel')), 'the other list pages keep their filter panel');
    assert.deepEqual(errors, [], 'no page error');
  } finally { await context.close(); }
});

test('storefront filters use the owner of the global offer; a changed cart offer is blocked', async () => {
  const { context, page, errors } = await visit(H.WIDTHS[0]);
  try {
    await page.evaluate(() => {
      const offer = (store, storeId, storeProductId, price) => ({ store, storeId, storeProductId, price, cur: 'EGP', avail: true, flags: [], stock: 10, tax: true, ship: false });
      const mk = (id, name, sizeMl, o) => ({ id, pid: 'catalog-product', name, pn: name, brand: 'Brand', sizeMl, sz: sizeMl + ' مل', img: '', gender: 'unisex', cats: [], categoryIds: [], categoryKeys: ['unisex'], occs: [], occasionKeys: [], notes: [], noteKeys: [], rating: 0, sales: 0, views: 0, searches: 0, requests: 0, rel: 0, ts: 0, ind: [], sd: 'desc', desc: 'description', comp: 'composition', platformEligibleOffer: o, allEligibleOffers: [o], offersByStore: { [o.storeId]: o } });
      ST = [['Store A', '', 'store-a'], ['Store B', '', 'store-b']];
      BR = ['Brand'];
      CATALOG_SIZE_OPTIONS = [50, 100];
      PERFUMES = [
        mk('size-a', 'Perfume 50', 50, offer('Store A', 'store-a', 'sp-a-new', 100)),
        mk('size-b', 'Perfume 100', 100, offer('Store B', 'store-b', 'sp-b', 90))
      ];
      go('sec|all');
    });
    await page.waitForTimeout(300);
    await page.locator('#view .filter-panel summary').click();
    await page.waitForTimeout(100);
    const select = async (key, value) => {
      await page.locator('#view select[data-k="' + key + '"]').selectOption(value);
      await page.waitForTimeout(100);
    };
    const names = () => page.evaluate(() => [...document.querySelectorAll('#res .card h4')].map((h) => h.textContent.trim()));
    assert.deepEqual(await names(), ['Perfume 50', 'Perfume 100']);
    assert.equal(await page.locator('#view .filter-panel input[data-k="min"], #view .filter-panel input[data-k="max"], #view .filter-panel select[data-k="size"]').count(), 0, 'no «السعر من» / «السعر إلى» / «الحجم» in the filter panel (owner, 2026-11-29)');
    assert.ok(!/الكل/.test(await page.locator('#view .filter-panel').innerText()), 'no «الكل» anywhere in the filter panel');
    await select('st', 'store-b');
    assert.deepEqual(await names(), ['Perfume 100'], 'the store filter matches the owner of the global offer, not an alternate seller');

    await page.evaluate(() => {
      go('store|Store A');
      CART = [{ sid: 'size-a', storeProductId: 'sp-a-old', storeId: 'store-a', storeName: 'Store A', observedPrice: 95, currency: 'EGP', q: 1 }];
      document.getElementById('sheetB').innerHTML = cartHTML();
    });
    const stale = await page.evaluate(() => ({
      storeProducts: [...document.querySelectorAll('#res .card h4')].map((h) => h.textContent.trim()),
      notice: document.querySelector('#sheetB .cart-review')?.textContent.trim() || '',
      disabled: document.querySelector('#sheetB [data-order-store]')?.disabled
    }));
    assert.deepEqual(stale.storeProducts, ['Perfume 50'], 'the populated store page renders without relying on a legacy offers array');
    assert.match(stale.notice, /تغيّر السعر|التوفر/);
    assert.equal(stale.disabled, true, 'a stale line cannot be checked out before review');
    assert.deepEqual(errors, [], 'no browser error across filter, store and cart routes');
  } finally { await context.close(); }
});

test('legacy cart lines are upgraded to the current global offer without changing stores', async () => {
  const { context, page, errors } = await visit(H.WIDTHS[0]);
  try {
    const result = await page.evaluate(() => {
      const offer = { store: 'Store A', storeId: 'store-a', storeProductId: 'sp-a', price: 100, cur: 'EGP', avail: true, flags: [], stock: 10 };
      PERFUMES = [{ id: 'legacy-size', pid: 'product-a', name: 'Legacy Perfume', brand: 'Brand', sz: '50 ml', platformEligibleOffer: offer, allEligibleOffers: [offer], offersByStore: { 'store-a': offer } }];
      CART = [{ sid: 'legacy-size', q: 2 }];
      localStorage.setItem('elan_cart', JSON.stringify(CART));
      const changed = upgradeLegacyCart();
      const saved = JSON.parse(localStorage.getItem('elan_cart'));
      const groups = cartGroups();
      return { changed, saved: saved[0], groups: Object.keys(groups), price: groups['store-a']?.[0]?.b.price, storeProductId: groups['store-a']?.[0]?.c.storeProductId };
    });
    assert.equal(result.changed, true);
    assert.deepEqual(result.saved, { sid: 'legacy-size', storeProductId: 'sp-a', storeId: 'store-a', storeName: 'Store A', observedPrice: 100, currency: 'EGP', q: 2 });
    assert.deepEqual(result.groups, ['store-a']);
    assert.equal(result.price, 100);
    assert.equal(result.storeProductId, 'sp-a');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});
