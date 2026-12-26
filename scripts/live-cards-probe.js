/* Opens the real shop in a real Chromium (a phone-sized window) and reports, for every card the owner made in the editor (cards of a section, cards of a perfume, blocks of perfumes), what a
   visitor gets: whether the card is drawn, its size, its group, whether its picture is asked for, whether it answers and whether it is really painted. Then the requests that did not end well.
   Run by the "Live cards probe" workflow (GitHub runners can reach the site; the Claude sandbox cannot), or by hand:
     node scripts/live-cards-probe.js [site address] [folder for the screenshots]
   It only reads the public site and scrolls; it sends nothing and uses no secret. It prints no customer data (the page of a visitor who is not signed in). */
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const site = (process.argv[2] || 'https://elan-scents.hossamthapitelgharib.workers.dev').replace(/\/+$/, '') + '/';
const out = path.resolve(process.argv[3] || 'probe-shots');
const say = (m) => console.log(m);

const snapshot = () => {
  const pick = (e) => {
    const cs = getComputedStyle(e), r = e.getBoundingClientRect();
    const inline = (e.style && e.style.backgroundImage) || '';
    const m = /url\(\s*["']?([^"')]+)/.exec(inline);
    return {
      id: e.getAttribute('data-elan-id'), kind: e.getAttribute('data-elan-kind'), group: e.getAttribute('data-elan-group'),
      cls: String(e.className).replace(/\s+/g, ' ').replace(/elan-block|elan-smart\b/g, '').trim(),
      shown: cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0, w: Math.round(r.width), h: Math.round(r.height), top: Math.round(r.top + scrollY), left: Math.round(r.left),
      count: e.getAttribute('data-elan-count'), go: e.getAttribute('data-go'), media: e.getAttribute('data-elan-media'),
      bg: m ? m[1].replace(location.origin, '').slice(0, 60) : '', lazy: (e.getAttribute('data-elan-lazy-bg') || '').slice(0, 60), bgComputed: cs.backgroundImage === 'none' ? 'none' : 'set',
      opacity: cs.opacity, parent: e.parentElement ? e.parentElement.className.toString().slice(0, 40) : ''
    };
  };
  return Array.from(document.querySelectorAll('.elan-smartcard, .elan-pcards')).map(pick);
};

(async () => {
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 393, height: 760 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  const bad = [], media = {}, rest = {};
  page.on('requestfailed', (r) => bad.push('FAILED ' + r.url().replace(site, '/').slice(0, 110) + ' ' + ((r.failure() || {}).errorText || '')));
  page.on('pageerror', (e) => say('page error: ' + String(e).slice(0, 200)));
  page.on('console', (m) => { if (m.type() === 'error') say('console error: ' + m.text().slice(0, 200)); });
  page.on('response', async (res) => {
    const u = res.url();
    if (/\/media\//.test(u)) media[u.replace(site, '/')] = { status: res.status(), type: res.headers()['content-type'], len: res.headers()['content-length'] };
    else if (/\/rest\/v1\//.test(u)) { const t = (/\/rest\/v1\/([^?]+)/.exec(u) || [])[1]; rest[t + ' ' + res.status()] = (rest[t + ' ' + res.status()] || 0) + 1; }
    else if (res.status() >= 400) bad.push(res.status() + ' ' + u.replace(site, '/').slice(0, 110));
  });

  const res = await page.goto(site, { waitUntil: 'load' });
  say('home: HTTP ' + (res && res.status()));
  await page.waitForTimeout(4000);
  const state = async (label) => {
    const s = await page.evaluate(snapshot);
    say('--- ' + label + ': ' + s.length + ' card elements, ' + s.filter((x) => x.shown).length + ' shown');
    s.forEach((x) => say(JSON.stringify(x)));
    return s;
  };
  await state('after load (top of page)');
  await page.screenshot({ path: path.join(out, '0-top.png') });

  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  say('page height ' + height);
  let n = 0;
  for (let y = 0; y < height; y += 350) {
    await page.evaluate((v) => window.scrollTo(0, v), y);
    await page.waitForTimeout(350);
    n++;
    if (n % 4 === 0) await page.screenshot({ path: path.join(out, 'scroll-' + String(y).padStart(5, '0') + '.png') });
  }
  await page.waitForTimeout(3000);
  const after = await state('after scrolling to the end');

  /* every picture the cards name: does the address answer, from the page itself */
  const names = Array.from(new Set(after.map((x) => x.bg || x.lazy).filter(Boolean)));
  for (const u of names) {
    const r = await page.evaluate(async (a) => { try { const f = await fetch(a, { cache: 'no-store' }); const b = await f.arrayBuffer(); return f.status + ' ' + f.headers.get('content-type') + ' ' + b.byteLength; } catch (e) { return 'ERR ' + e; } }, u);
    say('picture ' + u + ' -> ' + r);
  }
  say('media requests the page made: ' + Object.keys(media).length);
  Object.entries(media).forEach(([k, v]) => say('  ' + k + ' ' + v.status + ' ' + v.type + ' ' + v.len));
  say('catalog requests: ' + JSON.stringify(rest));
  bad.slice(0, 40).forEach((b) => say('BAD ' + b));
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
