// The two mails of a return request (lib/return-mails.js + the returnRejected and returnAccepted templates): a refusal (with the store's reason) and an acceptance, each sent only when
// the shop's mailbox is set and reported to the database only when it really left; a completion that follows an acceptance sends nothing more. The database side is tested live in
// tests/return-requests.test.sql.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { runReturnRejectionMails, runReturnAcceptanceMails, mailConfig } = require('../lib/return-mails');
const templates = require('../lib/mail-templates');

const root = path.resolve(__dirname, '..');
const RETURN_ID = '99999999-9999-4999-8999-999999999999';
const JOB = {
  returnId: RETURN_ID, returnNumber: '12-20261210-RET-AFNAN-000007-0003', trackingNumber: '12-20261205-ELAN-AFNAN-000123-0045', storeName: 'Test Store',
  reason: 'المنتج مفتوح وخارج سياسة الاسترجاع', email: 'customer@example.invalid',
  lines: [{ platformOrderNumber: '12-20261205-ELAN-AFNAN-000123-0045-2', productName: 'Test Perfume', sizeLabel: '100ml', quantity: 1 }]
};
const ENV = { SMTP_USER: 'shop@example.invalid', SMTP_PASSWORD: 'abcd efgh ijkl mnop' };
const context = { supabaseUrl: 'https://test.supabase.co', serviceRoleKey: 'service-key-for-tests' };
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
function database(jobs, { failNote = false } = {}) {
  const calls = [];
  const fetchImpl = async (input, options = {}) => {
    const name = new URL(String(input)).pathname.replace('/rest/v1/rpc/', '');
    calls.push({ name, body: JSON.parse(options.body) });
    if (name === 'claim_return_rejection_mails') return json(jobs);
    if (name === 'note_return_rejection_mail') return failNote ? new Response('boom', { status: 500 }) : json(null);
    if (name === 'claim_return_acceptance_mails') return json(jobs);
    if (name === 'note_return_acceptance_mail') return failNote ? new Response('boom', { status: 500 }) : json(null);
    throw new Error(`unexpected rpc ${name}`);
  };
  return { calls, fetchImpl };
}

test('the mail names the return, the order, the store and the store\'s own reason, lists the chosen products, escapes everything and keeps the numbers left-to-right', () => {
  const mail = templates.returnRejected({ ...JOB, reason: '<script>alert(1)</script> سبب' });
  assert.match(mail.subject, /12-20261210-RET-AFNAN-000007-0003/);
  assert.match(mail.text, /Test Store/);
  assert.match(mail.text, /12-20261205-ELAN-AFNAN-000123-0045/);
  assert.match(mail.text, /Test Perfume \(100ml\) × 1/);
  assert.doesNotMatch(mail.html, /<script>/);
  assert.match(mail.html, /&lt;script&gt;/);
  assert.match(mail.html, /<b dir="ltr">12-20261210-RET-AFNAN-000007-0003<\/b>/);
  assert.match(mail.html, /<b dir="ltr">12-20261205-ELAN-AFNAN-000123-0045<\/b>/);
  const whole = templates.returnRejected({ ...JOB, lines: [] });
  assert.doesNotMatch(whole.text, /المنتجات في طلب الارتجاع/, 'a whole-order request lists no products');
  assert.doesNotMatch(mail.text, /promise|سنُعيد|سنعيد/);
});

test('a refusal is mailed to the customer once, and the database is told only after the mail left', async () => {
  const db = database([JOB]);
  const sent = [];
  const out = await runReturnRejectionMails(context, { fetchImpl: db.fetchImpl, env: ENV, sendMail: async (message) => { sent.push(message); } });
  assert.deepEqual(out, { claimed: 1, mailed: 1, mailFailed: 0 });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'customer@example.invalid');
  assert.equal(sent[0].pass, 'abcdefghijklmnop', 'the spaces of a Google app password are not part of it');
  assert.deepEqual(db.calls.map((c) => c.name), ['claim_return_rejection_mails', 'note_return_rejection_mail']);
  assert.deepEqual(db.calls[1].body, { p_return_id: RETURN_ID, p_sent: true });
});

