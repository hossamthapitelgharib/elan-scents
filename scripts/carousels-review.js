#!/usr/bin/env node
'use strict';
/* Tries the three carousels (focus, hero, center) of the PUBLISHED home page from a GitHub runner, which can reach the site (the Claude sandbox cannot).
   Usage: node scripts/carousels-review.js <site-url> [screenshots-dir]
          node scripts/carousels-review.js --decode <log> <dir>     (turns the IMG| lines of a run's log back into .jpg files)

   It reads no secret and sends nothing. In a real Chromium on a phone (390x844, touch, 2x) it opens the home page the way the owner's visitor would and, for every carousel the
   saved design has, prints what a person sees and does: the cards (size, shape, picture, how far the picture is stretched, the name), the middle card against its sides (size,
   blur, dimming), the dots, whether any arrow is left, and then real finger swipes (not scrollLeft) forward and back: how many cards each one moved and whether the loop wraps.
   Each carousel gets two screenshots (at rest, and after two swipes), printed as text lines (IMG|) like store-cards-review.js.
   It only reads the public site and never fails the run: the lines say CHECK ok / CHECK FAIL and the owner decides. A real phone is still different from this one. */
const fs = require('node:fs');
const path = require('node:path');

if (process.argv[2] === '--decode') {
  const [, , , log, dir] = process.argv;
  fs.mkdirSync(dir, { recursive: true });
  const shots = {};
  for (const line of fs.readFileSync(log, 'utf8').split(/\r?\n/)) {
    const at = line.indexOf('IMG|');
    if (at < 0) continue;
    const [, name, index, , data] = line.slice(at).split('|');
    (shots[name] ||= [])[Number(index)] = data;
  }
  for (const [name, parts] of Object.entries(shots)) fs.writeFileSync(path.join(dir, name + '.jpg'), Buffer.from(parts.join(''), 'base64'));
  console.log('decoded', Object.keys(shots).join(', '));
  process.exit(0);
}

const { chromium } = require('playwright');
const SITE = (process.argv[2] || 'http://localhost:3000').replace(/\/$/, '');
const SHOTS = path.resolve(process.argv[3] || 'carousels-shots');
const PHONE = { width: 390, height: 844 };
const REFERENCE = { focus: '3:2', hero: '4:5', center: '16:9' };   // the shapes the three start in (design-layer.js CAROUSEL_SHAPE); a size the owner saved for a card wins over them
const log = (m) => console.log(m);
let checks = 0, fails = 0;
const check = (ok, what) => { checks++; if (!ok) fails++; log('CHECK ' + (ok ? 'ok   ' : 'FAIL ') + what); };

/* The carousel on its own, cut out of what the phone shows now (a viewport shot: a full-page shot moves the page, and the finger would then land elsewhere). */
/* Put the carousel in the middle of the screen. The page above it can still grow (the perfume strips arrive after the catalog), which pushes the box below the screen after the first scroll
   (the focus carousel was measured off screen on the live page, 2 Jan 2027: no name under the finger, steps 0): so look again and scroll again until the box really is on screen. */
