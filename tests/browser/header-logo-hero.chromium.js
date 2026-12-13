'use strict';
/* Guards the existing Élan logo geometry and the softened fixed wash in every page/scroll state. */
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./harness.js');

const pw = H.loadPlaywright();
let browser, server;
test.before(async () => { server = await H.startServer(); browser = await pw.chromium.launch({ args: ['--no-sandbox'] }); });
test.after(async () => { if (browser) await browser.close(); if (server) await server.stop(); });

const MEDIA = 'https://sbgdtuqfrnfeggkwqtrw.supabase.co/storage/v1/object/public/site-media/uploads/test/water.png';
const WATER = '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="800"><rect width="400" height="800" fill="#1d4357"/></svg>';
const WHITE = 'rgb(255, 255, 255)';
const GOLD_TOP = '233, 196, 106', GOLD_FOOT = '184, 134, 27';

async function openHome(size) {
  const { context } = await H.openContext(browser, server, size);
  await context.route('**/storage/v1/object/public/site-media/**', (route) => route.fulfill({ status: 200, contentType: 'image/svg+xml', body: WATER, headers: { 'access-control-allow-origin': '*' } }));
  const page = await context.newPage();
  await page.goto(H.SITE + '/', { waitUntil: 'load' });
  await page.waitForFunction(() => window.ElanDesignLayer && ElanDesignLayer.current() !== null && typeof document.getElementById('mb').onclick === 'function', null, { timeout: 15000 });
  await H.quiet(page);
  return { context, page };
}
async function setHero(page, withMedia) {
  await page.evaluate((a) => { const edits = { all: {} }; if (a.withMedia) edits.all.hero = { style: { media: a.url } }; ElanDesignLayer.set({ version: 1, edits }); }, { withMedia, url: MEDIA });
  if (withMedia) await page.waitForFunction(() => { const h = document.getElementById('hero'); return h && h.hasAttribute('data-media'); }, null, { timeout: 10000 });
  else await page.waitForFunction(() => { const h = document.getElementById('hero'); return h && !h.hasAttribute('data-media'); }, null, { timeout: 10000 });
  await H.quiet(page);
}
async function headerLook(page, where) {
  const s = await page.evaluate(() => {
    const h = document.querySelector('header'), bar = document.getElementById('bar'), wash = getComputedStyle(document.body, '::before');
    const tagline = h.querySelector('.logo small').getBoundingClientRect();
    const pieces = ['.logo b', '.logo span', '.logo small', '#lg', '#bar .gold'];
    return {
      classes: document.body.className,
      headerBg: getComputedStyle(h).backgroundColor,
      headerBlur: getComputedStyle(h).backdropFilter || getComputedStyle(h).webkitBackdropFilter,
      barBg: getComputedStyle(bar).backgroundColor,
      barBlur: getComputedStyle(bar).backdropFilter || getComputedStyle(bar).webkitBackdropFilter,
      wash: { image: wash.backgroundImage, content: wash.content, position: wash.position, height: wash.height, taglineBottom: tagline.bottom },
      pieces: pieces.map((q) => { const e = document.querySelector(q), cs = getComputedStyle(e); return { q, color: cs.color, fill: cs.webkitTextFillColor, bg: cs.backgroundImage, shadow: cs.textShadow }; }),
      icons: Array.from(h.querySelectorAll('.ic svg')).map((e) => getComputedStyle(e).stroke),
      badge: getComputedStyle(h.querySelector('button[data-sheet="cart"]'), '::after').color,
      logo: (() => { const e = h.querySelector('.logo'), r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })(),
    };
  });
  assert.equal(s.headerBg, 'rgba(0, 0, 0, 0)', where + ': header surface stays transparent');
  assert.equal(s.headerBlur, 'none', where + ': no separate blur surface');
  assert.equal(s.barBg, 'rgba(0, 0, 0, 0)', where + ': strip surface stays transparent');
  assert.equal(s.barBlur, 'none', where + ': the strip has no separate blur surface');
  assert.ok(s.wash.image.startsWith('linear-gradient('), where + ': the single wash remains');
  assert.ok(s.wash.image.includes('rgba(22, 23, 23, 0.506)') && s.wash.image.includes('rgba(63, 63, 61, 0.408)') && s.wash.image.includes('rgba(135, 133, 127, 0.263)') && s.wash.image.includes('rgba(231, 230, 226, 0.043)'), where + ': computed alpha is quantized to 8-bit channels after a 10% source increase');
  assert.equal(s.wash.position, 'fixed', where + ': the wash stays at the viewport top');
  /* owner, 11 Dec 2026: the haze goes on past the tagline, which sits on the gradient's 76% stop (still .264 dark) */
  assert.ok(Math.abs(parseFloat(s.wash.height) * 0.76 - s.wash.taglineBottom) <= 0.6, where + ': the tagline\'s bottom is on the 76% stop of the wash (' + s.wash.height + ' vs ' + s.wash.taglineBottom + 'px)');
  assert.ok(parseFloat(s.wash.height) >= s.wash.taglineBottom + 10, where + ': the wash ends below the tagline, not at it (' + s.wash.height + ' vs ' + s.wash.taglineBottom + 'px)');
  assert.notEqual(s.wash.content, 'none', where + ': one background layer is present');
  for (const p of s.pieces) {
    assert.equal(p.color, WHITE, where + ': ' + p.q + ' stays white');
    assert.equal(p.fill, WHITE, where + ': ' + p.q + ' text is white');
    assert.equal(p.bg, 'none', where + ': ' + p.q + ' has no separate background');
    assert.equal(p.shadow, 'none', where + ': ' + p.q + ' has no halo');
  }
  for (const c of s.icons) assert.equal(c, WHITE, where + ': every icon stroke stays white');
  assert.equal(s.badge, WHITE, where + ': cart count stays white');
  return s;
}

