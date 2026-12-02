'use strict';
/* The cart of a customer who signs in (owner's report, 1 December 2026: «I pressed «تنفيذ الطلب» and «حسابي» opened, there was no order page»).
   The lines of a signed-in customer's cart are read from the account and carry no store; the page puts the store on them only when it reconciles the cart with the
   catalog (when the page loads, and when «تنفيذ الطلب» is pressed). After a sign-in on the open page no reconcile runs, so the lock «غير متاح حاليًا» (which asks
   the order page whether the store is connected) was never applied to those lines: a store with no technical link showed an open «تنفيذ الطلب», and pressing it
   went on to «حسابي». The real storefront runs here in Chromium with a Supabase that answers a two-store catalog, an account whose cart holds one perfume of each
   store, and a readiness answer that says store 1 is not connected and store 2 is: the button of store 1 must be locked, the button of store 2 must open the account
   page. Nothing reaches a real service. */
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./harness.js');

const pw = H.loadPlaywright();

let browser, server;
test.before(async () => { server = await H.startServer(); browser = await pw.chromium.launch({ args: ['--no-sandbox'] }); });
test.after(async () => { if (browser) await browser.close(); if (server) await server.stop(); });

const id = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const S1 = id(1), S2 = id(2);                       // S1 is not connected, S2 is
const K = { A: 10, B: 20 };
const P = {}, SZ = {}, SP = {};
for (const [k, n] of Object.entries(K)) { P[k] = id(n); SZ[k] = id(n + 1); SP[k] = id(n + 2); }
const STORES = { [S1]: 'متجر غير مربوط', [S2]: 'متجر مربوط' };
const row = (k, storeId, price) => ({ product_size_id: SZ[k], product_id: P[k], store_product_id: SP[k], store_id: storeId, store_name: STORES[storeId], price, currency: 'EGP', stock_quantity: 9, price_includes_tax: true, price_includes_shipping: false, is_new_arrival: false, is_coming_soon: false });
const OFFERS = [row('A', S1, 100), row('B', S2, 120)];
const TABLES = {
  public_brands: [{ name: 'ماركة', slug: 'brand' }],
  public_stores: [{ id: S1, name: STORES[S1], short_description: '' }, { id: S2, name: STORES[S2], short_description: '' }],
  public_products: ['A', 'B'].map((k) => ({ id: P[k], name: 'عطر ' + k, brand_name: 'ماركة', sales_count: 0, views_count: 0, search_count: 0, average_rating: null, reviews_count: 0, short_description: '', official_description: '', composition: '', gender: 'unisex' })),
  product_sizes: ['A', 'B'].map((k) => ({ id: SZ[k], size_label: '100 مل', size_ml: 100, product_id: P[k] })),
  catalog_platform_offers: OFFERS,
  catalog_eligible_offers: OFFERS
};
const SESSION = { access_token: 'customer-test-token', refresh_token: 'refresh-test-token', user: { id: 'customer-1', email: 'customer@example.test' } };
const CLOUD_CART = [{ storeProductId: SP.A, quantity: 1 }, { storeProductId: SP.B, quantity: 1 }];

async function openStore() {
  const { context } = await H.openContext(browser, server, H.WIDTHS[0]);
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
  await context.route('**/sbgdtuqfrnfeggkwqtrw.supabase.co/**', async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (url.pathname === '/auth/v1/token') return route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify(SESSION) });
    if (url.pathname === '/auth/v1/user') return route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify(SESSION.user) });
    if (url.pathname.startsWith('/rest/v1/')) return route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify(TABLES[url.pathname.replace('/rest/v1/', '')] || []) });
    return route.fulfill({ status: 404, headers: cors, contentType: 'application/json', body: '{}' });
  });
  const json = (body, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });
  await context.route('**/api/customer-cart', (route) => H.safeFulfill(route, route.request().method() === 'GET' ? json({ ok: true, items: CLOUD_CART, revision: 1 }) : json({ ok: true, revision: 2 })));
  await context.route('**/api/store-order-readiness', (route) => H.safeFulfill(route, json({ ok: true, stores: { [S1]: false, [S2]: true } })));
  await context.route('**/api/config', (route) => H.safeFulfill(route, json({ url: 'https://sbgdtuqfrnfeggkwqtrw.supabase.co', key: 'public-test-key', turnstile_site_key: 'test-site-key' })));
  await context.route('https://challenges.cloudflare.com/turnstile/v0/api.js*', (route) => H.safeFulfill(route, { status: 200, contentType: 'application/javascript',
    body: "window.turnstile={render:function(holder,opts){setTimeout(function(){opts.callback('test-turnstile-token');},0);return 'test-widget';},remove:function(){}};" }));
  const page = await context.newPage();
  const errors = []; H.watchErrors(page, errors);
  await page.goto(H.SITE + '/', { waitUntil: 'load' });
  await page.waitForFunction(() => typeof PERFUMES !== 'undefined' && PERFUMES.length === 2, null, { timeout: 15000 });
  return { context, page, errors };
}

test('a customer who signs in: the cart read from the account locks the button of the store that is not connected and keeps the other open', async () => {
  const { context, page, errors } = await openStore();
  try {
    assert.equal(await page.evaluate(() => CART.length), 0, 'a visitor: the cart is empty');
    // sign in on the open page: the cart of the account is read, and nothing reconciles it afterwards
    await page.locator('#mb').click();
    await page.locator('#menu [data-sheet="login"]').click();
    const form = page.locator('#sheet form[data-auth-mode="login"]');
    await form.locator('[name="email"]').fill(SESSION.user.email);
    await form.locator('[name="password"]').fill('a-test-password');
    await form.locator('button[type="submit"]').click();
    await page.waitForFunction(() => CART.length === 2, null, { timeout: 10000 });
    assert.ok(await page.evaluate(() => CART.every((c) => !c.storeId)), 'the premise: lines read from the account carry no store of their own');
    await page.locator('#sheet [data-close-sheet]').first().click();
    await page.evaluate(() => sheet('cart'));
    await page.waitForSelector('#sheetB .cart-store');
    // the readiness answer repaints the cart; wait for the lock instead of sleeping
    await page.waitForFunction(() => document.querySelectorAll('#sheetB .store-order-btn[disabled]').length === 1, null, { timeout: 8000 });
    const buttons = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('#sheetB .store-order-btn')].map((b) => [b.dataset.orderStore, { text: b.textContent.replace(/\s+/g, ' ').trim(), disabled: b.disabled }])));
    assert.deepEqual(buttons[S1], { text: 'غير متاح حاليًا', disabled: true });
    assert.deepEqual(buttons[S2], { text: 'تنفيذ الطلب →', disabled: false });
    // pressing the locked button does nothing: the cart stays on the screen and no account or order page opens
    await page.locator(`#sheetB .store-order-btn[data-order-store="${S1}"]`).click({ force: true });
    await page.waitForTimeout(400);   // a press that must do nothing: there is no event to wait for
    assert.equal(await page.evaluate(() => document.getElementById('sheet').dataset.kind), 'cart');
    // the connected store goes on to the account page (the account has no saved details yet)
    await page.locator(`#sheetB .store-order-btn[data-order-store="${S2}"]`).click();
    await page.waitForFunction(() => document.getElementById('sheet').dataset.kind !== 'cart', null, { timeout: 8000 });
    assert.equal(await page.evaluate(() => document.getElementById('sheet').dataset.kind), 'account');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});