async function place(page, gid) {
  for (let attempt = 0; attempt < 4; attempt++) {
    await page.evaluate((g) => { document.documentElement.style.scrollBehavior = 'auto'; const b = document.querySelector('[data-elan-group-box="' + g + '"]'), r = b.getBoundingClientRect(); scrollTo(0, r.top + scrollY - Math.max(90, (innerHeight - r.height) / 2)); }, gid);
    await page.waitForTimeout(700);
    const at = await page.evaluate((g) => { const r = document.querySelector('[data-elan-group-box="' + g + '"]').getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), vh: innerHeight, page: document.documentElement.scrollHeight }; }, gid);
    log(`  placed (try ${attempt + 1}): box ${at.top}..${at.bottom} of a ${at.vh}px screen, page ${at.page}px`);
    if (at.top >= 0 && at.bottom <= at.vh) return;
    await page.waitForTimeout(1500);
  }
}
async function shootCar(page, gid, name) {
  try {
    fs.mkdirSync(SHOTS, { recursive: true });
    const r = await page.evaluate((g) => { const b = document.querySelector('[data-elan-group-box="' + g + '"]').getBoundingClientRect(); return { top: b.top, height: b.height }; }, gid);
    const top = Math.max(0, r.top - 24), clip = { x: 0, y: top, width: PHONE.width, height: Math.min(r.height + 48, PHONE.height - top) };
    const buffer = await page.screenshot({ type: 'jpeg', quality: 72, clip, animations: 'disabled', timeout: 20000 });
    fs.writeFileSync(path.join(SHOTS, name + '.jpg'), buffer);
    const text = buffer.toString('base64'), size = 3000, total = Math.ceil(text.length / size);
    for (let i = 0; i < total; i++) log(`IMG|${name}|${i}|${total}|${text.slice(i * size, (i + 1) * size)}`);
    log(`shot ${name}: ${Math.round(buffer.length / 1024)} KB`);
  } catch (error) { log('NOTE no screenshot for ' + name + ': ' + String(error.message).slice(0, 120)); }
}

/* A finger on the screen, with the Chrome DevTools protocol: the page gets touch events, so scroll-snap and the page's own handlers behave as on a phone. */
async function swipe(page, cdp, x, y, dx) {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  for (let i = 1; i <= 12; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + dx * i / 12, y }] }); await new Promise((r) => setTimeout(r, 18)); }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

/* What the carousel shows now (runs in the page). `real` skips the copies the loop adds on each side. */
const readCar = (gid) => {
  const box = document.querySelector('[data-elan-group-box="' + gid + '"]'), track = box.querySelector(':scope > .elan-car-track'), dotsEl = box.querySelector(':scope > .elan-pager-dots'), t = track.getBoundingClientRect();
  const kids = Array.from(track.children), real = kids.filter((c) => !c.hasAttribute('data-elan-clone'));
  const active = kids.find((c) => c.classList.contains('is-active'));
  const info = (c) => {
    const r = c.getBoundingClientRect(), cs = getComputedStyle(c), h = c.querySelector(':scope > h4'), hb = h && h.getBoundingClientRect(), m = /url\("?([^")]+)"?\)/.exec(c.style.backgroundImage || '');
    return { id: c.getAttribute('data-elan-id'), mid: Math.round(r.left + r.width / 2 - (t.left + t.width / 2)), w: Math.round(r.width), h: Math.round(r.height), plain: c.classList.contains('elan-plain'), empty: c.classList.contains('elan-empty'), pic: m ? m[1] : null, waiting: !!c.getAttribute('data-elan-lazy-bg'), blurPx: parseFloat((cs.filter.match(/blur\(([\d.]+)px/) || [])[1]) || 0, dim: (cs.filter.match(/brightness\(([\d.]+)\)/) || [])[1] || '1', op: +cs.opacity, scale: cs.scale, bgColor: cs.backgroundColor, name: h ? h.textContent : '', nameShown: !!(hb && hb.width > 20 && hb.height > 8), nameAt: hb ? { x: +((hb.left + hb.width / 2 - r.left) / r.width).toFixed(2), y: +((hb.top + hb.height / 2 - r.top) / r.height).toFixed(2) } : null, text: (c.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 80) };
  };
  const a = active ? (active.__elanOf || active) : null;
  return { vw: innerWidth, boxTop: Math.round(box.getBoundingClientRect().top + scrollY), boxH: Math.round(box.getBoundingClientRect().height), trackW: Math.round(t.width), cards: real.map(info), activeIndex: a ? real.indexOf(a) : -1, activeIsCopy: !!(active && active.hasAttribute('data-elan-clone')), dots: dotsEl ? Array.from(dotsEl.children).map((d) => d.getAttribute('aria-current')) : null, arrows: box.querySelectorAll('.elan-car-arrow').length, scrollLeft: Math.round(track.scrollLeft), trackLeft: Math.round(track.getBoundingClientRect().left) };
};
const settle = async (page, gid) => {
  let last = null, since = Date.now(), t0 = Date.now();
  for (;;) {
    await page.waitForTimeout(80);
    const s = await page.evaluate((g) => { const tr = document.querySelector('[data-elan-group-box="' + g + '"] > .elan-car-track'), a = tr.querySelector('.is-active'); return Math.round(tr.scrollLeft) + ':' + (a && a.hasAttribute('data-elan-clone') ? 'copy' : 'real'); }, gid);
    if (s !== last) { last = s; since = Date.now(); } else if (Date.now() - since >= 450 && !/copy$/.test(s)) return;
    if (Date.now() - t0 > 8000) return;
  }
};
/* the picture of a card has loaded (a card that waits for the screen starts when it comes near) */
const pictureLoaded = (page, gid, index) => page.evaluate(async ([g, i]) => {
  const box = document.querySelector('[data-elan-group-box="' + g + '"]'), c = Array.from(box.querySelectorAll(':scope > .elan-car-track > :not([data-elan-clone])'))[i];
  const m = c && /url\("?([^")]+)"?\)/.exec(c.style.backgroundImage || ''); if (!m) return null;
  return new Promise((res) => { const im = new Image(); const t0 = performance.now(); im.onload = () => res({ w: im.naturalWidth, h: im.naturalHeight, ms: Math.round(performance.now() - t0) }); im.onerror = () => res({ error: true }); im.src = m[1]; });
}, [gid, index]);

