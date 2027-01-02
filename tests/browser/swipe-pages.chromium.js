'use strict';
/* Owner, 14 Dec 2026:
   (1) «عايز تعمل كروت البراندات على هيئة صفحات في كل صفحة ٩ كروت… ولما اسحب الصفحة يمين فالصفحة بالكامل تنسحب وتظهر الصفحة التالية… حاليا بتمشي كشريط عرض يحتاج ل٣ سحبات علشان يوصل لآخر عامود في الصفحة الثانية»
   (2) «كروت سيكشن النوتات وكذلك المناسبات… اسحب شريط الكروت يمين فالكارت يفرمل ويقف تحت العنوان وفوق الكارت اسمه… أحتاج ٥ سحبات لعرض الـ٥ كروت وفي كل سحبة الكارت الأول ينسحب بس الذي يليه يفرمل ويقف»
   What was wrong with (1) was only felt with a finger: every card carries scroll-snap-align:center, and inside a snapping strip ANY descendant with a snap align is a stop, so the pager halted at the middle
   of a column instead of at the edge of a page. A scrollLeft written by a script, or a mouse wheel, never showed it. These tests use a real touch sequence (the browser's own touch events, with a drag, a glide and
   a stop), on a phone-sized page. The finger moves RIGHT to turn to the NEXT page or card (the page is right-to-left). */
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./harness.js');

const pw = H.loadPlaywright();

let browser, server;
test.before(async () => { server = await H.startServer(); browser = await pw.chromium.launch({ args: ['--no-sandbox'] }); });
test.after(async () => { if (browser) await browser.close(); if (server) await server.stop(); });

const PHONE = { width: 390, height: 844, isMobile: true, hasTouch: true };

async function visit() {
  const { context } = await H.openContext(browser, server, PHONE);
  const errors = []; const page = await context.newPage(); H.watchErrors(page, errors);
  await page.goto(H.SITE + '/', { waitUntil: 'load' });
  await page.waitForSelector('#main section', { state: 'attached' });
  await page.waitForFunction(() => window.ElanDesignLayer && ElanDesignLayer.current() !== null, null, { timeout: 15000 }).catch(() => {});
  await H.quiet(page);
  return { context, page, errors };
}

/* the middle of an element, in the viewport, after it was scrolled to the middle of the screen (the page scrolls smoothly in its own style: that is switched off so the stop is a stop) */
async function centre(page, selector) {
  await page.evaluate((sel) => { document.documentElement.style.scrollBehavior = 'auto'; document.querySelector(sel).scrollIntoView({ block: 'center' }); }, selector);
  await H.settled(page, () => Math.round(scrollY));
  return page.evaluate((sel) => { const r = document.querySelector(sel).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }, selector);
}

