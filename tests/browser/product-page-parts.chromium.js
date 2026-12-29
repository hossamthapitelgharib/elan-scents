'use strict';
/* Owner, 2026-12-20 (what the page holds and in which order) and 2026-12-28 («انت عامل ٣ زراير… أنا مش عايز أزرار، لكن المتاح من كتالوج المتاجر يظهر بطريقة شيك وعصرية وبسيطة وبنفس الترتيب»: no buttons, the same parts in the same order, all in sight).
   Measured here in real Chromium, on the real product page (go('prod|…')), at three widths:
   (1) the parts come in the owner's order, one under the other: notes, occasions, categories, the store's description; a part with nothing in it is not drawn (a perfume with no notes has no notes part), the categories part is always there;
   (2) nothing has to be pressed: every part is open and in sight at once, and there is no button, no toggle and no hidden pane on the page for them;
   (3) the store's description is in its pane exactly as the store wrote it (line breaks kept, nothing cut, nothing of ours inside it: the small heading of the part is outside the pane);
   (4) the page has no sideways scroll at any width;
   (5) the language button of the header turns the words of the parts to English and back. */
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./harness.js');

const pw = H.loadPlaywright();
let browser, server;
test.before(async () => { server = await H.startServer(); browser = await pw.chromium.launch({ args: ['--no-sandbox'] }); });
test.after(async () => { if (browser) await browser.close(); if (server) await server.stop(); });

const id = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const S1 = id(1);
const DESC = 'COTTON C – Eau De Parfum – 75 ML\n━━━━━━━━\nA clean cotton heart with white musk.\n\nSIZE : 75 ML';
const ITEMS = [
  { k: 'A', name: 'عطر كامل', gender: 'men', desc: DESC, notes: ['amber', 'oud'], occs: ['gift'] },
  { k: 'B', name: 'عطر بسيط', gender: 'women', desc: '', notes: [], occs: [] }
];
const P = {}, SZ = {}, SP = {};
ITEMS.forEach((it, i) => { P[it.k] = id(100 + i * 10); SZ[it.k] = id(101 + i * 10); SP[it.k] = id(102 + i * 10); });
const offer = (it) => ({ product_size_id: SZ[it.k], product_id: P[it.k], store_product_id: SP[it.k], store_id: S1, store_name: 'متجر ألف', price: 500, currency: 'EGP', stock_quantity: 5, price_includes_tax: true, price_includes_shipping: false });
const TABLES = {
  public_brands: [{ name: 'ماركة', slug: 'brand' }],
  public_stores: [{ id: S1, name: 'متجر ألف', short_description: '' }],
  public_products: ITEMS.map((it) => ({ id: P[it.k], name: it.name, brand_name: 'ماركة', sales_count: 0, views_count: 0, search_count: 0, average_rating: null, reviews_count: 0, short_description: '', official_description: it.desc, composition: '', gender: it.gender })),
  product_sizes: ITEMS.map((it) => ({ id: SZ[it.k], size_label: '75 مل', size_ml: 75, product_id: P[it.k] })),
  catalog_platform_offers: ITEMS.map(offer),
  catalog_eligible_offers: ITEMS.map((it) => Object.assign(offer(it), { is_new_arrival: false, is_coming_soon: false })),
  categories: [{ id: 1, key: 'men', name: 'رجالي' }, { id: 2, key: 'women', name: 'نسائي' }, { id: 3, key: 'unisex', name: 'للجنسين' }],
  occasions: [{ id: 11, key: 'gift', name: 'هدية' }, { id: 12, key: 'work', name: 'عمل' }],
  aromatic_notes: [{ id: 21, key: 'amber', name: 'عنبري' }, { id: 22, key: 'oud', name: 'عود' }, { id: 23, key: 'citrus', name: 'حمضي' }],
  product_occasions: [{ product_id: P.A, occasion_id: 11 }],
  product_notes: [{ product_id: P.A, note_id: 21 }, { product_id: P.A, note_id: 22 }]
};
const withCatalog = async (context) => {
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
  await context.route('**/rest/v1/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname !== 'uvzpgctcyjjajmxgfdtf.supabase.co') return route.fallback();
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    return route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify(TABLES[url.pathname.replace('/rest/v1/', '')] || []) });
  });
};

async function openProduct(size, key) {
  const { context } = await H.openContext(browser, server, size);
  await withCatalog(context);
  const page = await context.newPage();
  await page.goto(H.SITE + '/', { waitUntil: 'load' });
  await page.waitForFunction((n) => typeof PERFUMES !== 'undefined' && PERFUMES.length === n && DATA_READY, ITEMS.length, { timeout: 15000 });
  await H.quiet(page);
  await page.evaluate((g) => go('prod|' + PERFUMES.filter((x) => x.gender === g)[0].id), key === 'A' ? 'men' : 'women');
  await page.waitForSelector('#view .pd', { timeout: 10000 });
  await H.quiet(page);
  return { context, page };
}
const parts = (page) => page.evaluate(() => Array.from(document.querySelectorAll('#view .pdx .pds')).map((sec) => {
  const r = sec.getBoundingClientRect(), pane = sec.querySelector('.pdpane');
  return { k: sec.id.replace('pds-', ''), label: sec.querySelector('.pdsh span:last-child').textContent.trim(), shown: r.height > 40 && getComputedStyle(pane).display !== 'none' && !pane.hidden, t: Math.round(r.top), w: Math.round(r.width) };
}));
const noControls = (page) => page.evaluate(() => document.querySelectorAll('#view .pdx button, #view .pdx [data-pdk], #view .pdx [aria-expanded], #view .pdx [hidden], #view .pdic').length);