test('a mail that fails is not reported as sent (the database tries again later); an address that is not an address is not tried; a lost report never throws', async () => {
  const failing = database([JOB]);
  const log = console.error; const logged = [];
  console.error = (...args) => logged.push(args.join(' '));
  try {
    const out = await runReturnRejectionMails(context, { fetchImpl: failing.fetchImpl, env: ENV, sendMail: async () => { throw Object.assign(new Error('smtp down'), { code: 'ECONNECTION' }); } });
    assert.deepEqual(out, { claimed: 1, mailed: 0, mailFailed: 1 });
    assert.deepEqual(failing.calls.map((c) => c.name), ['claim_return_rejection_mails'], 'no report for a mail that did not leave');
    const bad = database([{ ...JOB, email: 'not-an-address' }]);
    let tried = false;
    assert.deepEqual(await runReturnRejectionMails(context, { fetchImpl: bad.fetchImpl, env: ENV, sendMail: async () => { tried = true; } }), { claimed: 1, mailed: 0, mailFailed: 1 });
    assert.equal(tried, false);
    const lost = database([JOB], { failNote: true });
    assert.equal((await runReturnRejectionMails(context, { fetchImpl: lost.fetchImpl, env: ENV, sendMail: async () => {} })).mailed, 1);
  } finally { console.error = log; }
  assert.ok(logged.some((line) => /return rejection mail failed/.test(line)));
  assert.ok(logged.some((line) => /return rejection mail report failed/.test(line)));
});

test('without the shop\'s mailbox settings nothing is claimed (so no try is spent) and nothing breaks; no database context does nothing', async () => {
  assert.equal(mailConfig({}), null);
  assert.equal(mailConfig({ SMTP_USER: 'a@example.invalid' }), null);
  const db = database([JOB]);
  assert.deepEqual(await runReturnRejectionMails(context, { fetchImpl: db.fetchImpl, env: {} }), { claimed: 0, mailed: 0, mailFailed: 0 });
  assert.equal(db.calls.length, 0);
  assert.deepEqual(await runReturnRejectionMails(null, { env: ENV }), { claimed: 0, mailed: 0, mailFailed: 0 });
  const quiet = database([]);
  assert.deepEqual(await runReturnRejectionMails(context, { fetchImpl: quiet.fetchImpl, env: ENV }), { claimed: 0, mailed: 0, mailFailed: 0 });
});

test('the database claims a refusal only for a refusal, at most six times, ten minutes apart (the acceptance has its own claim)', () => {
  const sql = fs.readFileSync(path.join(root, 'supabase/migrations/20261223193854_stage4_return_requests.sql'), 'utf8');
  const claim = sql.slice(sql.indexOf('function public.claim_return_rejection_mails'), sql.indexOf('function public.note_return_rejection_mail'));
  assert.match(claim, /q\.status = 'rejected' and q\.customer_mailed_at is null and q\.mail_attempts < 6/);
  assert.match(claim, /interval '10 minutes'/);
  assert.doesNotMatch(claim, /'accepted'|'completed'/);
  const only = fs.readFileSync(path.join(root, 'lib', 'merchant-dispatcher.js'), 'utf8');
  assert.match(only, /runReturnRejectionMails\(context, options\)/);
});

const ACCEPTED = { ...JOB, reason: undefined };

test('the acceptance mail names the return, the order, the store and the chosen products, says what will come next, promises no refund, escapes everything and keeps the numbers left-to-right', () => {
  const mail = templates.returnAccepted({ ...ACCEPTED, storeName: '<b>Store</b>' });
  assert.match(mail.subject, /^قُبل طلب الارتجاع 12-20261210-RET-AFNAN-000007-0003$/);
  assert.match(mail.text, /قبل طلب الارتجاع رقم 12-20261210-RET-AFNAN-000007-0003 للطلب رقم 12-20261205-ELAN-AFNAN-000123-0045/);
  assert.match(mail.text, /Test Perfume \(100ml\) × 1/);
  assert.match(mail.text, /فور أن يُتمّ المتجر عملية الارتجاع/);
  assert.doesNotMatch(mail.html, /<b>Store<\/b>/);
  assert.match(mail.html, /&lt;b&gt;Store&lt;\/b&gt;/);
  assert.match(mail.html, /<b dir="ltr">12-20261210-RET-AFNAN-000007-0003<\/b>/);
  assert.match(mail.html, /<b dir="ltr">12-20261205-ELAN-AFNAN-000123-0045<\/b>/);
  assert.doesNotMatch(mail.text, /سبب الرفض|رُفض|لم يقبل/);
  assert.doesNotMatch(mail.text, /استرداد|سنُعيد|سنعيد|المبلغ|refund/i, 'no promise about money');
  assert.doesNotMatch(templates.returnAccepted({ ...ACCEPTED, lines: [] }).text, /المنتجات في طلب الارتجاع/, 'a whole-order request lists no products');
});

