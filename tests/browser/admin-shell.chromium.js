'use strict';
/* The admin panel (platform-dashboard.html) in a real Chromium: sign-in gate, moving between pages without reloading, the first-notice list and its
   detail, the messages page, the alert strip with its sound, and the phone layout. Every /api call is answered here with made-up data and nothing
   reaches the live site, Supabase or any store. */
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./harness.js');

const pw = H.loadPlaywright();
const M = require('./admin-mock.js');
const { PAGES, id, ago, EVIL } = M;

let browser, server;
test.before(async () => { server = await H.startServer(); browser = await pw.chromium.launch({ args: ['--no-sandbox'] }); });
test.after(async () => { if (browser) await browser.close(); if (server) await server.stop(); });

/* An admin panel with a fake server behind it. `world` is what the server holds right now; a test changes it to make news arrive. */
async function openPanel(size, options = {}) {
  const { context, problems } = await H.openContext(browser, server, size);
  const world = M.newWorld(options);
  await M.installFakeServer(context, world, options);
  const errors = [];
  const page = await context.newPage();
  H.watchErrors(page, errors);
  return { context, page, world, errors, problems };
}
const open = (panel, hash = '') => panel.page.goto(H.SITE + '/platform-dashboard.html' + hash, { waitUntil: 'load' });
const notes = page => page.evaluate(() => window.__notes);
/* The drawer slides in from the side, so "closed" means it sits outside the screen, not that it is display:none. */
const drawerOnScreen = page => page.evaluate(() => { const box = document.querySelector('#adminNav').getBoundingClientRect(); return box.right > 0 && box.left < window.innerWidth; });
const csp = page => page.evaluate(() => window.__csp);
const overflow = page => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test('no session shows the sign-in card; signing in with the real form opens the panel on its overview', async () => {
  const panel = await openPanel(H.WIDTHS[2], { signedIn: false });
  try {
    await open(panel);
    await panel.page.waitForSelector('#login:not([hidden])');
    assert.equal(await panel.page.locator('#app').isHidden(), true);
    assert.equal(panel.world.calls.filter(call => call.includes('platform-')).length, 0, 'nothing is asked of the server before sign-in');
    // The "are you a person" box (Cloudflare) cannot be solved here: it is replaced by an answer that gives an empty token.
    await panel.page.evaluate(() => { window.ElanTurnstile.token = async () => ''; });
    await panel.page.fill('#loginForm [name="email"]', 'admin@example.invalid');
    await panel.page.fill('#loginForm [name="password"]', 'not-a-real-password');
    await panel.page.click('#loginForm button[type="submit"]');
    await panel.page.waitForSelector('#app:not([hidden])');
    assert.equal(await panel.page.locator('#login').isHidden(), true);
    assert.equal(panel.world.loginBody.email, 'admin@example.invalid');
    assert.match(await panel.page.textContent('#pageTitle'), /الرئيسية/);
    assert.deepEqual(panel.errors, []);
  } finally { await panel.context.close(); }
});

test('an account that is not a platform admin, and a session that has ended, are sent back to sign-in with the reason', async () => {
  const wrong = await openPanel(H.WIDTHS[2], { status: 403 });
  try {
    await open(wrong);
    await wrong.page.waitForSelector('#login:not([hidden])');
    assert.equal(await wrong.page.locator('#app').isHidden(), true);
    assert.match(await wrong.page.textContent('#message'), /غير مصرح/);
  } finally { await wrong.context.close(); }
  const ended = await openPanel(H.WIDTHS[2], { status: 401 });
  try {
    await open(ended);
    await ended.page.waitForSelector('#login:not([hidden])');
    assert.equal(await ended.page.evaluate(() => localStorage.getItem('elan_auth_session')), null, 'the dead session is removed');
  } finally { await ended.context.close(); }
});

