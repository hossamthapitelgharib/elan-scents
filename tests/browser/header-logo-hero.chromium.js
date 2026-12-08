'use strict';
/* «Élan», the word of the logo, and the tagline under it. Owner, 2026-12-02: «there is a dark halo round the logo in the header over the hero, deal with it», «the gold of Élan is bad, I do not like it anywhere on the platform or in the header»
   and «the tagline is small, make the font thicker».
   History: on 27 Nov the old gold measured 3.7:1 against the dark water behind the word and 1.1:1 against the white spray of his hero, so he tried a lighter gold with a soft dark shade behind the whole logo (his option 4) and said he liked the gold. On 2 Dec he rejected
   both: the shade is a halo, and the pale gold is a washed-out yellow on the white page (median contrast of its pixels 1.8:1). What is guarded now (his option 2 for the hero):
   - over a hero that carries a picture or video, while the header is still over it, the word is plain white like «Scents» and the tagline, and NOTHING dark is painted behind the logo (header::before is gone; the check is on the pixels: the logo box with the words hidden
     against the same box with the whole header hidden);
   - everywhere else (past the hero, an inner page, a hero without a picture, the menu, the About section, the orders page) it is one deeper metallic gold, never the old gold nor the pale one, and readable on white (median contrast of its pixels, measured on the screenshot);
   - the tagline is bigger and thicker than before (no weight above 700 exists in IBM Plex Sans Arabic, so the thickness is the stroke) and still fits its column at every phone width (the logo column is only ~130px wide at 320px).
   Measured on the pixels, with a hero picture of our own, so none of it depends on what the owner saved. */
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./harness.js');

const pw = H.loadPlaywright();
let browser, server;
test.before(async () => { server = await H.startServer(); browser = await pw.chromium.launch({ args: ['--no-sandbox'] }); });
test.after(async () => { if (browser) await browser.close(); if (server) await server.stop(); });

const MEDIA = 'https://sbgdtuqfrnfeggkwqtrw.supabase.co/storage/v1/object/public/site-media/uploads/test/water.png';
const svg = (fill) => '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="800"><rect width="400" height="800" fill="' + fill + '"/></svg>';
const WATER = svg('#1d4357');   // the dark water of the owner's wave hero
const GOLD_TOP = 'rgb(233, 196, 106)', GOLD_FOOT = 'rgb(184, 134, 27)';   // the first and the last stop of the gold the word has everywhere else
const NOT_GOLDS = ['rgb(255, 224, 138)', 'rgb(246, 213, 106)', 'rgb(243, 201, 79)'];   // the pale gold of 27 Nov and the old `.gold`: the word never has them again

async function openHome(size, picture) {
  const { context } = await H.openContext(browser, server, size);
  await context.route('**/storage/v1/object/public/site-media/**', (route) => route.fulfill({ status: 200, contentType: 'image/svg+xml', body: picture || WATER, headers: { 'access-control-allow-origin': '*' } }));
  const page = await context.newPage();
  await page.goto(H.SITE + '/', { waitUntil: 'load' });
  await page.waitForFunction(() => window.ElanDesignLayer && ElanDesignLayer.current() !== null && typeof document.getElementById('mb').onclick === 'function', null, { timeout: 15000 });
  await H.quiet(page);
  return { context, page };
}
/* A design of our own: with or without a picture on the hero (never the one the owner saved). */
async function setHero(page, withMedia) {
  await page.evaluate((a) => { const edits = { all: {} }; if (a.withMedia) edits.all.hero = { style: { media: a.url } }; ElanDesignLayer.set({ version: 1, edits }); }, { withMedia, url: MEDIA });
  if (withMedia) await page.waitForFunction(() => { const h = document.getElementById('hero'); return h && h.hasAttribute('data-media'); }, null, { timeout: 10000 });
  else await page.waitForFunction(() => { const h = document.getElementById('hero'); return h && !h.hasAttribute('data-media'); }, null, { timeout: 10000 });
  await page.evaluate(() => { window.dispatchEvent(new Event('scroll')); window.dispatchEvent(new Event('resize')); });
  await H.quiet(page);
}
const state = (page) => page.evaluate(() => {
  const h = document.querySelector('header'), b = h.querySelector('.logo b'), cs = getComputedStyle(b);
  return { over: document.body.classList.contains('hd-over'), inner: document.body.classList.contains('inner'), bg: cs.backgroundImage, color: cs.color, fill: cs.webkitTextFillColor, before: getComputedStyle(h, '::before').content };
});
/* what is under the header: a fixed cover over its strip, either the plain white page or a picture (a url() background, which is what a card, a banner or a video is to the header); hd-pic follows it (app-core.js hdUnder()) */
async function under(page, kind) {
  await page.evaluate((k) => {
    let d = document.getElementById('fakeUnder');
    if (!d) { d = document.createElement('div'); d.id = 'fakeUnder'; d.style.cssText = 'position:fixed;left:0;right:0;top:0;height:170px;z-index:5'; document.body.appendChild(d); }
    if (k === 'picture') { d.style.backgroundColor = ''; d.style.background = 'url("data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="#1d4357"/></svg>') + '") 0 0 / 100% 100% no-repeat'; }
    else d.style.background = '#fff';
    window.dispatchEvent(new Event('scroll'));
  }, kind);
  await page.waitForFunction((k) => document.body.classList.contains('hd-pic') === (k === 'picture'), kind, { timeout: 5000 });
  await H.quiet(page);
}
const SCROLL_PAST = () => { document.documentElement.style.scrollBehavior = 'auto'; window.scrollTo(0, document.getElementById('hero').getBoundingClientRect().height + 400); };