async function main() {
  const browser = await chromium.launch({ args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: PHONE, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'ar-EG' });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  const errors = [], bad = [];
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 160)));
  page.on('response', (r) => { if (r.status() >= 400) bad.push(r.status() + ' ' + r.url().slice(0, 120)); });
  page.on('requestfailed', (r) => bad.push('failed ' + r.url().slice(0, 120)));
  log(`===== phone ${PHONE.width}x${PHONE.height}, touch, 2x =====`);
  const res = await page.goto(SITE + '/', { waitUntil: 'load' });
  log(`home page: HTTP ${res && res.status()}`);
  const ready = await page.waitForFunction(() => document.querySelectorAll('.elan-car .elan-smartcard').length > 0, null, { timeout: 45000 }).then(() => true, () => false);
  if (!ready) { log('NO CAROUSEL on the page after 45 s (the saved design has none, or the catalog did not arrive)'); await browser.close(); return; }
  await page.waitForTimeout(2500);
  const groups = await page.evaluate(() => Array.from(document.querySelectorAll('[data-elan-group-box].elan-car')).map((b) => ({ gid: b.getAttribute('data-elan-group-box'), mode: (/elan-group-(focus|hero|center)/.exec(b.className) || [])[1] })));
  log(`carousels on the page: ${groups.map((g) => g.mode + ' (' + g.gid + ')').join(', ') || 'none'}`);
  for (const { gid, mode } of groups) {
    log(`\n----- ${mode} (${gid}) -----`);
    await place(page, gid);
    await page.waitForTimeout(2200);
    let m = await page.evaluate(readCar, gid);
    log(`cards: ${m.cards.length} real, ${m.cards.filter((c) => c.empty).length} hidden, dots ${m.dots ? m.dots.length : 'none'}, arrows ${m.arrows}, box ${m.trackW}x${m.boxH}`);
    const front = m.cards[m.activeIndex] || m.cards[0];
    for (const [i, c] of m.cards.entries()) {
      const p = c.pic ? await pictureLoaded(page, gid, i) : null;
      const shape = (c.w / c.h), pshape = p && p.w ? p.w / p.h : null, stretch = pshape ? +(shape / pshape).toFixed(2) : null;
      log(`  card ${i + 1} ${c.id}: ${c.w}x${c.h} (${shape.toFixed(2)}) pic=${c.pic ? (p && p.error ? 'FAILED TO LOAD' : p ? p.w + 'x' + p.h + ' in ' + p.ms + 'ms, stretched x' + stretch : 'waiting') : (c.plain ? 'none (plain white card)' : 'none')} name="${c.name}"${c.nameShown ? '@' + JSON.stringify(c.nameAt) : ' (hidden)'} blur=${c.blurPx}px dim=${c.dim} scale=${c.scale}${c.plain ? ' text="' + c.text + '"' : ''}`);
    }
    log(`reference shape for ${mode}: ${REFERENCE[mode]}; the middle card is ${(front.w / m.vw * 100).toFixed(0)}% of the screen, ${front.w}x${front.h} = ${(front.w / front.h).toFixed(2)}`);
    check(m.arrows === 0, mode + ': no arrows at the sides');
    check(m.dots && m.dots.length === m.cards.filter((c) => !c.empty).length, mode + ': a dot for every visible card (' + (m.dots ? m.dots.length : 0) + ')');
    check(m.cards.filter((c) => c.pic).every((c) => !c.waiting || m.cards.indexOf(c) !== m.activeIndex), mode + ': the card in front has its picture');
    check(front.nameShown || front.plain, mode + ': the card in front shows its name under the picture');
    check(m.cards.every((c, i) => i === m.activeIndex || c.empty || c.plain || !c.nameShown), mode + ': the cards at the sides show no name (a plain white card writes its name inside)');
    const nameSeen = await page.evaluate((g) => { const c = document.querySelector('[data-elan-group-box="' + g + '"] > .elan-car-track > .is-active'), h = c && c.querySelector(':scope > h4'); if (!h) return null; const b = h.getBoundingClientRect(), hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2), cs = getComputedStyle(h); return { seen: !!hit && (hit === h || h.contains(hit)), color: cs.color, clipped: getComputedStyle(c).overflow }; }, gid);
    log(`  name of the front card: ${JSON.stringify(nameSeen)}`);
    check(!nameSeen || nameSeen.seen, mode + ': the name of the card in front is really on top (nothing covers it, the card does not clip it) [overflow ' + (nameSeen && nameSeen.clipped) + ']');
    const sides = m.cards.filter((c, i) => i !== m.activeIndex && !c.empty);
    if (mode === 'focus') check(sides.length === 0 || sides.every((c) => c.blurPx > 0 && c.dim === '1'), 'focus: the sides are blurred a little and not dimmed (owner 31 Dec: «خفف تعتيم كروت الجانبية»)');
    if (mode === 'hero') check(sides.length === 0 || sides.every((c) => c.blurPx === 0), 'hero: the sides are sharp');
    if (mode === 'center') check(sides.length === 0 || sides.every((c) => c.blurPx === 0 && c.dim === '1'), 'center: the sides are sharp and not dimmed (owner 28 Dec)');
    await shootCar(page, gid, `${mode}-1-rest`);
    /* real swipes: the finger moves right = the next card in this right-to-left page */
    const y = await page.evaluate((g) => { const r = document.querySelector('[data-elan-group-box="' + g + '"] > .elan-car-track').getBoundingClientRect(); return r.top + r.height / 2; }, gid);
    const n = m.cards.filter((c) => !c.empty).length;
    const step = (a, b) => ((b - a) % n + n) % n;
    const lap = [];
    for (let k = 0; k < n + 1; k++) {
      const before = (await page.evaluate(readCar, gid)).activeIndex;
      await swipe(page, cdp, 130, y, 120); await settle(page, gid);
      const after = await page.evaluate(readCar, gid);
      lap.push(step(before, after.activeIndex));
      if (k === 1) await shootCar(page, gid, `${mode}-2-after-two-swipes`);
    }
    check(lap.every((s) => s === 1), `${mode}: each swipe forward moved exactly one card, ${n + 1} in a row, past the last back to the first (steps ${lap.join(',')})`);
    const back = [];
    for (let k = 0; k < 2; k++) {
      const before = (await page.evaluate(readCar, gid)).activeIndex;
      await swipe(page, cdp, 260, y, -120); await settle(page, gid);
      back.push(step((await page.evaluate(readCar, gid)).activeIndex, before));
    }
    check(back.every((s) => s === 1), `${mode}: each swipe back moved exactly one card (steps ${back.join(',')})`);
    m = await page.evaluate(readCar, gid);
    check(!m.activeIsCopy, mode + ': it rests on a real card, never on a copy');
  }

  /* The rest of the owner's designs, shot as a visitor sees them: the glass perfume card (kind perfumes, layout glass) and the strips of Categories, Notes and Occasions. */
  async function shootEl(name, selector) {
    const ok = await page.evaluate((q) => { const e = document.querySelector(q); if (!e) return false; document.documentElement.style.scrollBehavior = 'auto'; const r = e.getBoundingClientRect(); scrollTo(0, r.top + scrollY - Math.max(80, (innerHeight - Math.min(r.height, innerHeight - 160)) / 2)); return true; }, selector);
    if (!ok) { log('NOTE nothing to shoot for ' + name + ' (' + selector + ')'); return false; }
    await page.waitForTimeout(1800);
    try {
      fs.mkdirSync(SHOTS, { recursive: true });
      const r = await page.evaluate((q) => { const b = document.querySelector(q).getBoundingClientRect(); return { top: b.top, height: b.height }; }, selector);
      const top = Math.max(0, r.top - 16), clip = { x: 0, y: top, width: PHONE.width, height: Math.max(40, Math.min(r.height + 32, PHONE.height - top)) };
      const buffer = await page.screenshot({ type: 'jpeg', quality: 72, clip, animations: 'disabled', timeout: 20000 });
      fs.writeFileSync(path.join(SHOTS, name + '.jpg'), buffer);
      const text = buffer.toString('base64'), size = 3000, total = Math.ceil(text.length / size);
      for (let i = 0; i < total; i++) log(`IMG|${name}|${i}|${total}|${text.slice(i * size, (i + 1) * size)}`);
      log(`shot ${name}: ${Math.round(buffer.length / 1024)} KB`);
    } catch (error) { log('NOTE no screenshot for ' + name + ': ' + String(error.message).slice(0, 120)); }
    return true;
  }
  log('\n----- the glass perfume card -----');
  const glassId = await page.evaluate(() => { const b = document.querySelector('.elan-block.elan-glass'); return b ? b.getAttribute('data-elan-id') : null; });
  if (!glassId) log('NOTE no glass card on the page');
  else {
    const q = '.elan-block.elan-glass[data-elan-id="' + glassId + '"]';
    await shootEl('glass-1-rest', q);
    const g = await page.evaluate((qq) => {
      const b = document.querySelector(qq), br = b.getBoundingClientRect(), bg = b.querySelector(':scope > .elan-glass-bg'), grid = b.querySelector('.grid.section-perfume-grid'), cards = Array.from(b.querySelectorAll('.card.pf')), title = b.querySelector('.elan-glass-title');
      const m = bg && /url\("?([^")]+)"?\)/.exec(bg.style.backgroundImage || getComputedStyle(bg).backgroundImage || '');
      const c0 = cards[0], cs = c0 && getComputedStyle(c0), im = c0 && c0.querySelector('.pim img'), ib = im && im.getBoundingClientRect();
      return { live: b.classList.contains('elan-glass-live'), block: [Math.round(br.width), Math.round(br.height)], bgPic: m ? m[1] : null, bgBox: bg ? [Math.round(bg.getBoundingClientRect().width), Math.round(bg.getBoundingClientRect().height)] : null, title: title ? title.textContent : null, cards: cards.length, card0: c0 ? [Math.round(c0.getBoundingClientRect().width), Math.round(c0.getBoundingClientRect().height)] : null, cardBg: cs && cs.backgroundColor, cardBlur: cs && (cs.backdropFilter || cs.webkitBackdropFilter), h4: c0 && getComputedStyle(c0.querySelector('h4')).color, img: ib ? [Math.round(ib.width), Math.round(ib.height), im.currentSrc.slice(-30)] : null, gridScroll: grid ? [Math.round(grid.scrollLeft), grid.scrollWidth, grid.clientWidth] : null, track: grid ? Math.round(grid.getBoundingClientRect().width) : null };
    }, q);
    log('  glass: ' + JSON.stringify(g));
    if (g.bgPic) { const nat = await page.evaluate((u) => new Promise((res) => { const im = new Image(); im.onload = () => res([im.naturalWidth, im.naturalHeight]); im.onerror = () => res(null); im.src = u; }), g.bgPic); log('  glass background picture ' + JSON.stringify(nat) + ' drawn in ' + JSON.stringify(g.bgBox) + (nat && g.bgBox ? ', stretched x' + ((g.bgBox[0] / g.bgBox[1]) / (nat[0] / nat[1])).toFixed(2) : '')); }
    const gy = await page.evaluate((qq) => { const gr = document.querySelector(qq + ' .grid.section-perfume-grid').getBoundingClientRect(); return gr.top + gr.height / 2; }, q);
    const before = await page.evaluate((qq) => Math.round(document.querySelector(qq + ' .grid.section-perfume-grid').scrollLeft), q);
    await swipe(page, cdp, 130, gy, 160); await page.waitForTimeout(900);
    const after = await page.evaluate((qq) => Math.round(document.querySelector(qq + ' .grid.section-perfume-grid').scrollLeft), q);
    log('  glass: one finger swipe moved the strip from ' + before + ' to ' + after);
    await shootEl('glass-2-after-swipe', q);
  }
  for (const [name, sel] of [['cats', '#cats'], ['notes', '#notes'], ['occasions', '#occ']]) {
    log('\n----- ' + name + ' -----');
    const info = await page.evaluate((q) => { const sct = document.querySelector(q); if (!sct) return null; const cards = Array.from(sct.querySelectorAll('.card:not([data-elan-clone])')).map((c) => { const r = c.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height), /url\(/.test(c.style.backgroundImage || '') || !!c.querySelector('.artbg[style*=url]')]; }); const sn = sct.querySelector('.strip-name'); const sr = sn && sn.getBoundingClientRect(), st = sct.querySelector('.strip'), str = st && st.getBoundingClientRect(); return { cards, name: sn ? { text: sn.textContent, color: getComputedStyle(sn).color, top: Math.round(sr.top), strip: str ? [Math.round(str.top), Math.round(str.bottom)] : null } : null, dots: sct.querySelectorAll('.elan-pager-dots').length }; }, sel);
    log('  ' + name + ': ' + JSON.stringify(info));
    if (name === 'notes' || name === 'occasions') {
      /* owner 2 Jan 2027: the name of the card ABOVE the strip (under the title), and a dot for each card under it, the lit one the card in the middle; and the formatting the owner saved for the name from the
         editor (colour, size, font) is what is drawn, read from his saved design rather than a number written here */
      const d = await page.evaluate(async ({ q, id }) => {
        const sct = document.querySelector(q), st = sct.querySelector('.strip').getBoundingClientRect(), nm = sct.querySelector('.strip-name'), nr = nm.getBoundingClientRect(), dots = Array.from(sct.querySelectorAll('.strip-dots .strip-dot')), cs = getComputedStyle(nm);
        let saved = null; try { const j = await (await fetch('/design/home.json', { cache: 'no-store' })).json(); const ed = j && j.edits || {}, key = 'sec:' + id + ':name', e = (ed.all && ed.all[key]) || ed[key]; saved = e && e.style || null; } catch (e) { saved = null; }
        const rgb = (h) => { const m = /^#?([0-9a-f]{6})$/i.exec(h || ''); if (!m) return null; const n = parseInt(m[1], 16); return 'rgb(' + (n >> 16) + ', ' + ((n >> 8) & 255) + ', ' + (n & 255) + ')'; };
        return { nameAbove: nr.bottom <= st.top + 1, name: nm.textContent, dots: dots.length, lit: dots.filter((x) => x.getAttribute('aria-current') === 'true').length, cards: sct.querySelectorAll('.strip .card:not([data-elan-clone])').length,
          saved: saved ? Object.keys(saved) : [], sizeOk: !saved || !saved.fontSize || cs.fontSize === saved.fontSize + 'px', colorOk: !saved || !saved.color || cs.color === rgb(saved.color), familyOk: !saved || !saved.fontFamily || cs.fontFamily.indexOf(saved.fontFamily) >= 0,
          drawn: { size: cs.fontSize, color: cs.color, family: cs.fontFamily.slice(0, 40) } };
      }, { q: sel, id: name === 'notes' ? 'notes' : 'occ' });
      check(d.nameAbove && d.name.length > 0 && d.dots === d.cards && d.lit === 1, name + ': the name is above the strip and there is a dot for each card under it with one lit ' + JSON.stringify(d));
      check(d.saved.length > 0 ? d.sizeOk && d.colorOk && d.familyOk : true, name + ': the name is drawn as the owner formatted it (' + (d.saved.length ? 'saved: ' + d.saved.join(',') : 'he saved no formatting for it') + ') ' + JSON.stringify({ saved: d.saved, drawn: d.drawn }));
    }
    if (info) await shootEl(name, sel);
  }

  /* How heavy is each of them to turn, on a phone slower than this runner? The CPU is slowed 4x and real finger swipes are made while every frame's length is written down (a frame longer than 50 ms is a stutter
     the finger feels). The strip of Notes is the yardstick (the owner finds it fast), so the numbers are read against it. Software drawing on a runner without a GPU is not a phone: only the comparison counts. */
  log('\n----- how heavy to turn (CPU 4x slower) -----');
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  const heavy = [];
  const targets = [['notes strip', '#notes .strip'], ['occasions strip', '#occ .strip'], ['focus', '[data-elan-group-box="g-32e02"] > .elan-car-track'], ['hero', '[data-elan-group-box="g-tyg7t"] > .elan-car-track'], ['center', '[data-elan-group-box="g-spgiq"] > .elan-car-track'], ['glass strip', '.elan-block.elan-glass .grid.section-perfume-grid']];
  for (const [label, sel] of targets) {
    const there = await page.evaluate((q) => { const e = document.querySelector(q); if (!e) return null; document.documentElement.style.scrollBehavior = 'auto'; const r = e.getBoundingClientRect(); scrollTo(0, r.top + scrollY - Math.max(90, (innerHeight - r.height) / 2)); return true; }, sel);
    if (!there) { log('  ' + label + ': not on the page'); continue; }
    await page.waitForTimeout(1500);
    const yy = await page.evaluate((q) => { const r = document.querySelector(q).getBoundingClientRect(); return r.top + Math.min(r.height / 2, 200); }, sel);
    await page.evaluate(() => { window.__fr = []; let last = performance.now(); const f = (t) => { window.__fr.push(t - last); last = t; window.__raf = requestAnimationFrame(f); }; window.__raf = requestAnimationFrame(f); });
    for (let k = 0; k < 4; k++) { await swipe(page, cdp, k % 2 ? 260 : 130, yy, k % 2 ? -120 : 120); await page.waitForTimeout(550); }
    const fr = await page.evaluate(() => { cancelAnimationFrame(window.__raf); return window.__fr.slice(2); });
    const sorted = fr.slice().sort((a, b) => a - b), at = (p) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] || 0);
    heavy.push({ label, frames: fr.length, p50: at(0.5), p95: at(0.95), worst: Math.round(sorted[sorted.length - 1] || 0), over50: fr.filter((x) => x > 50).length, over100: fr.filter((x) => x > 100).length });
    log('  ' + label + ': ' + JSON.stringify(heavy[heavy.length - 1]));
  }
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  if (errors.length) log('page errors: ' + errors.slice(0, 5).join(' | '));
  log(`requests that failed or answered 4xx/5xx: ${bad.length}${bad.length ? ' e.g. ' + bad.slice(0, 5).join(' | ') : ''}`);
  await ctx.close(); await browser.close();
  log(`\nReview finished: ${checks - fails} of ${checks} checks ok${fails ? ', ' + fails + ' FAILED' : ''}. It only reads the public site.`);
}

main().catch((e) => { console.error(e); process.exit(1); });
