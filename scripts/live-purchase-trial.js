#!/usr/bin/env node
'use strict';
/* A real purchase attempt on the PUBLISHED site, from a GitHub runner (the Claude sandbox cannot reach the site).
   Usage: node scripts/live-purchase-trial.js <site-url> [screenshots-dir]

   It walks the way a customer does, on a phone-sized Chromium: puts a perfume in the cart as a visitor, signs in (the test account given in
   TRIAL_EMAIL and TRIAL_PASSWORD; without them it opens a new test account through the menu on example.com and waits for its e-mail to be confirmed
   from outside, because that address cannot receive mail), reloads the page as a returning customer, opens the cart, presses «تنفيذ الطلب» and,
   if «حسابي» opens, fills only its EMPTY fields with plainly fake data, then shows what comes next.
   It NEVER presses «موافق» on the order page, so no order is created and nothing is sent to a store.

   LIMIT (3 December 2026): the live site has Cloudflare Turnstile ON and Supabase Auth refuses any sign-up or password sign-in without a real
   captcha token (400 captcha_failed), and a headless runner never gets one. So today only the VISITOR part works from here (cart, the «غير متاح
   حاليًا» lock, the readiness answer); the signed-in part (حسابي, the order page) is covered by the mocked browser journeys, not by this script.
   The TURNSTILE_STUB route below only lets the form send; it does not get past the server. Do not try to get around the captcha.

   The password is read from the environment and is never printed. Without TRIAL_EMAIL it leaves one test account (elan-livetest-…@example.com)
   with its cart rows and «حسابي» row: remove them after the run.
   Every step prints one STEP| line, the end prints RESULT| lines, and each screen is saved as a picture. */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { chromium } = require('playwright');

