'use strict';
/* Owner, 2026-12-12: «قيس المسافة بين سحر الخليج بين يديك والسهم البيضاوي وجعلها مقياسًا ثابتًا بين السهم وشريط العطور أسفله، ونفس الشيء لـ«وصل حديثًا»؛ والمسافة بين كارت ماستر بيسز وشريط العطور
   تطبّقها بين كارت «للجنسين» وشريطه وكارت المناسبات وشريطه». One «near» gap (--elan-near-gap, 10px: what Masterpieces has) between a title and its arrow, an arrow and its strip, and a card and the strip of perfumes
   under it. Built on a design of our own (a strip of perfumes after #intro, after Categories and after Occasions), so nothing depends on what the owner saved. */
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./harness.js');

const pw = H.loadPlaywright();
let browser, server;
test.before(async () => { server = await H.startServer(); browser = await pw.chromium.launch({ args: ['--no-sandbox'] }); });
test.after(async () => { if (browser) await browser.close(); if (server) await server.stop(); });

const id = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const S1 = id(1);
const ITEMS = [{ k: 'A', name: 'عطر ألف', gender: 'men' }, { k: 'B', name: 'عطر باء', gender: 'men' }, { k: 'C', name: 'عطر جيم', gender: 'women' }];
const P = {}, SZ = {}, SP = {};
ITEMS.forEach((it, i) => { P[it.k] = id(10 + i * 10); SZ[it.k] = id(11 + i * 10); SP[it.k] = id(12 + i * 10); });
const offer = (it) => ({ product_size_id: SZ[it.k], product_id: P[it.k], store_product_id: SP[it.k], store_id: S1, store_name: 'متجر ألف', price: 100, currency: 'EGP', stock_quantity: 5, price_includes_tax: true, price_includes_shipping: false });
const SECTIONS = ['x-p1', 'x-p2', 'x-p3'].map((ref, i) => ({ id: id(900 + i), element_id: ref, name: 'سيكشن ' + ref, selection_mode: 'manual', filters: {}, items: [SZ.A, SZ.B] }));
const TABLES = {
  public_brands: [{ name: 'ماركة', slug: 'brand' }],
  public_stores: [{ id: S1, name: 'متجر ألف', short_description: '' }],
  public_products: ITEMS.map((it) => ({ id: P[it.k], name: it.name, brand_name: 'ماركة', sales_count: 0, views_count: 0, search_count: 0, average_rating: null, reviews_count: 0, short_description: '', official_description: '', composition: '', gender: it.gender })),
  product_sizes: ITEMS.map((it) => ({ id: SZ[it.k], size_label: '100 مل', size_ml: 100, product_id: P[it.k] })),
  catalog_platform_offers: ITEMS.map(offer),
  catalog_eligible_offers: ITEMS.map((it) => Object.assign(offer(it), { is_new_arrival: it.k === 'A', is_coming_soon: false }))
};
const withCatalog = async (context) => {
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
  await context.route('**/rest/v1/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname !== 'uvzpgctcyjjajmxgfdtf.supabase.co') return route.fallback();
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const table = url.pathname.replace('/rest/v1/', '');
    let rows = TABLES[table] || [];
    if (table === 'editor_sections') { const ref = (url.searchParams.get('element_id') || '').replace(/^eq\./, ''); rows = SECTIONS.filter((s) => s.element_id === ref).map(({ id: i, name, selection_mode, filters }) => ({ id: i, name, selection_mode, filters })); }
    if (table === 'editor_section_items') { const sid = (url.searchParams.get('section_id') || '').replace(/^eq\./, ''); const s = SECTIONS.filter((x) => x.id === sid)[0]; rows = s ? s.items.map((p) => ({ product_size_id: p })) : []; }
    return route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify(rows) });
  });
};

