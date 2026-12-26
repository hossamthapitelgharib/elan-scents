'use strict';
/* Owner, 23 Dec 2026 (21:29): «شريط عرض النوتات وكذلك المناسبات… ملاحظ مسافة بيضاء قبل أول كارت وكذلك بعد آخر كارت لما بسحب الشريط… عايز الشريط مش يقف عند آخر كارت لكن يرجع
   يجيب من الأول، وكمان يبقى دائمًا الكارت الأساسي في المنتصف وجزء من الكارت السابق والكارت التالي جزء ظاهر منه».
   The strips of #notes and #occ stand their cards three times (the real ones between two copies of the set, design-layer.js loopStrip), the visitor starts on the real first card, and a swipe that has
   gone into a copy is put back onto the same card one set over once the strip is still. The copies are for the eye only (aria-hidden, no identity of the editor), they never reach the pages of Notes
   and Occasions, and the editor sees the cards once. The strip keeps its own snapping and the name label. */
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./harness.js');

const pw = H.loadPlaywright();
let browser, server;
test.before(async () => { server = await H.startServer(); browser = await pw.chromium.launch({ args: ['--no-sandbox'] }); });
test.after(async () => { if (browser) await browser.close(); if (server) await server.stop(); });

async function visit(size, edit) {
  const { context } = await H.openContext(browser, server, size);
  const errors = []; const page = await context.newPage(); H.watchErrors(page, errors);
  if (edit) await page.addInitScript(() => { document.addEventListener('DOMContentLoaded', () => document.documentElement.classList.add('elan-editing')); });   // what edit-boot.js does in the editor's frame
  await page.goto(H.SITE + '/', { waitUntil: 'load' });
  await page.waitForSelector('#notes .strip .card', { state: 'attached' });
  await page.waitForFunction(() => window.ElanDesignLayer && ElanDesignLayer.current() !== null, null, { timeout: 15000 }).catch(() => {});
  await H.quiet(page, null, { min: 600 });
  return { context, page, errors };
}

/* what the strip looks like now: every card (a copy or not) with its place against the middle of the strip */
const look = (page, id) => page.evaluate((sec) => {
  const strip = document.querySelector('#' + sec + ' .strip'), sr = strip.getBoundingClientRect(), mid = sr.left + sr.width / 2;
  const cards = Array.from(strip.children).filter((c) => c.classList.contains('card'));
  let at = 0, bd = 1e9;
  const list = cards.map((c, i) => { const r = c.getBoundingClientRect(), d = Math.abs(r.left + r.width / 2 - mid); if (d < bd) { bd = d; at = i; } return { copy: c.hasAttribute('data-elan-clone'), name: (c.querySelector('h4') || {}).textContent, left: r.left - sr.left, right: r.right - sr.left, w: r.width }; });
  return { cards: list, at, off: bd, strip: { w: sr.width }, label: (document.querySelector('#' + sec + ' .strip-name') || {}).textContent, scroll: strip.scrollLeft };
}, id);

/* bring card number `to` of the strip (copies included) to the middle, by writing the strip's scroll */
const bring = (page, sec, to) => page.evaluate(({ sec, to }) => {
  const strip = document.querySelector('#' + sec + ' .strip'), cards = Array.from(strip.children).filter((c) => c.classList.contains('card')), sr = strip.getBoundingClientRect(), cr = cards[to].getBoundingClientRect();
  strip.scrollLeft += (cr.left + cr.width / 2) - (sr.left + sr.width / 2);
}, { sec, to });

/* the strip is still and its middle card is a real one (the loop put it back) */
const recentred = (page, sec) => page.waitForFunction((id) => {
  const strip = document.querySelector('#' + id + ' .strip'), sr = strip.getBoundingClientRect(), mid = sr.left + sr.width / 2;
  const cards = Array.from(strip.children).filter((c) => c.classList.contains('card'));
  let best = null, bd = 1e9; cards.forEach((c) => { const r = c.getBoundingClientRect(), d = Math.abs(r.left + r.width / 2 - mid); if (d < bd) { bd = d; best = c; } });
  return best && !best.hasAttribute('data-elan-clone') && bd < 3 && !strip.classList.contains('elan-car-jump');
}, sec, { timeout: 4000 });

