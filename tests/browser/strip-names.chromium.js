'use strict';
/* Owner, 2026-12-12: «عايز تحذف الكتابة من على كروت النوتات وكروت المناسبات… لما أحرّك الشريط كل كارت يجي تحت جملة «إبداعات سبقت حضورها» (وكذلك «لكل لحظة حكاية»)
   يظهر اسم الكارت تحت الجملة وفوق الكارت». The cards of #notes and #occ carry no writing (hidden, not deleted: a screen reader still reads it); the name of the card nearest the middle of the strip shows
   in .strip-name between the title and the strip, one near gap (10px) from each, and changes as the strip scrolls. The pages of Notes and of Occasions keep the names on their cards. */
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./harness.js');

const pw = H.loadPlaywright();
let browser, server;
test.before(async () => { server = await H.startServer(); browser = await pw.chromium.launch({ args: ['--no-sandbox'] }); });
test.after(async () => { if (browser) await browser.close(); if (server) await server.stop(); });

async function visit(size) {
  const { context } = await H.openContext(browser, server, size);
  const errors = []; const page = await context.newPage(); H.watchErrors(page, errors);
  await page.goto(H.SITE + '/', { waitUntil: 'load' });
  await page.waitForSelector('#notes .strip .card', { state: 'attached' });
  await H.quiet(page, null, { min: 600 });
  return { context, page, errors };
}

for (const size of H.WIDTHS) {
  for (const sec of ['notes', 'occ']) {
    test('at ' + size.width + 'px the cards of #' + sec + ' carry no writing, their name shows between the title and the strip and follows the strip as it scrolls', async () => {
      const { context, page, errors } = await visit(size);
      try {
        const m = await page.evaluate((id) => {
          const s = document.getElementById(id), label = s.querySelector('.strip-name'), strip = s.querySelector('.strip'), title = s.querySelector('h3'), cards = Array.from(strip.querySelectorAll('.card'));
          const R = (e) => { const r = e.getBoundingClientRect(); return { t: r.top + scrollY, b: r.bottom + scrollY, w: r.width, h: r.height }; };
          const writing = cards.map((c) => Array.from(c.querySelectorAll('h4, small, .st')).map((e) => { const r = e.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), text: e.textContent }; }));
          return { has: !!label, order: Array.from(s.children).filter((e) => e === title || e === label || e === strip).map((e) => e === title ? 'title' : e === label ? 'label' : 'strip'), count: cards.length, label: label.textContent, names: cards.map((c) => c.querySelector('h4').textContent),
            writing, title: R(title), lab: R(label), first: R(cards[0]), near: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--elan-near-gap')), live: label.getAttribute('aria-live') };
        }, sec);
        assert.ok(m.has && m.count >= 3, 'the section has its label and at least three cards (' + m.count + ')');
        assert.deepEqual(m.order, ['title', 'label', 'strip'], 'the name sits under the title and above the strip');
        m.writing.forEach((w, i) => w.forEach((e) => assert.ok(e.w <= 1 && e.h <= 1, 'card ' + i + ' draws no writing (' + JSON.stringify(e) + ')')));
        assert.ok(m.names.every((n) => n.length > 1), 'the names are still in the cards for a screen reader');
        assert.ok(m.names.includes(m.label), 'the label names a card of the strip (' + m.label + ')');
        assert.equal(m.live, 'polite');
        /* owner, 14 Dec 2026: the name stands as far under the title as the arrow of «سحر الخليج» (what is seen, not the boxes: the h3 keeps an invisible 11px under its text, and the letters of the name start a few px under the top of its line), measured in near-gaps; the box is pulled up by that room, so it overlaps the title's own box by no more than the room and no more than that, and the card under it keeps the near gap */
        assert.ok(m.lab.t - m.title.b <= 0 && m.lab.t - m.title.b >= -16, 'the name\'s line begins inside the room the title keeps under its text, not under it: ' + JSON.stringify({ title: m.title, lab: m.lab }));
        assert.ok(Math.abs((m.first.t - m.lab.b) - m.near) <= 1.2, 'one near gap between the name and the card: ' + JSON.stringify({ title: m.title, lab: m.lab, first: m.first }));
        assert.ok(m.lab.h >= 20, 'the label keeps its own line');

        /* bring each card to the middle of the strip: the label is that card's name */
        for (const at of [0, 2, m.count - 1, 1]) {
          await page.evaluate(({ id, at }) => {
            const strip = document.querySelector('#' + id + ' .strip'), card = strip.querySelectorAll('.card')[at], sr = strip.getBoundingClientRect(), cr = card.getBoundingClientRect();
            strip.scrollLeft += (cr.left + cr.width / 2) - (sr.left + sr.width / 2);
          }, { id: sec, at });
          await page.waitForFunction(({ id, at }) => {
            const s = document.getElementById(id), strip = s.querySelector('.strip'), cards = Array.from(strip.querySelectorAll('.card')), sr = strip.getBoundingClientRect(), mid = sr.left + sr.width / 2;
            let best = 0, bd = 1e9; cards.forEach((c, i) => { const r = c.getBoundingClientRect(), d = Math.abs(r.left + r.width / 2 - mid); if (d < bd) { bd = d; best = i; } });
            return s.querySelector('.strip-name').textContent === cards[best].querySelector('h4').textContent;
          }, { id: sec, at }, { timeout: 3000 });
        }
        /* a strip that moves changes the name: the first and the last card are not the same name */
        const ends = await page.evaluate((id) => {
          const strip = document.querySelector('#' + id + ' .strip'), label = document.querySelector('#' + id + ' .strip-name'), out = [];
          const max = strip.scrollWidth - strip.clientWidth, rtl = getComputedStyle(strip).direction === 'rtl';
          return { max, rtl };
        }, sec);
        if (ends.max > 100) {
          const names = [];
          for (const to of [0, 1]) {
            await page.evaluate(({ id, to, rtl, max }) => { const strip = document.querySelector('#' + id + ' .strip'); strip.scrollLeft = to ? (rtl ? -max : max) : 0; }, { id: sec, to, rtl: ends.rtl, max: ends.max });
            await page.waitForTimeout(250);   // a scroll event is a frame later than the scrollLeft write: nothing in the page says when the label has been written
            names.push(await page.evaluate((id) => document.querySelector('#' + id + ' .strip-name').textContent, sec));
          }
          assert.notEqual(names[0], names[1], 'the two ends of the strip are two different names: ' + JSON.stringify(names));
        }
        assert.deepEqual(errors, []);
      } finally { await context.close(); }
    });
  }
}

test('the pages of Notes and of Occasions keep the names on their cards (a grid of many cards has no title to carry a name)', async () => {
  const { context, page } = await visit(H.WIDTHS[0]);
  try {
    for (const id of ['notes', 'occ']) {
      await page.evaluate((x) => go('sec|' + x), id);
      await page.waitForSelector('#view .taxo-' + id + ' .card', { state: 'attached' });
      await H.quiet(page);
      const shown = await page.evaluate((x) => Array.from(document.querySelectorAll('#view .taxo-' + x + ' .card h4')).filter((h) => h.getBoundingClientRect().width > 20).length, id);
      assert.ok(shown >= 3, 'the cards of the page of ' + id + ' show their names (' + shown + ')');
    }
  } finally { await context.close(); }
});