for (const size of [{ width: 320, height: 780 }, { width: 390, height: 844 }, { width: 820, height: 1024 }, { width: 1366, height: 900 }]) {
  test('at ' + size.width + 'px the logo and tagline remain white over the hero, cards, white page and inner page', async () => {
    const { context, page } = await openHome(size);
    try {
      await setHero(page, true);
      const hero = await headerLook(page, 'hero');
      assert.ok(hero.classes.includes('hd-over'), 'hero state is active');

      await page.waitForSelector('#main .card', { timeout: 10000 });
      const cardY = await page.evaluate(() => { const e = document.querySelector('#main .card'); return e.getBoundingClientRect().top + window.scrollY; });
      await page.evaluate((y) => { document.documentElement.style.scrollBehavior = 'auto'; window.scrollTo(0, Math.max(0, y - 90)); window.dispatchEvent(new Event('scroll')); }, cardY);
      await H.quiet(page);
      const card = await headerLook(page, 'card');
      assert.ok(!card.classes.includes('hd-over'), 'card state is below the hero');

      await page.evaluate(() => { document.body.style.backgroundColor = '#fff'; document.body.classList.remove('hd-pic'); });
      await H.quiet(page);
      await headerLook(page, 'white page');

      await page.evaluate(() => go('sec|brands'));
      await page.waitForFunction(() => document.body.classList.contains('inner'), null, { timeout: 5000 });
      await H.quiet(page);
      const inner = await headerLook(page, 'inner page');
      assert.ok(inner.classes.includes('inner'));
    } finally { await context.close(); }
  });
}

test('the header word stays white while menu, About and account-page branding keep their existing metallic gold', async () => {
  const { context, page } = await openHome({ width: 390, height: 844 });
  try {
    await setHero(page, false);
    await headerLook(page, 'header');
    const checkGold = (name, item) => {
      assert.ok(item.bg.includes(GOLD_TOP) && item.bg.includes(GOLD_FOOT), name + ': its independent metallic-gold branding remains');
      assert.equal(item.clip, 'text', name + ': gold remains clipped to its text');
    };
    const outside = await page.evaluate(() => {
      const info = (e) => { const cs = getComputedStyle(e); return { bg: cs.backgroundImage, clip: cs.webkitBackgroundClip || cs.backgroundClip, filter: cs.filter }; };
      return { about: info(document.querySelector('.alogo .logo b')) };
    });
    checkGold('About section', outside.about);
    await page.evaluate(() => document.getElementById('mb').click());
    await page.waitForSelector('#menu a.mlogo .logo b', { state: 'attached', timeout: 5000 });
    const menu = await page.evaluate(() => { const cs = getComputedStyle(document.querySelector('#menu a.mlogo .logo b')); return { bg: cs.backgroundImage, clip: cs.webkitBackgroundClip || cs.backgroundClip }; });
    checkGold('menu', menu);
    const orders = await context.newPage();
    await orders.goto(H.SITE + '/account.html', { waitUntil: 'load' });
    await orders.waitForSelector('.acct-mark b', { timeout: 5000 });
    const account = await orders.evaluate(() => { const cs = getComputedStyle(document.querySelector('.acct-mark b')); return { bg: cs.backgroundImage, clip: cs.webkitBackgroundClip || cs.backgroundClip }; });
    checkGold('account page', account);
  } finally { await context.close(); }
});