test('moving through all ten pages never reloads the document, and each shows its own heading and menu mark', async () => {
  const panel = await openPanel(H.WIDTHS[2]);
  try {
    await open(panel);
    await panel.page.waitForSelector('#app:not([hidden])');
    await panel.page.evaluate(() => { window.__kept = 'same document'; });
    for (const key of PAGES) {
      await panel.page.click(`#adminNav a[data-page="${key}"]`);
      await panel.page.waitForFunction(k => !document.querySelector(`#page-${k}`).hidden, key);
      assert.equal(await panel.page.evaluate(() => location.hash), `#${key}`);
      assert.equal(await panel.page.locator('.page:not([hidden])').count(), 1, `only ${key} is open`);
      assert.equal(await panel.page.getAttribute(`#adminNav a[data-page="${key}"]`, 'aria-current'), 'page');
      assert.ok((await panel.page.textContent('#pageTitle')).trim().length > 2);
    }
    assert.equal(await panel.page.evaluate(() => window.__kept), 'same document', 'no reload happened');
    assert.deepEqual(await csp(panel.page), [], 'the page security policy blocked nothing the panel needs');
    await panel.page.goBack();
    assert.equal(await panel.page.evaluate(() => window.__kept), 'same document', 'the back button moves between pages inside the document');
    await open(panel, '#nonsense');
    await panel.page.waitForSelector('#app:not([hidden])');
    assert.equal(await panel.page.locator('#page-overview').isVisible(), true, 'an unknown address opens the overview');
    assert.deepEqual(panel.errors, []);
  } finally { await panel.context.close(); }
});

test('the payment channels page shows each channel with its notice address, keeps made-up markup inert, and never shows a key', async () => {
  const panel = await openPanel(H.WIDTHS[2]);
  try {
    await open(panel, '#payments');
    await panel.page.waitForSelector('#channelList .channel-card');
    assert.equal(await panel.page.locator('#channelList .channel-card').count(), 3);
    assert.equal(await panel.page.locator('#channelList [data-channel-action="verify"]').count(), 1, 'only the channel still waiting for its test offers activation');
    const text = await panel.page.textContent('#channelList');
    assert.ok(text.includes('/api/provider-payment-paymob'), 'the address to give the store is shown');
    assert.equal(await panel.page.evaluate(() => window.__xss), undefined, 'a hostile store name never ran');
    assert.equal(await panel.page.locator('#channelList img, #channelList b').count(), 0, 'markup in a name or a note stays text');
    assert.equal(await panel.page.getAttribute('#channelForm [name="verificationKey"]', 'type'), 'password');
    assert.equal(await panel.page.locator('#channelLog tbody tr').count(), 1, 'the notice log lists what arrived');
    assert.equal(await panel.page.locator('#discrepancyList tbody tr').count(), 2, 'the open cases are listed');
    assert.deepEqual(await csp(panel.page), []);
    assert.deepEqual(panel.errors, []);
  } finally { await panel.context.close(); }
});

test('the carrier channels: cards with the notice address, made-up markup inert, and the secret shown once as text, then hidden for good', async () => {
  const panel = await openPanel(H.WIDTHS[2]);
  try {
    const dialogs = [];
    panel.page.on('dialog', dialog => { dialogs.push(dialog.message()); dialog.accept(); });
    await open(panel, '#payments');
    await panel.page.waitForSelector('#carrierList .channel-card');
    assert.equal(await panel.page.locator('#carrierList .channel-card').count(), 2);
    assert.equal(await panel.page.locator('#carrierList [data-carrier-action="verify"]').count(), 1, 'only the channel still waiting for its first notice offers activation');
    assert.ok((await panel.page.textContent('#carrierList')).includes('/api/carrier-notice-bosta'), 'the address to give the store is shown');
    assert.equal(await panel.page.evaluate(() => window.__xss), undefined, 'a hostile store name never ran');
    assert.equal(await panel.page.locator('#carrierList img, #carrierList b').count(), 0, 'markup in a name or a note stays text');
    assert.equal(await panel.page.locator('#carrierLog tbody tr').count(), 1, 'the notice log lists what arrived');
    assert.match(await panel.page.textContent('#carrierLog'), /ثبّت البيع/);
    assert.equal(await panel.page.locator('#carrierSecretBox').isHidden(), true, 'no secret before one is made');
    // The fake server answers with a recognisable secret: the page must show it once, as text, and keep no copy.
    const SECRET = 'f'.repeat(64);
    await panel.page.waitForSelector(`#carrierStore option[value="${id(91)}"]`, { state: 'attached' });
    await panel.page.selectOption('#carrierStore', id(91));
    await panel.page.click('#carrierForm button[type="submit"]');
    await panel.page.waitForSelector('#carrierSecretBox:not([hidden])');
    assert.equal(await panel.page.textContent('#carrierSecret'), SECRET);
    assert.equal(await panel.page.evaluate(() => getComputedStyle(document.querySelector('#carrierSecret')).direction), 'ltr');
    assert.equal(dialogs.length, 1, 'a store that already has a channel is asked about before its old secret is cancelled');
    assert.match(dialogs[0], /يُبطل السرّ القديم/);
    assert.equal((await panel.page.textContent('#carrierList')).includes(SECRET), false, 'the list never draws it');
    assert.equal(await panel.page.evaluate(secret => ['localStorage', 'sessionStorage'].some(name => Object.keys(window[name]).some(key => String(window[name].getItem(key)).includes(secret))), SECRET), false, 'it is stored nowhere');
    await panel.page.click('#carrierSecretHide');
    assert.equal(await panel.page.locator('#carrierSecretBox').isHidden(), true);
    assert.equal(await panel.page.textContent('#carrierSecret'), '', 'hiding empties it');
    assert.equal((await panel.page.content()).includes(SECRET), false, 'nothing of it is left in the page');
    assert.deepEqual(await csp(panel.page), []);
    assert.deepEqual(panel.errors, []);
  } finally { await panel.context.close(); }
});

