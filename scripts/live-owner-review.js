#!/usr/bin/env node
'use strict';
/* Reads the PUBLISHED site from a GitHub runner (the Claude sandbox cannot reach it) and prints, as text lines, what a visitor really gets.
   Usage: node scripts/live-owner-review.js <site-url>
   It reads no secret and sends nothing: only the public pages and the public read-only data the page itself loads. It never fails the run.

   Lines: REST| the rows each public table gave the page; ERR| what the page logged as an error; SEC| a home card of notes / occasions / categories and what
   its page shows; MASTER| each ranking chip of Masterpieces and how many cards it shows; BUNDLES| the bundles page and the buttons its cards carry;
   PROD| the perfume page; IMGCLASS| how the background of the store pictures is made (transparent / white / off-white / coloured). */
const { chromium } = require('playwright');

const SITE = (process.argv[2] || 'http://localhost:3000').replace(/\/$/, '');
const say = (...a) => console.log(a.join('|'));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function newPage(browser, size) {
  // Global Privacy Control = the visitor's own refusal (consent.js): this review is not a visitor and must not add views, searches or a device record
  const ctx = await browser.newContext({ viewport: { width: size.w, height: size.h }, locale: 'ar-EG', extraHTTPHeaders: { 'Sec-GPC': '1' } });
  await ctx.addInitScript(() => { try { Object.defineProperty(navigator, 'globalPrivacyControl', { value: true, configurable: true }); } catch (_) { /* already set */ } });
  const page = await ctx.newPage();
  const state = { rest: {}, errors: [] };
  page.on('console', (m) => { if (m.type() === 'error') state.errors.push(m.text().slice(0, 220)); });
  page.on('pageerror', (e) => state.errors.push('pageerror ' + String(e).slice(0, 220)));
  page.on('response', async (r) => {
    const m = /\/rest\/v1\/([a-z_]+)\?/.exec(r.url());
    if (!m) return;
    try { const j = await r.json(); state.rest[m[1]] = (state.rest[m[1]] || 0) + (Array.isArray(j) ? j.length : 0); } catch (_) { state.rest[m[1]] = 'status' + r.status(); }
  });
  return { page, state, ctx };
}

async function home(page) {
  await page.goto(SITE, { waitUntil: 'networkidle', timeout: 60000 });
  await page.waitForFunction(() => document.querySelectorAll('#brands .card, .card.pf').length > 0, null, { timeout: 30000 }).catch(() => {});
  await wait(2500);
}

const visiblePf = () => Array.from(document.querySelectorAll('.card.pf')).filter((e) => e.offsetParent !== null);
const pageFacts = () => {
  const cards = Array.from(document.querySelectorAll('#view .card.pf, .section-perfume-grid .card.pf')).filter((e) => e.offsetParent !== null);
  const imgs = cards.map((c) => c.querySelector('img')).filter(Boolean);
  return {
    trail: (document.querySelector('.trail, .crumbs, nav.bc') || {}).innerText || '',
    pf: cards.length,
    noFav: cards.filter((c) => !c.querySelector('.favb')).length,
    noCart: cards.filter((c) => !c.querySelector('.cartb')).length,
    imgs: imgs.length,
    imgLoaded: imgs.filter((i) => i.complete && i.naturalWidth > 0).length,
    noPic: cards.filter((c) => !c.querySelector('img')).length,
    empty: ((document.querySelector('#view .empty') || {}).innerText || '').slice(0, 60)
  };
};