test('the brand pages: every swipe, short or long, slow or quick, turns exactly one whole page, and swiping back returns one', async () => {
  const { context, page, errors } = await visit();
  try {
    await page.evaluate(() => { BR = Array.from({ length: 20 }, (_, i) => 'BRAND' + i); DATA_READY = false; render(); });
    await page.waitForFunction(() => document.querySelectorAll('#brands .brpage .card.brandc').length === 20);
    await H.quiet(page);
    const state = () => page.evaluate(() => { const s = document.querySelector('#brands .bpager'); return { at: Math.round(s.scrollLeft), w: Math.round(s.clientWidth), lit: Array.from(document.querySelectorAll('#brands .bdot')).findIndex((d) => d.classList.contains('on')) }; });
    const where = await centre(page, '#brands .bpager');
    const start = await state();
    assert.equal(start.at, 0, 'the strip starts on its first page');
    /* [dx of the finger, moves, ms between moves]: a slow drag, a medium one, a quick long one, and a flick of 80px */
    const swipes = [['slow 120px', 120, 8, 16], ['medium 200px', 200, 8, 8], ['quick 330px', 330, 6, 4], ['flick 80px', 80, 4, 4]];
    /* the strip has three pages (9 + 9 + 2): only the first two turns forward exist; the rest go back and forth between them */
    const page2 = await (async () => { await H.touchSwipe(page, where.x, where.y, 200, 8, 8); return H.settled(page, () => { const s = document.querySelector('#brands .bpager'); return Math.round(s.scrollLeft); }); })();
    assert.ok(Math.abs(Math.abs(page2) - start.w) <= 2, 'one swipe turned exactly one page (' + page2 + ' against a page of ' + start.w + 'px)');
    assert.equal((await state()).lit, 1, 'and lit the dot of the second page');
    for (const [label, dx, steps, gap] of swipes) {
      const before = (await state()).at;
      await H.touchSwipe(page, where.x, where.y, -dx, steps, gap);   // back (the finger moves left)
      const back = await H.settled(page, () => Math.round(document.querySelector('#brands .bpager').scrollLeft));
      assert.ok(Math.abs(back) <= 2, label + ' back from page 2 lands on page 1, not between (' + before + ' -> ' + back + ')');
      await H.touchSwipe(page, where.x, where.y, dx, steps, gap);
      const fwd = await H.settled(page, () => Math.round(document.querySelector('#brands .bpager').scrollLeft));
      assert.ok(Math.abs(Math.abs(fwd) - start.w) <= 2, label + ' forward from page 1 lands on page 2, a whole page, not on a column (' + fwd + ' against ' + start.w + ')');
    }
    /* page 2 -> page 3 (the last, two cards), and a swipe past the last page goes nowhere */
    await H.touchSwipe(page, where.x, where.y, 200, 8, 8);
    const last = await H.settled(page, () => Math.round(document.querySelector('#brands .bpager').scrollLeft));
    assert.ok(Math.abs(Math.abs(last) - 2 * start.w) <= 2, 'the third page is two pages away (' + last + ')');
    await H.touchSwipe(page, where.x, where.y, 200, 8, 8);
    const still = await H.settled(page, () => Math.round(document.querySelector('#brands .bpager').scrollLeft));
    assert.equal(still, last, 'past the last page the strip stays');
    assert.equal((await state()).lit, 2, 'and the dot of the last page is lit');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

for (const id of ['notes', 'occ']) {
  test('«' + id + '»: the strip stops on a card in the middle, under the title, one card for each swipe, and the name under it is the name of that card', async () => {
    const { context, page, errors } = await visit();
    try {
      await page.evaluate(() => document.querySelectorAll('#main section.elan-nodata').forEach((s) => s.classList.remove('elan-nodata')));
      const sel = '#' + id + ' .strip';
      const css = await page.evaluate((s) => { const e = document.querySelector(s), c = getComputedStyle(e), k = getComputedStyle(e.querySelector('.card')); return { snap: c.scrollSnapType, align: k.scrollSnapAlign, stop: k.scrollSnapStop, pad: e.style.getPropertyValue('--strip-pad') }; }, sel);
      assert.match(css.snap, /x mandatory/, 'the strip stops on a card');
      assert.match(css.align, /center/, 'in the middle of the strip');
      assert.equal(css.stop, 'always', 'and a swipe, however quick, does not run past the next one');
      assert.ok(/^\d+(\.\d+)?px$/.test(css.pad), 'the first and the last card can reach the middle: the strip carries half of what is left beside a card (' + css.pad + ')');
      const where = await centre(page, sel);
      const read = () => page.evaluate((s) => {
        /* the strip carries its cards three times (a copy before and after, so it never ends: 23 Dec): the card nearest the middle counts by its place among the real cards, whichever set it belongs to */
        const e = document.querySelector(s), r = e.getBoundingClientRect(), mid = r.left + r.width / 2, cards = Array.from(e.querySelectorAll('.card')), n = e.querySelectorAll('.card:not([data-elan-clone])').length;
        const near = cards.map((c, k) => { const b = c.getBoundingClientRect(); return { k, off: b.left + b.width / 2 - mid }; }).sort((a, b) => Math.abs(a.off) - Math.abs(b.off))[0];
        return { at: Math.round(e.scrollLeft), k: ((near.k % n) + n) % n, off: Math.round(near.off), n, name: e.parentElement.querySelector('.strip-name').textContent.trim() };
      }, sel);
      const first = await read();
      assert.ok(first.n >= 4, 'the strip has cards (' + first.n + ')');
      assert.equal(first.k, 0, 'it starts on the first card'); assert.ok(Math.abs(first.off) <= 2, 'which is in the middle of the strip, under the title (' + first.off + 'px off)');
      assert.ok(first.name.length > 0, 'and its name is under it (owner, 31 Dec: under the card, no more under the title)');
      let prev = first;
      /* swipes of 120, 200 and 250px (the finger moving right: the next card): one card each, and a card that is in the middle every time */
      for (const [dx, steps, gap] of [[120, 8, 16], [200, 8, 8], [250, 6, 4]]) {
        await H.touchSwipe(page, where.x, where.y, dx, steps, gap);
        const now = await H.settled(page, (s) => { const e = document.querySelector(s); return { at: Math.round(e.scrollLeft) }; }, sel).then(() => read());
        assert.equal(now.k, prev.k + 1, 'a swipe of ' + dx + 'px moved exactly one card: ' + prev.k + ' -> ' + now.k);
        assert.ok(Math.abs(now.off) <= 2, 'and it stopped with that card in the middle (' + now.off + 'px off)');
        assert.notEqual(now.name, prev.name, 'and the name under it changed to its own');
        prev = now;
      }
      /* and back: one card each */
      for (const [dx, steps, gap] of [[-150, 8, 16], [-250, 6, 4]]) {
        await H.touchSwipe(page, where.x, where.y, dx, steps, gap);
        const now = await H.settled(page, (s) => { const e = document.querySelector(s); return { at: Math.round(e.scrollLeft) }; }, sel).then(() => read());
        assert.equal(now.k, prev.k - 1, 'a swipe back of ' + Math.abs(dx) + 'px moved exactly one card back: ' + prev.k + ' -> ' + now.k);
        assert.ok(Math.abs(now.off) <= 2, 'in the middle again (' + now.off + 'px off)');
        prev = now;
      }
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });
}

test('the perfume strips keep the free scroll the owner liked (13 Dec: «ممتازة… أحلى وأسرع»): they do not snap', async () => {
  const { context, page, errors } = await visit();
  try {
    const snaps = await page.evaluate(() => Array.from(document.querySelectorAll('#main .strip')).filter((s) => !s.closest('#notes, #occ') && !s.classList.contains('bpager')).map((s) => getComputedStyle(s).scrollSnapType));
    assert.ok(snaps.length >= 1, 'strips were found');
    snaps.forEach((t) => assert.match(t, /^none/, 'a strip that is not a page or a card at a time scrolls freely: ' + t));
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});
