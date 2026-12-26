/* Opens the real shop in a real Chromium (a phone-sized window) and reports, for every card the owner made in the editor (cards of a section, cards of a perfume, blocks of perfumes), what a
   visitor gets: whether the card is drawn, its size, its group, whether its picture is asked for, whether it answers, and whether it is REALLY PAINTED (the pixels of the card are looked at),
   and how long after the card came on screen its picture showed (on a home Wi-Fi speed, scrolling at a brisk human pace, and swiping the pages of a pager with a real touch).
   Run by the "Live cards probe" workflow (GitHub runners can reach the site; the Claude sandbox cannot), or by hand:
     node scripts/live-cards-probe.js [site address] [folder for the screenshots] [megabits per second, default 20; 0 = no limit]
   It only reads the public site and scrolls; it sends nothing and uses no secret. It prints no customer data (the page of a visitor who is not signed in). */
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const site = (process.argv[2] || 'https://elan-scents.hossamthapitelgharib.workers.dev').replace(/\/+$/, '') + '/';
const out = path.resolve(process.argv[3] || 'probe-shots');
const mbps = process.argv[4] === undefined ? 20 : Number(process.argv[4]);
const say = (m) => console.log(m);

const snapshot = () => {
  const pick = (e) => {
    const cs = getComputedStyle(e), r = e.getBoundingClientRect();
    const inline = (e.style && e.style.backgroundImage) || '';
    const m = /url\(\s*["']?([^"')]+)/.exec(inline);
    return {
      id: e.getAttribute('data-elan-id'), kind: e.getAttribute('data-elan-kind'), group: e.getAttribute('data-elan-group'),
      shown: cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0, w: Math.round(r.width), h: Math.round(r.height), top: Math.round(r.top + scrollY), left: Math.round(r.left),
      media: e.getAttribute('data-elan-media'), bg: m ? m[1].replace(location.origin, '').slice(0, 60) : '', lazy: (e.getAttribute('data-elan-lazy-bg') || '').slice(0, 60)
    };
  };
  return Array.from(document.querySelectorAll('.elan-smartcard')).map(pick);
};

/* share of the pixels of a screenshot that are not (nearly) white */
const inkOf = async (page, buf) => page.evaluate(async (b64) => {
  const bin = atob(b64), u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  const bmp = await createImageBitmap(new Blob([u], { type: 'image/png' }));
  const c = document.createElement('canvas'); c.width = 24; c.height = 24;
  const g = c.getContext('2d'); g.drawImage(bmp, 0, 0, 24, 24);
  const d = g.getImageData(0, 0, 24, 24).data; let ink = 0;
  for (let i = 0; i < d.length; i += 4) if (Math.min(d[i], d[i + 1], d[i + 2]) < 235) ink++;
  return Math.round((ink / 576) * 100);
}, buf.toString('base64'));

(async () => {
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 393, height: 760 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  if (mbps > 0) {
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 40, downloadThroughput: (mbps * 1e6) / 8, uploadThroughput: (5 * 1e6) / 8 });
    say('network limited to ' + mbps + ' Mbit/s, 40 ms round trip');
  }
  const bad = [];
  page.on('requestfailed', (r) => bad.push('FAILED ' + r.url().replace(site, '/').slice(0, 110) + ' ' + ((r.failure() || {}).errorText || '')));
  page.on('pageerror', (e) => say('page error: ' + String(e).slice(0, 200)));
  page.on('console', (m) => { if (m.type() === 'error') say('console error: ' + m.text().slice(0, 200)); });

  const t0 = Date.now();
  const res = await page.goto(site, { waitUntil: 'load' });
  say('home: HTTP ' + (res && res.status()) + ' loaded after ' + (Date.now() - t0) + ' ms');
  await page.waitForTimeout(2500);

  const cards = await page.evaluate(snapshot);
  say('cards: ' + cards.length + ' (' + cards.filter((c) => c.kind === 'section').length + ' of sections, ' + cards.filter((c) => c.kind === 'perfume').length + ' of one perfume)');
  const seen = {};   // id -> { firstOnScreen, painted }
  const watch = async () => {
    const now = Date.now() - t0;
    const list = await page.evaluate(() => Array.from(document.querySelectorAll('.elan-smartcard')).map((e) => {
      const r = e.getBoundingClientRect(), vw = innerWidth, vh = innerHeight;
      const x1 = Math.max(0, r.left), x2 = Math.min(vw, r.right), y1 = Math.max(0, r.top), y2 = Math.min(vh, r.bottom);
      const vis = Math.max(0, x2 - x1) * Math.max(0, y2 - y1), area = r.width * r.height;
      return { id: e.getAttribute('data-elan-id'), kind: e.getAttribute('data-elan-kind'), has: !!e.getAttribute('data-elan-media'), frac: area ? vis / area : 0, x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
    }));
    for (const c of list) {
      if (!c.has || c.frac < 0.5) continue;
      const s = seen[c.id] = seen[c.id] || { first: now, painted: null, kind: c.kind };
      if (s.painted !== null) continue;
      const buf = await page.screenshot({ clip: { x: c.x, y: c.y, width: Math.max(8, c.w), height: Math.max(8, c.h) } });
      const ink = await inkOf(page, buf);
      if (ink >= 8) s.painted = now;
      s.ink = ink;
    }
  };

  /* a brisk human scroll: 140 px every 120 ms (~1200 px/s), looking at the cards on screen after each step */
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  say('page height ' + height);
  for (let y = 0; y < height; y += 140) {
    await page.evaluate((v) => window.scrollTo(0, v), y);
    await page.waitForTimeout(120);
    await watch();
  }
  for (let i = 0; i < 12; i++) { await page.waitForTimeout(500); await watch(); }
  say('--- one scroll down the page, then 6 s of waiting at the end');
  Object.entries(seen).forEach(([id, s]) => say(id + ' ' + s.kind + ' came on screen at ' + s.first + ' ms; ' + (s.painted === null ? 'NEVER PAINTED (ink ' + s.ink + '%)' : 'painted after ' + (s.painted - s.first) + ' ms')));

  /* the pages of a pager: a real finger swipe from page to page, and what each page is doing (its picture asked for? drawn?) and how long until it shows */
  const count = await page.evaluate(() => document.querySelectorAll('.elan-pager-track').length);
  say('pagers: ' + count);
  const state = (i) => page.evaluate((idx) => {
    const t = document.querySelectorAll('.elan-pager-track')[idx], tr = t.getBoundingClientRect();
    return {
      scrollLeft: Math.round(t.scrollLeft), clientWidth: t.clientWidth, dir: getComputedStyle(t).direction, top: Math.round(tr.top + scrollY), centreY: Math.round(tr.top + tr.height / 2), height: Math.round(tr.height),
      cards: Array.from(t.children).map((c) => {
        const r = c.getBoundingClientRect(), cs = getComputedStyle(c), m = /url\(\s*["']?([^"')]+)/.exec(c.style.backgroundImage || '');
        return { id: c.getAttribute('data-elan-id'), left: Math.round(r.left), w: Math.round(r.width), cls: String(c.className).replace(/elan-smartcard|elan-/g, '').trim().slice(0, 30), lazy: !!c.getAttribute('data-elan-lazy-bg'), bg: m ? 'set' : (c.style.backgroundImage || 'none'), shown: cs.display !== 'none' };
      })
    };
  }, i);
  for (let i = 0; i < count; i++) {
    let st = await page.evaluate((idx) => { const t = document.querySelectorAll('.elan-pager-track')[idx]; window.scrollTo(0, t.getBoundingClientRect().top + scrollY - 120); return 1; }, i);
    await page.waitForTimeout(1800);
    st = await state(i);
    say('pager #' + i + ' before swiping: scrollLeft ' + st.scrollLeft + ' dir ' + st.dir + ' clientWidth ' + st.clientWidth + ' height ' + st.height);
    st.cards.forEach((c) => say('   ' + c.id + ' left ' + c.left + ' w ' + c.w + ' lazy ' + c.lazy + ' bg ' + c.bg + ' [' + c.cls + ']'));
    for (let n = 1; n < st.cards.length; n++) {
      const yy = (await page.evaluate((idx) => { const r = document.querySelectorAll('.elan-pager-track')[idx].getBoundingClientRect(); return r.top + r.height / 2; }, i));
      const t1 = Date.now();
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 90, y: yy }] });
      for (let k = 1; k <= 8; k++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 90 + k * 30, y: yy }] }); await page.waitForTimeout(16); }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      let painted = null, ink = 0, at = null;
      for (let w = 0; w < 40; w++) {
        await page.waitForTimeout(250);
        const cur = await state(i);
        at = cur.cards.find((c) => c.left > -40 && c.left < 60 && c.shown) || cur.cards.reduce((b, c) => (Math.abs(c.left - 27) < Math.abs(b.left - 27) ? c : b), cur.cards[0]);
        const buf = await page.screenshot({ clip: { x: 40, y: Math.max(0, Math.min(640, yy - 120)), width: 313, height: 240 } });
        ink = await inkOf(page, buf);
        if (ink >= 8 && w >= 2) { painted = Date.now() - t1; break; }
      }
      say('pager #' + i + ' swipe ' + n + ': card in front ' + (at && at.id) + ' (left ' + (at && at.left) + ', lazy ' + (at && at.lazy) + ', bg ' + (at && at.bg) + '): ' + (painted === null ? 'NOT PAINTED after 10 s (ink ' + ink + '%)' : 'shows its picture ' + painted + ' ms after the swipe (ink ' + ink + '%)'));
    }
    st = await state(i);
    say('pager #' + i + ' after: scrollLeft ' + st.scrollLeft + '; ' + st.cards.map((c) => c.id + ':' + (c.lazy ? 'LAZY' : c.bg)).join(' '));
  }
  await page.screenshot({ path: path.join(out, 'end.png') });
  bad.slice(0, 40).forEach((b) => say('BAD ' + b));
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
