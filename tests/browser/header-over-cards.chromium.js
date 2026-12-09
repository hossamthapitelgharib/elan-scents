'use strict';
/* The header after the hero, «Élan» in the menu page and the About section, and the gold of «اكتشف عطرك مع Élan Scents».
   Owner, 2026-12-02: «the gold of the logo and the rest of the header elements is very bad when the header stands over the pictures of the cards», «I did not say cancel the transparency of the header's background»;
   2026-12-04: «the capsules you made for the header are awful: try a glass background after the hero»;
   2026-12-05, with a picture of the header over the hero: «from after the hero the header keeps the look in the picture, its background and the colour of its elements, on the whole platform and the inner pages», then «it is not slate-blue grey, it is frosted glass»; 2026-12-06, with a phone screenshot of the 60% veil: «the colour is dark grey», so it is a light smoke veil (34%).
   What is guarded (on the pixels, with a picture of our own under the header, never what the owner saved):
   - past the hero (and on an inner page) the header is CLEAR GLASS, the one it has over the hero (owner, 8 Dec: «like the picture», and the 34% smoke veil was «bad, grey»): a 20% white veil under a strong blur, the strip above it the same glass; no capsules, nothing dark;
   - its elements follow what is under it (app-core.js hdUnder() writes hd-pic): over a PICTURE every element is WHITE (the word, Scents, the tagline, EN, the icons, the counters, the words of the strip) and readable over black, a saturated colour, dark teal and brown; over the white page they are the gold and black ones the header always had; and what is under the glass shows through (a hard edge under it is still seen);
   - over the hero (white words) nothing changes: the clear glass and white words;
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

/* a picture right under the header and the strip, in the colour asked for (to the header a card or a banner image is a url() background or an <img>; hdUnder() reads it as a picture and writes hd-pic), or 'page' = the plain white page */
const svgUrl = (inner) => 'url("data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40">' + inner + '</svg>') + '") 0 0 / 100% 100% no-repeat';
async function pictureUnder(page, color) {
  await page.evaluate(([c, pic]) => {
    let d = document.getElementById('fakePicture');
    if (!d) { d = document.createElement('div'); d.id = 'fakePicture'; d.style.cssText = 'position:fixed;left:0;right:0;top:0;height:170px;z-index:5'; document.body.appendChild(d); }
    d.style.background = pic || '#fff';
    window.dispatchEvent(new Event('scroll'));
  }, [color, color === 'page' ? '' : svgUrl('<rect width="40" height="40" fill="' + color + '"/>')]);
  await page.waitForFunction((want) => document.body.classList.contains('hd-pic') === want, color !== 'page', { timeout: 5000 });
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

/* white through the clear glass (20% white) over black, magenta, dark teal and brown, the median contrast of each piece's pixels; the weakest case (magenta) measured 3.55 (the word), 2.1 (Scents, thin letters), 2.4 (the tagline) and 2.65 (the cart). A PALE picture under the header is the limit of white words, as it is over the hero: the old 34% smoke veil gave 1.7 over white and was the grey he refused. */
const FLOORS = { word: 3, span: 1.8, tag: 2, cart: 2.2 };
const rgb = (c) => { const m = /rgba?\(([^)]+)\)/.exec(c || ''); return m ? m[1].split(',').slice(0, 3).map(Number) : [255, 255, 255]; };
const WHITE = 'rgb(255, 255, 255)';

