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
    assert.equal(brand.middle, '', 'a brand\'s page is الرئيسية › the brand, with no «البراندات» step in between (owner, 18 Dec; through the page of the brands it is a step, below)');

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
      const second = r.crumbs[1], expected = await page.evaluate((id) => (id ? T().menu[id] : null), go.startsWith('sec|') ? menuWord[go.split('|')[1]] : null);   // (a card, col|cats|0, is الرئيسية › the category: the section word is not in its trail since 18 Dec)
      if (expected) assert.equal(second, expected, go + ': the breadcrumb calls the section «' + expected + '»');
      assert.ok(r.crumbs.length >= 2 && r.crumbs.every(Boolean), go + ': the breadcrumb names the page: ' + r.crumbs.join(' › '));
    }
    assert.deepEqual(errors, [], 'no page error');
  } finally { await context.close(); }
});

/* Owner, 13 Dec 2026: «نفس مقاس كارت الصورة (٣ جنب بعض)، الكروت تظل ٣ صفوف وشريط عرض واحد، ونقط أسفل الحاوية أقلب كصفحة وكل صفحة ٣ صفوف لإجمالي ٩ كروت وأضغط على أي كارت يفتح»؛
   «الارتفاع يستجيب لأبعاد العنصر والعرض لا، والمسافات البينية لا تستجيب»، «في صفحة البراندات المسافة يمين عمود الكروت لحافة الصفحة أصغر من شماله». */
