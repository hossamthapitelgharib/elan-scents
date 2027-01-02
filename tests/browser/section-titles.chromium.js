'use strict';
/* Owner, 2026-11-24: «قرب المسافة بين كلمة ماستربيسز والسهم … وارفعهم مع الصورة لفوق شوية وتبقى المسافة متماثلة مع العناصر بالصفحة», and «احذف الخط الذهبي تحت العناوين وأعلى الفوتر».
   Two needs, pinned here in real Chromium without any number the owner can change from the editor:
   (1) when a section's title is moved up or down in the editor, the arrow under it, the cards under that and the next section move WITH it, so the gap between the title and its arrow, and the
       gap between the arrow and the block, stay exactly what they are when the title is not moved (before this the title went alone and left its arrow 60px behind, and the arrow cannot be picked);
   (2) nothing is drawn as a gold line under a title or at the top of the footer, and the boxes that held those lines are still there, so the spacing is the one the owner had.
   The offsets below are made up for this test (a synthetic design), never read from design/home.json: the owner moves his titles from the editor and saves, and a test must not turn that into a red main. */
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./harness.js');

const pw = H.loadPlaywright();
let browser, server;
test.before(async () => { server = await H.startServer(); browser = await pw.chromium.launch({ args: ['--no-sandbox'] }); });
test.after(async () => { if (browser) await browser.close(); if (server) await server.stop(); });

async function visit(size) {
  const { context } = await H.openContext(browser, server, size);
  const page = await context.newPage();
  await page.goto(H.SITE + '/', { waitUntil: 'load' });
  await page.waitForSelector('#master h3', { state: 'attached' });
  await page.waitForFunction(() => window.ElanDesignLayer && ElanDesignLayer.current() !== null, null, { timeout: 15000 });
  await H.quiet(page);
  return { context, page };
}

// what the eye reads: where the words of the title end, where the arrow pill is, and where the block under the arrow starts
const measure = () => {
  const sec = document.getElementById('stores'), h = sec.querySelector('h3'), sub = sec.querySelector('.sub');   // the stores section: it has a title, an arrow and a block under it (Masterpieces lost its arrow on 6 Dec)
  const rg = document.createRange(); rg.selectNodeContents(h);
  const glyph = rg.getBoundingClientRect(), arrow = sub.getBoundingClientRect(), below = sub.nextElementSibling.getBoundingClientRect();
  return { glyphTop: glyph.top + scrollY, glyphBottom: glyph.bottom + scrollY, arrowTop: arrow.top + scrollY, arrowBottom: arrow.bottom + scrollY, belowTop: below.top + scrollY, nextSection: (sec.nextElementSibling || document.querySelector('footer')).getBoundingClientRect().top + scrollY };
};
const design = (page, dy) => page.evaluate((v) => {
  const edits = { all: {} }; if (v) edits.all['sec:stores:title'] = { dy: v };
  ElanDesignLayer.set({ version: 1, edits });
}, dy);

for (const size of H.WIDTHS) {
  test('at ' + size.width + 'px a section title (the stores one, which still has its arrow) the owner moves up or down takes its arrow, its cards and the next section along, and every gap stays the same', async () => {
    const { context, page } = await visit(size);
    try {
      await design(page, 0); await H.quiet(page);
      const base = await page.evaluate(measure);
      assert.ok(base.arrowTop > base.glyphBottom && base.belowTop >= base.arrowBottom, 'the page has the usual order: title, arrow, block, the block starting where the arrow ends (the room under the arrow is the strip\'s own 10px of top padding since 12 Dec 2026) (' + JSON.stringify(base) + ')');
      for (const dy of [-40, -12, 25]) {
        await design(page, dy); await H.quiet(page);
        const m = await page.evaluate(measure);
        const near = (a, b, what) => assert.ok(Math.abs(a - b) <= 1.2, what + ' (dy ' + dy + '): ' + a.toFixed(1) + ' against ' + b.toFixed(1) + ' — ' + JSON.stringify({ base, m }));
        near(m.glyphTop - base.glyphTop, dy, 'the title itself still moves by the amount the owner gave it');
        near(m.arrowTop - m.glyphBottom, base.arrowTop - base.glyphBottom, 'the room between the title and its arrow is what it was');
        near(m.belowTop - m.arrowBottom, base.belowTop - base.arrowBottom, 'the room between the arrow and the picture is what it was');
        near(m.arrowTop - base.arrowTop, dy, 'the arrow went with the title');
        near(m.belowTop - base.belowTop, dy, 'the picture went with the title');
        near(m.nextSection - base.nextSection, dy, 'the next section followed, so no hole and no overlap is left in the page');
      }
      await design(page, 0); await H.quiet(page);
      const back = await page.evaluate(measure);
      assert.ok(Math.abs(back.arrowTop - base.arrowTop) <= 1 && Math.abs(back.nextSection - base.nextSection) <= 1, 'taking the offset away puts everything back (' + JSON.stringify({ base, back }) + ')');
    } finally { await context.close(); }
  });
}