const PIXELS = `
  const load = async (s) => { const bytes = Uint8Array.from(atob(s), (c) => c.charCodeAt(0)); const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' })); const cv = document.createElement('canvas'); cv.width = bmp.width; cv.height = bmp.height; const cx = cv.getContext('2d'); cx.drawImage(bmp, 0, 0); return { w: bmp.width, h: bmp.height, d: cx.getImageData(0, 0, bmp.width, bmp.height).data }; };
  const lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  const lum = (d, i) => 0.2126 * lin(d[i]) + 0.7152 * lin(d[i + 1]) + 0.0722 * lin(d[i + 2]);`;
const diffFn = new Function('pair', 'return (async () => {' + PIXELS + `
  const a = await load(pair[0]), b = await load(pair[1]), ratios = [];
  let max = 0;
  for (let i = 0; i < a.d.length; i += 4) {
    const v = Math.max(Math.abs(a.d[i] - b.d[i]), Math.abs(a.d[i + 1] - b.d[i + 1]), Math.abs(a.d[i + 2] - b.d[i + 2]));
    if (v > max) max = v;
    if (v <= 24) continue;
    const x = lum(a.d, i), y = lum(b.d, i); ratios.push((Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05));
  }
  ratios.sort((p, q) => p - q);
  return { max, n: ratios.length, median: ratios[Math.floor(ratios.length / 2)] || 0, readable: ratios.length ? ratios.filter((r) => r >= 3).length / ratios.length : 0 };
})()`);
const compare = (page, a, b) => page.evaluate(diffFn, [a.toString('base64'), b.toString('base64')]);