async function sections(browser) {
  for (const size of [{ n: 'phone', w: 390, h: 844 }]) {
    for (const sec of ['cats', 'occ', 'notes']) {
      const { page, state, ctx } = await newPage(browser, size);
      await home(page);
      const cards = await page.$$eval('#' + sec + ' .card', (els) => els.map((e) => ({ go: e.dataset.go || '', text: (e.innerText || '').trim().slice(0, 30), bg: /url\(/.test(getComputedStyle(e).backgroundImage), img: !!e.querySelector('img'), vis: e.offsetParent !== null })));
      say('SEC', size.n, sec, 'cards=' + cards.length, 'rest=' + JSON.stringify(state.rest));
      if (sec === 'cats') for (const e of state.errors.slice(0, 8)) say('ERR', e);
      await ctx.close();
      for (let i = 0; i < cards.length; i++) {
        const p = await newPage(browser, size);
        try {
          await home(p.page);
          await p.page.locator('#' + sec + ' .card').nth(i).click({ timeout: 8000 });
          await wait(1800);
          const f = await p.page.evaluate(pageFacts);
          say('SEC', size.n, sec, i, cards[i].go, 'bg=' + cards[i].bg, 'img=' + cards[i].img, 'pf=' + f.pf, 'noFav=' + f.noFav, 'noCart=' + f.noCart, 'pics=' + f.imgLoaded + '/' + f.imgs, 'noPic=' + f.noPic, 'empty=' + f.empty);
        } catch (e) { say('SEC', size.n, sec, i, cards[i].go, 'click-failed', String(e).slice(0, 100)); }
        await p.ctx.close();
      }
    }
  }
}

async function master(browser) {
  const { page, state, ctx } = await newPage(browser, { w: 390, h: 844 });
  await home(page);
  say('MASTER', 'rankings-rows=' + JSON.stringify(state.rest.storefront_product_rankings));
  try {
    const box = await page.evaluate(() => { const e = document.querySelector('[data-go="sec|master"]'); if (!e) return null; const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); return { w: Math.round(r.width), h: Math.round(r.height), display: cs.display, vis: cs.visibility, cls: e.className.toString().slice(0, 60), inMenu: !!e.closest('#menu') }; });
    say('MASTER', 'entry=' + JSON.stringify(box));
    await page.evaluate(() => document.querySelector('[data-go="sec|master"]').click());
    await wait(1800);
    const chips = await page.$$eval('[data-ind]', (els) => els.map((e) => e.dataset.ind));
    say('MASTER', 'chips=' + JSON.stringify(chips));
    const base = await page.evaluate(() => Array.from(document.querySelectorAll('#view .card.pf')).filter((e) => e.offsetParent !== null).length);
    say('MASTER', 'no-chip', 'cards=' + base);
    for (const k of chips) {
      await page.locator('[data-ind="' + k + '"]').first().click({ timeout: 6000 });
      await wait(1500);
      const f = await page.evaluate(() => ({
        cards: Array.from(document.querySelectorAll('#view .card.pf')).filter((e) => e.offsetParent !== null).length,
        on: Array.from(document.querySelectorAll('[data-ind].on')).map((e) => e.dataset.ind).join(','),
        empty: ((document.querySelector('#view .empty') || {}).innerText || '').slice(0, 80)
      }));
      say('MASTER', k, JSON.stringify(f));
    }
  } catch (e) { say('MASTER', 'failed', String(e).slice(0, 120)); }
  await ctx.close();
}

async function bundles(browser) {
  const { page, ctx } = await newPage(browser, { w: 390, h: 844 });
  await home(page);
  const go = await page.$$eval('[data-go^="col|offers"]', (els) => els.map((e) => e.dataset.go));
  say('BUNDLES', 'offer-cards=' + JSON.stringify(go));
  for (const target of ['col|offers|bundles', 'col|offers|offers']) {
    try {
      await page.locator('[data-go="' + target + '"]').first().click({ timeout: 6000 });
      await wait(1800);
      const f = await page.evaluate(() => {
        const cards = Array.from(document.querySelectorAll('#view .card.pf')).filter((e) => e.offsetParent !== null);
        return { cards: cards.length, bundleCards: cards.filter((c) => c.classList.contains('bf')).length, noFav: cards.filter((c) => !c.querySelector('.favb')).length, noCart: cards.filter((c) => !c.querySelector('.cartb')).length, noPic: cards.filter((c) => !c.querySelector('img')).length };
      });
      say('BUNDLES', target, JSON.stringify(f));
      await page.goBack().catch(() => {});
      await home(page);
    } catch (e) { say('BUNDLES', target, 'click-failed', String(e).slice(0, 100)); }
  }
  await ctx.close();
}