test('a case with an evidence rule is closed from its own row: the admin asks, the database decides, a refusal keeps the form and an acceptance removes the case', async () => {
  const panel = await openPanel(H.WIDTHS[2]);
  try {
    const dialogs = [];
    panel.page.on('dialog', dialog => { dialogs.push(dialog.message()); dialog.accept(); });
    await open(panel, '#payments');
    await panel.page.waitForSelector('#discrepancyList tbody tr');
    assert.equal(await panel.page.locator('#discrepancyList form[data-case-form]').count(), 1, 'only the case that has a rule offers a form');
    assert.match(await panel.page.textContent('#discrepancyList'), /ولم يُربط هذا بعد/, 'the case without a rule says it stays open and why');
    assert.equal(await panel.page.evaluate(() => window.__xss), undefined, 'a hostile store name never ran');
    assert.equal(await panel.page.locator('#discrepancyList img').count(), 0, 'markup in a name stays text');
    await panel.page.click('#discrepancyList .case-close > summary');
    assert.equal(await panel.page.locator('#discrepancyList .case-close-form').isVisible(), true);
    assert.match(await panel.page.textContent('#discrepancyList .case-close-form .case-hint'), /الدليل المطلوب: إشعار ثانٍ من المتجر/);
    // Nothing is sent while a field is missing.
    await panel.page.click('#discrepancyList .case-close-form button[type="submit"]');
    assert.match(await panel.page.textContent('#discrepancyList .case-result'), /ما عولج/);
    assert.equal(panel.world.closeCalls.length, 0, 'an incomplete form never reaches the server');
    const fill = async () => {
      await panel.page.fill('#discrepancyList [name="treatment"]', 'طلبنا من المتجر إشعارًا مصحَّحًا');
      await panel.page.fill('#discrepancyList [name="note"]', 'اتصلنا بالمتجر وأرسل إشعارًا جديدًا بالمنتجات الصحيحة');
      await panel.page.fill('#discrepancyList [name="reference"]', 'TICKET-5521');
    };
    await fill();
    // The fake database holds no evidence: a refusal is shown in the form, the form keeps what was typed, and the case stays listed.
    await panel.page.click('#discrepancyList .case-close-form button[type="submit"]');
    await panel.page.waitForFunction(() => /لم تُغلق الحالة/.test(document.querySelector('#discrepancyList .case-result').textContent));
    assert.match(await panel.page.textContent('#discrepancyList .case-result'), /لا يُقبل الإغلاق بالكلام/);
    assert.equal(panel.world.closeCalls.length, 1);
    assert.deepEqual(Object.keys(panel.world.closeCalls[0]).sort(), ['id', 'note', 'reasonType', 'reference', 'treatment']);
    assert.equal(panel.world.closeCalls[0].reasonType, 'corrected_notice', 'the page asks for the evidence type its kind needs');
    assert.equal(panel.world.closeCalls[0].reference, 'TICKET-5521');
    assert.equal(await panel.page.inputValue('#discrepancyList [name="reference"]'), 'TICKET-5521', 'a refusal keeps what the admin typed');
    assert.equal(await panel.page.locator('#discrepancyList tbody tr').count(), 2, 'a refused case stays open');
    // The database now holds the evidence: the case is closed and leaves the open list, with the evidence it found shown above the list.
    panel.world.holdsEvidence = true;
    await panel.page.click('#discrepancyList .case-close-form button[type="submit"]');
    await panel.page.waitForFunction(() => document.querySelectorAll('#discrepancyList tbody tr').length === 1);
    const outcome = await panel.page.textContent('#discrepancyResult');
    assert.match(outcome, /أُغلقت الحالة/);
    assert.match(outcome, /M-1001/, 'the evidence the database found is shown');
    assert.equal(dialogs.length, 2, 'each of the two attempts was confirmed first, and the empty form never asked');
    assert.match(dialogs[0], /تُسجَّل هذه المحاولة باسمك/);
    assert.deepEqual(await csp(panel.page), []);
    assert.deepEqual(panel.errors, []);
  } finally { await panel.context.close(); }
});