const strip = (bid, ref) => ({ id: bid, type: 'smart', ref, kind: 'perfumes', layout: 'strip', per: 6 });
const DESIGN = () => ({ version: 1, blocks: [strip('x-pi', 'x-p1'), strip('x-pc', 'x-p2'), strip('x-po', 'x-p3')], order: ['brands', 'x-pi', 'offers', 'new', 'cats', 'x-pc', 'master', 'notes', 'occ', 'soon', 'x-po', 'stores'] });

async function openHome(size) {
  const { context } = await H.openContext(browser, server, size);
  await withCatalog(context);
  const page = await context.newPage();
  const errors = []; H.watchErrors(page, errors);
  await page.goto(H.SITE + '/', { waitUntil: 'load' });
  await page.waitForFunction(() => window.ElanDesignLayer && ElanDesignLayer.current() !== null && typeof PERFUMES !== 'undefined' && PERFUMES.length === 3 && DATA_READY, null, { timeout: 15000 });
  /* a perfume flagged for Masterpieces and one that is new, so those two sections show their strips */
  await page.evaluate(() => { PERFUMES.forEach((p) => { const b = platformEligibleOffer(p); if (b) b.flags = ['master', 'new']; }); });
  await page.evaluate((d) => ElanDesignLayer.set(d), DESIGN());
  await page.waitForFunction(() => document.querySelectorAll('.elan-pcards .card.pf').length >= 3 && document.querySelector('#master .strip .card.pf'), null, { timeout: 8000 });
  await H.quiet(page);
  return { context, page, errors };
}
const near = (a, b, why) => assert.ok(Math.abs(a - b) <= 1, why + ': ' + a + ' vs ' + b);