async function product(browser) {
  const { page, ctx } = await newPage(browser, { w: 390, h: 844 });
  await home(page);
  try {
    const first = await page.evaluate(() => { const c = Array.from(document.querySelectorAll('.card.pf[data-go^="prod|"]')).find((e) => e.offsetParent !== null); return c ? c.dataset.go : ''; });
    if (!first) { say('PROD', 'no visible perfume card on the home page'); await ctx.close(); return; }
    await page.locator('[data-go="' + first + '"]').first().click({ timeout: 6000 });
    await wait(1800);
    const f = await page.evaluate(() => {
      const pd = document.querySelector('#view .pd');
      if (!pd) return { page: false };
      const t = (s) => { const e = pd.querySelector(s); return e ? e.innerText.length : -1; };
      return { page: true, descLen: t('.pdt'), leadLen: t('.pdlead'), headings: Array.from(pd.querySelectorAll('.pdh')).map((e) => e.innerText), text: pd.innerText.slice(0, 300) };
    });
    say('PROD', first, JSON.stringify(f));
  } catch (e) { say('PROD', 'failed', String(e).slice(0, 100)); }
  await ctx.close();
}

/* The background of a store's picture: the ring of pixels around its border. */
async function imageBackgrounds(browser) {
  const { page, ctx } = await newPage(browser, { w: 390, h: 844 });
  const cfg = await (await fetch(SITE + '/api/config')).json();
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const r = await fetch(cfg.url + '/rest/v1/product_images?select=product_id,image_url&order=id.asc&limit=1000&offset=' + from, { headers: { apikey: cfg.key, Authorization: 'Bearer ' + cfg.key } });
    const j = await r.json();
    if (!Array.isArray(j)) break;
    rows.push(...j);
    if (j.length < 1000) break;
  }
  const urls = Array.from(new Set(rows.map((r) => r.image_url).filter(Boolean)));
  say('IMGCLASS', 'rows=' + rows.length, 'distinct=' + urls.length);
  await page.goto('about:blank');
  const classes = {};
  const samples = {};
  let next = 0;
  const work = async () => {
    while (next < urls.length) {
      const u = urls[next++];
      try {
        const res = await fetch(u + (u.includes('?') ? '&' : '?') + 'width=160');
        const buf = Buffer.from(await res.arrayBuffer());
        const r = await page.evaluate(async (b64) => {
          const blob = await (await fetch('data:application/octet-stream;base64,' + b64)).blob();
          const bmp = await createImageBitmap(blob);
          const W = 64, H = Math.max(8, Math.round(64 * bmp.height / bmp.width));
          const c = new OffscreenCanvas(W, H), g = c.getContext('2d', { willReadFrequently: true });
          g.drawImage(bmp, 0, 0, W, H);
          const d = g.getImageData(0, 0, W, H).data;
          let n = 0, clear = 0, sr = 0, sg = 0, sb = 0, min = 255;
          for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
            if (y > 1 && y < H - 2 && x > 1 && x < W - 2) continue;
            const i = (y * W + x) * 4; n++;
            if (d[i + 3] < 200) { clear++; continue; }
            sr += d[i]; sg += d[i + 1]; sb += d[i + 2]; min = Math.min(min, d[i], d[i + 1], d[i + 2]);
          }
          const op = n - clear;
          return { clear: clear / n, r: op ? sr / op : 0, g: op ? sg / op : 0, b: op ? sb / op : 0, min, w: bmp.width, h: bmp.height };
        }, buf.toString('base64'));
        const mean = (r.r + r.g + r.b) / 3;
        const cls = r.clear > 0.3 ? 'transparent' : (mean >= 250 && r.min >= 235) ? 'white' : mean >= 235 ? 'offwhite' : 'coloured';
        classes[cls] = (classes[cls] || 0) + 1;
        if ((samples[cls] = samples[cls] || []).length < 6) samples[cls].push(u.slice(-70) + ' rgb=' + [r.r, r.g, r.b].map((v) => Math.round(v)).join(',') + ' clear=' + r.clear.toFixed(2));
      } catch (e) { classes.failed = (classes.failed || 0) + 1; (samples.failed = samples.failed || []).length < 4 && samples.failed.push(u.slice(-70) + ' ' + String(e).slice(0, 60)); }
    }
  };
  await Promise.all(Array.from({ length: 8 }, work));
  say('IMGCLASS', JSON.stringify(classes));
  for (const [k, v] of Object.entries(samples)) for (const s of v) say('IMGCLASS', k, s);
  await ctx.close();
}

