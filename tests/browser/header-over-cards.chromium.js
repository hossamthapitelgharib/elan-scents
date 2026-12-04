'use strict';
/* The header over the pictures of cards and banners, «Élan» in the menu page and the About section, and the gold of «اكتشف عطرك مع Élan Scents».
   Owner, 2026-12-02: «the gold of the logo and the rest of the header elements is very bad when the header stands over the pictures of the cards (section, perfume or banner)»,
   then «I did not say cancel the transparency of the header's background: find a nice, acceptable treatment», «make Élan a bit bigger in the menu page and in عن إيلان سينتس»,
   and «you forgot to change the gold of اكتشف عطرك مع Élan Scents: match its colours».
   What is guarded (on the pixels, with a picture of our own under the header, never what the owner saved):
   - the glass of the header is still a glass: its own background stays a pale translucent white with a blur (≤ 25% white) whatever is under it; the treatment is a pale capsule behind each of its three groups (menu/notifications/search, the logo, favourites/cart/EN)
     and a pale band behind the strip text above it, and past the hero those are there (86% white) so the gold word and the black tagline read on a black picture and on a saturated one;
   - over the hero (white words) there is no capsule, it would hide the white words;
   - «Élan» is larger in the menu page (it was 32px) and in the About section (34px at a 1.25 scale = 42.5px), and still whole inside the room it has at every phone width;
   - `.disc h4.gold` has the logo's metallic gold, not the old one. */
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./harness.js');

const pw = H.loadPlaywright();
let browser, server;
test.before(async () => { server = await H.startServer(); browser = await pw.chromium.launch({ args: ['--no-sandbox'] }); });
test.after(async () => { if (browser) await browser.close(); if (server) await server.stop(); });

const MEDIA = 'https://sbgdtuqfrnfeggkwqtrw.supabase.co/storage/v1/object/public/site-media/uploads/test/water.png';
const WATER = '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="800"><rect width="400" height="800" fill="#1d4357"/></svg>';
const GOLD_TOP = 'rgb(233, 196, 106)', GOLD_FOOT = 'rgb(184, 134, 27)', OLD_GOLD = 'rgb(243, 201, 79)';

async function openHome(size) {
  const { context } = await H.openContext(browser, server, size);
  await context.route('**/storage/v1/object/public/site-media/**', (route) => route.fulfill({ status: 200, contentType: 'image/svg+xml', body: WATER, headers: { 'access-control-allow-origin': '*' } }));
  const page = await context.newPage();
  await page.goto(H.SITE + '/', { waitUntil: 'load' });
  await page.waitForFunction(() => window.ElanDesignLayer && ElanDesignLayer.current() !== null && typeof document.getElementById('mb').onclick === 'function', null, { timeout: 15000 });
  await H.quiet(page);
  return { context, page };
}
async function heroWithPicture(page) {
  await page.evaluate((url) => { ElanDesignLayer.set({ version: 1, edits: { all: { hero: { style: { media: url } } } } }); }, MEDIA);
  await page.waitForFunction(() => { const h = document.getElementById('hero'); return h && h.hasAttribute('data-media'); }, null, { timeout: 10000 });
  await page.evaluate(() => { window.dispatchEvent(new Event('scroll')); window.dispatchEvent(new Event('resize')); });
  await H.quiet(page);
}
const scrollTo = (page, y) => page.evaluate((v) => { document.documentElement.style.scrollBehavior = 'auto'; window.scrollTo(0, v); window.dispatchEvent(new Event('scroll')); }, y);
const alpha = (c) => { const m = /rgba?\(([^)]+)\)/.exec(c || ''); if (!m) return 0; const p = m[1].split(',').map(Number); return p.length > 3 ? p[3] : 1; };

/* a picture right under the header and the strip, in the colour asked for (a card or a banner image is, to the header, just colour) */
async function pictureUnder(page, color) {
  await page.evaluate((c) => {
    let d = document.getElementById('fakePicture');
    if (!d) { d = document.createElement('div'); d.id = 'fakePicture'; d.style.cssText = 'position:fixed;left:0;right:0;top:0;height:170px;z-index:5'; document.body.appendChild(d); }
    d.style.background = c;
  }, color);
}