for (const size of H.WIDTHS) {
  test('at ' + size.width + 'px one near gap: title ↔ arrow ↔ strip («سحر الخليج» and «وصل حديثًا»), and the card ↔ the strip of perfumes under it (Masterpieces, «للجنسين», the occasions)', async () => {
    const { context, page, errors } = await openHome(size);
    try {
      const m = await page.evaluate(() => {
        const R = (e) => { if (!e) return null; const r = e.getBoundingClientRect(); return { t: r.top + scrollY, b: r.bottom + scrollY }; };
        const textBottom = (e) => { const rg = document.createRange(); rg.selectNodeContents(e); return rg.getBoundingClientRect().bottom + scrollY; };
        const q = (s, root) => (root || document).querySelector(s), pf = (blockId) => R(q('.elan-block[data-elan-id="' + blockId + '"] .card.pf'));
        const cards = Array.from(document.querySelectorAll('#cats .cb > .card'));
        return {
          near: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--elan-near-gap')),
          master: { card: R(q('#master .card.msel')), pf: R(q('#master .strip .card.pf')) },
          intro: { title: R(q('#intro .magic h2')), titleText: textBottom(q('#intro .magic h2')), arrow: R(q('#intro .sub')), pf: pf('x-pi') },
          fresh: { title: R(q('#new h3')), titleText: textBottom(q('#new h3')), arrow: R(q('#new .sub')), card: R(q('#new .strip .card')) },
          cats: { last: R(cards[cards.length - 1]), pf: pf('x-pc') },
          occ: { card: R(q('#occ .strip-dots')), pf: pf('x-po') },   // what the eye meets last under the occasions is the dots (under the cards, owner 31 Dec)
          shown: { soon: getComputedStyle(q('#soon')).display }
        };
      });
      assert.equal(m.near, 10, 'the near gap is what Masterpieces has: 10px');
      near(m.master.pf.t - m.master.card.b, m.near, 'Masterpieces card ↔ its strip');
      near(m.intro.arrow.t - m.intro.title.b, m.near, '«سحر الخليج بين يديك» ↔ its oval arrow');
      near(m.intro.pf.t - m.intro.arrow.b, m.near, 'the oval arrow ↔ the strip of perfumes under it');
      /* «وصل حديثًا» ↔ its arrow is «سحر الخليج» ↔ its arrow (owner, 14 Dec 2026): the h3 of a section carries an invisible 11px under its text that the h2 of #intro does not, so the two are compared from the TEXT of the title, not from the bottom of its box */
      near(m.fresh.arrow.t - m.fresh.titleText, m.intro.arrow.t - m.intro.titleText, '«وصل حديثًا» ↔ its oval arrow is «سحر الخليج بين يديك» ↔ its oval arrow (title text to arrow)');
      near(m.fresh.card.t - m.fresh.arrow.b, m.near, 'the oval arrow ↔ the strip under it');
      near(m.cats.pf.t - m.cats.last.b, m.near, 'the card «للجنسين» ↔ the strip of perfumes under it');
      assert.equal(m.shown.soon, 'none', 'the test page has no «قريبًا» section, so the occasions strip is followed straight by the strip of perfumes');
      near(m.occ.pf.t - m.occ.card.b, m.near, 'the dots under the occasions ↔ the strip of perfumes under it');
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });
}

/* The name of the card above the strip of Notes and of Occasions (owner, 14 Dec 2026: «المسافة بين عنوان السكاشن… وبين اسم الكارت كما هي المسافة بين سحر الخليج بين يديك والسهم»; under the cards from 31 Dec, back above on
   2 Jan 2027: «اجعلها فوق الكارت»): the arrow stands 11px under the TEXT of its title; the name's line is pulled up so that its letters (which start about 6px under the top of their 26px line: 3-9px by which
   letters the name has) stand there too, the cards are the usual near gap under the line, and the dots are 4px under the strip (the next section's title is the usual distance from the dots: section-titles measures that).
   Measured from the text of the title (range rect), not from the bottom of its box, which has the invisible 11px of h3:after under it; so a title the owner makes bigger carries its name with it. */
for (const size of H.WIDTHS) {
  test('at ' + size.width + 'px the name above the cards of Notes and of Occasions stands as far under the title\'s text as the arrow of «سحر الخليج بين يديك» does, the cards a near gap under it, and the dots 4px under the strip', async () => {
    const { context, page, errors } = await openHome(size);
    try {
      await page.evaluate(() => document.querySelectorAll('#main section.elan-nodata').forEach((s) => s.classList.remove('elan-nodata')));
      const m = await page.evaluate(() => {
        const textBottom = (e) => { const rg = document.createRange(); rg.selectNodeContents(e); return rg.getBoundingClientRect().bottom + scrollY; }, q = (s) => document.querySelector(s), top = (e) => e.getBoundingClientRect().top + scrollY, bottom = (e) => e.getBoundingClientRect().bottom + scrollY;
        return { arrow: top(q('#intro .sub')) - textBottom(q('#intro .magic h2')), ink: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--name-ink')), near: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--elan-near-gap')),
          names: ['notes', 'occ'].map((id) => ({ id, gap: top(q('#' + id + ' .strip-name')) - textBottom(q('#' + id + ' h3')), cards: top(q('#' + id + ' .strip .card:not([data-elan-clone])')) - bottom(q('#' + id + ' .strip-name')), dots: top(q('#' + id + ' .strip-dots')) - bottom(q('#' + id + ' .strip')), shown: q('#' + id).getBoundingClientRect().height > 0 })) };
      });
      assert.ok(m.arrow >= 8 && m.arrow <= 14, 'the arrow\'s distance from its title was read (' + m.arrow + 'px)');
      assert.equal(m.ink, 6, 'the blank above the letters of a name (the average of the names) is the one the stylesheet takes off the margin');
      for (const n of m.names) {
        assert.ok(n.shown, n.id + ' is on the page');
        assert.ok(Math.abs((n.gap + m.ink) - m.arrow) <= 3, 'the letters of the name under the title of ' + n.id + ' start as far under the text of the title as the arrow does: ' + JSON.stringify({ arrow: m.arrow, name: n }));
        near(n.cards, m.near, n.id + ': the cards under the name\'s line');
        near(n.dots, 4, n.id + ': the dots under the strip');
      }
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });
}
