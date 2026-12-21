'use strict';
/* Owner, 2026-12-20: «عايز سهم في دائرة يكون عائم، وكل ما أعمل اسكرول لأسفل مؤشر على الدائرة بسيط يزيد لحد ما أوصل لنهاية التصفح، ولما أضغط على السهم الصفحة تطلع لفوق لبدايتها»
   and «ألغي علامة الواتساب العائمة وتجعلها في الفوتر من ضمن التواصل، وهبلغك لاحقًا برقم».
   Measured in real Chromium at three widths: the button is not on the page at its top, appears once the page has moved, its ring is empty at the top and full at the end of the page and grows
   with the reading, a press takes the page to its top, it is gone while a sheet is open, it follows an inner page's length, and the WhatsApp sign is in the footer's contact column (a link to the
   number's digits when a number is saved, no link otherwise), not floating. */
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./harness.js');

const pw = H.loadPlaywright();
let browser, server;
test.before(async () => { server = await H.startServer(); browser = await pw.chromium.launch({ args: ['--no-sandbox'] }); });
test.after(async () => { if (browser) await browser.close(); if (server) await server.stop(); });

async function open(size) {
  const { context } = await H.openContext(browser, server, size);
  const page = await context.newPage();
  await page.goto(H.SITE + '/', { waitUntil: 'load' });
  await page.waitForFunction(() => typeof DATA_READY !== 'undefined' && DATA_READY, null, { timeout: 15000 });
  await H.quiet(page);
  return { context, page };
}
const state = (page) => page.evaluate(() => {
  const b = document.getElementById('totop'), cs = getComputedStyle(b), ring = b.querySelector('.tt-ring');
  const de = document.documentElement, span = de.scrollHeight - de.clientHeight;
  const circ = 2 * Math.PI * 21, off = parseFloat(ring.style.strokeDashoffset);
  const r = b.getBoundingClientRect();
  return { y: Math.round(scrollY), span, shown: cs.visibility === 'visible' && parseFloat(cs.opacity) > 0.99, display: cs.display, read: (Math.round((1 - off / circ) * 1000) / 1000) || 0, box: { l: r.left, r: r.right, t: r.top, b: r.bottom }, vw: innerWidth, vh: innerHeight };
});
const settle = (page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 350)))));

for (const size of H.WIDTHS) {
  test('at ' + size.width + 'px the round button appears once the page has moved, its ring grows with the reading to full at the end, and a press takes the page to its top', async () => {
    const { context, page } = await open(size);
    try {
      let s = await state(page);
      assert.equal(s.y, 0);
      assert.equal(s.shown, false, 'at the top of the page the button is not on it');
      assert.equal(s.read, 0, 'the ring is empty at the top');
      assert.ok(s.span > s.vh, 'the page is longer than the window: ' + s.span);
      await page.evaluate(() => { document.documentElement.style.scrollBehavior = 'auto'; });
      await page.evaluate(() => scrollTo(0, Math.round((document.documentElement.scrollHeight - innerHeight) * 0.4)));
      await settle(page);
      s = await state(page);
      assert.equal(s.shown, true, 'the page has moved: the button is on it');
      assert.ok(Math.abs(s.read - s.y / s.span) < 0.01, 'the ring shows the share of the page read (' + s.read + ' of ' + (s.y / s.span).toFixed(3) + ')');
      assert.ok(s.read > 0.3 && s.read < 0.5);
      const first = s.read;
      await page.evaluate(() => scrollTo(0, Math.round((document.documentElement.scrollHeight - innerHeight) * 0.8)));
      await settle(page);
      s = await state(page);
      assert.ok(s.read > first + 0.2, 'the ring grew: ' + first + ' → ' + s.read);
      await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
      await settle(page);
      s = await state(page);
      assert.ok(s.read >= 0.995, 'the ring is full at the end of the page: ' + s.read);
      assert.ok(s.box.l >= 0 && s.box.r <= s.vw && s.box.t >= 0 && s.box.b <= s.vh, 'the button is whole inside the window: ' + JSON.stringify(s.box));
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), 'no sideways scroll');
      await page.evaluate(() => { document.documentElement.style.scrollBehavior = ''; });
      await page.click('#totop');
      await page.waitForFunction(() => scrollY === 0, null, { timeout: 8000 });
      await settle(page);
      s = await state(page);
      assert.equal(s.y, 0, 'the press took the page to its beginning');
      assert.equal(s.shown, false, 'and the button went away again');
      assert.equal(s.read, 0);
    } finally { await context.close(); }
  });
}

