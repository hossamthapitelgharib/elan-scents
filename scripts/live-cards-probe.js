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

  /* the brand pages (owner, 26 Dec: «تعثر صفحة البراندات»): swipes of a real finger on a phone four times slower than this machine, what each swipe landed on, and how smooth it was */
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  say('--- brands (CPU 4x slower)');
  const hasBrands = await page.evaluate(() => !!document.querySelector('#brands .bpager'));
  if (!hasBrands) say('no #brands .bpager on the page');
  else {
    await page.evaluate(() => { document.documentElement.style.scrollBehavior = 'auto'; document.querySelector('#brands .bpager').scrollIntoView({ block: 'center' }); });
    await page.waitForTimeout(2500);
    const bcards = await page.evaluate(() => Array.from(document.querySelectorAll('#brands .brpage')).map((pg, i) => ({ page: i + 1, cards: Array.from(pg.querySelectorAll('.card.brandc')).map((c) => (c.getAttribute('data-elan-lazy-bg') ? 'LAZY' : /url\(/.test(c.style.backgroundImage || '') ? 'set' : 'none')).join(',') })));
    say('brand pages: ' + JSON.stringify(bcards));
    await page.evaluate(() => {
      window.__frames = []; window.__long = [];
      let last = performance.now();
      const tick = (t) => { window.__frames.push(Math.round(t - last)); last = t; window.__raf = requestAnimationFrame(tick); };
      window.__raf = requestAnimationFrame(tick);
      try { new PerformanceObserver((l) => l.getEntries().forEach((e) => window.__long.push(Math.round(e.duration)))).observe({ type: 'longtask', buffered: false }); } catch (_) { /* optional */ }
    });
    const bstate = () => page.evaluate(() => { const s = document.querySelector('#brands .bpager'); return { at: Math.round(s.scrollLeft), w: Math.round(s.clientWidth), dot: Array.from(document.querySelectorAll('#brands .bdot')).findIndex((d) => d.classList.contains('on')) }; });
    const where = await page.evaluate(() => { const r = document.querySelector('#brands .bpager').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
    const settle = async () => { let a = null, same = 0; for (let k = 0; k < 40; k++) { await page.waitForTimeout(100); const n = (await bstate()).at; if (n === a) { if (++same >= 4) break; } else { a = n; same = 0; } } };
    const swipes = [['slow 120px', 120, 8, 16], ['medium 200px', 200, 8, 8], ['quick 330px', 330, 6, 4], ['flick 80px', 80, 4, 4]];
    const bmove = async (dx, steps, gap) => {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: where.x, y: where.y }] });
      for (let i = 1; i <= steps; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: where.x + (dx * i) / steps, y: where.y }] }); await page.waitForTimeout(gap); }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };
    for (const [label, dx, steps, gap] of swipes) {
      for (const dir of [1, -1]) {
        const before = await bstate();
        await page.evaluate(() => { window.__frames.length = 0; window.__long.length = 0; });
        await bmove(dir * dx, steps, gap);
        await settle();
        const after = await bstate();
        const m = await page.evaluate(() => ({ frames: window.__frames.length, worst: Math.max.apply(null, window.__frames.concat([0])), over50: window.__frames.filter((f) => f > 50).length, long: window.__long.slice(0, 6), longMax: Math.max.apply(null, window.__long.concat([0])) }));
        const moved = Math.round((Math.abs(after.at) - Math.abs(before.at)) / before.w * 100) / 100;
        say('brands ' + label + (dir > 0 ? ' forward' : ' back') + ': from ' + before.at + ' (dot ' + before.dot + ') to ' + after.at + ' (dot ' + after.dot + '), moved ' + moved + ' pages; frames ' + m.frames + ', worst frame ' + m.worst + ' ms, frames over 50 ms ' + m.over50 + ', long tasks ' + JSON.stringify(m.long) + ' (max ' + m.longMax + ' ms)');
      }
    }
    await page.evaluate(() => cancelAnimationFrame(window.__raf));
    const after = await page.evaluate(() => Array.from(document.querySelectorAll('#brands .brpage')).map((pg, i) => ({ page: i + 1, cards: Array.from(pg.querySelectorAll('.card.brandc')).map((c) => (c.getAttribute('data-elan-lazy-bg') ? 'LAZY' : /url\(/.test(c.style.backgroundImage || '') ? 'set' : 'none')).join(',') })));
    say('brand pages after the swipes: ' + JSON.stringify(after));
  }
  /* opening a brand and the page of all the brands, as a thumb does it on that slower phone: how long until the page is there, how heavy it is, and the way back */
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  say('--- opening brand pages (CPU 4x slower)');
  await page.evaluate(() => { document.documentElement.style.scrollBehavior = 'auto'; scrollTo(0, 0); });
  await page.waitForTimeout(800);
  const gos = await page.evaluate(() => Array.from(document.querySelectorAll('#brands [data-go], #brands a')).filter((e) => !e.classList.contains('brandc')).map((e) => (e.getAttribute('data-go') || e.getAttribute('href') || '') + ' <' + e.tagName + '.' + String(e.className).slice(0, 30) + '>').slice(0, 6));
  say('other targets in the brands section: ' + JSON.stringify(gos));
  const openBy = async (label, selector, index) => {
    await page.evaluate(() => { document.documentElement.style.scrollBehavior = 'auto'; scrollTo(0, 0); });
    await page.evaluate(([sel, i]) => { const e = document.querySelectorAll(sel)[i]; if (e) e.scrollIntoView({ block: 'center' }); }, [selector, index]);
    await page.waitForTimeout(700);
    const box = await page.evaluate(([sel, i]) => { const e = document.querySelectorAll(sel)[i]; if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, name: (e.textContent || '').trim().slice(0, 30), y0: scrollY }; }, [selector, index]);
    if (!box) { say(label + ': no such element'); return; }
    await page.evaluate(() => { window.__long = []; window.__reqs = 0; try { new PerformanceObserver((l) => l.getEntries().forEach((e) => window.__long.push(Math.round(e.duration)))).observe({ type: 'longtask' }); } catch (_) { /* optional */ } });
    let imgReq = 0, imgBytes = 0;
    const onResp = async (r) => { const u = r.url(); if (/\.(png|jpe?g|webp|avif)(\?|$)/i.test(u) || /cdn\.shopify|\/media\//.test(u)) { imgReq++; try { const b = await r.body(); imgBytes += b.length; } catch (_) { /* optional */ } } };
    page.on('response', onResp);
    const t1 = Date.now();
    await page.touchscreen.tap(box.x, box.y);
    let shown = null, cardsN = 0;
    for (let w = 0; w < 80; w++) {
      await page.waitForTimeout(100);
      const st = await page.evaluate(() => ({ inner: document.body.classList.contains('inner'), pf: document.querySelectorAll('#view .card.pf').length, all: document.querySelectorAll('#view .card').length, h: document.documentElement.scrollHeight }));
      cardsN = st.pf;
      if (st.inner && (st.pf > 0 || st.all > 0) && shown === null) shown = Date.now() - t1;
      if (shown !== null && Date.now() - t1 > shown + 1500) break;
    }
    page.off('response', onResp);
    const m = await page.evaluate(() => ({ long: window.__long.slice(0, 8), max: Math.max.apply(null, window.__long.concat([0])), imgs: Array.from(document.querySelectorAll('#view img')).length, h: document.documentElement.scrollHeight, title: (document.querySelector('#view h2, #view h3') || {}).textContent }));
    say(label + ' "' + box.name + '": page there after ' + shown + ' ms; perfume cards ' + cardsN + ', images in page ' + m.imgs + ', page height ' + m.h + ', picture requests in the first 1.5 s after ' + imgReq + ' (' + Math.round(imgBytes / 1024) + ' KB); long tasks ' + JSON.stringify(m.long) + ' (max ' + m.max + ' ms)');
    const t2 = Date.now();
    await page.goBack().catch(() => {});
    let back = null;
    for (let w = 0; w < 60; w++) { await page.waitForTimeout(100); const home = await page.evaluate(() => !document.body.classList.contains('inner')); if (home) { back = Date.now() - t2; break; } }
    await page.waitForTimeout(600);
    const y1 = await page.evaluate(() => Math.round(scrollY));
    say(label + ': way back to the home page took ' + back + ' ms, and the page is at ' + y1 + ' (it was at ' + Math.round(box.y0) + ' when the brand was pressed)');
  };
  await openBy('open brand 1', '#brands .brpage .card.brandc', 0);
  await openBy('open brand 5', '#brands .brpage .card.brandc', 4);
  await openBy('open brand 12 (page 2)', '#brands .brpage .card.brandc', 11);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  await page.screenshot({ path: path.join(out, 'end.png') });
  bad.slice(0, 40).forEach((b) => say('BAD ' + b));
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
