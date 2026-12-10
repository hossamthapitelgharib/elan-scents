'use strict';
/* Checks page stability, horizontal fit and basic navigation timing across phone, tablet and desktop viewports. */
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./harness.js');

const pw = H.loadPlaywright();
let browser, server;
test.before(async () => { server = await H.startServer(); browser = await pw.chromium.launch({ args: ['--no-sandbox'] }); });
test.after(async () => { if (browser) await browser.close(); if (server) await server.stop(); });

const SIZES = [
  { name: 'small phone', width: 320, height: 740, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
  { name: 'phone', width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
  { name: 'large phone', width: 430, height: 932, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
  { name: 'small tablet', width: 600, height: 960 },
  { name: 'tablet', width: 820, height: 1180 },
  { name: 'laptop', width: 1366, height: 768 },
  { name: 'wide desktop', width: 1920, height: 1080 },
];

for (const size of SIZES) {
  test(size.name + ' ' + size.width + 'px: stable layout, no horizontal page overflow, and bounded startup timing', async () => {
    const { context, problems } = await H.openContext(browser, server, size);
    const page = await context.newPage();
    const pageErrors = [];
    H.watchErrors(page, pageErrors);
    try {
      const response = await page.goto(H.SITE + '/', { waitUntil: 'load', timeout: 20000 });
      assert.ok(response && response.ok(), 'storefront request succeeds');
      await page.waitForFunction(() => window.ElanDesignLayer && ElanDesignLayer.current() !== null && document.querySelector('header') && document.getElementById('hero'), null, { timeout: 15000 });
      await H.quiet(page, null, { min: 600, max: 10000, same: 4, step: 120 });

      const samples = [];
      for (let i = 0; i < 4; i++) {
        samples.push(await page.evaluate(() => {
          const d = document.documentElement, h = document.querySelector('header').getBoundingClientRect(), hero = document.getElementById('hero').getBoundingClientRect();
          const nav = performance.getEntriesByType('navigation')[0];
          const fcp = performance.getEntriesByType('paint').find((e) => e.name === 'first-contentful-paint');
          return {
            viewport: innerWidth,
            scrollWidth: d.scrollWidth,
            scrollHeight: d.scrollHeight,
            header: [Math.round(h.left), Math.round(h.right), Math.round(h.width), Math.round(h.height)],
            hero: [Math.round(hero.width), Math.round(hero.height)],
            logoFits: (() => { const e = document.querySelector('header .logo'); return e.scrollWidth <= e.clientWidth + 1; })(),
            domContentLoadedMs: nav ? Math.round(nav.domContentLoadedEventEnd - nav.startTime) : null,
            firstContentfulPaintMs: fcp ? Math.round(fcp.startTime) : null,
          };
        }));
        if (i < 3) await page.waitForTimeout(150);
      }
      const first = samples[0], last = samples[samples.length - 1];
      assert.ok(first.scrollWidth <= first.viewport + 1, 'document does not overflow horizontally: ' + JSON.stringify(first));
      assert.ok(first.header[0] >= -1 && first.header[1] <= first.viewport + 1, 'header remains within the viewport: ' + JSON.stringify(first));
      assert.ok(first.hero[0] > 0 && first.hero[1] > 0, 'hero has a measurable frame: ' + JSON.stringify(first));
      assert.ok(first.logoFits, 'header logo stays inside its layout box');
      assert.equal(last.scrollWidth, first.scrollWidth, 'document width stays stable during the observation window');
      assert.equal(last.scrollHeight, first.scrollHeight, 'document height stays stable after load');
      assert.deepEqual(last.header, first.header, 'header geometry stays stable');
      assert.ok(first.domContentLoadedMs !== null && first.domContentLoadedMs < 12000, 'DOMContentLoaded under 12 seconds: ' + JSON.stringify(first));
      if (first.firstContentfulPaintMs !== null) assert.ok(first.firstContentfulPaintMs < 15000, 'first contentful paint under 15 seconds: ' + JSON.stringify(first));
      assert.deepEqual(problems, [], 'the local site route had no browser proxy failures');
      assert.deepEqual(pageErrors.filter((e) => e.startsWith('pageerror:')), [], 'no uncaught page exceptions');
    } finally {
      await context.close();
    }
  });
}