test('no gold line is drawn under a title or at the top of the footer, and their boxes are still in the page', async () => {
  const { context, page } = await visit(H.WIDTHS[0]);
  try {
    const got = await page.evaluate(() => {
      const draws = (cs) => cs.backgroundImage !== 'none' || !/^(rgba\(0, 0, 0, 0\)|transparent)$/.test(cs.backgroundColor);
      const titles = Array.from(document.querySelectorAll('h3')).map((h) => { const a = getComputedStyle(h, '::after'); return { draws: draws(a), height: a.height, display: a.display }; });
      const fdiv = document.querySelector('footer .fdiv'), f = getComputedStyle(fdiv);
      return { titles, footer: { draws: draws(f), height: f.height, width: f.width } };
    });
    assert.ok(got.titles.length > 3, 'the home page has its section titles');
    got.titles.forEach((t, i) => { assert.equal(t.draws, false, 'title ' + i + ' draws no line under itself'); assert.equal(t.display, 'block', 'title ' + i + ' keeps the box that held the line'); assert.ok(parseFloat(t.height) > 0, 'with a height of its own, so the room under the title did not shrink'); });
    assert.equal(got.footer.draws, false, 'the divider at the top of the footer draws nothing');
    assert.ok(parseFloat(got.footer.height) > 0, 'but it keeps its place in the page');
  } finally { await context.close(); }
});

for (const size of H.WIDTHS) {
  test('at ' + size.width + 'px the room under the last block of Masterpieces is the room under the last block of any other section, so the next section starts the usual distance after it', async () => {
    const { context, page } = await visit(size);
    try {
      await design(page, 0); await H.quiet(page);   // a made-up design with no offsets: only what the stylesheet gives each section is measured
      const rooms = await page.evaluate(() => {
        const out = {};
        for (const id of ['offers', 'new', 'master', 'notes', 'occ', 'soon', 'stores']) {
          const s = document.getElementById(id); if (!s) continue;
          let low = 0; s.querySelectorAll('*').forEach((e) => { const b = e.getBoundingClientRect(), cs = getComputedStyle(e); if (b.width > 4 && b.height > 4 && cs.visibility !== 'hidden' && cs.display !== 'none') low = Math.max(low, b.bottom); });
          out[id] = s.getBoundingClientRect().bottom - low;
        }
        return out;
      });
      const others = Object.keys(rooms).filter((k) => k !== 'master').map((k) => rooms[k]);
      assert.ok(others.length >= 3, 'the page has its other sections');
      const median = others.slice().sort((a, b) => a - b)[Math.floor(others.length / 2)];
      assert.ok(Math.abs(rooms.master - median) <= 1.5, 'under Masterpieces there are ' + rooms.master.toFixed(1) + 'px, under the others about ' + median.toFixed(1) + 'px (' + JSON.stringify(rooms) + ')');
    } finally { await context.close(); }
  });
}

