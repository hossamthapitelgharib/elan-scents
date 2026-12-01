#!/usr/bin/env node
'use strict';
/* A real purchase attempt on the PUBLISHED site, from a GitHub runner (the Claude sandbox cannot reach the site).
   Usage: node scripts/live-purchase-trial.js <site-url> [screenshots-dir]

   It walks the way a customer does, on a phone-sized Chromium: puts a perfume in the cart as a visitor, opens an account through the menu
   (a test address on example.com, a random password that is never printed), waits for the account's e-mail to be confirmed (this is done from
   outside, by whoever started the run: the address cannot receive mail), signs in through the form, reloads the page as a returning customer,
   opens the cart and presses «تنفيذ الطلب», then fills «حسابي» with plainly fake data and shows what comes next.
   It NEVER presses «موافق» on the order page, so no order is created and nothing is sent to a store.

   It does leave one test account (elan-livetest-…@example.com) with its cart rows and «حسابي» row: remove them after the run.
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

const EMAIL = `elan-livetest-${Date.now().toString(36)}@example.com`;
const PASSWORD = crypto.randomBytes(9).toString('base64url') + 'aA1!';
const NAME = 'اختبار منصة إيلان التجريبي';
const log = (m) => console.log(m);
const step = (name, ok, detail) => log(`STEP|${name}|${ok ? 'ok' : 'FAILED'}|${detail == null ? '' : String(detail).replace(/\s+/g, ' ').slice(0, 700)}`);

const net = [];
const problems = [];
function watch(page) {
  page.on('response', (r) => {
    const u = new URL(r.url());
    if (u.pathname.startsWith('/api/') || (/supabase\.co$/.test(u.hostname) && /^\/(auth|rest)\//.test(u.pathname))) net.push(`${r.status()} ${r.request().method()} ${u.pathname}`);
  });
  page.on('console', (m) => { if (m.type() === 'error' || /Content Security Policy|violates the following/i.test(m.text())) problems.push('console: ' + m.text().slice(0, 240)); });
  page.on('pageerror', (e) => problems.push('pageerror: ' + String(e.message).slice(0, 240)));
}
async function snap(page, name) { await page.screenshot({ path: path.join(SHOTS, name + '.png') }).catch(() => {}); }
const sheetState = (page) => page.evaluate(() => {
  const s = document.getElementById('sheet'), b = document.getElementById('sheetB');
  return { hidden: !s || s.hidden, kind: s && s.dataset.kind || '', text: b ? b.innerText.replace(/\s+/g, ' ').trim().slice(0, 500) : '' };
});
const cartInfo = (page) => page.evaluate(() => {
  let items = []; try { items = JSON.parse(localStorage.getItem('elan_cart') || '[]'); } catch (_) { /* unreadable */ }
  return items.map((c) => ({ withStoreId: !!c.storeId, withStoreProductId: !!c.storeProductId, q: c.q }));
});
const orderButton = (page) => page.evaluate(() => {
  const b = document.querySelector('.store-order-btn');
  return b ? { text: b.innerText.replace(/\s+/g, ' ').trim(), disabled: b.disabled, title: b.getAttribute('title') || '' } : null;
});
async function openCart(page) {
  const readiness = page.waitForResponse((r) => r.url().includes('/api/store-order-readiness'), { timeout: 10000 }).catch(() => null);
  await page.locator('[data-sheet="cart"]').first().click();
  await page.waitForSelector('#sheet:not([hidden]) .cart-store', { timeout: 10000 }).catch(() => {});
  const r = await readiness;
  let body = null; if (r) body = await r.text().catch(() => null);
  await page.waitForTimeout(600);   // the sheet repaints once the readiness answer is in: nothing on the page tells when that is done
  return { status: r ? r.status() : 'no request', body };
}
async function fillAuth(page, mode, values) {
  await page.locator('#mb').click();
  await page.locator(`#menu [data-sheet="${mode}"]`).click();
  await page.waitForSelector(`#sheet form[data-auth-mode="${mode}"]`, { timeout: 10000 });
  const form = page.locator(`#sheet form[data-auth-mode="${mode}"]`);
  for (const [name, value] of Object.entries(values)) { const f = form.locator(`[name="${name}"]`); if (await f.count()) await f.first().fill(value); }
  return form;
}
const hasSession = (page) => page.evaluate(() => { try { return !!JSON.parse(localStorage.getItem('elan_auth_session') || 'null').access_token; } catch (_) { return false; } });

