'use strict';
/* Owner, 2026-11-21: the FRAME is the fixed thing and the picture (or video) adapts to it. A card or a banner keeps the size the page gives it (the same for every card of a kind), and the
   picture is resized, larger or smaller, to that width and height so it fills the whole frame: nothing is cut, no colour is made up behind it. A 9:16 picture in a 4:3 card fills the 4:3.
   Brand cards: the card is the picture alone, the name (editor only) and the «awaiting the stores» sentence are written on its foot, INSIDE it (owner, 14 Dec 2026: so the gap between two rows is the perfume cards' gap whatever the card's size), and the sentence is only written while no store catalog is linked.
   Real Chromium, made-up pictures. */
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./harness.js');

const pw = H.loadPlaywright();

let browser, server;
test.before(async () => { server = await H.startServer(); browser = await pw.chromium.launch({ args: ['--no-sandbox'] }); });
test.after(async () => { if (browser) await browser.close(); if (server) await server.stop(); });

async function visit(size) {
  const { context } = await H.openContext(browser, server, size);
  const errors = []; const page = await context.newPage(); H.watchErrors(page, errors);
  await page.goto(H.SITE + '/', { waitUntil: 'load' });
  await page.waitForSelector('#main section', { state: 'attached' });
  /* the saved design redraws the page once when it arrives: wait for that, so a picture swapped by a test is not thrown away by it */
  await page.waitForFunction(() => window.ElanDesignLayer && ElanDesignLayer.current() !== null, null, { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(400);
  /* a picture of any shape, drawn in the page (a data: address needs no network) */
  await page.evaluate(() => {
    window.__pic = (w, h) => { const k = document.createElement('canvas'); k.width = w; k.height = h; const x = k.getContext('2d'); x.fillStyle = '#3a5a8c'; x.fillRect(0, 0, w, h); x.strokeStyle = '#ffd400'; x.lineWidth = 6; x.strokeRect(3, 3, w - 6, h - 6); return k.toDataURL('image/png'); };
  });
  return { context, page, errors };
}
const settle = (page, ms) => page.waitForTimeout(ms || 300);

/* Since 22 Dec 2026 the cards of Categories, Occasions and Notes have no built-in picture (owner: «احذفها نهائي أنا مش نحتاجها»): a picture is what the owner gives a card, drawn as the card's own
   background filling the whole frame (100% 100%), and a card without one is its white base. These two put pictures of made-up shapes on cards the way the owner's choices reach the page (the saved design). */
async function servePictures(context, page, shapes) {
  for (const [w, h] of shapes) {
    const url = await page.evaluate(([a, b]) => __pic(a, b), [w, h]);
    const body = Buffer.from(url.split(',')[1], 'base64');
    await context.route('**/assets/pic-' + w + 'x' + h + '.png', (route) => route.fulfill({ status: 200, contentType: 'image/png', headers: { 'cache-control': 'public, max-age=3600' }, body }));
  }
}
const giveMedia = (page, sel, media, more) => page.evaluate(([q, list, extra]) => {
  const L = ElanDesignLayer, d = JSON.parse(JSON.stringify(L.current() || { version: 1 }));
  d.edits = d.edits || {}; d.edits.all = d.edits.all || {};
  Array.from(document.querySelectorAll(q)).slice(0, list.length).forEach((c, i) => { const id = L.elements().find((x) => x.el === c).id; d.edits.all[id] = Object.assign({ style: { media: list[i] } }, extra || {}); });
  L.set(d); L.applyEdits();   // the page is drawn again: the cards are new ones
}, [sel, media, more || null]);
/* a visitor's picture is asked for once its card is near the window (2026-12-20): bring the card to the middle and wait until its background is the picture */
async function drawn(page, sel, i, re) {
  await page.evaluate(([q, k]) => document.querySelectorAll(q)[k].scrollIntoView({ block: 'center', inline: 'center' }), [sel, i]);
  await page.waitForFunction(([q, k, src]) => new RegExp(src).test(getComputedStyle(document.querySelectorAll(q)[k]).backgroundImage), [sel, i, re], { timeout: 10000 });
}
const box = (r) => ({ w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10 });

for (const size of [H.WIDTHS[0], H.WIDTHS[2]]) {
  test('brand cards at ' + size.width + 'px: every card has the same frame whatever its picture\'s shape, the picture fills it, the sentence is on its foot inside it', async () => {
    const { context, page, errors } = await visit(size);
    try {
      await page.evaluate(() => {
        window.BR = ['AMOUAGE', 'ARMAF', 'ARABIYAT PRESTIGE', 'LATTAFA']; window.PERFUMES = []; window.DATA_READY = true; render();
        const pics = [__pic(600, 200), __pic(300, 300), __pic(200, 300)];
        document.querySelectorAll('#brands .card').forEach((c, i) => { if (pics[i]) c.style.backgroundImage = 'url("' + pics[i] + '")'; });
      });
      await settle(page);
      const cards = await page.evaluate(() => Array.from(document.querySelectorAll('#brands .card')).map((c) => {
        const r = c.getBoundingClientRect(), cap = c.querySelector('.bcap').getBoundingClientRect(), h4 = c.querySelector('h4').getBoundingClientRect(), cs = getComputedStyle(c), st = c.querySelector('.st'), sr = st && st.getBoundingClientRect();
        return { w: r.width, h: r.height, bgSize: cs.backgroundSize, bgRepeat: cs.backgroundRepeat, capInside: cap.top >= r.top - 0.5 && cap.bottom <= r.bottom + 0.5, stInside: !!sr && sr.width > 0 && sr.top >= r.top - 0.5 && sr.bottom <= r.bottom + 0.5 && sr.left >= r.left - 0.5 && sr.right <= r.right + 0.5, below: parseFloat(cs.marginBottom), h4W: h4.width, bgColor: cs.backgroundColor, sentence: (st || {}).textContent || '', shape: c.style.getPropertyValue('--cr') };
      }));
      assert.equal(cards.length, 4);
      cards.forEach((c, i) => {
        assert.ok(Math.abs(c.w - cards[0].w) < 1 && Math.abs(c.h - cards[0].h) < 1, 'every brand card has the same frame, whatever its picture: ' + JSON.stringify(cards.map(box)));
        assert.equal(c.shape, '', 'the frame does not take the picture\'s shape');
        assert.ok(c.capInside && c.stInside, 'the caption is on the foot of the card, inside it: it takes no room under the card, so the row gap is the perfume cards\' gap');
        assert.ok(c.below < 1, 'and the card keeps no margin for it: ' + c.below);
        assert.match(c.sentence, /بانتظار ربط كتالوج المتاجر/, 'while no store has linked its catalog, the sentence is written (on the card)');
        assert.ok(c.h4W <= 1.5, 'the brand name is not drawn for visitors (owner, 22 Nov 2026), it is still in the card: width ' + c.h4W);
        assert.equal(c.bgColor, 'rgb(255, 255, 255)', 'a brand card is a white card');
        if (i < 3) { assert.equal(c.bgSize, 'contain', 'a logo shows whole on its white card: never stretched (squeezed Armaf, Amouage, Maison Alhambra, Lattafa), never cut'); assert.equal(c.bgRepeat, 'no-repeat'); }
      });
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });
}

test('the «awaiting the stores\' catalogs» sentence is not written once a store catalog is linked, nor while the data is still loading', async () => {
  const { context, page } = await visit(H.WIDTHS[0]);
  try {
    const sentences = () => page.evaluate(() => Array.from(document.querySelectorAll('#brands .card .st')).length);
    await page.evaluate(() => { window.BR = ['AMOUAGE', 'ARMAF']; window.PERFUMES = []; window.DATA_READY = false; render(); });
    assert.equal(await sentences(), 0, 'nothing is claimed before the data has arrived');
    await page.evaluate(() => { window.DATA_READY = true; render(); });
    assert.equal(await sentences(), 2, 'the data has arrived and no store has linked a catalog: the sentence is true');
    await page.evaluate(() => { window.PERFUMES = [{ id: 'size-1', name: 'Test', brand: 'AMOUAGE' }]; render(); });
    assert.equal(await sentences(), 0, 'a catalog is linked: the sentence is gone');
    const gap = await page.evaluate(() => { const c = document.querySelector('#brands .card'); return parseFloat(getComputedStyle(c).marginBottom); });
    assert.ok(gap < 30, 'the name is not drawn for visitors, so no room is kept under the card for it: ' + gap);
  } finally { await context.close(); }
});

test('an art card keeps its frame whatever the picture put in it: a tall and a wide picture both fill the same frame (the card\'s own background at 100% 100%, nothing cut)', async () => {
  const { context, page } = await visit(H.WIDTHS[0]);
  try {
    await servePictures(context, page, [[400, 800], [900, 300]]);
    const sel = '#occ .card.art:not([data-elan-clone])';
    const frames = () => page.evaluate((q) => Array.from(document.querySelectorAll(q)).slice(0, 2).map((c) => { const r = c.getBoundingClientRect(); return { w: r.width, h: r.height }; }), sel);
    const before = await frames();
    await giveMedia(page, sel, ['/assets/pic-400x800.png', '/assets/pic-900x300.png']);
    await drawn(page, sel, 0, 'pic-400x800'); await drawn(page, sel, 1, 'pic-900x300');
    await settle(page);
    const got = await page.evaluate((q) => Array.from(document.querySelectorAll(q)).slice(0, 2).map((c) => {
      const r = c.getBoundingClientRect(), cs = getComputedStyle(c);
      return { w: r.width, h: r.height, size: cs.backgroundSize, repeat: cs.backgroundRepeat, shape: c.style.getPropertyValue('--cr'), imgs: c.querySelectorAll('img').length, marked: c.hasAttribute('data-no-media') };
    }), sel);
    got.forEach((g, i) => {
      assert.equal(g.size, '100% 100%', 'the picture is resized to the frame');
      assert.equal(g.repeat, 'no-repeat');
      assert.equal(g.shape, '', 'the frame does not take the picture\'s shape');
      assert.equal(g.imgs, 0, 'and there is no built-in <img> under it any more');
      assert.equal(g.marked, false, 'a card with a picture is not the white base');
      assert.ok(Math.abs(g.w - before[i].w) < 1 && Math.abs(g.h - before[i].h) < 1, 'the frame is the one the page gave it: ' + JSON.stringify([before[i], box(g)]));
    });
  } finally { await context.close(); }
});

test('the categories cards keep the frame the page (or the owner\'s saved sizes) gives them whatever the picture, and the masterpieces picture is resized to fill its frame', async () => {
  const { context, page } = await visit(H.WIDTHS[0]);
  try {
    await servePictures(context, page, [[300, 900]]);
    const frame = (sel) => page.evaluate((q) => { const c = document.querySelector(q); if (!c) return null; const r = c.getBoundingClientRect(); return { w: r.width, h: r.height }; }, sel);
    const catSel = '#cats .card.art';
    const before = await frame(catSel);
    if (before) {
      await giveMedia(page, catSel, ['/assets/pic-300x900.png']);   // a 1:3 picture
      await drawn(page, catSel, 0, 'pic-300x900');
      await settle(page);
      const after = await page.evaluate((q) => { const c = document.querySelector(q), r = c.getBoundingClientRect(), cs = getComputedStyle(c); return { w: r.width, h: r.height, size: cs.backgroundSize }; }, catSel);
      assert.ok(Math.abs(after.w - before.w) < 1 && Math.abs(after.h - before.h) < 1, 'the frame does not follow the picture: ' + JSON.stringify([before, box(after)]));
      assert.equal(after.size, '100% 100%', 'the tall picture is resized to fill the whole frame');
    }
    const master = await page.evaluate(() => { const ms = document.querySelector('.cb > .card.msel'); if (!ms) return null; const cs = getComputedStyle(ms); return { size: cs.backgroundSize, repeat: cs.backgroundRepeat }; });
    if (master) { assert.equal(master.size, '100% 100%'); assert.equal(master.repeat, 'no-repeat'); }
    assert.ok(before || master, 'at least one of the two kinds of card is on the page');
  } finally { await context.close(); }
});

test('product cards keep their own photo frame, and a banner keeps its own frame whatever its picture: the picture is resized to fill it', async () => {
  const { context, page } = await visit(H.WIDTHS[2]);
  try {
    await page.evaluate(() => {
      const pf = document.createElement('div'); pf.className = 'card pf'; pf.innerHTML = '<div class="pim"><img alt="" src="' + __pic(300, 300) + '"></div><div class="pbody"><h4>x</h4></div>';
      document.querySelector('#main').appendChild(pf);
      const b = document.createElement('div'); b.className = 'elan-block elan-banner'; b.style.backgroundImage = 'url("' + __pic(300, 120) + '")'; b.innerHTML = '<h3>t</h3><p>s</p>';
      document.querySelector('#main').insertBefore(b, document.querySelector('#occ'));
    });
    await settle(page);
    const read = () => page.evaluate(() => {
      const pf = document.querySelector('#main > .card.pf'), b = document.querySelector('#main > .elan-banner'), br = b.getBoundingClientRect(), cs = getComputedStyle(b);
      return { pfShape: pf.style.getPropertyValue('--cr'), pfFit: getComputedStyle(pf.querySelector('.pim img')).objectFit, w: br.width, h: br.height, bgs: cs.backgroundSize, rep: cs.backgroundRepeat, shape: b.style.getPropertyValue('--cr') };
    });
    const first = await read();
    assert.equal(first.pfShape, '', 'a product card is not touched'); assert.equal(first.pfFit, 'contain', 'and its photo is shown whole (owner 9 Dec 2026), see the test below');
    assert.equal(first.bgs, '100% 100%'); assert.equal(first.rep, 'no-repeat'); assert.equal(first.shape, '');
    await page.evaluate(() => { document.querySelector('#main > .elan-banner').style.backgroundImage = 'url("' + __pic(100, 400) + '")'; });
    await settle(page);
    const second = await read();
    assert.ok(Math.abs(second.w - first.w) < 1 && Math.abs(second.h - first.h) < 1, 'the banner\'s frame does not change with its picture: ' + JSON.stringify([box({ width: first.w, height: first.h }), box({ width: second.w, height: second.h })]));
  } finally { await context.close(); }
});

test('a perfume card shows its WHOLE picture whatever its shape (owner, 9 Dec 2026): a square, a wide and a tall picture are never cut, they sit centred on the frame\'s white', async () => {
  const { context, page } = await visit(H.WIDTHS[2]);
  try {
    const shapes = [[300, 300], [600, 200], [200, 300]];   // four in five store pictures are square; the frame is 541:674
    await page.evaluate((list) => {
      list.forEach((s, i) => {
        const pf = document.createElement('div'); pf.className = 'card pf'; pf.id = 'pfx' + i;
        pf.style.cssText = 'position:fixed;top:10px;left:' + (10 + i * 260) + 'px;z-index:99999;width:240px';
        pf.innerHTML = '<div class="pim"><img alt="" src="' + __pic(s[0], s[1]) + '"></div>';
        document.body.appendChild(pf);
      });
    }, shapes);
    await settle(page);
    // the frame's own pixels: __pic is blue with a yellow 6px rim all round, the frame behind it is white
    const sample = async (i) => {
      const png = (await page.locator('#pfx' + i + ' .pim').screenshot()).toString('base64');
      return page.evaluate(async ({ b64, cssW }) => {
        const im = new Image(); im.src = 'data:image/png;base64,' + b64; await im.decode();
        const c = document.createElement('canvas'); c.width = im.width; c.height = im.height; const x = (c.getContext('2d')); x.drawImage(im, 0, 0);
        const sc = im.width / cssW, at = (fx, fy) => Array.from(x.getImageData(Math.round(Math.min(im.width - 1, fx * sc)), Math.round(Math.min(im.height - 1, fy * sc)), 1, 1).data).slice(0, 3);
        const kind = (p) => (p[0] > 240 && p[1] > 240 && p[2] > 240) ? 'white' : (p[0] > 200 && p[1] > 170 && p[2] < 110) ? 'yellow' : (p[2] > 110 && p[0] < 110) ? 'blue' : 'other:' + p.join(',');
        const w = im.width / sc, h = im.height / sc;
        return { left: kind(at(1, h / 2)), top: kind(at(w / 2, 1.5)), centre: kind(at(w / 2, h / 2)) };
      }, { b64: png, cssW: 240 });
    };
    const square = await sample(0), wide = await sample(1), tall = await sample(2);
    // width-limited pictures (square, wide): the rim is on the frame's left edge (nothing cut off the sides) and the bands above/below are white
    assert.deepEqual(square, { left: 'yellow', top: 'white', centre: 'blue' }, 'a square picture: whole, bands above and below are the frame\'s white');
    assert.deepEqual(wide, { left: 'yellow', top: 'white', centre: 'blue' }, 'a wide picture: whole, bands above and below are white');
    // height-limited (tall): the rim is on the top edge and the bands are at the sides
    assert.deepEqual(tall, { left: 'white', top: 'yellow', centre: 'blue' }, 'a tall picture: whole, bands at the sides are white');
  } finally { await context.close(); }
});

test('a card the owner gave a size in the editor keeps the width AND the height he chose, and the picture is resized to fill it (never cut, no bars)', async () => {
  const { context, page } = await visit(H.WIDTHS[0]);
  try {
    await servePictures(context, page, [[400, 600]]);
    const sel = '#occ .card.art:not([data-elan-clone])';
    await page.evaluate(([q, media]) => {   // a design of its own, as before: the owner's saved sizes for this screen would otherwise decide the card's size
      const card = document.querySelector(q), entry = ElanDesignLayer.elements().find((e) => e.el === card);
      const edits = { all: {} }; edits.all[entry.id] = { w: 280, h: 280, style: { media } };
      ElanDesignLayer.set({ version: 1, edits }); ElanDesignLayer.applyEdits();
    }, [sel, '/assets/pic-400x600.png']);
    await drawn(page, sel, 0, 'pic-400x600');
    await settle(page, 500);
    const got = await page.evaluate((q) => {
      const card = document.querySelector(q), r = card.getBoundingClientRect(), cs = getComputedStyle(card);
      return { w: r.width, h: r.height, fit: card.hasAttribute('data-elan-fit'), size: cs.backgroundSize, ratio: card.style.getPropertyValue('aspect-ratio') };
    }, sel);
    assert.equal(got.fit, true);
    assert.ok(Math.abs(got.w - 280) < 1 && Math.abs(got.h - 280) < 1, 'the size he chose: ' + got.w + 'x' + got.h);
    assert.equal(got.size, '100% 100%'); assert.equal(got.ratio, '', 'the frame does not take the picture\'s shape');
  } finally { await context.close(); }
});

test('while the page is being edited the brand names show on the foot of their cards, inside them, and take no room under them (the editor marks the page <html class="elan-editing">)', async () => {
  const { context, page } = await visit(H.WIDTHS[0]);
  try {
    await page.evaluate(() => { window.BR = ['AMOUAGE', 'ARMAF']; window.PERFUMES = [{ id: 'size-1', name: 'Test', brand: 'AMOUAGE' }]; window.DATA_READY = true; render(); });
    const name = () => page.evaluate(() => { const c = document.querySelector('#brands .card'), h = c.querySelector('h4').getBoundingClientRect(), r = c.getBoundingClientRect(); return { w: h.width, h: h.height, inside: h.top >= r.top - 0.5 && h.bottom <= r.bottom + 0.5, gap: parseFloat(getComputedStyle(c).marginBottom), row: parseFloat(getComputedStyle(c.parentElement).rowGap) || 0, text: c.querySelector('h4').textContent }; });
    const cg = await page.evaluate(() => { const p = document.createElement('div'); p.style.cssText = 'position:absolute;visibility:hidden;width:var(--cg)'; document.body.appendChild(p); const w = p.getBoundingClientRect().width; p.remove(); return w; });
    const visitor = await name();
    assert.ok(visitor.w <= 1.5 && visitor.text === 'AMOUAGE', 'a visitor sees no name, and the name is still there: ' + JSON.stringify(visitor));
    assert.ok(visitor.gap < 1, 'no room is kept under the card for a name that is not drawn: ' + visitor.gap);
    await page.evaluate(() => document.documentElement.classList.add('elan-editing'));
    const editor = await name();
    assert.ok(editor.w > 30 && editor.inside, 'the editor shows the name on the foot of the card, inside it: ' + JSON.stringify(editor));
    /* owner, 14 Dec 2026: the gap between two rows of brand cards is the perfume cards\' gap, in the editor too, so a name must not push the next row down */
    assert.ok(editor.gap < 1 && Math.abs(editor.row - cg) <= 1, 'and it takes no room under the card, the row gap stays the perfume cards\' gap (' + cg.toFixed(1) + '): ' + JSON.stringify(editor));
  } finally { await context.close(); }
});

for (const size of [H.WIDTHS[0], H.WIDTHS[2]]) {
  test('at ' + size.width + 'px each of the three category cards and the Masterpieces card is drawn at the size the saved design gives it (the owner sets them in the editor), the category cards carry no writing, and the Masterpieces arrow is under its title', async () => {
    const { context, page } = await visit(size);
    try {
      const got = await page.evaluate(() => {
        const rect = (e) => { const r = e.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), top: r.top + scrollY }; };
        const cats = Array.from(document.querySelectorAll('#cats .card.art')), master = document.querySelector('#master .card.msel');
        /* the size the saved design file gives each of the four at this screen width (null when the owner left it free) */
        const device = innerWidth >= 1024 ? 'desktop' : 'mobile', edits = ((ElanDesignLayer.current() || {}).edits || {})[device] || {};
        const saved = (el) => { const hit = ElanDesignLayer.elements().find((x) => x.el === el), e = hit && edits[hit.id]; return e && e.w && e.h ? { w: e.w, h: e.h } : null; };
        const h3 = document.querySelector('#master > h3'), sub = document.querySelector('#master > .sub');
        return {
          cats: cats.map(rect), master: master ? rect(master) : null, savedCats: cats.map(saved), savedMaster: master ? saved(master) : null,
          ink: cats.map((c) => Array.from(c.querySelectorAll('h4, small, .st')).filter((t) => t.getBoundingClientRect().width > 2).length),
          fade: cats.map((c) => getComputedStyle(c, '::after').display),
          subInCard: !!document.querySelector('#master .cb > .sub'),
          subShown: !!sub && getComputedStyle(sub).display !== 'none', subTop: sub ? sub.getBoundingClientRect().top + scrollY : null, h3Top: h3 ? h3.getBoundingClientRect().top + scrollY : null, cardTop: master ? master.getBoundingClientRect().top + scrollY : null,
          order: sub && h3 && master ? [!!(h3.compareDocumentPosition(sub) & Node.DOCUMENT_POSITION_FOLLOWING), !!(sub.compareDocumentPosition(master) & Node.DOCUMENT_POSITION_FOLLOWING)] : null
        };
      });
      assert.equal(got.cats.length, 3); assert.ok(got.master, 'the Masterpieces card is on the page');
      /* Not «all four equal»: the owner changes these in the editor and saves (22 Nov: the three categories to a square, Masterpieces not yet) and a test must not turn his choice into a red main.
         What must hold is that the page draws every card at exactly the size the design file gives it. */
      [[got.cats[0], got.savedCats[0]], [got.cats[1], got.savedCats[1]], [got.cats[2], got.savedCats[2]], [got.master, got.savedMaster]].forEach(([drawn, want], i) => {
        if (want) assert.ok(Math.abs(drawn.w - want.w) <= 1 && Math.abs(drawn.h - want.h) <= 1, 'card ' + i + ' is drawn at ' + drawn.w + 'x' + drawn.h + ' but the saved design says ' + want.w + 'x' + want.h);
      });
      assert.deepEqual(got.ink, [0, 0, 0], 'no name, no line of words, no «استعرض المجموعة» is drawn on a category card');
      assert.deepEqual(got.fade, ['none', 'none', 'none'], 'and no dark fade over the picture');
      assert.equal(got.subInCard, false, 'the arrow is not under the Masterpieces card');
      /* owner, 6 Dec 2026: «delete the arrow and the oval under Masterpieces»: it is not drawn at all (the title and the card are 10px apart; section-titles.chromium.js measures that) */
      assert.ok(!got.subShown, 'and it is not shown under the title either');
      assert.ok(got.h3Top < got.cardTop, 'the title is above the card');
    } finally { await context.close(); }
  });
}

test('a banner with nothing in it yet (no words, no picture, no video) is not shown to visitors', async () => {
  const { context, page } = await visit(H.WIDTHS[0]);
  try {
    const got = await page.evaluate(() => {
      const d = ElanDesignLayer.current() || { version: 1 };
      const order = (d.order && d.order.length ? d.order : ['brands', 'offers', 'new', 'cats', 'master']).filter((x) => x !== 'x-empty1');
      order.splice(1, 0, 'x-empty1');
      ElanDesignLayer.set(Object.assign({}, d, { version: 1, blocks: (d.blocks || []).concat([{ id: 'x-empty1', type: 'banner', style: { align: 'center', size: 'md' } }]), order }));
      const b = document.querySelector('[data-elan-id="x-empty1"]');
      return b ? { cls: b.className, display: getComputedStyle(b).display } : null;
    });
    assert.ok(got, 'the empty banner is in the page');
    assert.match(got.cls, /elan-empty\b/); assert.equal(got.display, 'none');
  } finally { await context.close(); }
});

test('a card whose picture the owner deleted in the editor is a white base: not the old default picture again (Masterpieces draws its picture as its own background); a picture added later shows alone', async () => {
  /* Owner, 2026-11-23: deleting the picture of an element to upload another one showed the very old picture again, and it only went away once the new one was there. For a card that has
     an .artbg the existing rule hides it; Masterpieces has none (its default picture is a CSS background), so the card carries data-no-media and style.css draws the white base. */
  const { context, page } = await visit(H.WIDTHS[2]);
  try {
    const got = await page.evaluate(async () => {
      const L = ElanDesignLayer, original = JSON.parse(JSON.stringify(L.current() || { version: 1 }));
      /* a new design redraws the page, so the card is looked up again after each one */
      const card = () => document.querySelector('#master .card.msel'), id = L.elements().find((x) => x.el === card()).id;
      const bg = () => getComputedStyle(card()).backgroundImage;
      const design = (edit) => { const d = JSON.parse(JSON.stringify(original)); d.edits = d.edits || {}; d.edits.all = d.edits.all || {}; if (edit) d.edits.all[id] = edit; else delete d.edits.all[id]; L.set(d); L.applyEdits(); };
      design(null); const own = bg();
      design({ noMedia: true }); const deleted = { bg: bg(), flag: card().getAttribute('data-no-media') };
      /* a visitor's picture is drawn once its card is near the window (design-layer.js, 2026-12-20), a moment after it is painted: until then the card is the white base, never the old default picture */
      design({ style: { media: '/assets/new-one.webp' } }); const firstLook = bg(), flag = card().getAttribute('data-no-media'); card().scrollIntoView({ block: 'center' });   // (a card far from the window is not asked for yet)
      const seen = [firstLook]; for (let i = 0; i < 60 && !/new-one\.webp/.test(bg()); i++) { await new Promise((r) => setTimeout(r, 50)); seen.push(bg()); }
      const added = { bg: bg(), flag, firstLook, seen };
      design(null); const back = bg();
      return { own, deleted, added, back };
    });
    assert.notEqual(got.own, 'none', 'Masterpieces has a picture of its own to begin with');
    assert.equal(got.deleted.flag, '1', 'a card with its picture deleted is marked');
    assert.equal(got.deleted.bg, 'none', 'and draws its white base, not the old default picture');
    assert.match(got.added.bg, /new-one\.webp/, 'a picture added later is the only one drawn');
    assert.ok(got.added.seen.every((v) => !/masterpieces\.webp/.test(v)), 'and the old default picture is never drawn while it comes: ' + JSON.stringify(got.added.seen.slice(0, 4)));
    assert.equal(got.added.flag, null, 'and the card is no longer marked');
    assert.equal(got.back, got.own, 'removing the edit brings the original back');
  } finally { await context.close(); }
});

test('a category card whose picture is deleted and replaced never shows an old picture: white while the new one loads, then the new one alone (the picture is the card\'s background, which a browser draws only once it has loaded)', async () => {
  /* Owner, 2026-11-23: deleting the picture of a category card (white base, correct) and uploading another one showed the very first picture of the card again, then the new one came over it.
     Since 2026-12-22 the card has no built-in picture, so the «old picture» is the owner's own earlier one: after deleting it the card is white, and while the replacement is on its way no other
     picture may be drawn, nor an <img> with the old one. */
  const { context, page } = await visit(H.WIDTHS[0]);
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  await context.route('**/assets/first-one.png', (route) => route.fulfill({ status: 200, contentType: 'image/png', headers: { 'cache-control': 'public, max-age=3600' }, body: PNG }));
  await context.route('**/assets/slow-new.png', async (route) => { await new Promise((r) => setTimeout(r, 1800)); await route.fulfill({ status: 200, contentType: 'image/png', headers: { 'cache-control': 'public, max-age=3600' }, body: PNG }); });   // cacheable, so the repaint below finds it already here
  try {
    await page.evaluate(() => document.querySelector('#cats').scrollIntoView());
    await page.waitForTimeout(500);
    const ids = await page.evaluate(() => ElanDesignLayer.elements().filter((e) => e.el.matches('#cats .card.art')).map((e) => e.id));
    assert.equal(ids.length, 3, 'the three category cards');
    for (const id of ids) {
      /* what is on screen in the card: its background picture and every <img> that is drawn */
      const look = () => page.evaluate((id) => {
        const e = ElanDesignLayer.elements().find((x) => x.id === id), cs = getComputedStyle(e.el);
        return { bg: cs.backgroundImage, marked: e.el.getAttribute('data-no-media'), imgs: Array.from(e.el.querySelectorAll('img')).filter((n) => getComputedStyle(n).display !== 'none' && getComputedStyle(n).visibility !== 'hidden').length };
      }, id);
      const design = (edit) => page.evaluate(([id, edit]) => { const L = ElanDesignLayer, d = JSON.parse(JSON.stringify(L.current() || { version: 1 })); d.edits = d.edits || {}; d.edits.all = d.edits.all || {}; if (edit) d.edits.all[id] = edit; else delete d.edits.all[id]; L.set(d); L.applyEdits(); }, [id, edit]);
      const near = () => page.evaluate((id) => ElanDesignLayer.elements().find((x) => x.id === id).el.scrollIntoView({ block: 'center', inline: 'center' }), id);
      const until = (re) => page.waitForFunction(([id, src]) => new RegExp(src).test(getComputedStyle(ElanDesignLayer.elements().find((x) => x.id === id).el).backgroundImage), [id, re], { timeout: 8000 });
      await design(null);
      let now = await look();
      assert.equal(now.bg, 'none', id + ': a card nobody gave a picture is its white base (there is no built-in picture)'); assert.equal(now.marked, '1'); assert.equal(now.imgs, 0);
      await design({ style: { media: '/assets/first-one.png' } }); await near(); await until('first-one');
      now = await look(); assert.equal(now.marked, null, id + ': with a picture the card is no longer marked as the white base');
      await design({ noMedia: true });
      now = await look(); assert.equal(now.bg, 'none', id + ': deleted = a white card, no picture drawn'); assert.equal(now.marked, '1'); assert.equal(now.imgs, 0);
      await design({ style: { media: '/assets/slow-new.png' } }); await near();
      for (const wait of [30, 300, 600]) {
        await page.waitForTimeout(wait);
        now = await look();
        assert.ok(!/first-one/.test(now.bg) && now.imgs === 0, id + ': ' + wait + 'ms after the new picture was chosen (it is still loading) the old one is not drawn: ' + JSON.stringify(now));
      }
      await until('slow-new');
      now = await look(); assert.ok(/slow-new/.test(now.bg) && !/first-one/.test(now.bg), id + ': once it has loaded the new picture is drawn, alone');
      /* the page repaints for any edit (a size, a text, a window resize): a picture that is already loaded must not blink out and back */
      await page.evaluate(() => ElanDesignLayer.applyEdits());
      now = await look(); assert.ok(/slow-new/.test(now.bg), id + ': a repaint keeps the picture on screen (no blank frame)');
      await design(null);
    }
  } finally { await context.close(); }
});

/* Owner, 2026-12-06: «the pictures on the notes and occasions cards are much darker than the originals, there was a fog on them». The fade that made the name readable sat over the picture; with a white picture in a card the bottom corner must stay white. */
test('the notes and occasions cards show their picture as uploaded: no fade over it, on the home page and on the page of the section, and the name stays', async () => {
  const { context, page } = await visit(H.WIDTHS[0]);
  try {
    for (const id of ['occ', 'notes']) {
      const out = await page.evaluate(async (sec) => {
        const card = document.querySelector('#' + sec + ' .card.art');
        if (!card) return { missing: true };
        card.scrollIntoView({ block: 'center' });
        const bg = card.querySelector('.artbg'); let img = bg.querySelector('img');
        if (!img) { bg.innerHTML = '<img alt="">'; img = bg.querySelector('img'); }
        img.loading = 'eager'; img.removeAttribute('srcset');
        const k = document.createElement('canvas'); k.width = 200; k.height = 200; const x = k.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, 200, 200);
        img.src = k.toDataURL('image/png'); await img.decode().catch(() => {});
        return { after: getComputedStyle(card, '::after').display, name: card.querySelector('h4') && card.querySelector('h4').textContent.length > 0 };
      }, id);
      assert.ok(!out.missing, id + ' has an art card');
      assert.equal(out.after, 'none', id + ': nothing is drawn over the picture');
      assert.ok(out.name, id + ': the name stays');
      const handle = await page.$('#' + id + ' .card.art');
      await handle.scrollIntoViewIfNeeded();
      const png = await handle.screenshot();
      const px = await page.evaluate(async (b64) => {
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)); const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
        const cv = document.createElement('canvas'); cv.width = bmp.width; cv.height = bmp.height; const c = cv.getContext('2d'); c.drawImage(bmp, 0, 0);
        const at = (xx, yy) => { const d = c.getImageData(xx, yy, 1, 1).data; return (d[0] + d[1] + d[2]) / 3; };
        const w = bmp.width, h = bmp.height;
        return [at(10, h - 10), at(w - 10, h - 10), at(w / 2, 10)];
      }, png.toString('base64'));
      assert.ok(Math.max(px[0], px[1]) >= 240, id + ': a white picture is still white at the bottom of its card (a fade would make it about 70): ' + px.join(', '));
    }
  } finally { await context.close(); }
});
