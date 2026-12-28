/* The brand cards of the live shop, as a visitor on a phone gets them (owner, 26 Dec 2026: «عالج من الجذور سبب تعثر صفحة البراندات»): what each logo weighs and how big it is, when it
   is asked for and when it has arrived (opening the home page, and after a scroll down to the brands), and the page of all the brands (from the menu): how long until it is drawn, whether its
   cards have their logos, and how many bytes it asks for.
   Run by the "Live brands probe" workflow (GitHub runners can reach the site; the Claude sandbox cannot), or by hand:
     node scripts/live-brands-probe.js [site address] [megabits per second, default 20; 0 = no limit] [cpu slow-down, default 4]
   It only reads the public site and scrolls; it sends nothing and uses no secret. It prints no customer data (the page of a visitor who is not signed in). */
const { chromium } = require('playwright');

const site = (process.argv[2] || 'https://elan-scents.hossamthapitelgharib.workers.dev').replace(/\/+$/, '') + '/';
const mbps = process.argv[3] === undefined ? 20 : Number(process.argv[3]);
const cpu = process.argv[4] === undefined ? 4 : Number(process.argv[4]);
const say = (m) => console.log(m);
const kb = (n) => Math.round(n / 1024) + ' KB';

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 393, height: 760 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  if (mbps > 0) {
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 40, downloadThroughput: (mbps * 1e6) / 8, uploadThroughput: (5 * 1e6) / 8 });
  }
  if (cpu > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpu });
  say('network ' + (mbps > 0 ? mbps + ' Mbit/s, 40 ms round trip' : 'not limited') + ', processor ' + cpu + 'x slower');

  const t0 = Date.now();
  const pics = [];   // every picture the page asks for, in order: when it was answered and its size
  page.on('response', async (r) => {
    const u = new URL(r.url());
    if (!/\.(png|jpe?g|webp|avif|gif)$/i.test(u.pathname) && !u.pathname.startsWith('/media/')) return;
    let size = Number(r.headers()['content-length'] || 0);
    if (!size) { try { size = (await r.body()).length; } catch (_) { /* optional */ } }
    pics.push({ path: u.pathname.slice(0, 48), status: r.status(), size, at: Date.now() - t0 });
  });
  page.on('pageerror', (e) => say('page error: ' + String(e).slice(0, 200)));

  await page.goto(site, { waitUntil: 'load' });
  say('home loaded after ' + (Date.now() - t0) + ' ms');
  await page.waitForFunction(() => document.querySelectorAll('#brands .brpage .card.brandc').length > 0, null, { timeout: 30000 }).catch(() => say('no brand cards on the home page'));

  const brandsNow = () => page.evaluate(() => Array.from(document.querySelectorAll('#brands .brpage .card.brandc')).map((c, i) => {
    const m = /url\(\s*["']?([^"')]+)/.exec(c.style.backgroundImage || ''), r = c.getBoundingClientRect();
    return { i, name: (c.querySelector('.gold') || c).textContent.trim().slice(0, 18), state: c.getAttribute('data-elan-lazy-bg') ? 'LAZY' : m ? 'set' : 'none', url: (m ? m[1] : c.getAttribute('data-elan-lazy-bg') || '').replace(location.origin, '').slice(0, 48), w: Math.round(r.width), h: Math.round(r.height), page: c.closest('.brpage') ? Array.from(document.querySelectorAll('#brands .brpage')).indexOf(c.closest('.brpage')) + 1 : 0 };
  }));
  const list0 = await brandsNow();
  say('brand cards found: ' + list0.length + '; at the first look ' + JSON.stringify(list0.reduce((a, c) => { a[c.state] = (a[c.state] || 0) + 1; return a; }, {})));

  /* what each logo is: its file size and its real size in pixels against the size of the card that shows it */
  await page.waitForTimeout(4000);
  const list1 = await brandsNow();
  const dims = await page.evaluate(async (urls) => Promise.all(urls.map((u) => new Promise((res) => { if (!u) return res(null); const im = new Image(); im.onload = () => res([im.naturalWidth, im.naturalHeight]); im.onerror = () => res(null); im.src = u; }))), list1.map((c) => c.url));
  say('--- the logos 4 s after the page loaded (state, card size, picture size in pixels, file size, answered at)');
  list1.forEach((c, k) => {
    const hit = pics.find((p) => c.url && c.url.indexOf(p.path) === 0);
    say(String(c.i).padStart(2) + ' page ' + c.page + ' ' + c.name.padEnd(18) + ' ' + c.state.padEnd(4) + ' card ' + c.w + 'x' + c.h + ' picture ' + (dims[k] ? dims[k].join('x') : '-') + ' file ' + (hit ? kb(hit.size) + ' answered at ' + hit.at + ' ms' : 'not asked for (yet)') + ' ' + c.url);
  });
  const logos = pics.filter((p) => list1.some((c) => c.url && c.url.indexOf(p.path) === 0));
  say('--- the biggest pictures asked for up to now (size, answered at, status)');
  pics.slice().sort((a, b) => b.size - a.size).slice(0, 14).forEach((p) => say('   ' + kb(p.size).padStart(9) + '  at ' + String(p.at).padStart(6) + ' ms  ' + p.status + '  ' + p.path));
  say('logos asked for so far: ' + logos.length + ', ' + kb(logos.reduce((a, p) => a + p.size, 0)) + ' in all; every picture the page asked for so far: ' + pics.length + ', ' + kb(pics.reduce((a, p) => a + p.size, 0)));

  /* a scroll down to the brands the way a thumb does it, then a swipe to the second page of logos: are they there when the page turns? */
  await page.evaluate(() => { document.documentElement.style.scrollBehavior = 'auto'; scrollTo(0, 0); });
  await page.evaluate(() => { document.documentElement.style.scrollBehavior = 'auto'; document.querySelector('#brands .bpager').scrollIntoView({ block: 'center' }); });
  await page.waitForTimeout(600);
  const ink = async (sel, idx) => {
    const box = await page.evaluate(([s, k]) => { const e = document.querySelectorAll(s)[k]; if (!e) return null; const r = e.getBoundingClientRect(); return { x: Math.max(0, r.left), y: Math.max(0, r.top), width: Math.max(8, Math.min(r.width, innerWidth - Math.max(0, r.left))), height: Math.max(8, r.height) }; }, [sel, idx]);
    if (!box) return null;
    const buf = await page.screenshot({ clip: box });
    return page.evaluate(async (b64) => {
      const bin = atob(b64), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
      const bmp = await createImageBitmap(new Blob([u], { type: 'image/png' }));
      const c = document.createElement('canvas'); c.width = 32; c.height = 32; const g = c.getContext('2d'); g.drawImage(bmp, 0, 0, 32, 32);
      const d = g.getImageData(0, 0, 32, 32).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (Math.min(d[i], d[i + 1], d[i + 2]) < 235) n++;
      return Math.round((n / 1024) * 100);
    }, buf.toString('base64'));
  };
  const first9 = [];
  for (let k = 0; k < 9; k++) first9.push(await ink('#brands .brpage .card.brandc', k));
  say('ink (share of non-white pixels) of the nine cards of page 1 with the page at rest: ' + first9.join(','));
  const t1 = Date.now();
  const where = await page.evaluate(() => { const r = document.querySelector('#brands .bpager').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: where.x - 90, y: where.y }] });
  for (let k = 1; k <= 8; k++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: where.x - 90 + k * 25, y: where.y }] }); await page.waitForTimeout(16); }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForTimeout(900);
  const second = [];
  for (let k = 9; k < Math.min(18, list1.length); k++) second.push(await ink('#brands .brpage .card.brandc', k));
  say('after one swipe (' + (Date.now() - t1) + ' ms): ink of the cards of page 2: ' + second.join(','));

  /* the page of all the brands, from the menu */
  await page.evaluate(() => { document.documentElement.style.scrollBehavior = 'auto'; scrollTo(0, 0); });
  await page.waitForTimeout(500);
  const menuT = Date.now();
  await page.tap('#mb');
  await page.waitForSelector('#menu [data-go="sec|brands"]', { timeout: 8000 }).catch(() => say('no «sec|brands» in the menu: ' + 'items ' + 'unknown'));
  say('menu open after ' + (Date.now() - menuT) + ' ms');
  /* the panel slides in: a tap at the place the entry has while it is still sliding lands off the screen (28 Dec: the first probe tapped at x=507 on a 393px phone and reported «0 cards»); wait until it stands still */
  await page.waitForFunction(() => new Promise((ok) => { const e = document.querySelector('#menu [data-go="sec|brands"]'); if (!e) return ok(true); const a = e.getBoundingClientRect().left; requestAnimationFrame(() => setTimeout(() => ok(Math.abs(e.getBoundingClientRect().left - a) < 0.5 && getComputedStyle(document.getElementById('menu')).transform === 'none'), 120)); }), null, { timeout: 5000, polling: 150 }).catch(() => say('the menu did not stand still within 5 s'));
  const item = await page.evaluate(() => { const e = document.querySelector('#menu [data-go="sec|brands"]'); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  if (!item) {
    const all = await page.evaluate(() => Array.from(document.querySelectorAll('#menu [data-go]')).map((e) => e.getAttribute('data-go')));
    say('menu entries: ' + JSON.stringify(all));
  } else {
    const before = pics.length, t2 = Date.now();
    await page.touchscreen.tap(item.x, item.y);
    let shown = null;
    for (let w = 0; w < 80 && shown === null; w++) { await page.waitForTimeout(100); const ok = await page.evaluate(() => document.body.classList.contains('inner') && document.querySelectorAll('#view .brands-grid .card.brandc').length > 0); if (ok) shown = Date.now() - t2; }
    say('the page of all the brands: drawn after ' + shown + ' ms');
    await page.waitForTimeout(3000);
    const grid = await page.evaluate(() => Array.from(document.querySelectorAll('#view .brands-grid .card.brandc')).map((c) => { const m = /url\(\s*["']?([^"')]+)/.exec(c.style.backgroundImage || ''); return { name: (c.querySelector('.gold') || c).textContent.trim().slice(0, 18), state: c.getAttribute('data-elan-lazy-bg') ? 'LAZY' : m ? 'set' : 'none', lazyAttr: !!c.getAttribute('data-elan-lazy-bg') }; }));
    say('cards on that page: ' + grid.length + ' -> ' + JSON.stringify(grid.reduce((a, c) => { a[c.state] = (a[c.state] || 0) + 1; return a; }, {})));
    grid.filter((c) => c.state !== 'set').forEach((c) => say('   without a logo: ' + c.name + ' (' + c.state + ')'));
    const inks = [];
    for (let k = 0; k < grid.length; k++) { await page.evaluate((i) => { const e = document.querySelectorAll('#view .brands-grid .card.brandc')[i]; if (e) e.scrollIntoView({ block: 'center' }); }, k); await page.waitForTimeout(150); inks.push(await ink('#view .brands-grid .card.brandc', k)); }
    say('ink of each card on that page, scrolling down it: ' + inks.join(','));
    say('pictures asked for while that page was open: ' + (pics.length - before) + ' (' + kb(pics.slice(before).reduce((a, p) => a + p.size, 0)) + ')');
  }
  say('--- every picture the page asked for, in all: ' + pics.length + ', ' + kb(pics.reduce((a, p) => a + p.size, 0)));
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