test('an acceptance is mailed to the customer once, and the database is told only after the mail left', async () => {
  const db = database([ACCEPTED]);
  const sent = [];
  const out = await runReturnAcceptanceMails(context, { fetchImpl: db.fetchImpl, env: ENV, sendMail: async (message) => { sent.push(message); } });
  assert.deepEqual(out, { claimed: 1, mailed: 1, mailFailed: 0 });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'customer@example.invalid');
  assert.match(sent[0].subject, /^قُبل طلب الارتجاع/);
  assert.deepEqual(db.calls.map((c) => c.name), ['claim_return_acceptance_mails', 'note_return_acceptance_mail']);
  assert.deepEqual(db.calls[1].body, { p_return_id: RETURN_ID, p_sent: true });
  const failing = database([ACCEPTED]);
  const log = console.error; console.error = () => {};
  try {
    assert.deepEqual(await runReturnAcceptanceMails(context, { fetchImpl: failing.fetchImpl, env: ENV, sendMail: async () => { throw Object.assign(new Error('smtp down'), { code: 'ECONNECTION' }); } }), { claimed: 1, mailed: 0, mailFailed: 1 });
    assert.deepEqual(failing.calls.map((c) => c.name), ['claim_return_acceptance_mails'], 'no report for a mail that did not leave');
    const bad = database([{ ...ACCEPTED, email: 'not-an-address' }]);
    assert.deepEqual(await runReturnAcceptanceMails(context, { fetchImpl: bad.fetchImpl, env: ENV, sendMail: async () => { throw new Error('must not be tried'); } }), { claimed: 1, mailed: 0, mailFailed: 1 });
  } finally { console.error = log; }
  const none = database([ACCEPTED]);
  assert.deepEqual(await runReturnAcceptanceMails(context, { fetchImpl: none.fetchImpl, env: {} }), { claimed: 0, mailed: 0, mailFailed: 0 }, 'without the mailbox settings nothing is claimed');
  assert.equal(none.calls.length, 0);
});

test('the database claims an acceptance (or a completion that came without one) once, at most six times, ten minutes apart; a completion that follows an acceptance sends nothing more', () => {
  const sql = fs.readFileSync(path.join(root, 'supabase/migrations/20261230094440_stage4_return_response_deadline.sql'), 'utf8');
  const claim = sql.slice(sql.indexOf('function public.claim_return_acceptance_mails'), sql.indexOf('function public.note_return_acceptance_mail'));
  assert.match(claim, /q\.status in \('accepted', 'completed'\) and q\.accept_mail_next_at is not null and q\.accept_mailed_at is null and q\.accept_mail_attempts < 6/);
  assert.match(claim, /interval '10 minutes'/);
  assert.doesNotMatch(claim, /'rejected'/);
  // Accepting sets the mail due; completing sets it due only when the request had not been accepted first (a direct completion), and never touches a mail already due.
  assert.match(sql, /set status = 'accepted', decided_at = now\(\), accept_mail_next_at = now\(\) where id = v_ret\.id;/);
  assert.match(sql, /accept_mail_next_at = case when v_ret\.status = 'requested' then now\(\) else accept_mail_next_at end/);
  // Requests that were already accepted or completed when this shipped are marked as mailed: the customer is not mailed about an old decision.
  assert.match(sql, /set accept_mailed_at = now\(\) where status in \('accepted', 'completed'\)/);
  const cron = fs.readFileSync(path.join(root, 'lib', 'merchant-dispatcher.js'), 'utf8');
  assert.match(cron, /runReturnAcceptanceMails\(context, options\)/);
});