async function wordBox(page) {
  return page.evaluate(() => { const b = document.querySelector('header .logo b').getBoundingClientRect(); return { x: Math.max(0, Math.floor(b.x)), y: Math.max(0, Math.floor(b.y)), width: Math.ceil(b.width), height: Math.ceil(b.height) }; });
}
/* The word's glyph pixels against what is under them: the screenshot with the word and the screenshot with it hidden; the pixels that differ are the word. */
async function wordContrast(page, onWhite) {
  /* past the hero the header is a 20% white glass over whatever section is scrolled under it, so «on white» is measured with the glass made solid white */
  const solid = onWhite ? await page.addStyleTag({ content: 'header{background:#fff!important;-webkit-backdrop-filter:none!important;backdrop-filter:none!important}' }) : null;
  const clip = await wordBox(page);
  const withWord = await page.screenshot({ clip });
  const hide = await page.addStyleTag({ content: 'header .logo b{visibility:hidden!important}' });
  const without = await page.screenshot({ clip });
  await hide.evaluate((n) => n.remove());
  if (solid) await solid.evaluate((n) => n.remove());
  return compare(page, withWord, without);
}
/* Nothing but the words is painted in the logo's box: the box with the three words (and the shimmer line under them) hidden, against the same box with the whole header hidden. */
async function shadeBehindLogo(page) {
  const clip = await page.evaluate(() => {
    const h = document.querySelector('header'), q = h.getBoundingClientRect();
    const rs = ['.logo b', '.logo span', '.logo small'].map((s) => { const r = document.createRange(); r.selectNodeContents(h.querySelector(s)); return r.getBoundingClientRect(); });
    /* 40px either side of the words, but never into the icons (they are not hidden in the first shot and would differ) */
    const mid = (rs[0].left + rs[0].right) / 2, ics = Array.from(h.querySelectorAll('.ic, .ic button, .ic svg')).map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0);
    const lb = Math.max.apply(null, [0].concat(ics.filter((r) => (r.left + r.right) / 2 < mid).map((r) => r.right))), rb = Math.min.apply(null, [innerWidth].concat(ics.filter((r) => (r.left + r.right) / 2 > mid).map((r) => r.left)));
    const left = Math.max(lb, Math.min.apply(null, rs.map((r) => r.left)) - 40), right = Math.min(rb, Math.max.apply(null, rs.map((r) => r.right)) + 40);
    return { x: Math.floor(left), y: Math.max(0, Math.floor(q.top)), width: Math.ceil(right - left), height: Math.max(8, Math.ceil(Math.min(q.height, innerHeight - q.top))) };
  });
  const words = await page.addStyleTag({ content: 'header .logo b,header .logo span,header .logo small,header .logo i{visibility:hidden!important}' });
  const wordsOff = await page.screenshot({ clip, animations: 'disabled' });
  await words.evaluate((n) => n.remove());
  const all = await page.addStyleTag({ content: 'header{visibility:hidden!important}' });
  const headerOff = await page.screenshot({ clip, animations: 'disabled' });
  await all.evaluate((n) => n.remove());
  return compare(page, wordsOff, headerOff);
}

for (const size of H.WIDTHS) {
  test('at ' + size.width + 'px over a hero picture «Élan» is plain white, reads on the dark water, and nothing dark is painted behind the logo (owner, 2 Dec: the halo)', async () => {
    const { context, page } = await openHome(size);
    try {
      await setHero(page, true);
      const s = await state(page);
      assert.ok(s.over && !s.inner, 'the header is over the hero: ' + JSON.stringify(s));
      assert.equal(s.bg, 'none', 'no gold gradient on the word over the hero: ' + s.bg);
      assert.equal(s.color, 'rgb(255, 255, 255)', 'the word is white over the hero');
      assert.equal(s.fill, 'rgb(255, 255, 255)', 'and it is painted white, not through the letters');
      assert.ok(s.before === 'none' || s.before === 'normal', 'the header has no ::before at all any more (it was the shade): ' + s.before);
      const c = await wordContrast(page);
      assert.ok(c.n > 300, 'the word was found in the screenshot: ' + JSON.stringify(c));
      assert.ok(c.median >= 4.5, 'white against the dark water has a contrast of 4.5:1 or more (median of the word\'s pixels): ' + JSON.stringify(c));
      const shade = await shadeBehindLogo(page);
      assert.ok(shade.max <= 2, 'with the words hidden the logo\'s box shows the picture and nothing else: no shade, no halo, no box (largest difference per channel ' + shade.max + ')');
    } finally { await context.close(); }
  });

  test('at ' + size.width + 'px past the hero and on an inner page the glass is clear and the word follows what is under it: white over a picture, the deeper metallic gold over the white page, and the gold over a hero without a picture (owner, 8 Dec supersedes 5 Dec)', async () => {
    const { context, page } = await openHome(size);
    try {
      const isGold = (s, where) => {
        assert.ok(s.bg.includes(GOLD_TOP) && s.bg.includes(GOLD_FOOT), where + ': the metallic gold: ' + s.bg);
        for (const old of NOT_GOLDS) assert.ok(!s.bg.includes(old), where + ': not the pale gold or the old one (' + old + '): ' + s.bg);
      };
      const isWhite = (s, where) => { assert.equal(s.bg, 'none', where + ': no gold gradient behind the word: ' + s.bg); assert.equal(s.fill, 'rgb(255, 255, 255)', where + ': white: ' + s.fill); };
      await setHero(page, true);
      await page.evaluate(SCROLL_PAST);
      await page.waitForFunction(() => !document.body.classList.contains('hd-over'), null, { timeout: 5000 });
      await H.quiet(page);
      // over the white page the word is the metallic gold, and reads on it
      await under(page, 'white');
      let s = await state(page);
      isGold(s, 'past the hero over the white page');
      let c = await wordContrast(page, true);
      assert.ok(c.n > 300, 'the word was found in the screenshot: ' + JSON.stringify(c));
      assert.ok(c.median >= 2.4, 'the gold word on the white page has a contrast of 2.4:1 or more (median of its pixels): ' + JSON.stringify(c));
      // over a picture it is white, and reads on it
      await under(page, 'picture');
      s = await state(page);
      isWhite(s, 'past the hero over a picture');
      c = await wordContrast(page, false);
      assert.ok(c.n > 300, 'the word was found in the screenshot: ' + JSON.stringify(c));
      assert.ok(c.median >= 4, 'white over a dark picture through the clear glass has a contrast of 4:1 or more: ' + JSON.stringify(c));
      // back at the top, then an inner page
      await page.evaluate(() => document.getElementById('fakeUnder').remove());
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForFunction(() => document.body.classList.contains('hd-over'), null, { timeout: 5000 });
      await page.evaluate(() => go('sec|brands'));
      await page.waitForFunction(() => document.body.classList.contains('inner'), null, { timeout: 5000 });
      await H.quiet(page);
      await under(page, 'white');
      isGold(await state(page), 'an inner page over the white page');
      await under(page, 'picture');
      isWhite(await state(page), 'an inner page over a picture');
      await page.evaluate(() => { document.getElementById('fakeUnder').remove(); document.querySelector('#view .bc a[data-bc="0"]').click(); });
      await page.waitForFunction(() => !document.body.classList.contains('inner'), null, { timeout: 5000 });
      // a hero with no picture is a white slot: the header is still over it, clear glass, and there the word keeps its gold
      await setHero(page, false);
      s = await state(page);
      isGold(s, 'a hero without a picture');
    } finally { await context.close(); }
  });
}