for (const size of H.WIDTHS) {
  test('at ' + size.width + 'px past the hero the header is clear glass (a 20% white veil under a strong blur) and its elements follow what is under it: white over a picture, gold and black over the white page (owner, 8 Dec supersedes 5 and 6 Dec)', async () => {
    const { context, page } = await openHome(size);
    try {
      await heroWithPicture(page);
      await scrollTo(page, await page.evaluate(() => document.getElementById('hero').getBoundingClientRect().height + 400));
      await page.waitForFunction(() => !document.body.classList.contains('hd-over') && !document.body.classList.contains('bar-over'), null, { timeout: 5000 });
      await page.evaluate(() => { document.querySelector('header button[data-sheet="cart"]').setAttribute('data-n', '3'); });
      await H.quiet(page);
      const look = () => page.evaluate(() => {
        const h = document.querySelector('header'), hs = getComputedStyle(h), pe = (sel, pseudo) => getComputedStyle(document.querySelector(sel), pseudo || null);
        return {
          p: hs.getPropertyValue('--p'), glass: hs.backgroundColor, blur: hs.backdropFilter || hs.webkitBackdropFilter, bar: getComputedStyle(document.getElementById('bar')).backgroundColor, barBlur: getComputedStyle(document.getElementById('bar')).backdropFilter,
          barWords: getComputedStyle(document.querySelector('#bar .gold')).webkitTextFillColor,
          b: pe('header .logo b').webkitTextFillColor, bImg: pe('header .logo b').backgroundImage, span: pe('header .logo span').webkitTextFillColor, en: pe('header #lg').webkitTextFillColor, enImg: pe('header #lg').backgroundImage,
          tag: pe('header .logo small').color, tagFill: pe('header .logo small').webkitTextFillColor,
          icon: pe('header .ic button[data-sheet="cart"] svg').stroke, count: pe('header button[data-sheet="cart"]', '::after').color, capsules: Array.from(document.querySelectorAll('header .ic, header .logo')).map((e) => getComputedStyle(e, '::before').content)
        };
      });
      await pictureUnder(page, 'page');
      await H.quiet(page);
      const w = await look();
      assert.equal(Number(w.p), 1, 'the header glass is fully on past the hero');
      assert.ok(alpha(w.glass) >= 0.15 && alpha(w.glass) <= 0.3 && Math.min.apply(null, rgb(w.glass)) >= 230, 'clear glass, a light veil that stays translucent (owner, 8 Dec: the 34% smoke veil and the 60% dark one were «grey»): ' + w.glass);
      assert.match(w.blur, /blur\((1[6-9]|[2-9]\d)px\)/, 'under a strong blur (16px or more): ' + w.blur);
      assert.equal(w.bar, w.glass, 'the strip above the header has the same glass, so the two are one strip'); assert.match(w.barBlur, /blur\(/);
      assert.deepEqual(w.capsules, ['none', 'none', 'none'], 'no capsules: the owner refused them');
      /* over the white page: the gold and black elements of the header (white on white would vanish) */
      assert.ok(w.bImg.includes(GOLD_TOP) && w.bImg.includes(GOLD_FOOT), 'the word is the metallic gold over the white page: ' + w.bImg);
      assert.ok(Math.max.apply(null, rgb(w.span)) < 60, 'Scents is the ink of the page over the white page: ' + w.span); assert.ok(Math.max.apply(null, rgb(w.tag)) < 60, 'and so is the tagline: ' + w.tag);
      assert.match(w.icon, /url\(/, 'the icons are the gold gradient: ' + w.icon); assert.notEqual(w.count, WHITE, 'the counters are gold: ' + w.count);
      const goldWord = await pieceContrast(page, 'header .logo b');
      assert.ok(goldWord.n > 300 && goldWord.median >= 2.4, 'the gold word reads on the white page: ' + JSON.stringify(goldWord));
      /* over a picture: every element white, and readable on the clear glass whatever the picture: black, a saturated magenta, dark teal and brown */
      const floors = FLOORS;
      for (const [name, color] of [['black', '#000'], ['a saturated magenta', '#b0206a'], ['dark teal', '#10303a'], ['brown', '#6b5a3a']]) {
        await pictureUnder(page, color);
        await H.quiet(page);
        const s = await look();
        for (const k of ['b', 'span', 'en', 'tag', 'tagFill', 'barWords']) assert.equal(s[k], WHITE, name + ': ' + k + ' is white: ' + s[k]);
        assert.equal(s.bImg, 'none', 'Élan has no gold gradient behind it over a picture'); assert.equal(s.enImg, 'none');
        assert.equal(s.icon, WHITE, name + ': the icons are white'); assert.equal(s.count, WHITE, 'and the counters');
        assert.ok(alpha(s.glass) >= 0.15 && alpha(s.glass) <= 0.3, 'and the glass is the same clear one: ' + s.glass);
        const word = await pieceContrast(page, 'header .logo b');
        assert.ok(word.n > 300 && word.median >= floors.word, 'the white «Élan» is readable over ' + name + ': ' + JSON.stringify(word));
        const span = await pieceContrast(page, 'header .logo span');
        assert.ok(span.n > 100 && span.median >= floors.span, '«Scents» is readable over ' + name + ': ' + JSON.stringify(span));
        const tag = await pieceContrast(page, 'header .logo small');
        assert.ok(tag.n > 100 && tag.median >= floors.tag, 'the tagline is readable over ' + name + ': ' + JSON.stringify(tag));
        const cart = await pieceContrast(page, 'header .ic button[data-sheet="cart"] svg');
        assert.ok(cart.n > 20 && cart.median >= floors.cart, 'and so is the cart icon over ' + name + ': ' + JSON.stringify(cart));
      }
      /* frosted, not flat: a hard edge under the glass (dark teal on the left half, brown on the right) is still seen through it, softened by the blur */
      await page.evaluate((u) => { document.getElementById('fakePicture').style.background = u; }, svgUrl('<rect width="20" height="40" fill="#10303a"/><rect x="20" width="20" height="40" fill="#c9b27a"/>'));
      await H.quiet(page);
      const seen = await page.evaluate(async () => {
        const hb = document.querySelector('header').getBoundingClientRect(), y = hb.top + 3;
        return { y, w: innerWidth };
      });
      const shot = await page.screenshot({ clip: { x: 0, y: seen.y, width: seen.w, height: 1 }, animations: 'disabled' });
      const lr = await page.evaluate(async (b64) => {
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)); const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
        const cv = document.createElement('canvas'); cv.width = bmp.width; cv.height = 1; const c = cv.getContext('2d'); c.drawImage(bmp, 0, 0); const d = c.getImageData(0, 0, bmp.width, 1).data;
        const at = (f) => { const i = Math.floor(bmp.width * f) * 4; return (d[i] + d[i + 1] + d[i + 2]) / 3; };
        return { dark: at(0.25), light: at(0.75) };
      }, shot.toString('base64'));
      assert.ok(lr.light - lr.dark > 25, 'the picture under the glass shows through it (left darker than right): ' + JSON.stringify(lr));
      /* the three words are whole inside the logo's box (it cuts what overflows it below 960px) */
      const inside = await page.evaluate(() => { const g = document.querySelector('header .logo').getBoundingClientRect(), out = []; ['.logo b', '.logo span', '.logo small'].forEach((sel) => { const r = document.createRange(); r.selectNodeContents(document.querySelector('header ' + sel)); const q = r.getBoundingClientRect(); if (q.left < g.left - 1 || q.right > g.right + 1) out.push(sel); }); return out; });
      assert.deepEqual(inside, [], 'every word is inside the logo box');
    } finally { await context.close(); }
  });

  test('at ' + size.width + 'px over the hero picture (white words) the glass is the clear one and the words are white, at the top and while it is still coming in (owner, 4 Dec: only «after the hero» changes)', async () => {
    const { context, page } = await openHome(size);
    try {
      await heroWithPicture(page);
      for (const y of [0, 60, 150]) {
        await scrollTo(page, y);
        await H.quiet(page);
        const s = await page.evaluate(() => ({ over: document.body.classList.contains('hd-over'), glass: getComputedStyle(document.querySelector('header')).backgroundColor, word: getComputedStyle(document.querySelector('header .logo b')).webkitTextFillColor, tag: getComputedStyle(document.querySelector('header .logo small')).webkitTextFillColor, bar: getComputedStyle(document.getElementById('bar')).backgroundColor }));
        assert.ok(s.over, 'at ' + y + 'px the header is still over the hero: ' + JSON.stringify(s));
        assert.ok(alpha(s.glass) <= 0.25, 'the glass is the clear one, not the frosted dark veil: ' + s.glass);
        assert.ok(alpha(s.bar) <= 0.25, 'and so is the strip: ' + s.bar);
        assert.equal(s.word, 'rgb(255, 255, 255)', 'and the word is white'); assert.equal(s.tag, 'rgb(255, 255, 255)', 'and the tagline');
      }
    } finally { await context.close(); }
  });

  test('at ' + size.width + 'px on an inner page the header is the same clear glass, with white elements over a picture and the gold ones over the white page (it has no hero to sit over)', async () => {
    const { context, page } = await openHome(size);
    try {
      await heroWithPicture(page);
      await page.evaluate(() => { document.body.classList.add('inner'); });
      await scrollTo(page, 0);
      const get = () => page.evaluate(() => ({ glass: getComputedStyle(document.querySelector('header')).backgroundColor, blur: getComputedStyle(document.querySelector('header')).backdropFilter, b: getComputedStyle(document.querySelector('header .logo b')).webkitTextFillColor, bImg: getComputedStyle(document.querySelector('header .logo b')).backgroundImage, tag: getComputedStyle(document.querySelector('header .logo small')).color, icon: getComputedStyle(document.querySelector('header .ic button[data-sheet="cart"] svg')).stroke, bar: getComputedStyle(document.getElementById('bar')).backgroundColor }));
      await pictureUnder(page, 'page'); await H.quiet(page);
      let s = await get();
      assert.ok(alpha(s.glass) >= 0.15 && alpha(s.glass) <= 0.3 && Math.min.apply(null, rgb(s.glass)) >= 230, 'clear glass on an inner page: ' + s.glass);
      assert.match(s.blur, /blur\((1[6-9]|[2-9]\d)px\)/); assert.equal(s.bar, s.glass);
      assert.ok(s.bImg.includes(GOLD_TOP), 'the word is gold over the white page: ' + s.bImg); assert.match(s.icon, /url\(/, 'and so are the icons');
      await pictureUnder(page, '#10303a'); await H.quiet(page);
      s = await get();
      assert.equal(s.b, WHITE); assert.equal(s.tag, WHITE); assert.equal(s.icon, WHITE);
      assert.ok(alpha(s.glass) >= 0.15 && alpha(s.glass) <= 0.3, 'the same glass: ' + s.glass);
    } finally { await context.close(); }
  });
}

for (const width of [320, 360, 390, 430, 600, 820, 1366]) {
  test('at ' + width + 'px «Élan» in the menu page and in the About section fits the room it has (owner, 2 Dec: «make Élan a bit bigger»; since 7 Dec its size is the header\'s less a little, see logo-proportions.chromium.js)', async () => {
    const { context, page } = await openHome({ width, height: 800 });
    try {
      const about = await page.evaluate(() => { const l = document.querySelector('.alogo .logo'), b = l.querySelector('b'), cs = getComputedStyle(b), t = new DOMMatrix(getComputedStyle(l).transform), p = document.querySelector('.alogo').getBoundingClientRect(), r = l.getBoundingClientRect(); return { size: parseFloat(cs.fontSize) * t.a, room: p.width, logoW: r.width }; });
      assert.ok(about.size >= 30, 'in the About section the word is drawn at 30px or more: ' + JSON.stringify(about));
      assert.ok(about.logoW <= about.room + 0.5, 'and the logo is still inside its section: ' + JSON.stringify(about));
      await page.evaluate(() => document.getElementById('mb').click());
      await page.waitForFunction(() => document.getElementById('menu').classList.contains('open'), null, { timeout: 5000 });
      await page.waitForTimeout(500);   // the panel slides in over .4s; its width is only read once it has stopped
      const menu = await page.evaluate(() => { const m = document.getElementById('menu'), line = m.querySelector('a.mlogo .logo > div'), b = m.querySelector('a.mlogo .logo b'), a = m.querySelector('a.mlogo'), pr = m.getBoundingClientRect(); return { size: parseFloat(getComputedStyle(b).fontSize), lineW: line.scrollWidth, room: a.clientWidth, panel: Math.round(pr.width), items: Array.from(m.querySelectorAll('a:not(.mlogo)')).every((x) => x.scrollWidth <= x.clientWidth + 1) }; });
      assert.ok(menu.size >= 28, 'in the menu the word is 28px or more: ' + JSON.stringify(menu));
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