const PIXELS = `
  const load = async (s) => { const bytes = Uint8Array.from(atob(s), (c) => c.charCodeAt(0)); const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' })); const cv = document.createElement('canvas'); cv.width = bmp.width; cv.height = bmp.height; const cx = cv.getContext('2d'); cx.drawImage(bmp, 0, 0); return { w: bmp.width, h: bmp.height, d: cx.getImageData(0, 0, bmp.width, bmp.height).data }; };
  const lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  const lum = (d, i) => 0.2126 * lin(d[i]) + 0.7152 * lin(d[i + 1]) + 0.0722 * lin(d[i + 2]);`;
const diffFn = new Function('pair', 'return (async () => {' + PIXELS + `
  const a = await load(pair[0]), b = await load(pair[1]), ratios = [];
  for (let i = 0; i < a.d.length; i += 4) {
    const v = Math.max(Math.abs(a.d[i] - b.d[i]), Math.abs(a.d[i + 1] - b.d[i + 1]), Math.abs(a.d[i + 2] - b.d[i + 2]));
    if (v <= 24) continue;
    const x = lum(a.d, i), y = lum(b.d, i); ratios.push((Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05));
  }
  ratios.sort((p, q) => p - q);
  return { n: ratios.length, median: ratios[Math.floor(ratios.length / 2)] || 0 };
})()`);
/* the contrast of the pixels of one piece of the header against what is under them: the same box with that piece hidden is the background */
async function pieceContrast(page, selector) {
  const clip = await page.evaluate((sel) => { const r = document.querySelector(sel).getBoundingClientRect(); return { x: Math.max(0, Math.floor(r.x)), y: Math.max(0, Math.floor(r.y)), width: Math.ceil(r.width), height: Math.ceil(r.height) }; }, selector);
  const withIt = await page.screenshot({ clip, animations: 'disabled' });
  const hide = await page.addStyleTag({ content: selector + '{visibility:hidden!important}' });
  const without = await page.screenshot({ clip, animations: 'disabled' });
  await hide.evaluate((n) => n.remove());
  return page.evaluate(diffFn, [withIt.toString('base64'), without.toString('base64')]);
}