for (const [width, minSize] of [[320, 6.5], [340, 6.5], [360, 8], [375, 8], [390, 9], [430, 9], [480, 9], [600, 9.5], [820, 9.5], [1366, 9.5]]) {
  test('at ' + width + 'px the white tagline stays legible and whole inside its existing logo box', async () => {
    const { context, page } = await openHome({ width, height: 800 });
    try {
      const t = await page.evaluate(() => { const e = document.querySelector('header .logo small'), cs = getComputedStyle(e), r = document.createRange(); r.selectNodeContents(e); const text = r.getBoundingClientRect(), logo = document.querySelector('header .logo').getBoundingClientRect(); return { size: parseFloat(cs.fontSize), weight: cs.fontWeight, stroke: parseFloat(cs.webkitTextStrokeWidth), fill: cs.webkitTextFillColor, textW: text.width, textL: text.left, textR: text.right, logoL: logo.left, logoR: logo.right, fits: e.scrollWidth <= e.clientWidth + 0.5, text: e.textContent.trim() }; });
      assert.ok(t.text.length > 10, 'tagline remains present');
      assert.ok(t.size >= minSize, 'tagline retains its responsive size: ' + t.size);
      assert.ok(Number(t.weight) >= 700, 'tagline retains bold weight: ' + t.weight);
      assert.equal(t.fill, WHITE, 'tagline remains white');
      assert.ok(t.stroke >= 0.45, 'tagline retains its existing stroke width');
      assert.ok(t.fits, 'tagline fits its existing element box: ' + JSON.stringify(t));
      assert.ok(t.textL >= t.logoL - 0.5 && t.textR <= t.logoR + 0.5, 'tagline remains within the logo: ' + JSON.stringify(t));
    } finally { await context.close(); }
  });
}

test('the header keeps its old shimmer line disabled, and About and menu keep their own lines', async () => {
  const { context, page } = await openHome({ width: 390, height: 844 });
  try {
    const r = await page.evaluate(() => { const i = document.querySelector('header .logo i'), a = document.querySelector('.alogo .logo i'); return { header: i ? getComputedStyle(i).display : 'missing', headerBox: i ? i.getBoundingClientRect().height : -1, about: a ? getComputedStyle(a).display : 'missing' }; });
    assert.equal(r.header, 'none');
    assert.equal(r.headerBox, 0);
    assert.equal(r.about, 'block');
    await page.evaluate(() => document.getElementById('mb').click());
    await page.waitForSelector('#menu a.mlogo .logo i', { state: 'attached', timeout: 5000 });
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('#menu a.mlogo .logo i')).display), 'block');
  } finally { await context.close(); }
});

for (const size of [{ width: 320, height: 780 }, { width: 390, height: 844 }, { width: 820, height: 1024 }, { width: 1366, height: 900 }]) {
  test('at ' + size.width + 'px the header logo stays the same size on scroll and the open menu does not shrink its logo/tagline', async () => {
    const { context, page } = await openHome(size);
    try {
      const measure = () => page.evaluate(() => {
        const parts = (root) => ['b', 'span', 'small'].map((s) => { const e = root.querySelector('.logo ' + s), r = e.getBoundingClientRect(); return { font: parseFloat(getComputedStyle(e).fontSize), width: r.width, height: r.height }; });
        const h = document.querySelector('header .logo');
        return { box: (() => { const r = h.getBoundingClientRect(); return { width: r.width, height: r.height }; })(), parts: parts(h) };
      });
      const initial = await measure();
      await page.evaluate(() => { document.documentElement.style.scrollBehavior = 'auto'; window.scrollTo(0, document.getElementById('hero').offsetHeight + 300); window.dispatchEvent(new Event('scroll')); });
      await page.waitForFunction(() => document.body.classList.contains('sc'), null, { timeout: 5000 });
      await H.quiet(page);
      const scrolled = await measure();
      assert.deepEqual(scrolled, initial, 'scroll state keeps the logo and tagline at the same dimensions');

      await page.evaluate(() => { window.scrollTo(0, 0); window.dispatchEvent(new Event('scroll')); });
      await page.waitForFunction(() => !document.body.classList.contains('sc'), null, { timeout: 5000 });
      await page.evaluate(() => document.getElementById('mb').click());
      await page.waitForFunction(() => document.getElementById('menu').classList.contains('open'), null, { timeout: 5000 });
      await H.quiet(page);
      const opened = await measure();
      assert.deepEqual(opened, initial, 'opening the menu does not change the centered header logo');
    } finally { await context.close(); }
  });
}

test('white header text has no halo over a hero or after scrolling', async () => {
  const { context, page } = await openHome({ width: 390, height: 844 });
  try {
    await setHero(page, true);
    const check = async (where) => {
      const vals = await page.evaluate(() => Array.from(document.querySelectorAll('header .logo b,header .logo span,header .logo small')).map((e) => { const cs = getComputedStyle(e); return { fill: cs.webkitTextFillColor, shadow: cs.textShadow }; }));
      for (const v of vals) { assert.equal(v.fill, WHITE, where + ': white text'); assert.equal(v.shadow, 'none', where + ': no shadow/halo'); }
    };
    await check('hero');
    await page.evaluate(() => { document.documentElement.style.scrollBehavior = 'auto'; window.scrollTo(0, document.getElementById('hero').getBoundingClientRect().height + 400); window.dispatchEvent(new Event('scroll')); });
    await H.quiet(page);
    await check('after hero');
  } finally { await context.close(); }
});
