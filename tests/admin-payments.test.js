const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

/* The «قنوات الدفع» page of the admin panel: what it draws from the server's rows. The script is run with the panel's shared helpers and an empty document
   (no element of the page exists, so nothing binds), and its drawing functions are called directly. */
const root = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'admin-payments.js'), 'utf8');
const common = fs.readFileSync(path.join(root, 'admin-common.js'), 'utf8');
const SECRET = 'unit-test-merchant-hmac-secret-0001';

function load() {
  const context = {
    document: { querySelector: () => null, createElement: () => ({}) },
    location: { origin: 'https://example.test' }, window: {}, fetch: async () => { throw new Error('no network in this test'); },
    Portal: { auth: () => ({}), errorText: (error, fallback) => fallback }, console
  };
  vm.createContext(context);
  // One script, as in the browser: the shared helpers first (their top-level names are visible to the page script), then the page.
  const code = `${common}\nconst __registered = {}; AdminPages.register = (key, spec) => { __registered[key] = spec; return spec; };\n${source}\n({ page: AdminPayments, registered: __registered })`;
  return vm.runInContext(code, context);
}

const channel = (extra = {}) => ({ id: 'c1', storeId: 's1', storeName: 'متجر <b>تجريبي</b>', provider: 'paymob', status: 'pending_test', verifiedAt: null, lastEventAt: null, createdAt: '2026-11-28T10:00:00Z', notes: 'ملاحظة "x"', ...extra });

test('the page registers one module and binds nothing when its elements are absent', () => {
  const { registered } = load();
  assert.deepEqual(Object.keys(registered), ['payments']);
  assert.equal(typeof registered.payments.load, 'function');
  assert.equal(typeof registered.payments.onError, 'function');
});

test('a channel card tells the state, offers the right buttons, and escapes every database text', () => {
  const { page } = load();
  const pending = page.channelMarkup(channel());
  assert.match(pending, /بانتظار إشعار تجريبي/);
  assert.match(pending, /data-channel-action="verify"/, 'a channel waiting for its test notice can be switched on');
  assert.match(pending, /data-channel-action="disable"/);
  assert.match(pending, /data-channel-action="edit"/);
  assert.doesNotMatch(pending, /<b>تجريبي<\/b>/, 'the store name is escaped');
  assert.match(pending, /&lt;b&gt;تجريبي&lt;\/b&gt;/);
  assert.match(pending, /&quot;x&quot;/, 'the notes are escaped');
  const verified = page.channelMarkup(channel({ status: 'verified', verifiedAt: '2026-11-29T10:00:00Z' }));
  assert.match(verified, /مفعّلة/);
  assert.doesNotMatch(verified, /data-channel-action="verify"/, 'a channel already on has no «تفعيل»');
  assert.match(verified, /data-channel-action="disable"/);
  const disabled = page.channelMarkup(channel({ status: 'disabled' }));
  assert.match(disabled, /متوقفة/);
  assert.doesNotMatch(disabled, /data-channel-action="disable"/);
  assert.doesNotMatch(disabled, /data-channel-action="verify"/);
});

test('a hostile row cannot reach the page as a live tag or inline handler, and no key is ever drawn', () => {
  const { page } = load();
  const evil = '"><img src=x onerror=alert(1)>';
  const row = channel({ storeName: evil, provider: evil, id: evil, storeId: evil, notes: evil, verification_key: SECRET });
  const markup = page.channelsMarkup([row]) + page.logMarkup([{ id: 'l', channelId: evil, storeId: 's', provider: evil, eventType: evil, trackingNumber: evil, amount: 5, currency: evil, outcome: evil, receivedAt: evil }], [row])
    + page.casesMarkup([{ id: 'd', kind: evil, status: 'open', openedAt: evil, requestId: 'r', trackingNumber: evil, storeId: 's', storeName: evil, detail: { amount: 5, currency: evil } }]);
  assert.doesNotMatch(markup, /<img/i);
  assert.equal(markup.includes(evil), false, 'the hostile text never appears unescaped');
  assert.equal(markup.includes(SECRET), false, 'the key is not drawn, even if a row carried it');
});

test('the notice address each provider must be told is shown, ready to copy', async () => {
  const { page } = load();
  assert.equal(typeof page.channelsMarkup, 'function');
  assert.match(page.channelsMarkup([channel()]), /channel-url/);
});

test('empty lists say so', () => {
  const { page } = load();
  assert.match(page.channelsMarkup([]), /لا توجد قنوات دفع بعد/);
  assert.match(page.logMarkup([], []), /لم يصل أي إشعار/);
  assert.match(page.casesMarkup([]), /لا توجد حالات اختلاف/);
});

test('the notice log names what became of each notice, in words', () => {
  const { page } = load();
  const base = { id: 'l', channelId: 'c1', storeId: 's1', provider: 'paymob', eventType: 'payment.succeeded', trackingNumber: 'ELN-20261129-000001', amount: 150.5, currency: 'EGP', receivedAt: '2026-11-29T11:00:00Z' };
  const log = outcome => page.logMarkup([{ ...base, outcome }], [channel()]);
  assert.match(log('test_received'), /إشعار تجريبي \(لم يُطبَّق\)/);
  assert.match(log('applied'), /سُجّل على الطلب/);
  assert.match(log('late_after_cancel'), /وصل بعد إلغاء الطلب/);
  assert.match(log('applied'), /ELN-20261129-000001/);
});

test('the discrepancy list gives each kind its sentence and says open or closed', () => {
  const { page } = load();
  const row = { id: 'd', kind: 'payment_after_cancel', status: 'open', openedAt: '2026-11-29T11:00:00Z', requestId: 'r', trackingNumber: 'ELN-1', storeId: 's', storeName: 'متجر', detail: { amount: 250, currency: 'EGP' } };
  assert.match(page.casesMarkup([row]), /وصل تأكيد دفع بعد أن أُلغي الطلب/);
  assert.match(page.casesMarkup([row]), /مفتوحة/);
  assert.match(page.casesMarkup([{ ...row, status: 'closed' }]), /أُغلقت/);
});

test('the server\'s refusal codes become sentences an admin can act on', () => {
  const { page } = load();
  assert.match(page.explain(new Error('no_test_notice')), /إشعار تجريبي/);
  assert.match(page.explain(new Error('verification_key_required')), /مفتاح التحقق/);
  assert.equal(typeof page.explain(new Error('something_else')), 'string');
});

test('the page script has no inline handlers and the html section carries the pieces the script asks for', () => {
  assert.doesNotMatch(source, /\son(click|submit|change)=/);
  const html = fs.readFileSync(path.join(root, 'platform-dashboard.html'), 'utf8');
  for (const id of ['paymentsError', 'channelForm', 'channelStore', 'channelProvider', 'channelResult', 'channelList', 'channelLog', 'discrepancyList', 'discrepancyMore', 'discrepancyStatus']) {
    assert.equal((html.match(new RegExp(`\\sid="${id}"`, 'g')) || []).length, 1, id);
  }
  assert.match(html, /<input name="verificationKey" type="password"[^>]*autocomplete="off"/, 'the key is typed into a password field that no browser fills in');
});
