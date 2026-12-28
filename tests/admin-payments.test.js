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

/* Closing a case from its row. The form is drawn for a case that is open AND has an evidence rule; the database decides, so the page words each answer exactly. */
const caseRow = (extra = {}) => ({ id: 'd-1', kind: 'notice_missing', evidenceType: 'notice_arrived', status: 'open', openedAt: '2026-12-07T10:00:00Z', requestId: 'r', trackingNumber: 'ELN-1', storeId: 's', storeName: 'متجر <b>x</b>', detail: {}, ...extra });

test('only an open case that has an evidence rule offers the closing form; the others say why they do not', () => {
  const { page } = load();
  const open = page.casesMarkup([caseRow()]);
  assert.match(open, /<form class="case-close-form" data-case-form="d-1"/);
  assert.match(open, /<input type="hidden" name="reasonType" value="notice_arrived">/, 'the type of evidence comes from the case, not from a choice');
  assert.match(open, /الدليل المطلوب: وصول إشعار المتجر الثاني/);
  assert.match(open, /كل محاولة تُسجَّل باسمك/);
  assert.match(open, /name="treatment"[^>]*maxlength="200"/);
  assert.match(open, /<textarea name="note"[^>]*maxlength="2000"/);
  assert.match(open, /name="reference"[^>]*maxlength="160" dir="ltr"/);
  assert.doesNotMatch(open, /<b>x<\/b>/, 'a store name stays text');
  const noRule = page.casesMarkup([caseRow({ kind: 'payment_after_cancel', evidenceType: null })]);
  assert.doesNotMatch(noRule, /<form/, 'a case whose evidence would be a refund notice has no form');
  assert.match(noRule, /تبقى مفتوحة حتى يصل إشعار استرداد موثَّق/);
  assert.doesNotMatch(page.casesMarkup([caseRow({ status: 'closed' })]), /<form/, 'a closed case has none');
  assert.doesNotMatch(page.casesMarkup([caseRow({ evidenceType: 'anything_else' })]), /<form/, 'an evidence type the page does not know offers nothing');
  assert.doesNotMatch(page.casesMarkup([caseRow({ evidenceType: '"><script>x</script>' })]), /<script/);
});

test('every evidence type the server can name has a sentence on this page', () => {
  const { page } = load();
  const server = require('../api/platform-discrepancies.js').EVIDENCE_TYPES;
  for (const type of new Set(Object.values(server).filter(Boolean))) {
    const markup = page.casesMarkup([caseRow({ evidenceType: type })]);
    assert.match(markup, /data-case-form/, `${type} has a form`);
    assert.doesNotMatch(markup, /الدليل المطلوب: (undefined|null)/, `${type} is explained in words`);
  }
});

test('the answer to a closing attempt is worded from the database\'s own answer', () => {
  const { page } = load();
  const accepted = page.closeOutcomeText({ accepted: true, evidence: { notificationId: 'n-1', merchantOrderNumber: 'M-1', collected: 1250.5 } });
  assert.match(accepted, /^أُغلقت الحالة/);
  assert.match(accepted, /رقم الإشعار: n-1/);
  assert.match(accepted, /رقم طلب المتجر: M-1/);
  assert.match(accepted, /المبلغ المحصَّل: /);
  assert.match(page.closeOutcomeText({ accepted: true, evidence: {} }), /^أُغلقت الحالة\. وجدت المنصة الدليل في سجلاتها\.$/);
  assert.match(page.closeOutcomeText({ accepted: false, reason: 'no_evidence_found' }), /لا يُقبل الإغلاق بالكلام.*سُجّلت محاولتك/);
  assert.match(page.closeOutcomeText({ accepted: false, reason: 'no_evidence_rule' }), /لا قاعدة دليل/);
  assert.match(page.closeOutcomeText({ accepted: false, reason: 'wrong_evidence_type', expected: 'carrier_confirmed' }), /الدليل المطلوب: إشعار جديد من شركة الشحن/);
  assert.doesNotMatch(page.closeOutcomeText({ accepted: false, reason: 'constructor' }), /undefined|function/, 'a reason the page does not know is the plain refusal');
  assert.match(page.closeOutcomeText({ accepted: false, reason: 'constructor' }), /لم تُغلق الحالة/);
  assert.match(page.closeOutcomeText(null), /لم تُغلق الحالة/);
});