(async () => {
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'ar-EG', deviceScaleFactor: 2 });
  const page = await context.newPage();
  watch(page);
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
    let btn = await orderButton(page);
    step('visitor cart button', !!btn, JSON.stringify({ readiness: ready, button: btn }));
    result.push(`visitor: button=${btn ? JSON.stringify(btn.text) + (btn.disabled ? ' (locked)' : ' (open)') : 'none'}`);
    await snap(page, '01-visitor-cart');
    await page.locator('#sheet [data-close-sheet]').first().click().catch(() => {});

    // 3. the account, through the menu
    const signup = await fillAuth(page, 'signup', { name: NAME, email: EMAIL, password: PASSWORD, confirm: PASSWORD });
    const answered = page.waitForResponse((r) => /\/auth\/v1\/signup/.test(r.url()), { timeout: 20000 }).catch(() => null);
    await signup.locator('button[type="submit"]').click();
    const reply = await answered;
    let replyBody = {}; if (reply) replyBody = await reply.json().catch(() => ({}));
    await page.waitForTimeout(2500);   // the notice or the toast is drawn after the answer, and no element says when
    let state = await sheetState(page);
    const toastText = await page.evaluate(() => { const t = document.getElementById('toast'); return t ? t.innerText.replace(/\s+/g, ' ').trim() : ''; });
    const signedAtOnce = await hasSession(page);
    const accepted = !!reply && reply.status() < 300;
    step('sign up', accepted, `auth service: ${reply ? reply.status() : 'no answer'} ${accepted ? '(user id: ' + !!replyBody.id + ', session: ' + !!replyBody.access_token + ')' : JSON.stringify({ error_code: replyBody.error_code || replyBody.code, msg: replyBody.msg || replyBody.message })}; toast: ${toastText}; signed in at once: ${signedAtOnce}; screen: ${state.kind} | ${state.text}`);
    await snap(page, '02-after-signup');
    if (!accepted) throw new Error('the auth service did not accept the sign-up');

    // 4. e-mail confirmation happens outside (the address cannot receive mail)
    if (!signedAtOnce) {
      log(`WAITING_FOR_CONFIRMATION|${EMAIL}`);
      const cfg = await (await fetch(SITE + '/api/config')).json();
      const deadline = Date.now() + CONFIRM_WAIT_MS;
      let confirmed = false;
      while (Date.now() < deadline) {
        const r = await fetch(`${cfg.url}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { apikey: cfg.key, 'Content-Type': 'application/json' }, body: JSON.stringify({ email: EMAIL, password: PASSWORD }) });
        if (r.status === 200) { confirmed = true; break; }
        await new Promise((resolve) => setTimeout(resolve, 8000));
      }
      step('account confirmed from outside', confirmed, confirmed ? '' : 'timed out');
      if (!confirmed) throw new Error('the account was not confirmed in time');
      await page.reload({ waitUntil: 'load' });
      const form = await fillAuth(page, 'login', { email: EMAIL, password: PASSWORD });
      await form.locator('button[type="submit"]').click();
      await page.waitForFunction(() => { try { return !!JSON.parse(localStorage.getItem('elan_auth_session') || 'null').access_token; } catch (_) { return false; } }, null, { timeout: 20000 });
      await page.waitForTimeout(1500);   // the welcome card and the cart sync follow the session
      state = await sheetState(page);
      step('sign in', true, `screen: ${state.kind} | ${state.text}`);
      await snap(page, '03-after-login');
      const ok = page.locator('#sheet button', { hasText: 'موافق' });
      if (await ok.count()) await ok.first().click().catch(() => {});
    }
    step('cart after signing in', true, JSON.stringify(await cartInfo(page)));

    // 5. the customer comes back: the page is loaded again and the cart is read from the account
    await page.reload({ waitUntil: 'load' });
    await page.waitForSelector('[data-add]', { timeout: 30000 });
    await page.waitForTimeout(2500);   // the cart is read from the account after the catalog: nothing on the page says when
    const returning = await cartInfo(page);
    step('returning customer cart', returning.length > 0, JSON.stringify(returning));
    ready = await openCart(page);
    btn = await orderButton(page);
    step('returning customer cart button', !!btn, JSON.stringify({ readiness: ready, button: btn }));
    result.push(`returning customer: button=${btn ? JSON.stringify(btn.text) + (btn.disabled ? ' (locked)' : ' (open)') : 'none'}; cart items with a store id: ${returning.filter((c) => c.withStoreId).length}/${returning.length}`);
    await snap(page, '04-returning-cart');

    // 6. press the button if it is open, and follow what comes
    if (btn && !btn.disabled) {
      await page.locator('.store-order-btn').first().click();
      await page.waitForTimeout(4000);   // the account and the order draft are read before anything is drawn
      state = await sheetState(page);
      step('after «تنفيذ الطلب»', true, `${state.kind} | ${state.text}`);
      result.push(`after pressing the button: screen=${state.kind}`);
      await snap(page, '05-after-button');
      if (state.kind === 'account') {
        const f = (sel, v) => page.locator(sel).first().fill(v);
        await f('#acct-full_name', NAME);   // four words, as «حسابي» asks for
        await f('#acct-phone', '01000000001');
        await page.locator('#acct-governorate').selectOption('القاهرة').catch(() => {});
        await f('#acct-city', 'مدينة نصر');
        await f('#acct-address', 'شارع تجريبي للاختبار');
        await f('#acct-building_no', '1');
        await page.locator('#sheet [data-acct-form] button[type="submit"]').click();
        await page.waitForTimeout(7000);   // the save, then the order page reads its draft: nothing on the page says when that is done
        state = await sheetState(page);
        step('after saving «حسابي»', true, `${state.kind} | ${state.text}`);
        result.push(`after saving «حسابي»: screen=${state.kind}; text=${state.text.slice(0, 160)}`);
        await snap(page, '06-after-account-save');
      }
    } else {
      step('button is locked', true, 'nothing to press');
    }
  } catch (error) {
    step('trial stopped', false, error && error.message);
    await snap(page, '99-stopped');
  } finally {
    log('RESULT|account: ' + EMAIL + ' (remove it and its cart and «حسابي» rows)');
    for (const line of result) log('RESULT|' + line);
    log('NET|' + [...new Set(net)].join(' ; '));
    for (const p of [...new Set(problems)].slice(0, 12)) log('PROBLEM|' + p);
    await browser.close();
  }
})();