for (const size of H.WIDTHS) {
  test('at ' + size.width + 'px past the hero, over a picture, the header stays a glass, its three groups and the strip sit on pale capsules, and the gold word and the black tagline read on a black picture and a saturated one (owner, 2 Dec)', async () => {
    const { context, page } = await openHome(size);
    try {
      await heroWithPicture(page);
      await scrollTo(page, await page.evaluate(() => document.getElementById('hero').getBoundingClientRect().height + 400));
      await page.waitForFunction(() => !document.body.classList.contains('hd-over') && !document.body.classList.contains('bar-over'), null, { timeout: 5000 });
      await H.quiet(page);
      const s = await page.evaluate(() => {
        const h = document.querySelector('header'), hs = getComputedStyle(h), q = (sel) => Array.from(document.querySelectorAll(sel)).map((e) => { const b = getComputedStyle(e, '::before'); return { bg: b.backgroundColor, opacity: b.opacity, content: b.content, pe: b.pointerEvents, shadow: b.boxShadow, border: b.borderTopWidth }; });
        return { p: getComputedStyle(h).getPropertyValue('--p'), glass: hs.backgroundColor, blur: hs.backdropFilter || hs.webkitBackdropFilter, ic: q('header .ic'), logo: q('header .logo'), bar: getComputedStyle(document.getElementById('bar')).backgroundColor };
      });
      assert.equal(Number(s.p), 1, 'the header glass is fully on past the hero');
      assert.ok(alpha(s.glass) > 0 && alpha(s.glass) <= 0.25, 'the glass of the header is still a pale translucent white, not a solid bar (owner: «I did not say cancel its transparency»): ' + s.glass);
      assert.match(s.blur, /blur\(/, 'with its blur: ' + s.blur);
      assert.equal(s.ic.length, 2, 'two icon groups');
      for (const c of s.ic.concat(s.logo)) {
        assert.ok(alpha(c.bg) >= 0.8 && alpha(c.bg) < 1, 'each of the three groups has a pale capsule, a little translucent: ' + JSON.stringify(c));
        assert.equal(c.opacity, '1', 'and it is shown past the hero');
        assert.equal(c.pe, 'none', 'a click goes through it to the button');
        assert.equal(c.shadow, 'none', 'no shadow: that was the halo he refused');
        assert.equal(c.border, '0px', 'and no edge');
      }
      assert.ok(alpha(s.bar) >= 0.8, 'the strip above the header has the same pale band behind its text: ' + s.bar);
      for (const [name, color] of [['black', '#000'], ['a saturated magenta', '#b0206a'], ['dark teal', '#10303a']]) {
        await pictureUnder(page, color);
        await H.quiet(page);
        const word = await pieceContrast(page, 'header .logo b');
        assert.ok(word.n > 300, 'the word was found in the screenshot over ' + name + ': ' + JSON.stringify(word));
        /* the gold on white measures 2.7–3.2 depending on the machine's text rendering; on a capsule that is 86% white over black (a light grey) a little less, and on the old glass it was 1.0–1.5 */
        assert.ok(word.median >= 2.0, 'the gold «Élan» is readable over ' + name + ' (median contrast of its pixels): ' + JSON.stringify(word));
        const tag = await pieceContrast(page, 'header .logo small');
        /* black 8–11px words with a .5px stroke: about 5 here and 4.9 on the CI machine (anti-aliased edges), against 1.0 over black without the capsule */
        assert.ok(tag.median >= 4, 'the black tagline is readable over ' + name + ': ' + JSON.stringify(tag));
        const cart = await pieceContrast(page, 'header .ic button[data-sheet="cart"] svg');
        /* a thin gold stroke: 2.0 on pure white, 1.66–1.71 on the capsule, 1.39 over the magenta without it (over black alone it is brighter, 3.3, which is why black is not the case that was bad) */
        assert.ok(cart.n > 20 && cart.median >= 1.5, 'and so is the cart icon over ' + name + ': ' + JSON.stringify(cart));
      }
      /* the capsule holds all of what it is behind: the three words and the icons are inside the box of their group (the capsule is that box, a little more for the icons) */
      const inside = await page.evaluate(() => { const g = document.querySelector('header .logo').getBoundingClientRect(), out = []; ['.logo b', '.logo span', '.logo small'].forEach((sel) => { const r = document.createRange(); r.selectNodeContents(document.querySelector('header ' + sel)); const b = r.getBoundingClientRect(); if (b.left < g.left - 0.5 || b.right > g.right + 0.5) out.push(sel); }); document.querySelectorAll('header .ic').forEach((ic) => { const gb = ic.getBoundingClientRect(); ic.querySelectorAll('button').forEach((b) => { const r = b.getBoundingClientRect(); if (r.left < gb.left - 0.5 || r.right > gb.right + 0.5) out.push('button'); }); }); return out; });
      assert.deepEqual(inside, [], 'every word and every button is inside its group, so inside its capsule');
    } finally { await context.close(); }
  });

  test('at ' + size.width + 'px over the hero picture (white words) there is no capsule, at the top and while the glass is still coming in, and the glass is the same pale one (owner, 2 Dec)', async () => {
    const { context, page } = await openHome(size);
    try {
      await heroWithPicture(page);
      for (const y of [0, 60, 150]) {
        await scrollTo(page, y);
        await H.quiet(page);
        const s = await page.evaluate(() => ({ over: document.body.classList.contains('hd-over'), caps: Array.from(document.querySelectorAll('header .ic, header .logo')).map((e) => getComputedStyle(e, '::before').opacity), glass: getComputedStyle(document.querySelector('header')).backgroundColor, word: getComputedStyle(document.querySelector('header .logo b')).webkitTextFillColor }));
        assert.ok(s.over, 'at ' + y + 'px the header is still over the hero: ' + JSON.stringify(s));
        assert.deepEqual(s.caps, ['0', '0', '0'], 'at ' + y + 'px no capsule: it would hide the white words: ' + JSON.stringify(s));
        assert.ok(alpha(s.glass) <= 0.25, 'the glass is the pale one: ' + s.glass);
        assert.equal(s.word, 'rgb(255, 255, 255)', 'and the word is white');
      }
    } finally { await context.close(); }
  });
}

for (const width of [320, 360, 390, 430, 600, 820, 1366]) {
  test('at ' + width + 'px «Élan» is larger than before in the menu page and in the About section, and whole inside the room it has (owner, 2 Dec: «make Élan a bit bigger»)', async () => {
    const { context, page } = await openHome({ width, height: 800 });
    try {
      const about = await page.evaluate(() => { const l = document.querySelector('.alogo .logo'), b = l.querySelector('b'), cs = getComputedStyle(b), t = new DOMMatrix(getComputedStyle(l).transform), p = document.querySelector('.alogo').getBoundingClientRect(), r = l.getBoundingClientRect(); return { size: parseFloat(cs.fontSize) * t.a, room: p.width, logoW: r.width }; });
      assert.ok(about.size >= 46, 'in the About section the word is drawn at 46px or more (it was 42.5): ' + JSON.stringify(about));
      assert.ok(about.logoW <= about.room + 0.5, 'and the logo is still inside its section: ' + JSON.stringify(about));
      await page.evaluate(() => document.getElementById('mb').click());
      await page.waitForFunction(() => document.getElementById('menu').classList.contains('open'), null, { timeout: 5000 });
      await page.waitForTimeout(500);   // the panel slides in over .4s; its width is only read once it has stopped
      const menu = await page.evaluate(() => { const m = document.getElementById('menu'), line = m.querySelector('a.mlogo .logo > div'), b = m.querySelector('a.mlogo .logo b'), a = m.querySelector('a.mlogo'), pr = m.getBoundingClientRect(); return { size: parseFloat(getComputedStyle(b).fontSize), lineW: line.scrollWidth, room: a.clientWidth, panel: Math.round(pr.width), items: Array.from(m.querySelectorAll('a:not(.mlogo)')).every((x) => x.scrollWidth <= x.clientWidth + 1) }; });
      assert.ok(menu.size >= 34, 'in the menu the word is 34px or more (it was 32): ' + JSON.stringify(menu));
      assert.ok(menu.lineW <= menu.room + 1, 'the words «Élan Scents» fit the room the logo has in the panel, nothing is cut: ' + JSON.stringify(menu));
      assert.ok(menu.items, 'and the items under it still fit the panel: ' + JSON.stringify(menu));
      if (width > 480) assert.ok(menu.panel >= 150, 'above 480px the panel is wide enough for the larger word (it was a 135px strip with 107px for the logo, no room to grow): ' + JSON.stringify(menu));
    } finally { await context.close(); }
  });
}

test('«اكتشف عطرك مع Élan Scents» has the logo\'s metallic gold on both lines, not the old gold (owner, 2 Dec: «you forgot to change its gold, match the colours»)', async () => {
  const { context, page } = await openHome(H.WIDTHS[0]);
  try {
    const hs = await page.evaluate(() => Array.from(document.querySelectorAll('.disc h4.gold')).map((e) => { const cs = getComputedStyle(e); return { text: e.textContent.trim(), bg: cs.backgroundImage, clip: cs.webkitBackgroundClip || cs.backgroundClip, filter: cs.filter }; }));
    assert.equal(hs.length, 2, 'both lines of the heading: ' + JSON.stringify(hs));
    for (const h of hs) {
      assert.ok(h.bg.includes(GOLD_TOP) && h.bg.includes(GOLD_FOOT), h.text + ': the same metallic gold as the logo: ' + h.bg);
      assert.ok(!h.bg.includes(OLD_GOLD), h.text + ': not the old gold: ' + h.bg);
      assert.equal(h.clip, 'text', h.text + ': painted through the letters');
      assert.match(h.filter, /drop-shadow/, h.text + ': with the one-pixel edge: ' + h.filter);
      assert.doesNotMatch(h.filter, /2px|3px/, h.text + ': an edge, not a blur: ' + h.filter);
    }
  } finally { await context.close(); }
});