for (const size of H.WIDTHS) {
  test('at ' + size.width + 'px the brand cards are pages of three rows of three in one strip, a dot for each page turns to it, a card opens its brand, and the shape picked for a card changes its height with the same gaps (on the page of Brands too, centred)', async () => {
    const { context, page, errors } = await visit(size);
    try {
      /* the sentence under a card («بانتظار ربط كتالوج المتاجر») needs room only while no store is connected; the gaps are measured with it gone, then the room it takes is checked on its own */
      await page.evaluate(() => { BR = Array.from({ length: 20 }, (_, i) => 'BRAND' + i); DATA_READY = false; render(); });
      await page.waitForFunction(() => document.querySelectorAll('#brands .brpage .card.brandc').length === 20);
      await H.quiet(page);
      const read = () => page.evaluate(() => {
        const strip = document.querySelector('#brands .bpager'), pages = Array.from(strip.querySelectorAll('.brpage')), rect = (c) => { const r = c.getBoundingClientRect(); return { l: r.left, t: r.top, w: r.width, h: r.height }; };
        const first = Array.from(pages[0].querySelectorAll('.card.brandc')).map(rect), sr = strip.getBoundingClientRect(), cs = getComputedStyle(strip);
        return { pages: pages.length, perPage: pages.map((p) => p.querySelectorAll('.card.brandc').length), first, strip: { l: sr.left, w: sr.width, snap: cs.scrollSnapType }, dots: Array.from(document.querySelectorAll('#brands .bdot')).map((d) => d.classList.contains('on')), arrow: !!document.querySelector('#brands .sub'),
          page1: pages[0].getBoundingClientRect().left - sr.left, page2: pages[1].getBoundingClientRect().left - sr.left, cols: getComputedStyle(pages[0]).gridTemplateColumns.split(' ').length, gap: parseFloat(getComputedStyle(pages[0]).columnGap), rgap: parseFloat(getComputedStyle(pages[0]).rowGap) };
      });
      const m = await read();
      assert.equal(m.arrow, false, 'no oval arrow in the brands section');
      assert.deepEqual(m.perPage, [9, 9, 2], 'nine cards a page (three rows of three), the rest on the last page');
      assert.equal(m.cols, 3, 'three columns across');
      assert.equal(m.dots.length, 3, 'one dot for each page'); assert.deepEqual(m.dots, [true, false, false], 'the dot of the page in view is lit');
      assert.match(m.strip.snap, /x mandatory/, 'the strip turns a whole page at a time');
      const rows = [...new Set(m.first.map((c) => Math.round(c.t)))]; assert.equal(rows.length, 3, 'three rows');
      m.first.forEach((c) => { assert.ok(Math.abs(c.w / c.h - 1.25) < 0.04, 'a card is 5:4 by default (' + c.w.toFixed(0) + 'x' + c.h.toFixed(0) + ')'); assert.ok(c.w <= 171, 'never wider than 170px (' + c.w + ')'); });
      assert.ok(Math.abs(Math.abs(m.page2) - m.strip.w) < 2 && Math.abs(m.page1) < 2, 'a page is as wide as the strip, so the next page is a whole strip away');
      const across = m.first[0].l - m.first[1].l - m.first[1].w, down = m.first[3].t - m.first[0].t - m.first[0].h;
      assert.ok(Math.abs(across - m.gap) <= 1 && Math.abs(down - m.rgap) <= 1.5 && Math.abs(m.gap - m.rgap) < 0.5, 'the gap across (' + across.toFixed(1) + ') is the gap down (' + down.toFixed(1) + ')');
      /* owner, 14 Dec 2026: «المسافات البينية بين صفوف وعمدان كروت البراندات… نفس المقاس الحالي بين كروت العطور» (--cg, the gap the perfume cards keep), and «تظل ثابتة لا تتأثر بتغير مقاس كروت البراندات» */
      const cg = await page.evaluate(() => { const p = document.createElement('div'); p.style.cssText = 'position:absolute;visibility:hidden;width:var(--cg)'; document.body.appendChild(p); const w = p.getBoundingClientRect().width; p.remove(); return w; });
      assert.ok(cg >= 8, 'the gap of the perfume cards was read (' + cg + ')');
      assert.ok(Math.abs(across - cg) <= 1 && Math.abs(down - cg) <= 1.5, 'the gaps between the brand cards are the gap between the perfume cards (' + cg.toFixed(1) + '): across ' + across.toFixed(1) + ', down ' + down.toFixed(1));
      if (size.width <= 480) assert.ok(m.first[0].w >= 100 && m.first[0].w <= 125, 'on a phone three cards share the width: about 108px each (' + m.first[0].w + ')');

      /* a dot turns to its page, and the lit dot follows the strip */
      await page.evaluate(() => document.querySelectorAll('#brands .bdot')[2].click());
      await page.waitForFunction(() => document.querySelectorAll('#brands .bdot')[2].classList.contains('on'), null, { timeout: 4000 });
      assert.deepEqual((await read()).dots, [false, false, true]);

      /* the shape the owner picks from «أبعاد العنصر» (the menu keeps the card's width and sets a height): the card keeps the width of its cell and follows the shape; the gaps do not change */
      await page.evaluate(() => document.querySelectorAll('#brands .bdot')[0].click());
      await page.waitForFunction(() => document.querySelectorAll('#brands .bdot')[0].classList.contains('on'), null, { timeout: 4000 });
      const before = await read();
      await page.evaluate(() => {
        const hash = (str) => { let h = 5381; for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) >>> 0; return h.toString(36); };
        const all = {}; document.querySelectorAll('#brands .card.brandc').forEach((c) => { all['card:' + hash('brands|' + c.getAttribute('data-go'))] = { w: 110, h: 66 }; });
        ElanDesignLayer.set({ version: 1, edits: { all } });
      });
      await H.quiet(page);
      const after = await read();
      assert.ok(Math.abs(after.first[0].w - before.first[0].w) <= 1, 'the width is still the cell\'s (' + before.first[0].w.toFixed(1) + ' -> ' + after.first[0].w.toFixed(1) + ')');
      assert.ok(Math.abs(after.first[0].w / after.first[0].h - 110 / 66) < 0.05, 'the height follows the shape picked (' + after.first[0].w.toFixed(0) + 'x' + after.first[0].h.toFixed(0) + ')');
      assert.equal([...new Set(after.first.map((c) => Math.round(c.t)))].length, 3, 'still three rows (no card was made to span two cells)');
      const down2 = after.first[3].t - after.first[0].t - after.first[0].h, across2 = after.first[0].l - after.first[1].l - after.first[1].w;
      assert.ok(Math.abs(down2 - down) <= 1.5 && Math.abs(across2 - across) <= 1, 'a lower card does not leave a wider gap: down ' + down.toFixed(1) + ' -> ' + down2.toFixed(1) + ', across ' + across.toFixed(1) + ' -> ' + across2.toFixed(1));
      assert.ok(Math.abs(down2 - cg) <= 1.5 && Math.abs(across2 - cg) <= 1, 'and the gaps are still the perfume cards\' gap after the size was edited: ' + down2.toFixed(1) + ' / ' + across2.toFixed(1) + ' (' + cg.toFixed(1) + ')');

      /* while no store is connected the sentence is written on the foot of each card, inside it (owner, 14 Dec 2026): the row below does not move for it, so the gap down is still the gap between perfume cards */
      await page.evaluate(() => { DATA_READY = true; PERFUMES.length = 0; render(); });
      await page.waitForFunction(() => document.querySelectorAll('#brands .brpage .card.brandc .st').length > 0);
      await H.quiet(page);
      const waiting = await read();
      const downW = waiting.first[3].t - waiting.first[0].t - waiting.first[0].h;
      assert.ok(Math.abs(downW - cg) <= 1.5, 'the row below does not leave extra room for the sentence: ' + downW.toFixed(1) + ' (' + cg.toFixed(1) + ')');
      const inside = await page.evaluate(() => Array.from(document.querySelectorAll('#brands .brpage .card.brandc')).slice(0, 9).map((c) => { const r = c.getBoundingClientRect(), s = c.querySelector('.st'), sr = s && s.getBoundingClientRect(); return !!sr && sr.width > 0 && sr.top >= r.top - 0.5 && sr.bottom <= r.bottom + 0.5 && sr.left >= r.left - 0.5 && sr.right <= r.right + 0.5; }));
      assert.ok(inside.length === 9 && inside.every(Boolean), 'the sentence is drawn inside its card: ' + JSON.stringify(inside));
      await page.evaluate(() => { DATA_READY = false; render(); });
      await H.quiet(page);

      /* a tap on a card opens its brand */
      await page.evaluate(() => document.querySelector('#brands .brpage .card.brandc').click());
      await page.waitForFunction(() => document.body.classList.contains('inner'), null, { timeout: 4000 });

      /* the page of Brands: the same grid and the same shape, centred (the same room on both sides) */
      await page.evaluate(() => go('sec|brands'));
      await page.waitForSelector('#view .brands-grid .card.brandc', { state: 'attached' });
      await H.quiet(page);
      const pg = await page.evaluate(() => {
        const g = document.querySelector('#view .brands-grid'), gr = g.getBoundingClientRect(), cs = Array.from(g.querySelectorAll('.card.brandc')).map((c) => { const r = c.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, w: r.width, h: r.height }; });
        const vw = document.body.clientWidth; /* the page scrolls inside the body, so its own scrollbar is not part of the width */ return { n: cs.length, cs, left: Math.min(...cs.map((c) => c.l)), right: vw - Math.max(...cs.map((c) => c.r)), cols: getComputedStyle(g).gridTemplateColumns.split(' ').length, gap: parseFloat(getComputedStyle(g).columnGap), rgap: parseFloat(getComputedStyle(g).rowGap) };
      });
      assert.equal(pg.n, 20); assert.equal(pg.cols, 3, 'three across on the page of Brands too');
      assert.ok(Math.abs(pg.left - pg.right) <= 1.5, 'the room to the left of the column of cards is the room to its right (' + pg.left.toFixed(1) + ' / ' + pg.right.toFixed(1) + ')');
      assert.ok(Math.abs(pg.cs[0].w / pg.cs[0].h - 110 / 66) < 0.05, 'the shape picked on the home page is the shape here');
      assert.ok(Math.abs(pg.cs[0].w - after.first[0].w) <= 1 || size.width > 480, 'the same size as on the home page (a phone)');
      assert.ok(Math.abs((pg.cs[3].t - pg.cs[0].t - pg.cs[0].h) - pg.rgap) <= 1.5, 'the gap down is the gap across here too');
      assert.ok(Math.abs(pg.gap - cg) <= 1 && Math.abs(pg.rgap - cg) <= 1, 'and on the page of Brands the gaps are the perfume cards\' gap too (' + pg.gap + ' / ' + pg.rgap + ' against ' + cg.toFixed(1) + ')');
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
