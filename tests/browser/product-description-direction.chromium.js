'use strict';
/* Owner, 2026-12-28 (four phone screenshots of Armaf, Reef and Amouage descriptions): «the English terms in the translated text do not sit right in the order of the sentence».
   The cause was the direction of the paragraph, not the translation: the whole description is one paragraph with dir="auto", so its FIRST letter decided for every line, and a text that opens with
   an English title ran left to right under all of its Arabic sentences (their English names pushed the words out of order, the full stops fell on the wrong side). Each line now runs the way MOST OF
   ITS WORDS do (lineDir / dirLines in app-core.js). Measured here in real Chromium on the real product page:
   (1) an Arabic sentence with English names in it runs from the right even when the text opens with an English title, and even when the sentence itself opens with an English name;
   (2) the English title and an English store text stay left to right (the 20 Dec rule: what the store wrote in English reads from the left), a tie (\u00abمن Armaf\u00bb) goes by its first letter;
   (3) the words and the line breaks are the store's, character for character, and the pane is the height it was (a line of its own is a box, not a gap);
   (4) the same when the Arabic comes from the translation that replaces the store's English. */
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./harness.js');

const pw = H.loadPlaywright();
let browser, server;
test.before(async () => { server = await H.startServer(); browser = await pw.chromium.launch({ args: ['--no-sandbox'] }); });
test.after(async () => { if (browser) await browser.close(); if (server) await server.stop(); });

const id = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const S1 = id(1);
/* The three kinds of description the owner's phone showed on 28 Dec 2026 (Armaf, Reef, Amouage): a text that opens with an English title and goes on in Arabic with English names inside the sentences,
   a text that opens in Arabic, and a store text that is English all through. */
const CLUB = 'CLUB DE NUIT INTENSE OVERDOSE – Extrait De Parfum – 100 مل – رجالي\nمن Armaf\n\nالوصف\n\nيعد Club De Nuit Intense Overdose من Armaf عطراً شرقيًا خشبيًا يأخذ البصمة العطرية الأيقونية لـ Club De Nuit Intense نحو اتجاه أكثر ثراءً وعمقاً وقوة. أُطلق هذا العطر في عام 2026، ومن ابتكار العطار Arturetto Landi.\n\nDecision 42 بشخصية جامحة، مدخنة، ولا تعرف المساومة — يحول التوليفة الأصلية إلى استكشاف أكثر قتامة وتركيزاً بشكل درامي للتوابل، والعرعر، والبخور.\n\nتفتتح الرائحة بنوتات الأناناس، والبرغموت، والماندرين، واتفاق Blue Crystal، مما يمنح مقدمة حيوية مفعمة بالطاقة.';
const REEF = 'من Reef\n\nالوصف\n\nيُعد Bluist من Reef عطرًا راقيًا وفاخرًا يجسد الأناقة والعمق والرقي العصري.';
const ENGLISH = 'COTTON C – Eau De Parfum – 75 ML\n\nTop Notes: Pink Pepper, Bergamot, Cardamom\n\nA clean cotton heart with white musk.';
const ITEMS = [
  { k: 'CLUB', name: 'عطر الكلوب', gender: 'men', desc: CLUB },
  { k: 'REEF', name: 'عطر ريف', gender: 'women', desc: REEF },
  { k: 'EN', name: 'عطر إنجليزي الوصف', gender: 'men', desc: ENGLISH }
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
  await page.click('#view .pdik[data-pdk="desc"]');
  await page.waitForSelector('#pdp-desc .pdt .pdln', { timeout: 10000 });
};
/* For every line that has words: its computed direction, and on which side of the pane its LAST visual line (the whole row of it, English and Arabic pieces together) starts (the first line of a paragraph can be full and touch both sides). */
const lines = (page) => page.evaluate(() => {
  const box = document.querySelector('#pdp-desc .pdt').getBoundingClientRect();
  return [...document.querySelectorAll('#pdp-desc .pdt .pdln')].filter((s) => s.textContent.trim()).map((s) => {
    const r = document.createRange(); r.selectNodeContents(s);
    const rects = [...r.getClientRects()].filter((x) => x.width > 0), top = Math.max(...rects.map((x) => x.top)), row = rects.filter((x) => Math.abs(x.top - top) < 4);
    const left = Math.min(...row.map((x) => x.left)), right = Math.max(...row.map((x) => x.right));
    return { text: s.textContent.trim().slice(0, 28), dir: getComputedStyle(s).direction, attr: s.getAttribute('dir'), startsRight: Math.abs(right - box.right) < 3 && left - box.left > 3, startsLeft: Math.abs(left - box.left) < 3 };
  });
});

