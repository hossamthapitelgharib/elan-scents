'use strict';
/* Guards yesterday's single fixed wash at reduced opacity, fixed white elements and unchanged logo fit. */
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./harness.js');

const pw = H.loadPlaywright();
let browser, server;
test.before(async () => { server = await H.startServer(); browser = await pw.chromium.launch({ args: ['--no-sandbox'] }); });
test.after(async () => { if (browser) await browser.close(); if (server) await server.stop(); });

const MEDIA = 'https://uvzpgctcyjjajmxgfdtf.supabase.co/storage/v1/object/public/site-media/uploads/test/water.png';
const WATER = '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="800"><rect width="400" height="800" fill="#1d4357"/></svg>';
const WHITE = 'rgb(255, 255, 255)';
const TRANSPARENT = 'rgba(0, 0, 0, 0)';

async function openHome(size) {
  const { context } = await H.openContext(browser, server, size);
  await context.route('**/storage/v1/object/public/site-media/**', (route) => route.fulfill({ status: 200, contentType: 'image/svg+xml', body: WATER, headers: { 'access-control-allow-origin': '*' } }));
  const page = await context.newPage();
  await page.goto(H.SITE + '/', { waitUntil: 'load' });
  await page.waitForFunction(() => window.ElanDesignLayer && ElanDesignLayer.current() !== null && typeof document.getElementById('mb').onclick === 'function', null, { timeout: 15000 });
  await H.quiet(page);
  await page.evaluate(() => document.querySelector('header button[data-sheet="cart"]').setAttribute('data-n', '3'));
  return { context, page };
}

async function heroWithPicture(page) {
  await page.evaluate((url) => ElanDesignLayer.set({ version: 1, edits: { all: { hero: { style: { media: url } } } } }), MEDIA);
  await page.waitForFunction(() => { const h = document.getElementById('hero'); return h && h.hasAttribute('data-media'); }, null, { timeout: 10000 });
  await H.quiet(page);
}

