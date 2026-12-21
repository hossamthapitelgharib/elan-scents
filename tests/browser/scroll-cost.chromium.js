'use strict';
/* Owner, 2026-12-21: «الاسكرول لفوق وتحت تقيل». Measured on a phone-sized Chromium slowed four times, scrolling the page of all perfumes (240 cards): the header's "what is under me" check (hdUnder, six hit
   tests of the whole page) ran every 90 ms while the page moved and took 2.1 s of the 6.6 s the page's main thread was busy in a 9 s scroll, with 16 frames over 50 ms; run at most four times a second,
   and stopping as soon as its answer is settled, it takes a third of that and 7 frames go over 50 ms. This guards the count, not a time (a shared CI machine is too noisy for a time):
   while the page moves the check runs at most once per 250 ms, and it runs once more when the page stops, so what the header sits on is right at rest. */
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./harness.js');

const pw = H.loadPlaywright();
let browser, server;
test.before(async () => { server = await H.startServer(); browser = await pw.chromium.launch({ args: ['--no-sandbox'] }); });
test.after(async () => { if (browser) await browser.close(); if (server) await server.stop(); });

const PHONE = { width: 390, height: 844 };

async function open() {
  const { context } = await H.openContext(browser, server, PHONE);
  const page = await context.newPage();
  await page.goto(H.SITE + '/', { waitUntil: 'load' });
  await page.waitForFunction(() => window.ElanDesignLayer && ElanDesignLayer.current() !== null, null, { timeout: 15000 });
  await H.quiet(page);
  return { context, page };
}

test('while the page moves the header checks what is under it at most four times a second, and once more when the page stops', async () => {
  const { context, page } = await open();
  await page.evaluate(() => {
    window.__hits = [];
    const real = document.elementsFromPoint.bind(document);
    document.elementsFromPoint = function (x, y) { window.__hits.push(performance.now()); return real(x, y); };
  });
  /* a page that moves for 1.5 s, a scroll event every frame */
  const during = await page.evaluate(() => new Promise((resolve) => {
    document.documentElement.style.scrollBehavior = 'auto';
    const t0 = performance.now(); let y = 0;
    (function step() {
      y += 22; window.scrollTo(0, y);
      if (performance.now() - t0 < 1500) requestAnimationFrame(step);
      else resolve({ at: performance.now() - t0 });
    })();
  }));
  const hitsDuring = await page.evaluate(() => window.__hits.length);
  /* one run is up to six hit tests: in 1.5 s at most seven runs (the first soon after the move starts, then one per 250 ms, with the one when it stops) */
  assert.ok(during.at >= 1500, 'the page moved for the whole 1.5 s');
  assert.ok(hitsDuring <= 7 * 6, 'at most seven checks of six points while it moved, not one every 90 ms (about seventeen): ' + hitsDuring + ' hit tests');
  assert.ok(hitsDuring >= 1, 'the header was still checked while the page moved');
  /* and when it stops, one more look, so that the header is right at rest */
  const before = await page.evaluate(() => window.__hits.length);
  await page.waitForTimeout(600);
  const after = await page.evaluate(() => window.__hits.length);
  assert.ok(after > before, 'the page was looked at once more after it stopped: ' + before + ' -> ' + after);
  const settled = await page.evaluate(() => window.__hits.length);
  await page.waitForTimeout(600);
  assert.equal(await page.evaluate(() => window.__hits.length), settled, 'and then nothing more is done while the page is still');
  await context.close();
});

test('the points stop as soon as the answer is settled: over the plain page the check asks four points, not six', async () => {
  const { context, page } = await open();
  /* well past the hero, on the white page of the sections: the header is not over a picture, so after four points of six the answer (off) cannot become "on" any more (it needs three) */
  await page.evaluate(() => {
    document.documentElement.style.scrollBehavior = 'auto';
    document.body.classList.remove('hd-pic');
    window.scrollTo(0, 0);
  });
  const calls = await page.evaluate(() => {
    const real = document.elementsFromPoint.bind(document);
    let n = 0; document.elementsFromPoint = function (x, y) { n++; return real(x, y); };
    /* a white page under every point: the stack of each point is the body only */
    document.elementsFromPoint = function () { n++; return [document.body, document.documentElement]; };
    window.hdUnder();
    return n;
  });
  assert.ok(calls >= 1 && calls <= 4, 'four points at most when nothing under the header is a picture: ' + calls);
  /* a picture under every point: the answer (on) is settled after three */
  const picture = await page.evaluate(() => {
    const img = document.createElement('img'); img.style.cssText = 'position:fixed;left:0;top:0;width:10px;height:10px'; document.body.appendChild(img);
    let n = 0; document.elementsFromPoint = function () { n++; return [img]; };
    document.body.classList.remove('hd-pic');
    window.hdUnder();
    const on = document.body.classList.contains('hd-pic');
    img.remove();
    return { n, on };
  });
  assert.equal(picture.on, true, 'a picture under the points turns the header over to the white words');
  assert.ok(picture.n <= 3, 'three points are enough to say so: ' + picture.n);
  await context.close();
});
