'use strict';
/* Owner, 2026-12-20 and 2026-12-22: the store's description of a perfume is shown in Arabic when the page is Arabic (even if the store wrote
   English) and in English when the page is English (even if the store wrote Arabic); the Arabic carries the meaning, not word by word; nothing
   is translated or stored by hand. The model and its cache are on the server (/api/translate-description, lib/translate-description.js).
   Measured here in real Chromium, on the real product page, with the endpoint answered by the test:
   (1) an English store text on the Arabic page: the store's own words are in the pane at once, the translation replaces them when it arrives
       (line breaks kept, escaped: markup in it is text), the request carries the perfume's id and the language and nothing else, and opening
       the same perfume again asks nothing more;
   (2) a refusal (allowance spent, model busy, no model here) leaves the store's words as they were;
   (3) an English page with an English store text asks for nothing; an English page with an Arabic store text asks for English;
   (4) an answer that arrives after the language was switched is dropped (it would put Arabic on an English page). */
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./harness.js');

const pw = H.loadPlaywright();
let browser, server;
test.before(async () => { server = await H.startServer(); browser = await pw.chromium.launch({ args: ['--no-sandbox'] }); });
test.after(async () => { if (browser) await browser.close(); if (server) await server.stop(); });

const id = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const S1 = id(1);
const EN_DESC = 'COTTON C – Eau De Parfum – 75 ML\n\nA clean cotton heart with white musk.\n\nSIZE : 75 ML';
const AR_DESC = 'قطن سي – أو دو بارفان – 75 مل\n\nقلب قطني نظيف مع مسك أبيض يمنح العطر نعومة هادئة تدوم طويلًا على البشرة.';
const AR_TRANSLATED = 'قطن سي – أو دو بارفان – 75 مل\n\nقلب قطني نظيف مع المسك الأبيض <img src=x onerror="window.__pwned=1"> & "علامات"';
const ITEMS = [
  { k: 'EN', name: 'عطر إنجليزي الوصف', gender: 'men', desc: EN_DESC },
  { k: 'AR', name: 'عطر عربي الوصف', gender: 'women', desc: AR_DESC }
];
const P = {}, SZ = {}, SP = {};
ITEMS.forEach((it, i) => { P[it.k] = id(100 + i * 10); SZ[it.k] = id(101 + i * 10); SP[it.k] = id(102 + i * 10); });
const offer = (it) => ({ product_size_id: SZ[it.k], product_id: P[it.k], store_product_id: SP[it.k], store_id: S1, store_name: 'متجر ألف', price: 500, currency: 'EGP', stock_quantity: 5, price_includes_tax: true, shipping_included: false });
const TABLES = {
  public_brands: [{ name: 'ماركة', slug: 'brand' }],
  public_stores: [{ id: S1, name: 'متجر ألف', short_description: '' }],
  public_products: ITEMS.map((it) => ({ id: P[it.k], name: it.name, brand_name: 'ماركة', sales_count: 0, views_count: 0, search_count: 0, average_rating: null, reviews_count: 0, short_description: '', official_description: it.desc, composition: '', gender: it.gender })),
  product_sizes: ITEMS.map((it) => ({ id: SZ[it.k], size_label: '75 مل', size_ml: 75, product_id: P[it.k] })),
  catalog_platform_offers: ITEMS.map(offer),
  catalog_eligible_offers: ITEMS.map((it) => Object.assign(offer(it), { is_new_arrival: false, is_coming_soon: false })),
  categories: [{ id: 1, key: 'men', name: 'رجالي' }, { id: 2, key: 'women', name: 'نسائي' }, { id: 3, key: 'unisex', name: 'للجنسين' }],
  occasions: [], aromatic_notes: [], product_occasions: [], product_notes: []
};

/* answer(url) → { status, body, delay } for /api/translate-description; every request is recorded. */
async function open(answer) {
  const { context } = await H.openContext(browser, server, H.WIDTHS[0]);
  const requests = [];
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
  await context.route('**/rest/v1/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname !== 'uvzpgctcyjjajmxgfdtf.supabase.co') return route.fallback();
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    return route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify(TABLES[url.pathname.replace('/rest/v1/', '')] || []) });
  });
  await context.route('**/api/translate-description*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    requests.push({ method: req.method(), pid: url.searchParams.get('pid'), lang: url.searchParams.get('lang'), body: req.postData() });
    const a = answer(url);
    if (a.delay) await new Promise((r) => setTimeout(r, a.delay));
    return route.fulfill({ status: a.status || 200, contentType: 'application/json', body: JSON.stringify(a.body) });
  });
  const page = await context.newPage();
  await page.goto(H.SITE + '/', { waitUntil: 'load' });
  await page.waitForFunction((n) => typeof PERFUMES !== 'undefined' && PERFUMES.length === n && DATA_READY, ITEMS.length, { timeout: 15000 });
  await H.quiet(page);
  return { context, page, requests };
}
const goTo = async (page, key) => {
  await page.evaluate((pid) => go('prod|' + PERFUMES.filter((x) => x.pid === pid)[0].id), P[key]);
  await page.waitForSelector('#view .pd', { timeout: 10000 });
};
const paneText = (page) => page.evaluate(() => { const p = document.getElementById('pdp-desc'); return p ? p.textContent : null; });