for (const size of H.WIDTHS) {
  for (const sec of ['notes', 'occ']) {
    test('at ' + size.width + 'px the strip of #' + sec + ' stands its cards three times, starts on the real first card with a card on each side, and the copies are for the eye only', async () => {
      const { context, page, errors } = await visit(size);
      try {
        const a = await look(page, sec);
        const real = a.cards.filter((c) => !c.copy), copies = a.cards.filter((c) => c.copy);
        assert.ok(real.length >= 3, 'the strip has its cards (' + real.length + ')');
        assert.equal(copies.length, real.length * 2, 'a copy of the set before and one after');
        assert.deepEqual(a.cards.slice(0, real.length).map((c) => c.copy), real.map(() => true), 'the copies of the first set come before the real cards');
        assert.deepEqual(a.cards.slice(real.length, 2 * real.length).map((c) => c.copy), real.map(() => false), 'the real cards are the middle set');
        assert.equal(a.at, real.length, 'the visitor starts on the real first card');
        assert.ok(a.off <= 3, 'and it is in the middle of the strip (' + a.off.toFixed(1) + 'px off)');
        /* no blank on either side: a card before it and a card after it, each showing a part of itself in the strip (owner: «جزء من الكارت السابق والتالي»); the page is right to left, so the card
           that comes before in the strip is the one on the right */
        const here = a.cards[a.at], sides = [a.cards[a.at - 1], a.cards[a.at + 1]].map((c) => ({ c, onLeft: c.right <= here.left + 1 }));
        assert.deepEqual(sides.map((s) => s.onLeft).sort(), [false, true], 'one card on each side of it');
        sides.forEach((s) => assert.ok(s.onLeft ? s.c.right > 2 : s.c.left < a.strip.w - 2, 'part of the ' + (s.onLeft ? 'left' : 'right') + ' neighbour is on show: ' + JSON.stringify([s.c, here, a.strip])));
        assert.equal(a.label, a.cards[a.at].name, 'the name above the strip is the name of the card in the middle');
        const m = await page.evaluate((id) => {
          const strip = document.querySelector('#' + id + ' .strip'), copies = Array.from(strip.querySelectorAll('[data-elan-clone]')), real = Array.from(strip.querySelectorAll('.card:not([data-elan-clone])'));
          const ids = (n) => [n].concat(Array.from(n.querySelectorAll('*'))).filter((x) => Array.from(x.attributes).some((at) => at.name.indexOf('data-elan-') === 0 && at.name !== 'data-elan-clone')).length;
          const els = ElanDesignLayer.elements().filter((e) => e.kind === 'card' && strip.contains(e.el));
          return { hidden: copies.every((c) => c.getAttribute('aria-hidden') === 'true'), identity: copies.map(ids).reduce((s, n) => s + n, 0), elements: els.length, real: real.length, copiesOfEditor: els.filter((e) => e.el.hasAttribute('data-elan-clone')).length, go: copies.every((c, i) => c.getAttribute('data-go') === real[i % real.length].getAttribute('data-go')) };
        }, sec);
        assert.ok(m.hidden, 'a copy is hidden from a screen reader');
        assert.equal(m.identity, 0, 'a copy carries no identity of the editor (data-elan-*)');
        assert.equal(m.copiesOfEditor, 0, 'the editor\'s list of elements does not have the copies');
        assert.equal(m.elements, m.real, 'one element of the editor per real card');
        assert.ok(m.go, 'a copy opens what its original opens');
        assert.deepEqual(errors, []);
      } finally { await context.close(); }
    });

    test('at ' + size.width + 'px the strip of #' + sec + ' does not stop at the last card: after it comes the first, and before the first comes the last, each put back in the middle', async () => {
      const { context, page, errors } = await visit(size);
      try {
        const a = await look(page, sec), n = a.cards.filter((c) => !c.copy).length, first = a.cards[n].name, last = a.cards[2 * n - 1].name;
        await bring(page, sec, 2 * n - 1);   // the last real card
        await recentred(page, sec);
        assert.equal((await look(page, sec)).cards[(await look(page, sec)).at].name, last);
        await bring(page, sec, 2 * n);       // the copy of the first card that follows the last
        await recentred(page, sec);
        let b = await look(page, sec);
        assert.equal(b.at, n, 'put back on the real first card');
        assert.equal(b.cards[b.at].name, first, 'after the last card comes the first');
        assert.equal(b.label, first, 'and the name above the strip says so');
        await bring(page, sec, n - 1);       // the copy of the last card that stands before the first
        await recentred(page, sec);
        b = await look(page, sec);
        assert.equal(b.at, 2 * n - 1, 'put back on the real last card');
        assert.equal(b.cards[b.at].name, last, 'before the first card comes the last');
        assert.equal(b.label, last);
        assert.ok(b.cards[b.at - 1] && b.cards[b.at + 1], 'and a card stands on each side of it (no blank)');
        assert.deepEqual(errors, []);
      } finally { await context.close(); }
    });

    test('at ' + size.width + 'px the editor sees the cards of #' + sec + ' once (no copies)', async () => {
      const { context, page, errors } = await visit(size, true);
      try {
        const m = await page.evaluate((id) => ({ copies: document.querySelectorAll('#' + id + ' .strip [data-elan-clone]').length, cards: document.querySelectorAll('#' + id + ' .strip .card').length }), sec);
        assert.equal(m.copies, 0, 'no copies in the editor');
        assert.ok(m.cards >= 3);
        assert.deepEqual(errors, []);
      } finally { await context.close(); }
    });
  }
}