for (const size of H.WIDTHS) {
  test('at ' + size.width + 'px the parts are in the owner\'s order, all in sight with nothing to press, hold the store\'s words as written, and the page does not scroll sideways', async () => {
    const { context, page } = await openProduct(size, 'A');
    try {
      const s = await parts(page);
      assert.deepEqual(s.map((x) => x.k), ['notes', 'occ', 'cats', 'desc'], 'notes, then occasions, then categories, then the store\'s description');
      assert.deepEqual(s.map((x) => x.label), ['العائلة العطرية', 'المناسبات', 'الفئات', 'الوصف']);
      assert.ok(s.every((x) => x.shown), 'every part is in sight without pressing anything: ' + JSON.stringify(s));
      assert.ok(s.every((x, i) => i === 0 || x.t > s[i - 1].t), 'one under the other, in that order: ' + JSON.stringify(s.map((x) => x.t)));
      assert.equal(await noControls(page), 0, 'no button, no toggle, no hidden pane for the parts');
      const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok(sideways <= 0, 'no sideways scroll: ' + sideways);

      const notesText = await page.evaluate(() => Array.from(document.querySelectorAll('#pdp-notes .tg')).map((e) => e.textContent.trim()).sort());
      assert.deepEqual(notesText, ['عنبري', 'عود'].sort(), 'the notes part holds the perfume\'s notes, in Arabic, and nothing else');
      assert.equal(await page.evaluate(() => document.getElementById('pdp-occ').textContent.trim()), 'هدية');
      assert.equal(await page.evaluate(() => document.getElementById('pdp-cats').textContent.trim()), 'رجالي', 'the category is the perfume\'s own (men)');
      const tags = await page.evaluate(() => { const e = document.querySelector('#pdp-notes .tg'), c = getComputedStyle(e); return { h: Math.round(e.getBoundingClientRect().height), fs: parseFloat(c.fontSize), radius: c.borderTopLeftRadius }; });
      assert.ok(tags.fs >= 13 && tags.h >= 28, 'a tag is easy to read: ' + JSON.stringify(tags));

      const d = await page.evaluate(() => { const p = document.querySelector('#pdp-desc .pdt'); return { text: p.textContent, ws: getComputedStyle(p).whiteSpace, all: document.getElementById('pdp-desc').textContent, size: parseFloat(getComputedStyle(p).fontSize) }; });
      assert.equal(d.text, DESC, 'the description is the store\'s, character for character');
      assert.equal(d.all, DESC, 'nothing of ours is written inside the description pane (the heading of the part is outside it)');
      assert.ok(/pre/.test(d.ws), 'line breaks are kept: ' + d.ws);
      assert.ok(d.size >= 14, 'the store\'s words are easy to read: ' + d.size);
    } finally { await context.close(); }
  });
}

test('a perfume with no notes, no occasions and no description has the categories part only, and nothing of ours says anything else', async () => {
  const { context, page } = await openProduct(H.WIDTHS[0], 'B');
  try {
    const s = await parts(page);
    assert.deepEqual(s.map((x) => x.k), ['cats'], JSON.stringify(s));
    assert.ok(s[0].shown);
    assert.equal(await page.evaluate(() => document.getElementById('pdp-cats').textContent.trim()), 'نسائي');
    assert.equal(await page.evaluate(() => document.querySelectorAll('#view .pd .pdt, #view .pd .pdlead').length), 0, 'no text block when the store wrote nothing');
  } finally { await context.close(); }
});

test('the language button of the header turns the words of the parts to English and back', async () => {
  const { context, page } = await openProduct(H.WIDTHS[0], 'A');
  try {
    await page.click('#lg');
    await page.waitForFunction(() => document.documentElement.lang === 'en');
    await page.waitForSelector('#view .pdx .pds');
    let s = await parts(page);
    assert.deepEqual(s.map((x) => x.label), ['Fragrance family', 'Occasions', 'Categories', 'Description'], 'English labels');
    assert.equal(await page.evaluate(() => document.getElementById('pdp-cats').textContent.trim()), 'Men', 'the category name follows the language too');
    const notes = await page.evaluate(() => Array.from(document.querySelectorAll('#pdp-notes .tg')).map((e) => e.textContent.trim()).sort());
    assert.deepEqual(notes, ['Amber', 'Oud'], 'the notes follow the language too');
    assert.ok((await parts(page)).every((x) => x.shown), 'all in sight on the English page as well');
    await page.click('#lg');
    await page.waitForFunction(() => document.documentElement.lang === 'ar');
    s = await parts(page);
    assert.deepEqual(s.map((x) => x.label), ['العائلة العطرية', 'المناسبات', 'الفئات', 'الوصف'], 'back to Arabic');
  } finally { await context.close(); }
});