for (const size of H.WIDTHS) {
  test('at ' + size.width + 'px the way from the last card of a section to the title of the next one is the same for every section, and not wide (owner, 25 Nov: the gaps between the sections were big)', async () => {
    const { context, page } = await visit(size);
    try {
      await design(page, 0); await H.quiet(page);   // a made-up design without offsets: what the stylesheet gives each section
      const got = await page.evaluate(() => {
        const out = [], secs = Array.from(document.querySelectorAll('#main > section')).filter((e) => e.id !== 'brands' && getComputedStyle(e).display !== 'none');   // in the order of the page (a section that is not on the page, like «قريبًا» with nothing to announce, has no gap)
        for (let i = 1; i < secs.length; i++) {
          const h = secs[i].querySelector('h3'); if (!h || getComputedStyle(h).display === 'none') continue;
          let low = -1; secs[i - 1].querySelectorAll('.card, .empty, .pf, .ph, .strip-dots').forEach((e) => { const b = e.getBoundingClientRect(), cs = getComputedStyle(e); if (b.width > 4 && b.height > 4 && cs.visibility !== 'hidden' && cs.display !== 'none') low = Math.max(low, b.bottom + scrollY); });
          if (low < 0) continue;
          const rg = document.createRange(); rg.selectNodeContents(h);
          out.push({ from: secs[i - 1].id, to: secs[i].id, gap: rg.getBoundingClientRect().top + scrollY - low });
        }
        return out;
      });
      assert.ok(got.length >= 5, 'enough pairs of sections were measured: ' + JSON.stringify(got));
      const gaps = got.map((g) => g.gap), min = Math.min(...gaps), max = Math.max(...gaps);
      assert.ok(max - min <= 2.5, 'every gap is the same (within 2px): ' + JSON.stringify(got));
      assert.ok(max <= 70, 'and none is wide: the widest is ' + max.toFixed(1) + 'px (it was 82-88 before): ' + JSON.stringify(got));
    } finally { await context.close(); }
  });
}

for (const size of H.WIDTHS) {
  test('at ' + size.width + 'px Masterpieces has no arrow and no oval under its title, and its card still opens the section; the room between the title and the card is the room the other arrow-less sections keep (owner, 6 Dec)', async () => {
    const { context, page } = await visit(size);
    try {
      await design(page, 0); await H.quiet(page);
      const r = await page.evaluate(() => {
        const sec = document.getElementById('master'), sub = sec.querySelector('.sub'), card = sec.querySelector('.card.msel'), h = sec.querySelector('h3');
        /* notes and occasions show the name of the card in view in a line under their title (owner, 11 Dec) and since 14 Dec that line is pulled up to the arrow's distance from the title's TEXT (the h3 keeps an invisible 11px under it), so it is not a card under a title and is checked in near-gaps / strip-names instead; here only the arrow-less section whose card stands straight under its title (Offers) is the yardstick */
        const gapOf = (id) => { const s = document.getElementById(id), t = s && s.querySelector('h3'), c = s && s.querySelector('.card'); return t && c ? c.getBoundingClientRect().top - t.getBoundingClientRect().bottom : null; };
        return { subDisplay: sub ? getComputedStyle(sub).display : 'none', subH: sub ? sub.getBoundingClientRect().height : 0, go: card && card.getAttribute('data-go'), gap: card.getBoundingClientRect().top - h.getBoundingClientRect().bottom, others: ['offers'].map(gapOf).filter((x) => x != null) };
      });
      assert.equal(r.subDisplay, 'none', 'the arrow is not drawn: ' + JSON.stringify(r));
      assert.equal(r.subH, 0, 'and takes no room');
      assert.equal(r.go, 'sec|master', 'the card is still the way into the section');
      assert.ok(r.others.length >= 1, 'another arrow-less section was measured: ' + JSON.stringify(r));
      const median = r.others.slice().sort((a, b) => a - b)[Math.floor(r.others.length / 2)];
      assert.ok(Math.abs(r.gap - median) <= 2.5, 'the title-to-card room is the same as in the other arrow-less sections (' + r.gap.toFixed(1) + 'px against about ' + median.toFixed(1) + 'px): ' + JSON.stringify(r));
      assert.ok(r.gap >= 6, 'and the card does not touch the title: ' + r.gap.toFixed(1) + 'px');
    } finally { await context.close(); }
  });
}