test('the closing codes of the server become sentences an admin can act on', () => {
  const { page } = load();
  for (const code of ['invalid_treatment', 'invalid_note', 'invalid_reference', 'invalid_reason_type', 'discrepancy_not_found', 'already_closed', 'actor_required', 'discrepancy_close_failed']) {
    const text = page.explain(new Error(code));
    assert.ok(text && text !== code && /[\u0600-\u06FF]/.test(text), `${code} has an Arabic sentence`);
  }
  assert.match(page.explain(new Error('already_closed')), /أُغلقت من قبل/);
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
  for (const id of ['paymentsError', 'channelForm', 'channelStore', 'channelProvider', 'channelResult', 'channelList', 'channelLog', 'discrepancyList', 'discrepancyMore', 'discrepancyStatus', 'discrepancyResult']) {
    assert.equal((html.match(new RegExp(`\\sid="${id}"`, 'g')) || []).length, 1, id);
  }
  assert.match(html, /<input name="verificationKey" type="password"[^>]*autocomplete="off"/, 'the key is typed into a password field that no browser fills in');
});

/* The carrier half of the page (قنوات الشحن). The secret of a carrier channel is made by the server and shown once, in a box of its own, right after it is made: no card,
   list or log can draw it, even if a row carried one. */
const carrierChannel = (extra = {}) => ({ id: 'k1', storeId: 's1', storeName: 'متجر <b>الشحن</b>', carrier: 'bosta', status: 'pending_test', verifiedAt: null, lastEventAt: null, createdAt: '2026-12-01T10:00:00Z', notes: 'ملاحظة "y"', ...extra });
const carrierRow = (extra = {}) => ({ id: 'n1', channelId: 'k1', storeId: 's1', carrier: 'bosta', waybill: '48089608', reference: 'ELN-20261201-000001', stateCode: 45, status: 'delivered', codAmount: 1250.5, deliveryProven: true, outcome: 'applied', receivedAt: '2026-12-01T11:00:00Z', ...extra });

test('a carrier channel card tells the state, offers the right buttons, says what the store must set at its carrier, and escapes every database text', () => {
  const { page } = load();
  const pending = page.carrierMarkup(carrierChannel());
  assert.match(pending, /بانتظار إشعار من شركة الشحن/);
  assert.match(pending, /data-carrier-action="verify"/, 'a channel waiting for its first notice can be switched on');
  assert.match(pending, /data-carrier-action="disable"/);
  assert.match(pending, /data-carrier-action="rotate"[^>]*data-store-id="s1"[^>]*data-carrier="bosta"/);
  assert.match(pending, /channel-url/);
  assert.match(pending, /Authorization/);
  assert.match(pending, /businessReference/);
  assert.doesNotMatch(pending, /<b>الشحن<\/b>/, 'the store name is escaped');
  assert.match(pending, /&lt;b&gt;الشحن&lt;\/b&gt;/);
  assert.match(pending, /&quot;y&quot;/, 'the notes are escaped');
  const verified = page.carrierMarkup(carrierChannel({ status: 'verified', verifiedAt: '2026-12-01T12:00:00Z' }));
  assert.match(verified, /مفعّلة/);
  assert.doesNotMatch(verified, /data-carrier-action="verify"/, 'a channel already on has no «تفعيل»');
  assert.match(verified, /data-carrier-action="disable"/);
  assert.match(verified, /data-carrier-action="rotate"/);
  const disabled = page.carrierMarkup(carrierChannel({ status: 'disabled' }));
  assert.match(disabled, /متوقفة/);
  assert.doesNotMatch(disabled, /data-carrier-action="(verify|disable)"/);
  assert.match(disabled, /data-carrier-action="rotate"/, 'a switched-off channel comes back only with a new secret');
});

test('the verified-channel hint does not call a carrier notice proof of its own: the carrier signs nothing, so it is the store\'s account that says so', () => {
  const { page } = load();
  const verified = page.carrierMarkup(carrierChannel({ status: 'verified' }));
  assert.match(verified, /بيّنة من حساب المتجر لدى الناقل/);
  assert.doesNotMatch(verified, /إثبات قاطع|مضمون|موثّق من الناقل/);
});

test('a hostile row cannot reach the page as a live tag, and no secret or hash is ever drawn from a carrier row', () => {
  const { page } = load();
  const evil = '"><img src=x onerror=alert(1)>';
  const hash = 'ab'.repeat(32);
  const channel = carrierChannel({ storeName: evil, carrier: evil, id: evil, storeId: evil, notes: evil, secret: SECRET, secret_hash: hash, secretHash: hash });
  const row = carrierRow({ channelId: evil, carrier: evil, waybill: evil, reference: evil, status: evil, outcome: evil, receivedAt: evil, stateCode: evil, secret: SECRET, payload_hash: hash, payloadHash: hash });
  const markup = page.carriersMarkup([channel]) + page.carrierLogMarkup([row], [channel]);
  assert.doesNotMatch(markup, /<img/i);
  assert.equal(markup.includes(evil), false, 'the hostile text never appears unescaped');
  assert.equal(markup.includes(SECRET), false);
  assert.equal(markup.includes(hash), false);
});