/* Can the page read the pixels of a store picture (CORS)? The answer decides whether the picture background can be made white in the browser:
   a request in CORS mode must come back with an allow-origin header or the picture does not even load. Lines: CORS| host counts, then per sample. */
async function imageCors(browser) {
  const { page, ctx } = await newPage(browser, { w: 390, h: 844 });
  const cfg = await (await fetch(SITE + '/api/config')).json();
  const r = await fetch(cfg.url + '/rest/v1/product_images?select=image_url&order=id.asc&limit=1000', { headers: { apikey: cfg.key, Authorization: 'Bearer ' + cfg.key } });
  const rows = await r.json();
  const hosts = {};
  const sample = {};
  for (const row of rows) {
    try { const h = new URL(row.image_url).host; hosts[h] = (hosts[h] || 0) + 1; if (!sample[h]) sample[h] = []; if (sample[h].length < 3) sample[h].push(row.image_url); } catch (_) { /* not a URL */ }
  }
  say('CORS', 'hosts', JSON.stringify(hosts));
  await page.goto(SITE, { waitUntil: 'domcontentloaded', timeout: 60000 });
  for (const [h, list] of Object.entries(sample)) {
    for (const u of list) {
      const small = u + (u.includes('?') ? '&' : '?') + 'width=48';
      let acao = '(none)';
      try { const res = await fetch(small, { headers: { Origin: SITE } }); acao = res.headers.get('access-control-allow-origin') || '(none)'; } catch (e) { acao = 'fetch-failed ' + String(e).slice(0, 60); }
      const px = await page.evaluate((src) => new Promise((resolve) => {
        const im = new Image();
        im.crossOrigin = 'anonymous';
        const t = setTimeout(() => resolve('timeout'), 8000);
        im.onload = () => { clearTimeout(t); try { const c = document.createElement('canvas'); c.width = 8; c.height = 8; const g = c.getContext('2d'); g.drawImage(im, 0, 0, 8, 8); g.getImageData(0, 0, 1, 1); resolve('readable ' + im.naturalWidth + 'x' + im.naturalHeight); } catch (e) { resolve('tainted ' + String(e).slice(0, 60)); } };
        im.onerror = () => { clearTimeout(t); resolve('blocked-or-failed'); };
        im.src = src;
      }), small);
      say('CORS', h, 'acao=' + acao, px, u.slice(-60));
    }
  }
  await ctx.close();
}

(async () => {
  const browser = await chromium.launch();
  for (const step of [sections, master, bundles, product, imageBackgrounds, imageCors]) {
    try { await step(browser); } catch (e) { say('STEP-FAILED', step.name, String(e).slice(0, 200)); }
  }
  await browser.close();
})().catch((e) => { console.log('FATAL|' + String(e).slice(0, 200)); });