async function verifyHeader(page, where) {
  const s = await page.evaluate(() => {
    const header = document.querySelector('header'), bar = document.getElementById('bar');
    const wash = getComputedStyle(document.body, '::before'), hr = header.getBoundingClientRect();
    const tagline = header.querySelector('.logo small').getBoundingClientRect();
    const pieces = ['header .logo b', 'header .logo span', 'header .logo small', 'header #lg', '#bar .gold'];
    return {
      width: window.innerWidth,
      bodyClass: document.body.className,
      headerBg: getComputedStyle(header).backgroundColor,
      headerFilter: getComputedStyle(header).backdropFilter || getComputedStyle(header).webkitBackdropFilter,
      headerZ: getComputedStyle(header).zIndex,
      barBg: getComputedStyle(bar).backgroundColor,
      barFilter: getComputedStyle(bar).backdropFilter || getComputedStyle(bar).webkitBackdropFilter,
      barZ: getComputedStyle(bar).zIndex,
      wash: { image: wash.backgroundImage, content: wash.content, position: wash.position, height: wash.height, taglineBottom: tagline.bottom },
      headerWidth: hr.width,
      headerBottom: hr.bottom,
      text: pieces.map((q) => { const cs = getComputedStyle(document.querySelector(q)); return { q, color: cs.color, fill: cs.webkitTextFillColor, image: cs.backgroundImage, shadow: cs.textShadow }; }),
      icons: Array.from(document.querySelectorAll('header .ic svg')).map((e) => getComputedStyle(e).stroke),
      badge: (() => { const e = document.querySelector('header button[data-sheet="cart"]'); const cs = getComputedStyle(e, '::after'); return { color: cs.color, bg: cs.backgroundColor, image: cs.backgroundImage, shadow: cs.boxShadow }; })(),
      capsules: Array.from(document.querySelectorAll('header .logo, header .ic, header .ic button, header #lg')).map((e) => {
        const cs = getComputedStyle(e), before = getComputedStyle(e, '::before');
        return { bg: cs.backgroundColor, image: cs.backgroundImage, shadow: cs.boxShadow, before: before.content };
      }),
    };
  });
  assert.equal(s.headerBg, TRANSPARENT, where + ': the header surface remains transparent');
  assert.equal(s.barBg, TRANSPARENT, where + ': the announcement strip is transparent');
  assert.equal(s.headerFilter, 'none', where + ': no separate frosted-glass surface');
  assert.equal(s.barFilter, 'none', where + ': the strip uses the same single layer');
  assert.ok(s.wash.image.startsWith('linear-gradient('), where + ': the previous wash remains a single gradient');
  assert.ok(s.wash.image.includes('rgba(22, 23, 23, 0.506)') && s.wash.image.includes('rgba(63, 63, 61, 0.408)') && s.wash.image.includes('rgba(135, 133, 127, 0.263)') && s.wash.image.includes('rgba(231, 230, 226, 0.043)'), where + ': computed alpha is quantized to 8-bit channels after a 10% source increase');
  assert.equal(s.wash.position, 'fixed', where + ': the wash stays at the viewport top as before');
  /* owner, 11 Dec 2026: the haze goes on past the tagline, which sits on the gradient's 76% stop (still .264 dark) */
  assert.ok(Math.abs(parseFloat(s.wash.height) * 0.76 - s.wash.taglineBottom) <= 0.6, where + ': the tagline\'s bottom is on the 76% stop of the wash (' + s.wash.height + ' vs ' + s.wash.taglineBottom + 'px)');
  assert.ok(parseFloat(s.wash.height) >= s.wash.taglineBottom + 10, where + ': the wash ends below the tagline, not at it (' + s.wash.height + ' vs ' + s.wash.taglineBottom + 'px)');
  assert.notEqual(s.wash.content, 'none', where + ': the single background layer is present');
  for (const item of s.text) {
    assert.equal(item.color, WHITE, where + ': ' + item.q + ' color stays white');
    assert.equal(item.fill, WHITE, where + ': ' + item.q + ' text fill stays white');
    assert.equal(item.image, 'none', where + ': ' + item.q + ' has no separate fill or capsule');
    assert.equal(item.shadow, 'none', where + ': ' + item.q + ' has no halo');
  }
  assert.ok(s.icons.length >= 5, where + ': all existing header icons remain present');
  for (const stroke of s.icons) assert.equal(stroke, WHITE, where + ': every icon remains white');
  assert.equal(s.badge.color, WHITE, where + ': cart count is white');
  assert.equal(s.badge.bg, TRANSPARENT, where + ': cart count has no capsule background');
  assert.equal(s.badge.image, 'none', where + ': cart count has no background image');
  for (const item of s.capsules) {
    assert.equal(item.bg, TRANSPARENT, where + ': header controls have no separate background');
    assert.equal(item.image, 'none', where + ': header controls have no separate gradient');
    assert.equal(item.shadow, 'none', where + ': header controls have no shadow');
    assert.ok(item.before === 'none' || item.before === 'normal', where + ': no decorative pseudo-element capsule');
  }
  return s;
}

for (const size of [{ width: 390, height: 844 }, { width: 820, height: 1024 }, { width: 1366, height: 900 }]) {
  test(size.width + 'px: softened wash and white header elements over hero, cards, white content and an inner page', async () => {
    const { context, page } = await openHome(size);
    try {
      await heroWithPicture(page);
      assert.match((await verifyHeader(page, 'hero')).bodyClass, /hd-over/);

      await page.waitForSelector('#main .card', { timeout: 10000 });
      const cardY = await page.evaluate(() => { const e = document.querySelector('#main .card'); return e.getBoundingClientRect().top + window.scrollY; });
      await page.evaluate((y) => { document.documentElement.style.scrollBehavior = 'auto'; window.scrollTo(0, Math.max(0, y - 90)); window.dispatchEvent(new Event('scroll')); }, cardY);
      await H.quiet(page);
      const card = await verifyHeader(page, 'product/category card');
      assert.ok(!card.bodyClass.includes('hd-over'), 'the card is below the hero');

      await page.evaluate(() => { document.body.style.backgroundColor = '#fff'; document.body.classList.remove('hd-pic'); });
      await H.quiet(page);
      await verifyHeader(page, 'white page');

      await page.evaluate(() => go('sec|brands'));
      await page.waitForFunction(() => document.body.classList.contains('inner'), null, { timeout: 5000 });
      await H.quiet(page);
      const inner = await verifyHeader(page, 'inner page');
      assert.ok(inner.bodyClass.includes('inner'), 'the actual in-page navigation is active');
    } finally { await context.close(); }
  });
}