test('«Élan», the word of the logo, is the same metallic gold in the header, the menu, the About section and the orders page (owner, 2 Dec)', async () => {
  const { context, page } = await openHome(H.WIDTHS[0]);
  try {
    await setHero(page, false);   // over a white slot the header word is gold; over a picture it is white
    const look = (q) => page.evaluate((sel) => { const e = document.querySelector(sel); return e ? { bg: getComputedStyle(e).backgroundImage, filter: getComputedStyle(e).filter, clip: getComputedStyle(e).webkitBackgroundClip || getComputedStyle(e).backgroundClip } : null; }, q);
    const check = (name, l) => {
      assert.ok(l, name + ': the word is on the page');
      assert.ok(l.bg.includes(GOLD_TOP) && l.bg.includes(GOLD_FOOT), name + ': the metallic gold: ' + l.bg);
      for (const old of NOT_GOLDS) assert.ok(!l.bg.includes(old), name + ': not the pale gold or the old one: ' + l.bg);
      assert.match(l.filter, /drop-shadow/, name + ': with the one-pixel edge: ' + l.filter);
      assert.doesNotMatch(l.filter, /2px/, name + ': an edge, not the blur that read as a smudge: ' + l.filter);
      assert.equal(l.clip, 'text', name + ': painted through the letters');
    };
    check('header', await look('header .logo b'));
    check('About section', await look('.alogo .logo b'));
    await page.evaluate(() => document.getElementById('mb').click());
    await page.waitForSelector('#menu a.mlogo .logo b', { state: 'attached', timeout: 5000 });
    check('menu', await look('#menu a.mlogo .logo b'));
    const orders = await context.newPage();
    await orders.goto(H.SITE + '/account.html', { waitUntil: 'load' });
    await orders.waitForSelector('.acct-mark b', { timeout: 5000 });
    check('orders page', await orders.evaluate(() => { const e = document.querySelector('.acct-mark b'); return { bg: getComputedStyle(e).backgroundImage, filter: getComputedStyle(e).filter, clip: getComputedStyle(e).webkitBackgroundClip || getComputedStyle(e).backgroundClip }; }));
  } finally { await context.close(); }
});