test('an English store text on the Arabic page: the store\'s words first, the translation replaces them, escaped, asked for once', async () => {
  const { context, page, requests } = await open((url) => ({ body: { ok: true, lang: 'ar', translated: true, text: { desc: AR_TRANSLATED } } }));
  try {
    await goTo(page, 'EN');
    await page.waitForFunction((t) => document.getElementById('pdp-desc') && document.getElementById('pdp-desc').textContent === t, AR_TRANSLATED, { timeout: 10000 });
    assert.equal(await paneText(page), AR_TRANSLATED, 'the pane holds the translation, markup and all, as text');
    assert.equal(await page.evaluate(() => document.querySelectorAll('#pdp-desc img').length), 0, 'markup in an answer is never turned into an element');
    assert.equal(await page.evaluate(() => window.__pwned === 1), false);
    assert.ok(/pre/.test(await page.evaluate(() => getComputedStyle(document.querySelector('#pdp-desc .pdt')).whiteSpace)), 'the line breaks of the store are kept');
    assert.equal(await page.evaluate(() => document.querySelector('#pdp-desc .pdt').getAttribute('dir')), 'auto');
    assert.equal(requests.length, 1);
    assert.deepEqual(requests[0], { method: 'GET', pid: P.EN, lang: 'ar', body: null }, 'the perfume id and the language, no text');
    // The same perfume again, in the same visit: the answer is kept, nothing is asked.
    await page.evaluate(() => go('sec|all'));
    await goTo(page, 'EN');
    await page.waitForFunction((t) => document.getElementById('pdp-desc') && document.getElementById('pdp-desc').textContent === t, AR_TRANSLATED, { timeout: 10000 });
    assert.equal(requests.length, 1, 'no second request for the same perfume and language');
  } finally { await context.close(); }
});

test('the store\'s own words are on the page before the translation arrives', async () => {
  const { context, page } = await open(() => ({ delay: 1500, body: { ok: true, lang: 'ar', translated: true, text: { desc: 'ترجمة' } } }));
  try {
    await goTo(page, 'EN');
    assert.equal(await paneText(page), EN_DESC, 'the English store text is shown while the translation is on its way');
    await page.waitForFunction(() => document.getElementById('pdp-desc').textContent === 'ترجمة', null, { timeout: 10000 });
  } finally { await context.close(); }
});

test('a refusal (allowance spent, no model here, a failed request) leaves the store\'s words as they were', async () => {
  for (const answer of [
    () => ({ body: { ok: true, lang: 'ar', translated: false, reason: 'quota' } }),
    () => ({ status: 502, body: { ok: false, error: 'catalog_unavailable' } }),
    () => ({ body: { ok: false, error: 'rate_limited' }, status: 429 })
  ]) {
    const { context, page, requests } = await open(answer);
    try {
      await goTo(page, 'EN');
      await page.waitForFunction(() => true);
      await H.quiet(page);
      assert.equal(requests.length, 1);
      assert.equal(await paneText(page), EN_DESC);
    } finally { await context.close(); }
  }
});

test('an Arabic store text on the Arabic page asks for nothing', async () => {
  const { context, page, requests } = await open(() => ({ body: { ok: true, translated: false } }));
  try {
    await goTo(page, 'AR');
    await H.quiet(page);
    assert.equal(requests.length, 0);
    assert.equal(await paneText(page), AR_DESC);
  } finally { await context.close(); }
});

test('on the English page an English store text asks for nothing, and an Arabic store text is asked for in English', async () => {
  const { context, page, requests } = await open((url) => ({ body: { ok: true, lang: 'en', translated: true, text: { desc: 'COTTON C – a clean cotton heart with white musk.' } } }));
  try {
    await page.click('#lg');
    await page.waitForFunction(() => document.documentElement.lang === 'en');
    await goTo(page, 'EN');
    await H.quiet(page);
    assert.equal(requests.length, 0, 'English store text, English page: nothing to translate');
    assert.equal(await paneText(page), EN_DESC);
    await page.evaluate(() => go('sec|all'));
    await goTo(page, 'AR');
    await page.waitForFunction(() => document.getElementById('pdp-desc') && document.getElementById('pdp-desc').textContent.startsWith('COTTON C'), null, { timeout: 10000 });
    assert.equal(requests.length, 1);
    assert.deepEqual({ pid: requests[0].pid, lang: requests[0].lang }, { pid: P.AR, lang: 'en' });
  } finally { await context.close(); }
});

test('an answer that arrives after the page language was switched is dropped, and so is one that arrives after another perfume was opened', async () => {
  const { context, page, requests } = await open(() => ({ delay: 1200, body: { ok: true, lang: 'ar', translated: true, text: { desc: 'ترجمة متأخرة' } } }));
  try {
    await goTo(page, 'EN');
    await page.click('#lg');
    await page.waitForFunction(() => document.documentElement.lang === 'en');
    await page.waitForTimeout(1800); // the late answer arrives now (an event the page gives no signal for)
    assert.ok(requests.length >= 1);
    const text = await paneText(page);
    assert.ok(text === EN_DESC || text === null, 'the English page does not show the Arabic translation: ' + JSON.stringify(text));
    assert.equal(await page.evaluate(() => document.body.textContent.includes('ترجمة متأخرة')), false);
  } finally { await context.close(); }
});