test('the platform\'s own reading of a carrier (by the waybill) has no channel card, but its steps are in the log under a name that says so', () => {
  const { page } = load();
  const poll = carrierChannel({ id: 'p1', carrier: 'bosta-poll', source: 'poll', status: 'verified' });
  const hook = carrierChannel({ id: 'k1' });
  const cards = page.carriersMarkup([poll, hook]);
  assert.equal((cards.match(/<article/g) || []).length, 1, 'only the merchant\'s channel is a card: the reading has no secret and no switch');
  assert.match(page.carriersMarkup([poll]), /لا توجد قنوات شحن بعد/, 'a reading alone is not a channel');
  const log = page.carrierLogMarkup([carrierRow({ channelId: 'p1', carrier: 'bosta-poll', outcome: 'applied' })], [poll, hook]);
  assert.match(log, /Bosta[^<]*\(تتبّع الخادم\)|بوسطة[^<]*\(تتبّع الخادم\)/, 'the log names it as the server\'s own tracking');
});

test('the carrier lists say so when empty, and the log names each notice\'s fate and the shipping state in words', () => {
  const { page } = load();
  assert.match(page.carriersMarkup([]), /لا توجد قنوات شحن بعد/);
  assert.match(page.carrierLogMarkup([], []), /لم يصل أي إشعار من شركات الشحن/);
  const log = row => page.carrierLogMarkup([carrierRow(row)], [carrierChannel()]);
  assert.match(log(), /تم التسليم/);
  assert.match(log(), /ELN-20261201-000001/);
  assert.match(log(), /48089608/);
  assert.match(log(), /سُجّل على الشحنة/);
  assert.match(log(), /ثبّت البيع/, 'a notice that proved the delivery says so');
  assert.doesNotMatch(log({ deliveryProven: false }), /ثبّت البيع/, 'and one that did not, does not');
  assert.match(log({ outcome: 'test_received', deliveryProven: false }), /إشعار تجريبي \(لم يُطبَّق\)/);
  assert.match(log({ outcome: 'waybill_conflict', deliveryProven: false }), /بوليصة مختلفة/);
  assert.match(log({ outcome: 'ignored_out_of_order', deliveryProven: false }), /أقدم من الحالية/);
  assert.match(log({ outcome: 'unmatched_reference', deliveryProven: false }), /لا يطابق طلبًا/);
  assert.match(log({ outcome: 'state_rejected', deliveryProven: false }), /حالة اختلاف/);
  assert.match(log({ status: null, stateCode: 10, outcome: 'logged_only', deliveryProven: false }), /حالة لا تغيّر الشحنة/, 'a state that changes nothing is said so, with its number');
  assert.match(log({ status: null, stateCode: 10, outcome: 'logged_only', deliveryProven: false }), /رقم 10/);
});

test('every outcome the database can give a carrier notice has a sentence', () => {
  const sql = fs.readFileSync(path.join(root, 'supabase', 'migrations', '20261130123011_stage2_carrier_notices.sql'), 'utf8');
  // What the log table accepts is what can be drawn (a notice answered «duplicate» or «not ours» is not logged at all).
  const check = sql.match(/outcome text not null check \(outcome in \(([^)]*)\)\)/);
  assert.ok(check, 'the log\'s outcome check is found');
  const outcomes = new Set([...check[1].matchAll(/'([a-z_]+)'/g)].map(match => match[1]));
  assert.equal(outcomes.size, 7);
  const { page } = load();
  for (const outcome of outcomes) {
    const markup = page.carrierLogMarkup([carrierRow({ outcome, deliveryProven: false })], [carrierChannel()]);
    assert.doesNotMatch(markup, new RegExp(`>${outcome}<`), `${outcome} is shown in words`);
  }
});