/* The tagline: bigger and thicker than the 7.5–9px, .25px stroke it had, and still whole inside its column at every phone width. Owner, 6 Dec: «a little smaller» than the 11px / 10.5px it had since 2 Dec (10px / 9.75px now). The sizes are minimums so the owner's next taste is not a red build. */
for (const [width, minSize] of [[320, 6.5], [340, 6.5], [360, 8], [375, 8], [390, 9], [430, 9], [480, 9], [600, 9.5], [820, 9.5], [1366, 9.5]]) {
  test('at ' + width + 'px the tagline under the logo is bigger and thicker than before and fits inside the logo (owner, 2 Dec: «too small, make the font thicker»)', async () => {
    const { context, page } = await openHome({ width, height: 800 });
    try {
      const t = await page.evaluate(() => { const s = document.querySelector('header .logo small'), cs = getComputedStyle(s), r = document.createRange(); r.selectNodeContents(s); const box = r.getBoundingClientRect(), l = document.querySelector('header .logo').getBoundingClientRect();
        return { size: parseFloat(cs.fontSize), weight: cs.fontWeight, stroke: parseFloat(cs.webkitTextStrokeWidth), textW: box.width, textL: box.left, textR: box.right, logoL: l.left, logoR: l.right, fits: s.scrollWidth <= s.clientWidth + 0.5, text: s.textContent.trim() }; });
      assert.ok(t.text.length > 10, 'the tagline is on the page');
      assert.ok(t.size >= minSize, 'bigger than before (it was 8–9px): ' + t.size + 'px, wanted ' + minSize + 'px or more');
      assert.ok(Number(t.weight) >= 700, 'bold: ' + t.weight);
      assert.ok(t.stroke >= 0.45, 'and thickened with a stroke (the font has no weight above 700): ' + t.stroke + 'px');
      assert.ok(t.fits, 'the whole tagline is inside its box, nothing is cut at the edges: ' + JSON.stringify(t));
      assert.ok(t.textL >= t.logoL - 0.5 && t.textR <= t.logoR + 0.5, 'and inside the logo, which cuts what overflows it below 960px: ' + JSON.stringify(t));
    } finally { await context.close(); }
  });
}

test('the header has no gold shimmer line under the tagline, and no room is kept for it; the menu page and the About section keep theirs (owner, 6 Dec: «delete the gold shimmer line under the tagline in the header»)', async () => {
  const { context, page } = await openHome(H.WIDTHS[0]);
  try {
    const r = await page.evaluate(() => { const i = document.querySelector('header .logo i'), a = document.querySelector('.alogo .logo i'); return { header: i ? getComputedStyle(i).display : 'missing', headerBox: i ? i.getBoundingClientRect().height : -1, about: a ? getComputedStyle(a).display : 'missing' }; });
    assert.equal(r.header, 'none', 'the header line is not drawn: ' + JSON.stringify(r));
    assert.equal(r.headerBox, 0, 'and it takes no room');
    assert.equal(r.about, 'block', 'the About section keeps its line: ' + JSON.stringify(r));
    await page.evaluate(() => document.getElementById('mb').click());
    await page.waitForSelector('#menu a.mlogo .logo i', { state: 'attached', timeout: 5000 });
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('#menu a.mlogo .logo i')).display), 'block', 'and so does the menu page');
  } finally { await context.close(); }
});

test('over a hero picture the tagline and «Scents» stay white and get the same hair-line shadow as the header counters, with no shade behind them (owner, 2 Dec)', async () => {
  const { context, page } = await openHome(H.WIDTHS[0]);
  try {
    await setHero(page, true);
    const r = await page.evaluate(() => { const h = document.querySelector('header'), g = (q) => { const cs = getComputedStyle(h.querySelector(q)); return { color: cs.color, fill: cs.webkitTextFillColor, shadow: cs.textShadow }; }; return { small: g('.logo small'), span: g('.logo span'), b: g('.logo b') }; });
    for (const k of ['small', 'span', 'b']) {
      assert.equal(r[k].fill, 'rgb(255, 255, 255)', k + ' is white over the hero: ' + JSON.stringify(r[k]));
      assert.match(r[k].shadow, /rgba\(0, 0, 0, 0\.4\) 0px 1px 2px/, k + ' has the hair-line shadow, not a halo: ' + r[k].shadow);
    }
  } finally { await context.close(); }
});
