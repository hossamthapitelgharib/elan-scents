const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

/* The «المطالبات والمديونيات» page of the admin panel (stage 4, step 10). The script runs with the panel's shared helpers and a small fake document:
   what it draws from the server's rows, and the way a payment is entered (the document is uploaded once, the amount is typed and never filled in,
   a refusal changes nothing and says why, an accepted payment clears the form and reloads). The database's own acceptance is tested in tests/claim-settlement.test.sql. */
const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const source = read('admin-claims.js');
const common = read('admin-common.js');
const html = read('platform-dashboard.html');

function element(extra = {}) {
  return { textContent: '', innerHTML: '', hidden: false, value: '', classList: { toggle(name, on) { this.last = [name, on]; } }, addEventListener() {}, ...extra };
}

/* `present` lists the ids that exist in the fake page; with none, the script binds nothing (as in the other panel pages' tests). */
function load({ present = [], responses = [] } = {}) {
  const els = {};
  for (const id of present) els[id] = element();
  const calls = [];
  const opened = [];
  const context = {
    document: { querySelector: selector => els[selector.replace(/^#/, '')] || null, createElement: () => ({}) },
    location: { origin: 'https://example.test' },
    window: { open: (...args) => opened.push(args) },
    FileReader: class { readAsDataURL(file) { this.result = `data:${file.type};base64,${Buffer.from(file.name).toString('base64')}`; this.onload(); } },
    fetch: async (url, options = {}) => {
      calls.push({ url, body: options.body ? JSON.parse(options.body) : null, method: options.method || 'GET' });
      const next = responses.shift();
      if (!next) throw new Error('no network in this test');
      return { ok: next.status === undefined || next.status < 400, status: next.status || 200, json: async () => next.body };
    },
    Portal: { auth: () => ({ Authorization: 'Bearer test' }), errorText: (error, fallback) => fallback },
    console
  };
  vm.createContext(context);
  const code = `${common}\nconst __registered = {}; AdminPages.register = (key, spec) => { __registered[key] = spec; return spec; };\nconst __attention = {}; AdminAttention.set = (key, item) => { __attention[key] = item; };\n${source}\n({ page: AdminClaims, registered: __registered, attention: __attention })`;
  const loaded = vm.runInContext(code, context);
  return { ...loaded, els, calls, opened };
}

const claim = (extra = {}) => ({ id: 'c1', storeId: 's1', storeName: 'متجر <b>تجريبي</b>', claimNumber: 'CLM-000001', trackingNumber: '12-20261205-ELAN-AFNAN-000123-0045', amount: '120.50', rate: 10, status: 'issued', basis: 'return_window_ended', dueAt: '2026-12-20T09:00:00Z', sendCount: 0, lastSendOutcome: null, payment: null, ...extra });
const debt = (extra = {}) => ({ storeId: 's1', storeName: 'متجر تجريبي', claims: 2, amount: '300', overdueClaims: 1, overdueAmount: '120.5', frozenFor: ['claim_unpaid'], ...extra });

test('the page registers one module, and binds nothing when its elements are absent', () => {
  const { registered } = load();
  assert.deepEqual(Object.keys(registered), ['claims']);
  assert.equal(typeof registered.claims.load, 'function');
  assert.equal(typeof registered.claims.onError, 'function');
});

test('the claims list shows number, order, amount, state and payment, with every number left-to-right and every database text escaped', () => {
  const { page } = load();
  const markup = page.claimsMarkup([claim(), claim({ id: 'c2', status: 'overdue', basis: 'platform_data', sendCount: 3, lastSendOutcome: 'responded' }),
    claim({ id: 'c3', status: 'paid', payment: { method: 'instapay', reference: 'REF-778899', paidOn: '2026-12-14', evidenceId: 'e1' } })]);
  assert.match(markup, /<bdi dir="ltr">CLM-000001<\/bdi>/);
  assert.match(markup, /<bdi dir="ltr">12-20261205-ELAN-AFNAN-000123-0045<\/bdi>/, 'a tracking number starts with digits, so it is isolated');
  assert.match(markup, /مستحقة \(قبل موعد السداد\)/);
  assert.match(markup, /مديونية/);
  assert.match(markup, /من بيانات المنصة/, 'a claim issued from the platform\'s own data says so');
  assert.match(markup, /وصلت المتجر/, 'the last send outcome is named, not shown as a code');
  assert.match(markup, /لم تُرسل بعد/);
  assert.match(markup, /إنستا باي/);
  assert.match(markup, /<bdi dir="ltr">REF-778899<\/bdi>/);
  assert.equal((markup.match(/data-claim-evidence=/g) || []).length, 1, 'only a paid claim has a document to open');
  assert.doesNotMatch(markup, /<b>تجريبي<\/b>/);
  assert.match(markup, /&lt;b&gt;تجريبي&lt;\/b&gt;/);
  assert.match(page.claimsMarkup([]), /لا مطالبات بهذه الحالة/);
});

test('a hostile row cannot reach the page as a live tag, a handler or an attribute break-out', () => {
  const { page } = load();
  const evil = '"><img src=x onerror=alert(1)>';
  const markup = page.claimsMarkup([claim({ id: evil, storeName: evil, claimNumber: evil, trackingNumber: evil, status: evil, lastSendOutcome: evil, sendCount: 2,
    payment: { method: evil, reference: evil, paidOn: evil, evidenceId: evil } })])
    + page.debtsMarkup([debt({ storeName: evil, frozenFor: [evil] })], true)
    + page.pickerMarkup([claim({ id: evil, claimNumber: evil, status: evil })], new Set([evil]));
  assert.doesNotMatch(markup, /<img/i);
  assert.doesNotMatch(markup, /"\s*onerror=/i);
  assert.match(markup, /&lt;img src=x onerror=alert\(1\)&gt;/);
});

test('the debts table says what each store owes, what part is past its date and why the store is frozen', () => {
  const { page } = load();
  const markup = page.debtsMarkup([debt(), debt({ storeId: 's2', storeName: 'متجر آخر', overdueClaims: 0, frozenFor: [] }), debt({ storeId: 's3', frozenFor: ['second_notice_missing'] })], false);
  assert.match(markup, /متجر تجريبي/);
  assert.match(markup, /مديونية غير مسددة/);
  assert.match(markup, /لم يصل إشعار المتجر الثاني/);
  assert.doesNotMatch(markup, /المجاميع تحسب أول ألف/);
  assert.match(page.debtsMarkup([debt()], true), /المجاميع تحسب أول ألف مطالبة مفتوحة فقط/, 'a cut list says it is cut');
  assert.match(page.debtsMarkup([], false), /لا مطالبات مفتوحة على أي متجر/);
});

test('the sum the slip must show is exact to the piastre and counts only the ticked claims', () => {
  const { page } = load();
  const claims = [claim({ id: 'a', amount: '0.10' }), claim({ id: 'b', amount: '0.20' }), claim({ id: 'c', amount: '100.05' })];
  assert.equal(page.sumOf(claims, new Set(['a', 'b'])), 0.3, '0.1 + 0.2 is 0.3, not 0.30000000000000004');
  assert.equal(page.sumOf(claims, new Set(['a', 'b', 'c'])), 100.35);
  assert.equal(page.sumOf(claims, new Set()), 0);
  const markup = page.pickerMarkup(claims, new Set(['b']));
  assert.equal((markup.match(/type="checkbox"/g) || []).length, 3);
  assert.equal((markup.match(/ checked>/g) || []).length, 1, 'only the picked one is ticked');
  assert.match(page.pickerMarkup([], new Set()), /لا مطالبات مفتوحة على هذا المتجر/);
});

test('every reason the database can give for refusing a payment has a sentence, and every error the door can give has one', () => {
  const { page } = load();
  const migration = read('supabase/migrations/20261213124435_stage4_claim_settlement.sql');
  const body = migration.slice(migration.indexOf('function public.platform_accept_claim_payment'));
  const reasons = [...new Set([...body.matchAll(/v_why := '([a-z_]+)'/g)].map(match => match[1]))].filter(reason => !['after_claim', 'outside_window'].includes(reason));
  assert.ok(reasons.length >= 9, 'the reasons were read from the migration');
  for (const reason of reasons) assert.ok(page.REASONS[reason], `a sentence for ${reason}`);
  const door = read('api/platform-commission-claims.js');
  const codes = [...new Set([...door.matchAll(/'([a-z]+(?:_[a-z]+)+)'/g)].map(match => match[1]))].filter(code => /^(invalid_|evidence_|unsupported_|store_not_found|actor_required|commission_)/.test(code) && code !== 'evidence_bucket');
  assert.ok(codes.length >= 8);
  const missing = codes.filter(code => !page.ERRORS[code]);
  assert.deepEqual(missing, [], 'an error code of the door that the page would show as a generic failure');
  assert.equal(page.explain(new Error('amount_mismatch_unknown_code')), 'تعذر تنفيذ الطلب، حاول مرة أخرى.');
  assert.equal(page.explain(new Error('actor_required')), page.ERRORS.actor_required);
});

test('opening the page loads the claims and the debts, fills the store picker, and asks for attention only for debts past their date', async () => {
  const ids = ['claimsError', 'claimsDebts', 'claimPayStore', 'claimPayClaims', 'claimPaySum', 'claimsList', 'claimsMore'];
  const { registered, calls, els, attention } = load({ present: ids, responses: [{ body: { ok: true, claims: [claim()], debts: [debt()], debtsTruncated: false, hasMore: true } }] });
  await registered.claims.load();
  assert.equal(calls[0].url, '/api/platform-commission-claims?status=open&limit=50&offset=0');
  assert.match(els.claimsDebts.innerHTML, /متجر تجريبي/);
  assert.match(els.claimPayStore.innerHTML, /<option value="s1">/);
  assert.match(els.claimsList.innerHTML, /CLM-000001/);
  assert.equal(els.claimsMore.hidden, false, 'a full page offers «عرض المزيد»');
  assert.equal(attention.claims.count, 1);
  assert.equal(attention.claims.href, '#claims');
});

function formFor({ store = 's1', amount = '120.50', reference = 'REF-778899', method = 'bank_transfer', paidOn = '2026-12-14', file = { name: 'slip.pdf', type: 'application/pdf', size: 10, lastModified: 1 } } = {}) {
  const button = { disabled: false };
  const form = {
    elements: { storeId: { value: store }, amount: { value: amount }, reference: { value: reference }, method: { value: method }, paidOn: { value: paidOn }, evidenceFile: { files: file ? [file] : [] } },
    querySelector: () => button, reset() { this.wasReset = true; }, button
  };
  return form;
}

test('a payment is entered by uploading the slip once, then asking the database to accept it with exactly what was typed', async () => {
  const ids = ['claimsError', 'claimsDebts', 'claimPayStore', 'claimPayClaims', 'claimPaySum', 'claimPayResult', 'claimsList', 'claimsMore'];
  const { page, calls, els } = load({ present: ids, responses: [
    { body: { ok: true, evidence: { id: 'ev1' } } },
    { body: { ok: true, accepted: true, claims: 1, freezesLifted: 1 } },
    { body: { ok: true, claims: [], debts: [], hasMore: false } }
  ] });
  page.state.picked.add('c1');
  const form = formFor();
  await page.submitPayment(form);
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[0].body.action, 'upload_evidence');
  assert.equal(calls[0].body.storeId, 's1');
  assert.deepEqual({ name: calls[0].body.file.name, type: calls[0].body.file.type }, { name: 'slip.pdf', type: 'application/pdf' });
  assert.ok(!calls[0].body.file.data.startsWith('data:'), 'the base64 only, not the data-URL prefix');
  assert.deepEqual(calls[1].body, { action: 'accept_payment', storeId: 's1', claimIds: ['c1'], amount: '120.50', reference: 'REF-778899', method: 'bank_transfer', paidOn: '2026-12-14', evidenceId: 'ev1' });
  assert.equal(form.wasReset, true, 'an accepted payment clears the form');
  assert.equal(page.state.picked.size, 0);
  assert.equal(page.state.evidence, null);
  assert.match(els.claimPayResult.textContent, /قُبل السداد/);
  assert.match(els.claimPayResult.textContent, /فُكّ التجميد/);
  assert.equal(calls[2].method, 'GET', 'the lists are read again');
  assert.equal(form.button.disabled, false);
});

test('a refusal says why, changes nothing on the page, and a second try does not upload the same slip again', async () => {
  const ids = ['claimsError', 'claimPayResult', 'claimPayStore', 'claimPayClaims', 'claimPaySum', 'claimsDebts', 'claimsList', 'claimsMore'];
  const { page, calls, els } = load({ present: ids, responses: [
    { body: { ok: true, evidence: { id: 'ev1' } } },
    { body: { ok: true, accepted: false, reason: 'amount_mismatch' } },
    { body: { ok: true, accepted: false, reason: 'a_reason_nobody_wrote_a_sentence_for' } }
  ] });
  page.state.picked.add('c1');
  const form = formFor({ amount: '120.00' });
  await page.submitPayment(form);
  assert.match(els.claimPayResult.textContent, /لا يساوي مجموع المطالبات المختارة بالضبط/);
  assert.deepEqual(els.claimPayResult.classList.last, ['is-bad', true]);
  assert.notEqual(form.wasReset, true, 'the form keeps what was typed');
  assert.equal(page.state.picked.size, 1);
  form.elements.amount.value = '120.50';
  await page.submitPayment(form);
  assert.equal(calls.filter(call => call.body && call.body.action === 'upload_evidence').length, 1, 'the same file is uploaded once');
  assert.equal(calls[2].body.evidenceId, 'ev1');
  assert.equal(els.claimPayResult.textContent, page.REASONS.rejected, 'a reason with no sentence still says it was refused');
});

test('the form refuses to start without a store, a claim or a document, and a door error is shown in words', async () => {
  const ids = ['claimsError', 'claimPayResult'];
  const { page, calls, els } = load({ present: ids, responses: [{ status: 403, body: { error: 'actor_required' } }] });
  await page.submitPayment(formFor({ store: '' }));
  assert.equal(els.claimsError.textContent, page.ERRORS.invalid_store_id);
  await page.submitPayment(formFor());
  assert.equal(els.claimsError.textContent, page.ERRORS.invalid_claim_ids);
  page.state.picked.add('c1');
  await page.submitPayment(formFor({ file: null }));
  assert.equal(els.claimsError.textContent, page.ERRORS.evidence_file_required);
  assert.equal(calls.length, 0, 'nothing was sent for any of them');
  await page.submitPayment(formFor());
  assert.equal(els.claimsError.textContent, page.ERRORS.actor_required);
  assert.equal(els.claimsError.hidden, false);
});

test('the page offers no way to close a debt by a word: the amount is typed by the admin, never filled in, and nothing here edits a claim directly', () => {
  assert.match(html, /<input name="amount"[^>]*>/);
  assert.doesNotMatch(html.match(/<input name="amount"[^>]*>/)[0], /\svalue=/);
  assert.doesNotMatch(source, /form\.elements\.amount\.value\s*=/, 'the script never fills the amount in');
  assert.doesNotMatch(source, /\.value\s*=\s*String\(sum|\.value\s*=\s*sumOf/, 'nor from the sum of the claims');
  assert.doesNotMatch(source, /method:\s*'(PUT|PATCH|DELETE)'/);
  assert.doesNotMatch(source, /\son(click|submit|change)=/);
  assert.match(html, /<input name="evidenceFile" type="file" accept="application\/pdf,image\/jpeg,image\/png"/);
  assert.match(html, /<button class="primary" type="submit">/);
});

// The platform's bank account: every claim tells the merchant to pay into it, and no claim is issued without one.
const bank = (extra = {}) => ({ id: 'b1', bankName: 'Test Bank', accountHolder: 'Test Holder', accountNumber: '0000-0000-TEST', iban: 'EG380019000500000000263180002', since: '2026-12-19T19:40:17Z', ...extra });

test('the bank account block names a missing account loudly, shows a recorded one with its numbers left-to-right and escapes what the database gave', () => {
  const { page } = load();
  assert.equal(page.bankMarkup(undefined), '', 'a server that did not say anything draws nothing');
  assert.match(page.bankMarkup(null), /لم يُسجَّل حساب المنصة البنكي بعد/);
  assert.match(page.bankMarkup(null), /لا تصدر أي مطالبة/);
  const markup = page.bankMarkup(bank({ branch: '"><img src=x onerror=alert(1)>' }));
  assert.match(markup, /Test Bank/);
  assert.match(markup, /Test Holder/);
  assert.match(markup, /<bdi dir="ltr">0000-0000-TEST<\/bdi>/);
  assert.match(markup, /<bdi dir="ltr">EG380019000500000000263180002<\/bdi>/);
  assert.doesNotMatch(markup, /SWIFT/, 'a field that was not recorded is not shown');
  assert.doesNotMatch(markup, /<img/i);
  assert.match(markup, /&lt;img src=x onerror=alert\(1\)&gt;/);
});

test('loading the page shows the account, and asks for attention only when none is recorded (not when the server said nothing)', async () => {
  const ids = ['claimsError', 'claimsBank', 'claimsDebts', 'claimPayStore', 'claimPayClaims', 'claimPaySum', 'claimsList', 'claimsMore'];
  const none = load({ present: ids, responses: [{ body: { ok: true, claims: [], debts: [], bankAccount: null } }] });
  await none.registered.claims.load();
  assert.match(none.els.claimsBank.innerHTML, /لم يُسجَّل حساب المنصة البنكي/);
  assert.equal(none.attention['claims-bank'].count, 1);
  assert.equal(none.attention['claims-bank'].href, '#claims');
  const some = load({ present: ids, responses: [{ body: { ok: true, claims: [], debts: [], bankAccount: bank() } }] });
  await some.registered.claims.load();
  assert.match(some.els.claimsBank.innerHTML, /Test Bank/);
  assert.equal(some.attention['claims-bank'].count, 0);
  const silent = load({ present: ids, responses: [{ body: { ok: true, claims: [], debts: [] } }] });
  await silent.registered.claims.load();
  assert.equal(silent.els.claimsBank.innerHTML, '');
  assert.equal(silent.attention['claims-bank'].count, 0, 'an older server that does not send the account is not read as "no account"');
});

function bankForm(values = {}) {
  const typed = { bankName: ' Test Bank ', accountHolder: 'Test Holder', accountNumber: '0000-0000-TEST', iban: '', swiftCode: '', branch: '', note: '', ...values };
  const button = { disabled: false };
  return { elements: Object.fromEntries(Object.entries(typed).map(([key, value]) => [key, { value }])), querySelector: () => button, reset() { this.wasReset = true; }, button };
}

test('the account is sent as typed (trimmed), shown at once, and the form clears; a refusal is said in words and keeps what was typed', async () => {
  const ids = ['claimsError', 'claimsBank', 'claimBankResult'];
  const { page, calls, els, attention } = load({ present: ids, responses: [
    { body: { ok: true, bankAccount: bank() } },
    { status: 400, body: { error: 'invalid_bank_account' } }
  ] });
  const form = bankForm();
  await page.submitBank(form);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].body, { action: 'set_bank_account', bankName: 'Test Bank', accountHolder: 'Test Holder', accountNumber: '0000-0000-TEST', iban: '', swiftCode: '', branch: '', note: '' });
  assert.equal(calls[0].method, 'POST');
  assert.match(els.claimsBank.innerHTML, /Test Bank/);
  assert.equal(attention['claims-bank'].count, 0);
  assert.equal(form.wasReset, true);
  assert.match(els.claimBankResult.textContent, /حُفظ حساب المنصة/);
  assert.equal(form.button.disabled, false);
  const bad = bankForm({ bankName: 'Test Bank', accountNumber: '12' });
  await page.submitBank(bad);
  assert.equal(calls.length, 2);
  assert.equal(els.claimsError.textContent, page.ERRORS.invalid_bank_account);
  assert.notEqual(bad.wasReset, true, 'the form keeps what was typed');
});

test('nothing is sent without a bank name and an account number or IBAN', async () => {
  const { page, calls, els } = load({ present: ['claimsError', 'claimsBank', 'claimBankResult'] });
  for (const values of [{ bankName: '' }, { accountNumber: '' }, { bankName: '   ' }]) {
    await page.submitBank(bankForm(values));
    assert.equal(els.claimsError.textContent, page.ERRORS.invalid_bank_account);
  }
  assert.equal(calls.length, 0);
  await assert.doesNotReject(async () => { await page.submitBank(bankForm({ accountNumber: '', iban: 'EG380019000500000000263180002' })); }, 'an IBAN alone is enough to try (no network in this test, so it is shown as an error)');
});

test('the page holds the bank account form and the script binds it', () => {
  assert.match(html, /id="claimBankForm"/);
  assert.match(html, /id="claimsBank"/);
  for (const name of ['bankName', 'accountHolder', 'accountNumber', 'iban', 'swiftCode', 'branch', 'note']) assert.match(html, new RegExp(`name="${name}"`), name);
  assert.match(source, /claimBankForm/);
  assert.doesNotMatch(html.slice(html.indexOf('claimBankForm') - 100, html.indexOf('claimBankResult') + 100), /value="[^"]*\d{6,}/, 'no account number is ever written in the page');
});