test('the carrier discrepancy kinds each have their sentence, and the codes the carrier door refuses with become sentences an admin can act on', () => {
  const { page } = load();
  const row = kind => page.casesMarkup([{ id: 'd', kind, status: 'open', openedAt: '2026-12-01T11:00:00Z', requestId: 'r', trackingNumber: 'ELN-1', storeId: 's', storeName: 'متجر', detail: {} }]);
  for (const kind of ['carrier_after_cancel', 'carrier_unpaid', 'carrier_waybill_conflict', 'cod_amount_missing', 'cod_amount_mismatch', 'delivery_unconfirmed']) {
    assert.doesNotMatch(row(kind), new RegExp(`>${kind}<`), `${kind} is shown in words`);
    assert.doesNotMatch(row(kind), /حالة اختلاف<\/td>/, `${kind} has a sentence of its own`);
  }
  assert.match(row('delivery_unconfirmed'), /بلا علامة إثبات التسليم/);
  assert.match(page.explain(new Error('no_carrier_notice')), /شحنة تجريبية/);
  assert.match(page.explain(new Error('unsupported_carrier')), /غير مدعومة/);
  assert.match(page.explain(new Error('invalid_carrier')), /غير صالح/);
});

test('every kind of discrepancy the database can open has a sentence on this page', () => {
  // The kinds the database accepts are the ones in the latest definition of the check on the table (the newest migration that sets it).
  const dir = path.join(root, 'supabase', 'migrations');
  let latest = null;
  for (const file of fs.readdirSync(dir).sort()) {
    const sql = fs.readFileSync(path.join(dir, file), 'utf8');
    const match = sql.match(/order_discrepancies_kind_check\s+check\s*\(kind in \(([^)]*)\)\)/i);
    if (match) latest = match[1];
  }
  assert.ok(latest, 'the check is found');
  const kinds = new Set([...latest.matchAll(/'([a-z_]+)'/g)].map(match => match[1]));
  assert.equal(kinds.size, 17, 'the pattern finds the kinds');
  const { page } = load();
  for (const kind of kinds) {
    const markup = page.casesMarkup([{ id: 'd', kind, status: 'open', openedAt: '2026-12-01T11:00:00Z', requestId: 'r', trackingNumber: 'ELN-1', storeId: 's', storeName: 'متجر', detail: {} }]);
    assert.doesNotMatch(markup, new RegExp(`>${kind}<`), `${kind} is shown in words`);
    assert.doesNotMatch(markup, /<td>حالة اختلاف<\/td>/, `${kind} has a sentence of its own, not the generic one`);
  }
});

test('the alert centre knows the alerts the carrier channels raise, and sends them to this page', () => {
  const alerts = fs.readFileSync(path.join(root, 'admin-alerts.js'), 'utf8');
  const sql = fs.readFileSync(path.join(root, 'supabase', 'migrations', '20261130123011_stage2_carrier_notices.sql'), 'utf8');
  const raised = new Set([...sql.matchAll(/notify_platform_admin\('([a-z_]+)'/g)].map(match => match[1]));
  for (const type of ['carrier_channel_test', 'carrier_unmatched', 'carrier_exception', 'order_discrepancy']) assert.ok(raised.has(type), `${type} is raised by the migration`);
  for (const type of raised) assert.match(alerts, new RegExp(`${type}:\\s*\\{[^}]*href: '#payments'`), `${type} opens the payments page`);
  assert.doesNotMatch(alerts, /order_discrepancy:\s*\{\s*label: 'حالة اختلاف في دفع طلب'/, 'a discrepancy may be about shipping now');
});

test('the carrier secret is only ever set as text, kept nowhere, and the html carries the pieces the script asks for', () => {
  assert.doesNotMatch(source, /localStorage|sessionStorage|indexedDB/, 'no browser storage on this page');
  assert.match(source, /code\.textContent = String\(secret/);
  assert.doesNotMatch(source, /innerHTML[^;\n]*secret/i, 'the secret never goes through markup');
  assert.doesNotMatch(source, /console\./);
  const html = fs.readFileSync(path.join(root, 'platform-dashboard.html'), 'utf8');
  for (const id of ['carrierForm', 'carrierStore', 'carrierName', 'carrierResult', 'carrierSecretBox', 'carrierSecret', 'carrierSecretCopy', 'carrierSecretHide', 'carrierList', 'carrierLog']) {
    assert.equal((html.match(new RegExp(`\\sid="${id}"`, 'g')) || []).length, 1, id);
  }
  assert.match(html, /id="carrierSecretBox"[^>]*\shidden/, 'the box starts hidden');
  assert.match(html, /<code id="carrierSecret" dir="ltr"><\/code>/, 'and empty, and read left to right');
  assert.doesNotMatch(html, /<input[^>]*name="(secret|verificationKey)"[^>]*id="carrier|id="carrier[^>]*name="(secret)"/, 'the admin never types a carrier secret: the server makes it');
  assert.match(html, /قنوات الدفع والشحن/);
});