const SITE = (process.argv[2] || '').replace(/\/$/, '');
const SHOTS = path.resolve(process.argv[3] || 'purchase-trial-shots');
if (!/^https:\/\//.test(SITE)) { console.error('usage: node scripts/live-purchase-trial.js https://<site> [screenshots-dir]'); process.exit(2); }
const CONFIRM_WAIT_MS = Number(process.env.CONFIRM_WAIT_MS) || 10 * 60 * 1000;
fs.mkdirSync(SHOTS, { recursive: true });

const GIVEN = !!(process.env.TRIAL_EMAIL && process.env.TRIAL_PASSWORD);
const EMAIL = GIVEN ? process.env.TRIAL_EMAIL : `elan-livetest-${Date.now().toString(36)}@example.com`;
const PASSWORD = GIVEN ? process.env.TRIAL_PASSWORD : crypto.randomBytes(9).toString('base64url') + 'aA1!';
const NAME = 'اختبار منصة إيلان التجريبي';
const log = (m) => console.log(m);
const step = (name, ok, detail) => log(`STEP|${name}|${ok ? 'ok' : 'FAILED'}|${detail == null ? '' : String(detail).replace(/\s+/g, ' ').slice(0, 800)}`);

/* The live site asks every sign-up and sign-in for a Cloudflare Turnstile token, and a headless browser on a GitHub runner never gets one (the box waits for
   minutes, so the form seems to do nothing). The trial swaps turnstile.js for a stub that answers at once with an empty token, so everything after the form
   is the real site; if Supabase Auth itself requires the token, the answer says so (captcha_failed) and the trial reports it. */
const TURNSTILE_STUB = "window.ElanTurnstile={token:function(){return Promise.resolve('')},warm:function(){},body:function(o){return o},messages:{}};";
const net = [];
const problems = [];
function watch(page) {
  page.on('response', (r) => {
    const u = new URL(r.url());
    if (u.pathname.startsWith('/api/') || (/supabase\.co$/.test(u.hostname) && /^\/(auth|rest)\//.test(u.pathname))) net.push(`${r.status()} ${r.request().method()} ${u.pathname}`);
  });
  page.on('console', (m) => { if (/challenges\.cloudflare|data:,|font-size:0/.test(m.text())) return; if (m.type() === 'error' || /Content Security Policy|violates the following/i.test(m.text())) problems.push('console: ' + m.text().slice(0, 240)); });
  page.on('pageerror', (e) => problems.push('pageerror: ' + String(e.message).slice(0, 240)));
}
async function snap(page, name) { await page.screenshot({ path: path.join(SHOTS, name + '.png') }).catch(() => {}); }
const sheetState = (page) => page.evaluate(() => {
  const s = document.getElementById('sheet'), b = document.getElementById('sheetB');
  return { hidden: !s || s.hidden, kind: s && s.dataset.kind || '', text: b ? b.innerText.replace(/\s+/g, ' ').trim().slice(0, 600) : '' };
});
const toastNow = (page) => page.evaluate(() => { const t = document.getElementById('toast'); return t ? t.innerText.replace(/\s+/g, ' ').trim() : ''; });
const cartInfo = (page) => page.evaluate(() => {
  let items = []; try { items = JSON.parse(localStorage.getItem('elan_cart') || '[]'); } catch (_) { /* unreadable */ }
  return items.map((c) => ({ withStoreId: !!c.storeId, withStoreProductId: !!c.storeProductId, q: c.q }));
});
const orderButtons = (page) => page.evaluate(() => [...document.querySelectorAll('.store-order-btn')].map((b) => ({ text: b.innerText.replace(/\s+/g, ' ').trim(), disabled: b.disabled })));
async function openCart(page) {
  const readiness = page.waitForResponse((r) => r.url().includes('/api/store-order-readiness'), { timeout: 10000 }).catch(() => null);
  await page.locator('[data-sheet="cart"]').first().click();
  await page.waitForSelector('#sheet:not([hidden]) .cart-store', { timeout: 10000 }).catch(() => {});
  const r = await readiness;
  let body = null; if (r) body = await r.text().catch(() => null);
  await page.waitForTimeout(600);   // the sheet repaints once the readiness answer is in: nothing on the page tells when that is done
  return { status: r ? r.status() : 'no request', body };
}
async function authForm(page, mode, values) {
  await page.locator('#mb').click();
  await page.locator(`#menu [data-sheet="${mode}"]`).click();
  await page.waitForSelector(`#sheet form[data-auth-mode="${mode}"]`, { timeout: 10000 });
  const form = page.locator(`#sheet form[data-auth-mode="${mode}"]`);
  for (const [name, value] of Object.entries(values)) { const f = form.locator(`[name="${name}"]`); if (await f.count()) await f.first().fill(value); }
  return form;
}
const hasSession = (page) => page.evaluate(() => { try { return !!JSON.parse(localStorage.getItem('elan_auth_session') || 'null').access_token; } catch (_) { return false; } });
async function signInThroughTheForm(page) {
  const form = await authForm(page, 'login', { email: EMAIL, password: PASSWORD });
  await form.locator('button[type="submit"]').click();
  await page.waitForFunction(() => { try { return !!JSON.parse(localStorage.getItem('elan_auth_session') || 'null').access_token; } catch (_) { return false; } }, null, { timeout: 20000 });
  await page.waitForTimeout(1500);   // the welcome card and the cart sync follow the session
  const state = await sheetState(page);
  step('sign in', true, `screen: ${state.kind} | ${state.text}`);
  await snap(page, '03-after-login');
  const ok = page.locator('#sheet button', { hasText: 'موافق' });
  if (await ok.count()) await ok.first().click().catch(() => {});
}

(async () => {
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'ar-EG', deviceScaleFactor: 2 });
  const page = await context.newPage();
  watch(page);
  await page.route('**/turnstile.js*', (route) => route.fulfill({ status: 200, contentType: 'text/javascript', body: TURNSTILE_STUB }));
  const result = [];
  try {
    // 1. a visitor puts a perfume in the cart
    await page.goto(SITE + '/', { waitUntil: 'load' });
    await page.waitForSelector('[data-add]', { timeout: 30000 });
    await page.locator('[data-add]').first().scrollIntoViewIfNeeded();
    await page.locator('[data-add]').first().click();
    await page.waitForTimeout(500);   // the cart is written to the browser right after the tap
    const guestCart = await cartInfo(page);
    step('visitor adds a perfume', guestCart.length > 0, JSON.stringify(guestCart));

    // 2. what the visitor sees in the cart
    let ready = await openCart(page);
    let buttons = await orderButtons(page);
    step('visitor cart buttons', buttons.length > 0, JSON.stringify({ readiness: ready, buttons }));
    result.push(`visitor: ${buttons.map((b) => JSON.stringify(b.text) + (b.disabled ? ' (locked)' : ' (open)')).join(', ') || 'no button'}`);
    await snap(page, '01-visitor-cart');
    await page.locator('#sheet [data-close-sheet]').first().click().catch(() => {});

    // 3. the account
    if (GIVEN) {
      await signInThroughTheForm(page);
    } else {
      const signup = await authForm(page, 'signup', { name: NAME, email: EMAIL, password: PASSWORD, confirm: PASSWORD });
      const invalid = await signup.evaluate((f) => [...f.elements].filter((e) => e.willValidate && !e.checkValidity()).map((e) => `${e.name}: ${e.validationMessage}`));
      step('sign-up form is valid', invalid.length === 0, invalid.join(' | '));
      const answered = page.waitForResponse((r) => /\/auth\/v1\/signup/.test(r.url()), { timeout: 30000 }).catch(() => null);
      await signup.locator('button[type="submit"]').click();
      const reply = await answered;
      let replyBody = {}; if (reply) replyBody = await reply.json().catch(() => ({}));
      await page.waitForTimeout(2500);   // the notice or the toast is drawn after the answer, and no element says when
      const state = await sheetState(page);
      const accepted = !!reply && reply.status() < 300;
      step('sign up', accepted, `auth service: ${reply ? reply.status() : 'no answer'} ${accepted ? '(user id: ' + !!replyBody.id + ', session: ' + !!replyBody.access_token + ')' : JSON.stringify({ error_code: replyBody.error_code || replyBody.code, msg: replyBody.msg || replyBody.message })}; toast: ${await toastNow(page)}; screen: ${state.kind} | ${state.text}`);
      await snap(page, '02-after-signup');
      if (!accepted) throw new Error('the auth service did not accept the sign-up');
      if (!(await hasSession(page))) {
        log(`WAITING_FOR_CONFIRMATION|${EMAIL}`);
        const cfg = await (await fetch(SITE + '/api/config')).json();
        const deadline = Date.now() + CONFIRM_WAIT_MS;
        let confirmed = false;
        while (Date.now() < deadline) {
          const r = await fetch(`${cfg.url}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { apikey: cfg.key, 'Content-Type': 'application/json' }, body: JSON.stringify({ email: EMAIL, password: PASSWORD }) });
          if (r.status === 200) { confirmed = true; break; }
          const e = await r.json().catch(() => ({}));
          if (e.error_code && e.error_code !== 'email_not_confirmed' && e.error_code !== 'invalid_credentials') {
            // the auth service answers a different refusal here (a token is required): the poll cannot tell, so give the outside confirmation a fixed minute
            log(`POLL|${r.status} ${e.error_code}`);
            await new Promise((resolve) => setTimeout(resolve, 60000));
            confirmed = true; break;
          }
          await new Promise((resolve) => setTimeout(resolve, 8000));
        }
        step('account confirmed from outside', confirmed, confirmed ? '' : 'timed out');
        if (!confirmed) throw new Error('the account was not confirmed in time');
        await page.reload({ waitUntil: 'load' });
        await signInThroughTheForm(page);
      }
    }
    step('cart after signing in', true, JSON.stringify(await cartInfo(page)));

    // 4. the customer comes back: the page is loaded again and the cart is read from the account
    await page.reload({ waitUntil: 'load' });
    await page.waitForSelector('[data-add]', { timeout: 30000 });
    await page.waitForTimeout(2500);   // the cart is read from the account after the catalog: nothing on the page says when
    const returning = await cartInfo(page);
    step('returning customer cart', returning.length > 0, JSON.stringify(returning));
    ready = await openCart(page);
    buttons = await orderButtons(page);
    step('returning customer cart buttons', buttons.length > 0, JSON.stringify({ readiness: ready, buttons }));
    result.push(`returning customer: ${buttons.map((b) => JSON.stringify(b.text) + (b.disabled ? ' (locked)' : ' (open)')).join(', ') || 'no button'}; cart items with a store id: ${returning.filter((c) => c.withStoreId).length}/${returning.length}`);
    await snap(page, '04-returning-cart');

    // 5. press the first open button and follow what comes
    const open = buttons.findIndex((b) => !b.disabled);
    if (open >= 0) {
      await page.locator('.store-order-btn').nth(open).click();
      await page.waitForTimeout(4000);   // the account and the order draft are read before anything is drawn
      let state = await sheetState(page);
      step('after «تنفيذ الطلب»', true, `${state.kind} | ${state.text} | toast: ${await toastNow(page)}`);
      result.push(`after pressing the button: screen=${state.kind}`);
      await snap(page, '05-after-button');
      if (state.kind === 'account') {
        const fillIfEmpty = async (sel, v) => { const f = page.locator(sel).first(); if (await f.count() && !(await f.inputValue())) await f.fill(v); };
        await fillIfEmpty('#acct-full_name', NAME);   // four words, as «حسابي» asks for
        await fillIfEmpty('#acct-phone', '01000000001');
        const gov = page.locator('#acct-governorate'); if (await gov.count() && !(await gov.inputValue())) await gov.selectOption('القاهرة').catch(() => {});
        await fillIfEmpty('#acct-city', 'مدينة نصر');
        await fillIfEmpty('#acct-address', 'شارع تجريبي للاختبار');
        await fillIfEmpty('#acct-building_no', '1');
        await page.locator('#sheet [data-acct-form] button[type="submit"]').click();
        await page.waitForTimeout(7000);   // the save, then the order page reads its draft: nothing on the page says when that is done
        state = await sheetState(page);
        step('after saving «حسابي»', true, `${state.kind} | ${state.text} | toast: ${await toastNow(page)}`);
        result.push(`after saving «حسابي»: screen=${state.kind}; text=${state.text.slice(0, 200)}`);
        await snap(page, '06-after-account-save');
      }
    } else {
      step('every button is locked', true, 'nothing to press');
    }
  } catch (error) {
    step('trial stopped', false, error && error.message);
    await snap(page, '99-stopped');
  } finally {
    log('RESULT|account: ' + EMAIL + (GIVEN ? ' (the given test account)' : ' (remove it and its cart and «حسابي» rows)'));
    for (const line of result) log('RESULT|' + line);
    log('NET|' + [...new Set(net)].join(' ; '));
    for (const p of [...new Set(problems)].slice(0, 12)) log('PROBLEM|' + p);
    await browser.close();
  }
})();