for (const width of [320, 360, 390, 430, 600, 820, 1366]) {
  test('at ' + width + 'px «Élan» in the menu and About section fits its current room and proportions', async () => {
    const { context, page } = await openHome({ width, height: 800 });
    try {
      const about = await page.evaluate(() => { const l = document.querySelector('.alogo .logo'), b = l.querySelector('b'), cs = getComputedStyle(b), t = new DOMMatrix(getComputedStyle(l).transform), p = document.querySelector('.alogo').getBoundingClientRect(), r = l.getBoundingClientRect(); return { size: parseFloat(cs.fontSize) * t.a, room: p.width, logoW: r.width }; });
      assert.ok(about.size >= 30, 'in the About section the word is drawn at 30px or more: ' + JSON.stringify(about));
      assert.ok(about.logoW <= about.room + 0.5, 'and the logo is still inside its section: ' + JSON.stringify(about));
      await page.evaluate(() => document.getElementById('mb').click());
      await page.waitForFunction(() => document.getElementById('menu').classList.contains('open'), null, { timeout: 5000 });
      await page.waitForTimeout(500);
      const menu = await page.evaluate(() => { const m = document.getElementById('menu'), line = m.querySelector('a.mlogo .logo > div'), b = m.querySelector('a.mlogo .logo b'), a = m.querySelector('a.mlogo'), pr = m.getBoundingClientRect(); return { size: parseFloat(getComputedStyle(b).fontSize), lineW: line.scrollWidth, room: a.clientWidth, panel: Math.round(pr.width), items: Array.from(m.querySelectorAll('a:not(.mlogo)')).every((x) => x.scrollWidth <= x.clientWidth + 1) }; });
      assert.ok(menu.size >= 28, 'in the menu the word is 28px or more: ' + JSON.stringify(menu));
      assert.ok(menu.lineW <= menu.room + 1, 'the words «Élan Scents» fit the room the logo has in the panel, nothing is cut: ' + JSON.stringify(menu));
      assert.ok(menu.items, 'and the items under it still fit the panel: ' + JSON.stringify(menu));
      if (width > 480) assert.ok(menu.panel >= 150, 'above 480px the panel is wide enough for the larger word (it was a 135px strip with 107px for the logo, no room to grow): ' + JSON.stringify(menu));
    } finally { await context.close(); }
  });
}

test('the discovery heading keeps the separate metallic-gold branding outside the header', async () => {
  const { context, page } = await openHome({ width: 390, height: 844 });
  try {
    const hs = await page.evaluate(() => Array.from(document.querySelectorAll('.disc h4.gold')).map((e) => { const cs = getComputedStyle(e); return { text: e.textContent.trim(), bg: cs.backgroundImage, clip: cs.webkitBackgroundClip || cs.backgroundClip, filter: cs.filter }; }));
    assert.equal(hs.length, 2, 'both heading lines remain');
    for (const h of hs) {
      assert.ok(h.bg.includes('233, 196, 106') && h.bg.includes('184, 134, 27'), h.text + ': original branding gold remains outside the header');
      assert.ok(!h.bg.includes('243, 201, 79'), h.text + ': old yellow gold remains absent');
      assert.equal(h.clip, 'text', h.text + ': gradient remains clipped to text');
      assert.match(h.filter, /drop-shadow/, h.text + ': its independent heading effect remains');
    }
  } finally { await context.close(); }
});