test('the button follows an inner page (its own length), is gone while a sheet is open, and is named in the page\'s language', async () => {
  const { context, page } = await open(H.WIDTHS[0]);
  try {
    await page.evaluate(() => { document.documentElement.style.scrollBehavior = 'auto'; go('col|cats|0'); });
    await page.waitForSelector('#view .filter-panel');
    await H.quiet(page);
    await page.evaluate(() => scrollTo(0, 400));
    await settle(page);
    let s = await state(page);
    if (s.span > 400) assert.equal(s.shown, true, 'on an inner page too');
    await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
    await settle(page);
    s = await state(page);
    if (s.span > 0) assert.ok(s.read >= 0.995, 'the ring reaches full at the end of an inner page: ' + s.read);
    await page.evaluate(() => document.body.classList.add('sheet-open'));
    assert.equal((await state(page)).display, 'none', 'no button over an open sheet or menu');
    await page.evaluate(() => document.body.classList.remove('sheet-open'));
    assert.equal(await page.evaluate(() => document.getElementById('totop').getAttribute('aria-label')), 'العودة إلى أعلى الصفحة');
    await page.evaluate(() => { document.documentElement.setAttribute('lang', 'en'); });
    await settle(page);
    assert.equal(await page.evaluate(() => document.getElementById('totop').getAttribute('aria-label')), 'Back to top');
    await page.evaluate(() => { document.documentElement.classList.add('elan-editing'); });
    assert.equal((await state(page)).display, 'none', 'and none inside the editor');
  } finally { await context.close(); }
});

test('the WhatsApp sign is not floating any more: it is in the footer\'s contact column, a link to the saved number\'s digits, no link while no number is saved', async () => {
  const { context, page } = await open(H.WIDTHS[0]);
  try {
    assert.equal(await page.evaluate(() => document.getElementById('wa')), null, 'no floating WhatsApp button');
    assert.equal(await page.evaluate(() => document.querySelectorAll('body > a[href="#contact"]').length), 0);
    const entry = () => page.evaluate(() => {
      const e = document.querySelector('#fcols .fwa');
      if (!e) return null;
      const g = e.querySelector('i'), svg = e.querySelector('svg'), b = g.getBoundingClientRect();
      return { tag: e.tagName, href: e.getAttribute('href'), target: e.getAttribute('target'), text: e.textContent.trim(), green: getComputedStyle(g).backgroundColor, w: Math.round(b.width), icon: !!svg, inContact: !!e.closest('#fcols > div:last-child') };
    });
    let e = await entry();
    assert.ok(e, 'the footer has the WhatsApp entry');
    assert.equal(e.tag, 'SPAN', 'no number saved yet: the sign is there, and it is not a link that goes nowhere');
    assert.equal(e.href, null);
    assert.equal(e.text, 'خدمة العملاء');
    assert.equal(e.green, 'rgb(37, 211, 102)', 'the WhatsApp green');
    assert.equal(e.icon, true);
    assert.ok(e.inContact, 'in the contact column, with the e-mail');
    await page.evaluate(() => { CFG.waNumber = '+20 100 123-4567'; render(); });
    e = await entry();
    assert.equal(e.tag, 'A');
    assert.equal(e.href, 'https://wa.me/201001234567', 'only the digits go into the address');
    assert.equal(e.target, '_blank');
    await page.evaluate(() => { CFG.waNumber = '1"><script>window.__x=true</script>'; render(); });
    e = await entry();
    assert.equal(e.href, 'https://wa.me/1', 'a number with markup cannot change the address');
    assert.equal(await page.evaluate(() => window.__x), undefined);
  } finally { await context.close(); }
});