test('an Arabic text that opens with an English title: its Arabic sentences run from the right, English names inside them and all', async () => {
  const { context, page } = await open(() => ({ body: { translated: false } }));
  try {
    await goTo(page, 'CLUB');
    const L = await lines(page), by = (t) => L.find((x) => x.text.startsWith(t));
    assert.equal(by('CLUB DE NUIT').dir, 'ltr', 'the English title reads from the left, as the store wrote it');
    assert.equal(by('يعد Club De Nuit').dir, 'rtl', 'a sentence that opens in Arabic and has English names in it');
    assert.equal(by('Decision 42 بشخصية').dir, 'rtl', 'a sentence that OPENS with an English name but is Arabic all the way (the owner\'s Decision 42 line)');
    assert.equal(by('تفتتح الرائحة').dir, 'rtl');
    assert.equal(by('من Armaf').dir, 'rtl', 'a tie (one word each way) goes by its first letter, which is Arabic');
    for (const t of ['يعد Club De Nuit', 'Decision 42 بشخصية', 'تفتتح الرائحة']) assert.ok(by(t).startsRight && !by(t).startsLeft, 'the last line of «' + t + '» starts at the right edge: ' + JSON.stringify(by(t)));
    assert.ok(by('CLUB DE NUIT').startsLeft, 'the title starts at the left edge');
  } finally { await context.close(); }
});

test('a text that opens in Arabic is as it was; an English store text stays left to right', async () => {
  const { context, page } = await open(() => ({ body: { translated: false } }));
  try {
    await goTo(page, 'REEF');
    assert.ok((await lines(page)).every((x) => x.dir === 'rtl'), 'an Arabic text is right to left all through');
    await goTo(page, 'EN');
    const L = await lines(page);
    assert.ok(L.length >= 3 && L.every((x) => x.dir === 'ltr' && x.startsLeft), 'an English store text on the Arabic page reads from the left: ' + JSON.stringify(L));
  } finally { await context.close(); }
});

test('the words, the line breaks and the height are the store\'s: a line of its own is a box, not a gap', async () => {
  const { context, page } = await open(() => ({ body: { translated: false } }));
  try {
    await goTo(page, 'CLUB');
    const d = await page.evaluate(() => {
      const p = document.querySelector('#pdp-desc .pdt'), twin = document.createElement('p');
      twin.className = 'pdt'; twin.setAttribute('dir', 'auto'); twin.textContent = p.textContent; p.parentNode.appendChild(twin);
      const h = [p.getBoundingClientRect().height, twin.getBoundingClientRect().height];
      return { text: p.textContent, h, pre: getComputedStyle(p).whiteSpace };
    });
    assert.equal(d.text, CLUB, 'the description is the store\'s, character for character, line breaks included');
    assert.ok(/pre/.test(d.pre));
    assert.ok(Math.abs(d.h[0] - d.h[1]) < 2.5 * 1.9 * 14, 'the same number of lines as one plain paragraph would take (a box per line adds no gap): ' + d.h.join(' vs '));
  } finally { await context.close(); }
});

test('the Arabic that comes from the translation is laid out the same way', async () => {
  const { context, page } = await open(() => ({ body: { ok: true, lang: 'ar', translated: true, text: { desc: CLUB } } }));
  try {
    await page.evaluate((pid) => go('prod|' + PERFUMES.filter((x) => x.pid === pid)[0].id), P.EN);
    await page.waitForSelector('#view .pd', { timeout: 10000 });
    await page.click('#view .pdik[data-pdk="desc"]');
    await page.waitForFunction((t) => document.getElementById('pdp-desc') && document.getElementById('pdp-desc').textContent === t, CLUB, { timeout: 10000 });
    const L = await lines(page);
    assert.equal(L.find((x) => x.text.startsWith('CLUB DE NUIT')).dir, 'ltr');
    assert.equal(L.find((x) => x.text.startsWith('Decision 42 بشخصية')).dir, 'rtl');
    assert.equal(L.find((x) => x.text.startsWith('يعد Club De Nuit')).dir, 'rtl');
  } finally { await context.close(); }
});
