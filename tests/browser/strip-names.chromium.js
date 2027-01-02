'use strict';
/* Owner, 2026-12-12: «عايز تحذف الكتابة من على كروت النوتات وكروت المناسبات… لما أحرّك الشريط كل كارت يجي تحت جملة… يظهر اسم الكارت»; and 31 Dec 2026: «خلي النوتات والمناسبات اسم الكارت تحتها واعمل نقط مبين السحب».
   The cards of #notes and #occ carry no writing (hidden, not deleted: a screen reader still reads it); the name of the card nearest the middle of the strip shows in .strip-name ABOVE the strip (under the title of the section, owner 2 Jan 2027), and under the cards
   are the dots (.strip-dots): one for each card, the lit one is the card in the middle, a tap on a dot brings its card to the middle. The pages of Notes and of Occasions keep the names on their cards. */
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
    test('at ' + size.width + 'px the cards of #' + sec + ' carry no writing, their name shows above the strip with a dot for each card under it, and both follow the strip as it scrolls', async () => {
      const { context, page, errors } = await visit(size);
      try {
        const m = await page.evaluate((id) => {
          const s = document.getElementById(id), label = s.querySelector('.strip-name'), dots = s.querySelector('.strip-dots'), strip = s.querySelector('.strip'), title = s.querySelector('h3'), cards = Array.from(strip.querySelectorAll('.card'));
          const R = (e) => { const r = e.getBoundingClientRect(); return { t: r.top + scrollY, b: r.bottom + scrollY, w: r.width, h: r.height }; };
          const writing = cards.map((c) => Array.from(c.querySelectorAll('h4, small, .st')).map((e) => { const r = e.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), text: e.textContent }; }));
          return { has: !!label, order: Array.from(s.children).filter((e) => e === title || e === label || e === strip || e === dots).map((e) => e === title ? 'title' : e === label ? 'label' : e === dots ? 'dots' : 'strip'), count: cards.length, label: label.textContent, names: cards.map((c) => c.querySelector('h4').textContent),
            writing, title: R(title), lab: R(label), dots: dots ? R(dots) : null, strip: R(strip), first: R(cards[0]), near: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--elan-near-gap')), live: label.getAttribute('aria-live') };
        }, sec);
        assert.ok(m.has && m.count >= 3, 'the section has its label and at least three cards (' + m.count + ')');
        assert.deepEqual(m.order, ['title', 'label', 'strip', 'dots'], 'the name sits between the title and the strip and the dots under the strip (owner, 2 Jan 2027: «اجعلها فوق الكارت»; the dots are from 31 Dec)');
        m.writing.forEach((w, i) => w.forEach((e) => assert.ok(e.w <= 1 && e.h <= 1, 'card ' + i + ' draws no writing (' + JSON.stringify(e) + ')')));
        assert.ok(m.names.every((n) => n.length > 1), 'the names are still in the cards for a screen reader');
        assert.ok(m.names.includes(m.label), 'the label names a card of the strip (' + m.label + ')');
        assert.equal(m.live, 'polite');
        /* owner, 2 Jan 2027: the name is ABOVE the cards, its line ends where the strip begins (the strip's own 10px of top padding are the room between the name and the cards), and the dots are 4px under the strip */
        assert.ok(m.lab.b <= m.first.t + 1 && m.first.t - m.lab.b <= 16, 'the cards begin right under the name\'s line: ' + JSON.stringify({ lab: m.lab, first: m.first }));
        assert.ok(Math.abs(m.strip.t - m.lab.b) <= 1, 'the strip begins where the name\'s line ends: ' + JSON.stringify({ lab: m.lab, strip: m.strip }));
        assert.ok(Math.abs((m.first.t - m.lab.b) - m.near) <= 1.5, 'and the cards are the usual near gap under it: ' + JSON.stringify({ lab: m.lab, first: m.first, near: m.near }));
        assert.ok(m.lab.t >= m.title.b - 14, 'the name is under the title, not over it');
        assert.ok(m.lab.h >= 20, 'the label keeps its own line');
        assert.ok(m.dots && m.dots.h >= 8 && Math.abs((m.dots.t - m.strip.b) - 4) <= 1.2, 'the dots stand 4px under the strip: ' + JSON.stringify({ strip: m.strip, dots: m.dots }));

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
          const lit = await page.evaluate((id) => {
            const s = document.getElementById(id), label = s.querySelector('.strip-name').textContent, real = Array.from(s.querySelectorAll('.strip .card:not([data-elan-clone])')), dots = Array.from(s.querySelectorAll('.strip-dots .strip-dot'));
            return { n: dots.length, cards: real.length, on: dots.map((d, i) => d.getAttribute('aria-current') === 'true' ? i : -1).filter((i) => i >= 0), at: real.findIndex((c) => c.querySelector('h4').textContent === label) };
          }, sec);
          assert.equal(lit.n, lit.cards, 'one dot for each real card (the copies of the loop are not counted)');
          assert.deepEqual(lit.on, [lit.at], 'and the lit dot is the card in the middle, whose name is shown: ' + JSON.stringify(lit));
        }
        /* a tap on a dot brings its card to the middle and its name under it */
        const want = await page.evaluate((id) => { const s = document.getElementById(id), dots = s.querySelectorAll('.strip-dots .strip-dot'), k = dots.length - 1, name = s.querySelectorAll('.strip .card:not([data-elan-clone])')[k].querySelector('h4').textContent; dots[k].click(); return { k, name }; }, sec);
        await page.waitForFunction(({ id, k, name }) => { const s = document.getElementById(id); return s.querySelector('.strip-name').textContent === name && s.querySelectorAll('.strip-dot')[k].getAttribute('aria-current') === 'true'; }, { id: sec, ...want }, { timeout: 8000 });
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