test('the old customers and stores addresses land on their new pages', async () => {
  const panel = await openPanel(H.WIDTHS[2]);
  try {
    await panel.page.goto(H.SITE + '/customers-dashboard.html', { waitUntil: 'load' });
    await panel.page.waitForURL(/platform-dashboard\.html#customers/);
    await panel.page.waitForSelector('#page-customers:not([hidden])');
    await panel.page.goto(H.SITE + '/stores-dashboard.html', { waitUntil: 'load' });
    await panel.page.waitForURL(/platform-dashboard\.html#stores/);
    await panel.page.waitForSelector('#page-stores:not([hidden])');
  } finally { await panel.context.close(); }
});

test('the first-notice page lists the notices, opens one in full, and shows store text as text', async () => {
  const panel = await openPanel(H.WIDTHS[2]);
  try {
    await open(panel, '#first-notices');
    await panel.page.waitForSelector('.notice-row');
    assert.equal(await panel.page.locator('.notice-row').count(), 5);
    await panel.page.click('.notice-row >> nth=0');
    await panel.page.waitForSelector('#noticeDetail .slip-head, #noticeDetail header');
    const detail = await panel.page.textContent('#noticeDetail');
    assert.match(detail, /ELN-TEST-0001/);
    assert.match(detail, /عود ملكي/);
    assert.match(detail, /PAY-TEST-123/);
    // the notice whose store name is an attack: it stays text, in the list and in the detail
    await panel.page.click('.notice-row[data-notice-id$="103"]');
    await panel.page.waitForFunction(() => /ELN-TEST-0003/.test(document.querySelector('#noticeDetail').textContent));
    assert.equal(await panel.page.locator('#noticeList img, #noticeDetail img').count(), 0, 'no tag from store text became an element');
    assert.match(await panel.page.textContent('#noticeDetail'), /<img src=x/);
    assert.equal(await panel.page.evaluate(() => window.__xss === undefined), true);
    assert.deepEqual(panel.errors, []);
  } finally { await panel.context.close(); }
});

test('on a phone a first notice replaces the list, and «الرجوع إلى القائمة» brings the list back', async () => {
  const panel = await openPanel(H.WIDTHS[0]);
  try {
    await open(panel, '#first-notices');
    await panel.page.waitForSelector('.notice-row');
    await panel.page.click('.notice-row >> nth=1');
    await panel.page.waitForFunction(() => /ELN-TEST-0002/.test(document.querySelector('#noticeDetail').textContent));
    assert.equal(await panel.page.locator('.notice-row').first().isHidden(), true, 'the list steps aside');
    assert.equal(await overflow(panel.page), 0);
    await panel.page.click('[data-notice-back]');
    await panel.page.waitForSelector('.notice-row', { state: 'visible' });
    assert.equal(await panel.page.locator('.notice-row').count(), 5);
    assert.deepEqual(panel.errors, []);
  } finally { await panel.context.close(); }
});

test('the messages page lists everything, filters to unread, and «تمت القراءة» changes the counts everywhere', async () => {
  const panel = await openPanel(H.WIDTHS[2]);
  try {
    await open(panel, '#messages');
    await panel.page.waitForSelector('.message');
    assert.equal(await panel.page.locator('.message').count(), 3);
    assert.equal(await panel.page.locator('.message.is-unread').count(), 2);
    assert.equal((await panel.page.textContent('#bellCount')).trim(), '٢');
    await panel.page.click('#messagesTabUnread');
    await panel.page.waitForFunction(() => document.querySelectorAll('.message').length === 2);
    await panel.page.click('[data-message-read]:first-of-type >> nth=0');
    await panel.page.waitForFunction(() => document.querySelectorAll('.message').length === 1);
    assert.deepEqual(panel.world.patches, [{ id: id(1) }]);
    assert.equal((await panel.page.textContent('#bellCount')).trim(), '١');
    await panel.page.click('#messagesReadAll');
    await panel.page.waitForFunction(() => document.querySelectorAll('.message').length === 0);
    assert.deepEqual(panel.world.patches[1], { all: true });
    assert.equal(await panel.page.locator('#bellCount').isHidden(), true, 'nothing unread: no number on the bell');
    assert.equal(await panel.page.locator('#messagesEmpty').isVisible(), true);
    assert.deepEqual(panel.errors, []);
  } finally { await panel.context.close(); }
});

test('a new message appears at the top at once with a chime, the opening poll stays silent, and a request for a decision sounds three notes', async () => {
  const panel = await openPanel(H.WIDTHS[2]);
  try {
    await open(panel);
    await panel.page.waitForSelector('#app:not([hidden])');
    assert.equal(await panel.page.locator('#alertStrip').isHidden(), true, 'what was already waiting is not announced as news');
    assert.equal(await notes(panel.page), 0);
    // nobody presses the sound button: the sound counts as on from the start, and the first click anywhere lets the browser start the audio, silently
    assert.equal(await panel.page.evaluate(() => AdminAlerts.state().soundOn), true);
    assert.equal(await panel.page.evaluate(() => localStorage.getItem('elan_admin_sound')), null, 'it chose nothing for the admin');
    await panel.page.mouse.click(3, 3);
    await panel.page.waitForFunction(() => document.querySelector('#soundToggle').dataset.state === 'on');
    assert.equal(await notes(panel.page), 0, 'starting the audio plays nothing');

    panel.world.alerts.unshift({ id: id(50), type: 'order_payment_recorded', title: 'دفع جديد وصل', body: 'الطلب ELN-TEST-0050', isRead: false, createdAt: ago(0), trackingNumber: 'ELN-TEST-0050', requestId: id(150), storeId: id(91) });
    await panel.page.evaluate(() => AdminAlerts.pollOnce());
    await panel.page.waitForSelector('#alertStrip:not([hidden]) .alert-item');
    assert.match(await panel.page.textContent('#alertStripList'), /دفع جديد وصل/);
    assert.equal(await notes(panel.page), 2, 'two notes for news');
    assert.match(await panel.page.title(), /^\(٣\) /, 'the tab title carries the unread count');

    panel.world.alerts.unshift({ id: id(51), type: 'customer_cancel_requested', title: 'عميل يطلب الإلغاء', body: 'الطلب ELN-TEST-0051', isRead: false, createdAt: ago(0), trackingNumber: 'ELN-TEST-0051', requestId: id(151), storeId: id(91) });
    await panel.page.evaluate(() => AdminAlerts.pollOnce());
    await panel.page.waitForFunction(() => document.querySelectorAll('#alertStripList .alert-item').length === 2);
    assert.equal(await notes(panel.page), 5, 'three more notes for something that needs a decision');

    // the same message is not announced twice
    await panel.page.evaluate(() => AdminAlerts.pollOnce());
    assert.equal(await notes(panel.page), 5);
    // pressing the button a while after the audio started is a choice: it turns the sound off, keeps the strip, and stays quiet
    await panel.page.waitForTimeout(800);
    await panel.page.click('#soundToggle');
    await panel.page.waitForFunction(() => document.querySelector('#soundToggle').dataset.state === 'off');
    assert.equal(await panel.page.evaluate(() => localStorage.getItem('elan_admin_sound')), '0');
    panel.world.alerts.unshift({ id: id(52), type: 'order_initial', title: 'طلب بلا صوت', body: '', isRead: false, createdAt: ago(0), trackingNumber: 'ELN-TEST-0052', requestId: id(152), storeId: id(91) });
    await panel.page.evaluate(() => AdminAlerts.pollOnce());
    await panel.page.waitForFunction(() => document.querySelectorAll('#alertStripList .alert-item').length === 3);
    assert.equal(await notes(panel.page), 5);

    // reading from the strip removes the card and tells the server
    await panel.page.click(`[data-alert-read="${id(50)}"]`);
    await panel.page.waitForFunction(() => !document.querySelector('[data-alert-id="00000000-0000-4000-8000-000000000050"]'));
    assert.deepEqual(panel.world.patches[0], { id: id(50) });
    assert.deepEqual(panel.errors, []);
  } finally { await panel.context.close(); }
});

test('text inside an alert is shown as text', async () => {
  const panel = await openPanel(H.WIDTHS[2]);
  try {
    await open(panel);
    await panel.page.waitForSelector('#app:not([hidden])');
    panel.world.alerts.unshift({ id: id(60), type: 'order_initial', title: '<img src=x onerror="window.__xss=1">عنوان', body: '<script>window.__xss=1</script>', isRead: false, createdAt: ago(0), trackingNumber: '', requestId: null, storeId: null });
    await panel.page.evaluate(() => AdminAlerts.pollOnce());
    await panel.page.waitForSelector('#alertStrip:not([hidden]) .alert-item');
    assert.equal(await panel.page.locator('#alertStrip img, #alertStrip script').count(), 0);
    assert.match(await panel.page.textContent('#alertStripList'), /<img src=x/);
    assert.equal(await panel.page.evaluate(() => window.__xss === undefined), true);
  } finally { await panel.context.close(); }
});

test('on a phone the menu is a drawer that opens, closes after choosing a page and with Escape', async () => {
  const panel = await openPanel(H.WIDTHS[0]);
  try {
    await open(panel);
    await panel.page.waitForSelector('#app:not([hidden])');
    assert.equal(await panel.page.getAttribute('#menuToggle', 'aria-expanded'), 'false');
    assert.equal(await drawerOnScreen(panel.page), false, 'closed by default on a phone');
    await panel.page.click('#menuToggle');
    await panel.page.waitForFunction(() => document.body.classList.contains('nav-open'));
    await panel.page.waitForTimeout(350);
    assert.equal(await drawerOnScreen(panel.page), true);
    assert.equal(await panel.page.getAttribute('#menuToggle', 'aria-expanded'), 'true');
    await panel.page.keyboard.press('Escape');
    await panel.page.waitForTimeout(350);
    assert.equal(await drawerOnScreen(panel.page), false, 'Escape closes it');
    assert.equal(await panel.page.getAttribute('#menuToggle', 'aria-expanded'), 'false');
    await panel.page.click('#menuToggle');
    await panel.page.waitForTimeout(350);
    await panel.page.click('#adminNav a[data-page="customers"]');
    await panel.page.waitForSelector('#page-customers:not([hidden])');
    await panel.page.waitForTimeout(350);
    assert.equal(await drawerOnScreen(panel.page), false, 'choosing a page closes the drawer');
    assert.deepEqual(panel.errors, []);
  } finally { await panel.context.close(); }
});

for (const size of H.WIDTHS) {
  test(`${size.name} (${size.width}px): no page scrolls sideways, and nothing the page script raised is an error`, async () => {
    const panel = await openPanel(size);
    try {
      for (const key of PAGES) {
        await open(panel, `#${key}`);
        await panel.page.waitForSelector(`#page-${key}:not([hidden])`);
        if (key === 'first-notices') { await panel.page.waitForSelector('.notice-row'); await panel.page.click('.notice-row >> nth=0'); await panel.page.waitForSelector('#noticeDetail .slip-head, #noticeDetail header'); }
        if (key === 'stores') { await panel.page.waitForSelector('#page-stores tbody tr, #page-stores .store-row'); }
        if (key === 'payments') { await panel.page.waitForSelector('#channelList .channel-card'); await panel.page.waitForSelector('#carrierList .channel-card'); }
        if (key === 'claims') { await panel.page.waitForSelector('#claimsList .activity-table'); await panel.page.waitForSelector('#claimsDebts .activity-table'); }
        await panel.page.waitForTimeout(250);
        assert.equal(await overflow(panel.page), 0, `${key} scrolls sideways at ${size.width}px`);
      }
      assert.deepEqual(await csp(panel.page), []);
      assert.deepEqual(panel.errors, []);
    } finally { await panel.context.close(); }
  });
}
