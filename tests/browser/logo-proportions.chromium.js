'use strict';
/* Owner, 2026-12-07: «the ratio of the sizes of the word Élan, the word Scents and the tagline in the menu page is the same ratio they have in the header, in عن إيلان سينتس and in اكتشف عطرك مع إيلان سينتس,
   with the header's size overall the larger». Measured on the drawn sizes (About is drawn at 1.25 of its CSS size, so its transform is counted):
   - «Scents» over «Élan» and the tagline over «Élan» are the header's, in the menu page, in the About section, and «Scents» over «Élan» in the heading of the discovery card (it has no tagline);
   - the header's «Élan» is the largest of them, at every width (it was the About logo on a phone: 50px against 40px);
   - the lockup still fits the room it has in the menu panel (the tagline is its widest line).
   The header's own sizes are not pinned here: they are what the owner tuned, and the others follow them. */
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./harness.js');

const pw = H.loadPlaywright();
let browser, server;
test.before(async () => { server = await H.startServer(); browser = await pw.chromium.launch({ args: ['--no-sandbox'] }); });
test.after(async () => { if (browser) await browser.close(); if (server) await server.stop(); });

for (const width of [320, 340, 360, 390, 430, 600, 820, 1366]) {
  test('at ' + width + 'px «Élan», «Scents» and the tagline keep the header\'s proportions in the menu page, in About and in the discovery heading, and the header is the largest', async () => {
    const { context } = await H.openContext(browser, server, { width, height: 800 });
    try {
      const page = await context.newPage();
      await page.goto(H.SITE + '/', { waitUntil: 'load' });
      await H.quiet(page);
      await page.evaluate(() => document.getElementById('mb').click());
      await page.waitForFunction(() => document.getElementById('menu').classList.contains('open'), null, { timeout: 5000 });
      await page.waitForTimeout(600);   // the panel slides in over .4s and its width is only read once it has stopped
      const r = await page.evaluate(() => {
        const fs = (e) => parseFloat(getComputedStyle(e).fontSize);
        const trip = (logo) => { const k = new DOMMatrix(getComputedStyle(logo).transform).a || 1, b = logo.querySelector('b'), s = logo.querySelector('span'), t = logo.querySelector('small'); return { b: fs(b) * k, s: fs(s) * k, t: fs(t) * k }; };
        const d = Array.from(document.querySelectorAll('.disc h4.gold')).pop();
        const line = document.querySelector('#menu a.mlogo .logo > div'), tag = document.querySelector('#menu a.mlogo .logo small'), room = document.querySelector('#menu a.mlogo').clientWidth;
        return { header: trip(document.querySelector('header .logo')), menu: trip(document.querySelector('#menu a.mlogo .logo')), about: trip(document.querySelector('.alogo .logo')), disc: { b: fs(d.querySelector('.el')), s: fs(d.querySelector('.sc')), text: d.textContent.trim() },
          fit: { line: line.scrollWidth, tag: tag.scrollWidth, tagBox: tag.clientWidth, room } };
      });
      const part = (o, k) => o[k] / o.b, near = (a, b, tol, why) => assert.ok(Math.abs(a / b - 1) <= tol, why + ': ' + a.toFixed(3) + ' vs ' + b.toFixed(3) + ' ' + JSON.stringify(r));
      for (const k of ['menu', 'about']) {
        near(part(r[k], 's'), part(r.header, 's'), 0.03, k + ': «Scents» is the same part of «Élan» as in the header');
        near(part(r[k], 't'), part(r.header, 't'), 0.08, k + ': the tagline is the same part of «Élan» as in the header (the header\'s tagline steps with the width on a phone, hence the wider margin)');
        assert.ok(r[k].b < r.header.b, k + ': the header\'s «Élan» is the larger (' + r.header.b.toFixed(1) + ' against ' + r[k].b.toFixed(1) + ')');
        assert.ok(r[k].s < r.header.s && r[k].t <= r.header.t + 0.01, k + ': and so are its «Scents» and its tagline');
        if (k === 'about') assert.ok(r[k].b >= r.header.b * 0.9, 'About is not much smaller than the header\'s though: ' + r[k].b.toFixed(1));   // the menu is held by the room of its 190px panel
      }
      assert.equal(r.disc.text, 'Élan Scents', 'the heading reads «Élan Scents»');
      near(r.disc.s / r.disc.b, part(r.header, 's'), 0.03, 'discovery heading: «Scents» is the same part of «Élan» as in the header');
      assert.ok(r.disc.b < r.header.b, 'and its «Élan» is smaller than the header\'s: ' + JSON.stringify(r.disc));
      assert.ok(r.fit.line <= r.fit.room + 1 && r.fit.tag <= r.fit.tagBox + 1, 'the words and the tagline fit the room the logo has in the menu panel, nothing is cut: ' + JSON.stringify(r.fit));
    } finally { await context.close(); }
  });
}
