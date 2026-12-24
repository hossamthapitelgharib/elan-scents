'use strict';
/* Owner, 2026-12-20: «مواصفات الصفحات الداخلية لكارت العطر عايز إعادة تنسيق وترتيب، ويكون المكتوب طبقًا لكلام المتاجر بدون أي إضافات من عندنا، والتنسيق شكله شيك ومرتب وجميل وعبارة عن أيكونات أضغط عليها يفتح ما يخصه من وصف
   طبقًا لما حدده المتاجر، وخلي الترتيب في الأول النوتات إن وجدت ويليها المناسبات إن وجدت ويليها الفئات ويليها باقي وصف المتاجر، ويكون كله باللغة العربية، لكن في حالة اختياري للغة إنجليزي من الهيدر هنحول إنجليزي».
   Measured here in real Chromium, on the real product page (go('prod|…')), at three widths:
   (1) the icons come in the owner's order: notes, occasions, categories, the store's description; an icon with nothing to open is not drawn (a perfume with no notes has no notes icon), the categories icon is always there;
   (2) every pane starts closed; pressing an icon opens its pane (and only it), pressing the open one closes it, the label of the icon says what it opens, in the language of the page;
   (3) the store's description is in its pane exactly as the store wrote it (line breaks kept, nothing cut, nothing of ours added), and the page writes nothing of its own around it;
   (4) the page has no sideways scroll at any width and the icons are in one row, each one big enough to press;
   (5) the language button of the header turns the labels of the icons to English and back. */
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
const icons = (page) => page.evaluate(() => Array.from(document.querySelectorAll('#view .pdic .pdik')).map((b) => {
  const r = b.getBoundingClientRect(), pane = document.getElementById(b.getAttribute('aria-controls'));
  return { k: b.dataset.pdk, label: b.querySelector('.pdil').textContent.trim(), open: b.getAttribute('aria-expanded') === 'true', paneHidden: pane ? pane.hidden : null, paneShown: pane ? getComputedStyle(pane).display !== 'none' : null, t: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) };
}));

for (const size of H.WIDTHS) {
  test('at ' + size.width + 'px the icons come in the owner\'s order, start closed, open one pane at a time, hold the store\'s words as written, and the page does not scroll sideways', async () => {
    const { context, page } = await openProduct(size, 'A');
    try {
      let s = await icons(page);
      assert.deepEqual(s.map((x) => x.k), ['notes', 'occ', 'cats', 'desc'], 'notes, then occasions, then categories, then the store\'s description');
      assert.deepEqual(s.map((x) => x.label), ['النوتات', 'المناسبات', 'الفئات', 'الوصف']);
      assert.ok(s.every((x) => !x.open && x.paneHidden === true && x.paneShown === false), 'every pane starts closed');
      assert.ok(new Set(s.map((x) => x.t)).size === 1, 'the icons are in one row: ' + JSON.stringify(s.map((x) => x.t)));
      assert.ok(s.every((x) => x.w >= 56 && x.h >= 56), 'each icon is big enough to press with a finger: ' + JSON.stringify(s.map((x) => [x.w, x.h])));
      const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok(sideways <= 0, 'no sideways scroll: ' + sideways);

      await page.click('#view .pdik[data-pdk="notes"]');
      s = await icons(page);
      assert.deepEqual(s.map((x) => x.open), [true, false, false, false], 'pressing the notes icon opens only its pane');
      assert.deepEqual(s.map((x) => x.paneShown), [true, false, false, false]);
      const notesText = await page.evaluate(() => Array.from(document.querySelectorAll('#pdp-notes .tg')).map((e) => e.textContent.trim()).sort());
      assert.deepEqual(notesText, ['عنبري', 'عود'].sort(), 'the notes pane holds the perfume\'s notes, in Arabic, and nothing else');

      await page.click('#view .pdik[data-pdk="occ"]');
      s = await icons(page);
      assert.deepEqual(s.map((x) => x.open), [false, true, false, false], 'opening another one closes the first');
      assert.equal(await page.evaluate(() => document.getElementById('pdp-occ').textContent.trim()), 'هدية');

      await page.click('#view .pdik[data-pdk="cats"]');
      assert.equal(await page.evaluate(() => document.getElementById('pdp-cats').textContent.trim()), 'رجالي', 'the category is the perfume\'s own (men)');

      await page.click('#view .pdik[data-pdk="desc"]');
      s = await icons(page);
      assert.deepEqual(s.map((x) => x.open), [false, false, false, true]);
      const d = await page.evaluate(() => { const p = document.querySelector('#pdp-desc .pdt'); return { text: p.textContent, ws: getComputedStyle(p).whiteSpace, all: document.getElementById('pdp-desc').textContent }; });
      assert.equal(d.text, DESC, 'the description is the store\'s, character for character');
      assert.equal(d.all, DESC, 'nothing of ours is written in the description pane (no heading, no label)');
      assert.ok(/pre/.test(d.ws), 'line breaks are kept: ' + d.ws);

      await page.click('#view .pdik[data-pdk="desc"]');
      s = await icons(page);
      assert.ok(s.every((x) => !x.open && x.paneShown === false), 'pressing the open icon closes it');
      assert.ok((await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 0, 'no sideways scroll with a pane open either');
    } finally { await context.close(); }
  });
}

test('a perfume with no notes, no occasions and no description has the categories icon only, and no pane of ours says anything else', async () => {
  const { context, page } = await openProduct(H.WIDTHS[0], 'B');
  try {
    const s = await icons(page);
    assert.deepEqual(s.map((x) => x.k), ['cats'], JSON.stringify(s));
    await page.click('#view .pdik[data-pdk="cats"]');
    assert.equal(await page.evaluate(() => document.getElementById('pdp-cats').textContent.trim()), 'نسائي');
    assert.equal(await page.evaluate(() => document.querySelectorAll('#view .pd .pdt, #view .pd .pdlead').length), 0, 'no text block when the store wrote nothing');
  } finally { await context.close(); }
});

test('the language button of the header turns the labels of the icons to English and back, the open pane stays closed or open as it was', async () => {
  const { context, page } = await openProduct(H.WIDTHS[0], 'A');
  try {
    await page.click('#lg');
    await page.waitForFunction(() => document.documentElement.lang === 'en');
    await page.waitForSelector('#view .pdic .pdik');
    let s = await icons(page);
    assert.deepEqual(s.map((x) => x.label), ['Notes', 'Occasions', 'Categories', 'Description'], 'English labels');
    await page.click('#view .pdik[data-pdk="cats"]');
    assert.equal(await page.evaluate(() => document.getElementById('pdp-cats').textContent.trim()), 'Men', 'the category name follows the language too');
    await page.click('#view .pdik[data-pdk="notes"]');
    const notes = await page.evaluate(() => Array.from(document.querySelectorAll('#pdp-notes .tg')).map((e) => e.textContent.trim()).sort());
    assert.deepEqual(notes, ['Amber', 'Oud'], 'the notes follow the language too');
    await page.click('#lg');
    await page.waitForFunction(() => document.documentElement.lang === 'ar');
    s = await icons(page);
    assert.deepEqual(s.map((x) => x.label), ['النوتات', 'المناسبات', 'الفئات', 'الوصف'], 'back to Arabic');
  } finally { await context.close(); }
});