test('the pages of Notes and of Occasions have one card for each card, not for each copy', async () => {
  const { context, page, errors } = await visit(H.WIDTHS[0]);
  try {
    for (const [group, menu] of [['occ', 'مناسبات'], ['notes', 'نوتات عطرية']]) {
      const n = await page.evaluate((g) => document.querySelectorAll('#main #' + g + ' .card:not([data-elan-clone])').length, group);
      await page.evaluate((g) => go('sec|' + g), group);
      await page.waitForFunction(() => document.body.classList.contains('inner'), null, { timeout: 4000 });
      assert.equal(await page.evaluate(() => document.querySelectorAll('#view .taxo-grid .card').length), n, menu + ': one card per real card');
      assert.equal(await page.evaluate(() => document.querySelectorAll('#view .taxo-grid [data-elan-clone]').length), 0, menu + ': no copy on the page');
      await page.click('#view .bc a[data-bc="0"]');
      await page.waitForFunction(() => !document.body.classList.contains('inner'), null, { timeout: 4000 });
    }
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('a real swipe past the last card of #occ goes on to the first, one card per swipe', async () => {
  const PHONE = { width: 390, height: 844, isMobile: true, hasTouch: true };
  const { context, page, errors } = await visit(PHONE);
  try {
    await page.evaluate(() => { document.documentElement.style.scrollBehavior = 'auto'; document.querySelector('#occ .strip').scrollIntoView({ block: 'center' }); });
    await H.settled(page, () => Math.round(scrollY));
    const a = await look(page, 'occ'), n = a.cards.filter((c) => !c.copy).length, names = a.cards.slice(n, 2 * n).map((c) => c.name);
    const spot = await page.evaluate(() => { const r = document.querySelector('#occ .strip').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
    /* the page is right to left: the finger goes RIGHT to turn to the NEXT card; n swipes go round the whole set and come back to the first */
    const seen = [names[0]];
    for (let i = 0; i < n; i++) {
      await H.touchSwipe(page, spot.x - 60, spot.y, 120, 12, 16);
      await recentred(page, 'occ');
      const b = await look(page, 'occ');
      seen.push(b.cards[b.at].name);
      assert.equal(b.label, b.cards[b.at].name, 'the name above the strip follows');
    }
    assert.deepEqual(seen, names.concat([names[0]]), 'one card per swipe, round the set, and back at the first');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});
