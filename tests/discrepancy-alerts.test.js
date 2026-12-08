// Stage 3 (d): a discrepancy nobody has closed keeps calling for attention (supabase/migrations/20261208123427_stage3_discrepancy_alerts.sql, tested live in
// tests/discrepancy-alerts.test.sql). The database writes the panel messages and decides what is due; this file tests the Worker's part (lib/discrepancy-alerts.js:
// ONE mail for the cases that came due, reported back only when it left) and the mail's wording, and keeps the lists that must agree with each other in agreement.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const alerts = require('../lib/discrepancy-alerts');
const templates = require('../lib/mail-templates');

const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const CONTEXT = { supabaseUrl: 'https://test.supabase.co', serviceRoleKey: 'service-key-for-tests' };
const ENV = { SMTP_USER: 'shop@example.invalid', SMTP_PASSWORD: 'abcd efgh ijkl mnop', PLATFORM_NOTIFY_EMAIL: 'platform@example.invalid' };
const D1 = '11111111-1111-4111-8111-111111111111';
const D2 = '22222222-2222-4222-8222-222222222222';
const CASE1 = { discrepancyId: D1, trackingNumber: '12-20261208-ELAN-AFNAN-000123-0045', storeName: 'Merchant Store', kind: 'notice_missing', openedAt: '2026-12-08T10:00:00Z', alertNo: 1, first: true };
const CASE2 = { discrepancyId: D2, trackingNumber: '13-20261208-ELAN-AFNAN-000124-0046', storeName: 'Other Store', kind: 'payment_after_cancel', openedAt: '2026-12-08T09:00:00Z', alertNo: 4, first: false };

function database({ cases = [], failClaim = false, failNote = false } = {}) {
  const calls = [];
  const fetchImpl = async (input, options = {}) => {
    const name = new URL(String(input)).pathname.replace('/rest/v1/rpc/', '');
    calls.push({ name, body: JSON.parse(options.body), headers: options.headers });
    if (name === 'claim_discrepancy_alerts') return failClaim ? new Response('boom', { status: 500 }) : new Response(JSON.stringify(cases), { status: 200, headers: { 'Content-Type': 'application/json' } });
    if (name === 'note_discrepancy_alert_email') return failNote ? new Response('boom', { status: 500 }) : new Response('2', { status: 200, headers: { 'Content-Type': 'application/json' } });
    throw new Error(`unexpected rpc ${name}`);
  };
  return { calls, fetchImpl };
}
function mailbox({ fail = null } = {}) {
  const sent = [];
  return { sent, sendMail: async (options) => { if (fail) throw fail; sent.push(options); } };
}
async function silently(fn) {
  const log = console.error; const lines = [];
  console.error = (...args) => lines.push(args.join(' '));
  try { return { value: await fn(), lines }; } finally { console.error = log; }
}

test('a round with cases due sends ONE mail to the platform address from the shop mailbox, and reports every case as mailed only after it left', async () => {
  const db = database({ cases: [CASE1, CASE2] });
  const box = mailbox();
  const out = await alerts.runDiscrepancyAlerts(CONTEXT, { fetchImpl: db.fetchImpl, env: ENV, sendMail: box.sendMail });
  assert.deepEqual(out, { claimed: 2, mailed: 2, mailFailed: 0 });
  assert.equal(box.sent.length, 1, 'two cases, one mail');
  const mail = box.sent[0];
  assert.equal(mail.to, 'platform@example.invalid');
  assert.deepEqual(mail.from, { name: 'Élan Scents', address: 'shop@example.invalid' });
  assert.equal(mail.pass, 'abcdefghijklmnop', 'the app password is used without the spaces Google shows');
  assert.equal(mail.host, 'smtp.gmail.com');
  assert.equal(mail.port, 465);
  assert.match(mail.text, /12-20261208-ELAN-AFNAN-000123-0045/);
  assert.match(mail.text, /13-20261208-ELAN-AFNAN-000124-0046/);
  assert.deepEqual(db.calls.map((c) => c.name), ['claim_discrepancy_alerts', 'note_discrepancy_alert_email']);
  assert.deepEqual(db.calls[0].body, { p_limit: alerts.CLAIM_LIMIT });
  assert.deepEqual(db.calls[1].body, { p_ids: [D1, D2] });
  assert.equal(db.calls[0].headers.Authorization, 'Bearer service-key-for-tests');
});

test('the mail links to the admin panel\'s discrepancies on the site the Worker serves (ELAN_STORE_ORIGIN when set, the default address otherwise)', async () => {
  const box = mailbox();
  await alerts.runDiscrepancyAlerts(CONTEXT, { fetchImpl: database({ cases: [CASE1] }).fetchImpl, env: ENV, sendMail: box.sendMail });
  assert.match(box.sent[0].text, /https:\/\/elan-scents\.hossamthapitelgharib\.workers\.dev\/platform-dashboard\.html#payments/);
  const other = mailbox();
  await alerts.runDiscrepancyAlerts(CONTEXT, { fetchImpl: database({ cases: [CASE1] }).fetchImpl, env: { ...ENV, ELAN_STORE_ORIGIN: 'https://shop.example.invalid/' }, sendMail: other.sendMail });
  assert.match(other.sent[0].text, /https:\/\/shop\.example\.invalid\/platform-dashboard\.html#payments/);
  assert.doesNotMatch(other.sent[0].html, /invalid\/\/platform/, 'no doubled slash');
});

test('nothing due means no mail and no report; without a database context nothing happens at all', async () => {
  const db = database({ cases: [] });
  const box = mailbox();
  assert.deepEqual(await alerts.runDiscrepancyAlerts(CONTEXT, { fetchImpl: db.fetchImpl, env: ENV, sendMail: box.sendMail }), { claimed: 0, mailed: 0, mailFailed: 0 });
  assert.deepEqual(db.calls.map((c) => c.name), ['claim_discrepancy_alerts']);
  assert.equal(box.sent.length, 0);
  assert.deepEqual(await alerts.runDiscrepancyAlerts(null, { env: ENV, sendMail: box.sendMail }), { claimed: 0, mailed: 0, mailFailed: 0 });
});

test('without the shop mailbox or the platform address the cases are still claimed (the panel message is the database\'s own), nothing is mailed and nothing is reported as mailed', async () => {
  for (const env of [{}, { SMTP_USER: ENV.SMTP_USER, SMTP_PASSWORD: ENV.SMTP_PASSWORD }, { SMTP_USER: ENV.SMTP_USER, PLATFORM_NOTIFY_EMAIL: ENV.PLATFORM_NOTIFY_EMAIL }, { ...ENV, PLATFORM_NOTIFY_EMAIL: 'not an address' }]) {
    const db = database({ cases: [CASE1] });
    const box = mailbox();
    assert.deepEqual(await alerts.runDiscrepancyAlerts(CONTEXT, { fetchImpl: db.fetchImpl, env, sendMail: box.sendMail }), { claimed: 1, mailed: 0, mailFailed: 0 });
    assert.equal(box.sent.length, 0);
    assert.deepEqual(db.calls.map((c) => c.name), ['claim_discrepancy_alerts']);
  }
});

test('a mail that fails is logged by its short code (never a password or an address), counted, and not reported to the database: the next round brings it again', async () => {
  const db = database({ cases: [CASE1, CASE2] });
  const failing = mailbox({ fail: Object.assign(new Error('535 bad credentials for shop@example.invalid abcdefghijklmnop'), { code: 'smtp_auth' }) });
  const { value, lines } = await silently(() => alerts.runDiscrepancyAlerts(CONTEXT, { fetchImpl: db.fetchImpl, env: ENV, sendMail: failing.sendMail }));
  assert.deepEqual(value, { claimed: 2, mailed: 0, mailFailed: 2 });
  assert.deepEqual(db.calls.map((c) => c.name), ['claim_discrepancy_alerts'], 'no report for a mail that did not leave');
  assert.deepEqual(lines, ['discrepancy alert mail failed smtp_auth']);
  assert.ok(!/abcdefghijklmnop|example\.invalid/.test(lines.join(' ')));
});

test('a lost report after a mail that left is logged, never thrown, and the mail is still counted as sent', async () => {
  const db = database({ cases: [CASE1], failNote: true });
  const box = mailbox();
  const { value, lines } = await silently(() => alerts.runDiscrepancyAlerts(CONTEXT, { fetchImpl: db.fetchImpl, env: ENV, sendMail: box.sendMail }));
  assert.deepEqual(value, { claimed: 1, mailed: 1, mailFailed: 0 });
  assert.equal(box.sent.length, 1);
  assert.ok(lines.some((l) => /discrepancy alert mail report failed/.test(l)));
});

test('a failing claim is the caller\'s to catch, and nothing is mailed', async () => {
  const db = database({ failClaim: true });
  const box = mailbox();
  await assert.rejects(alerts.runDiscrepancyAlerts(CONTEXT, { fetchImpl: db.fetchImpl, env: ENV, sendMail: box.sendMail }), /claim_discrepancy_alerts/);
  assert.equal(box.sent.length, 0);
});

test('the digest says what each case is, in the panel\'s words, with its order number kept in one left-to-right piece', () => {
  const one = templates.discrepancyDigest([CASE1], { link: 'https://x.example.invalid/platform-dashboard.html#payments' });
  assert.match(one.subject, /^حالة اختلاف جديدة: 12-20261208-ELAN-AFNAN-000123-0045$/);
  assert.match(one.text, /انتهت مهلة إشعار المتجر الثاني ولم يصل/);
  assert.match(one.text, /أول تنبيه/);
  assert.match(one.html, /<b dir="ltr">12-20261208-ELAN-AFNAN-000123-0045<\/b>/);
  assert.match(one.html, /href="https:\/\/x\.example\.invalid\/platform-dashboard\.html#payments"/);
  const mixed = templates.discrepancyDigest([CASE1, CASE2]);
  assert.match(mixed.subject, /^تذكير: حالات اختلاف ما زالت مفتوحة: 2$/, 'a round with an old case is a reminder, not news');
  assert.match(mixed.text, /التنبيه رقم 4/);
  assert.match(mixed.text, /وصل تأكيد دفع بعد أن أُلغي الطلب/);
  assert.match(mixed.text, /كل 30 دقيقة/);
  assert.match(mixed.text, /وليس بقول أحد/, 'it says a case is closed by evidence only');
  const again = templates.discrepancyDigest([{ ...CASE1, first: false, alertNo: 2 }]);
  assert.match(again.subject, /^تذكير: حالة اختلاف ما زالت مفتوحة: /);
});

test('everything that came from a store or an order is escaped in the HTML, an unknown kind gets the general sentence, and a long list is capped with a count of the rest', () => {
  const hostile = { ...CASE1, trackingNumber: '<script>alert(1)</script>', storeName: '"><img src=x onerror=alert(1)>', kind: 'something_new' };
  const mail = templates.discrepancyDigest([hostile], { link: 'https://x.example.invalid/?a="><script>' });
  assert.doesNotMatch(mail.html, /<script>|<img/);
  assert.match(mail.html, /&lt;script&gt;/);
  assert.match(mail.text, /حالة اختلاف \|/, 'the general sentence');
  const many = Array.from({ length: 27 }, (_, i) => ({ ...CASE1, discrepancyId: `d${i}`, trackingNumber: `T-${i}` }));
  const capped = templates.discrepancyDigest(many);
  assert.equal((capped.text.match(/\| فُتحت /g) || []).length, 20);
  assert.match(capped.text, /و7 حالة أخرى مفتوحة/);
  assert.match(capped.subject, /27$/);
});

test('the mail\'s sentences are the admin panel\'s sentences for the same kinds, and every kind the database can open has one', () => {
  const panel = read('admin-payments.js');
  const block = panel.slice(panel.indexOf('const KIND = {') + 'const KIND = {'.length, panel.indexOf('};', panel.indexOf('const KIND = {')));
  const fromPanel = {};
  for (const m of block.matchAll(/^\s*([a-z_]+): '([^'\\]*)',?\s*$/gm)) fromPanel[m[1]] = m[2];
  assert.ok(Object.keys(fromPanel).length >= 17, 'the panel list was read');
  assert.deepEqual(templates.DISCREPANCY_KINDS, fromPanel, 'one wording for a kind, in the panel and in the mail');
  // Every kind the database lets a case have is spelled out (not left to the general sentence): the kinds are those of the newest check constraint on the table.
  let latest = null;
  for (const file of fs.readdirSync(path.join(root, 'supabase/migrations')).sort()) {
    const m = read(`supabase/migrations/${file}`).match(/add constraint order_discrepancies_kind_check check \(kind in \(([^)]*)\)\)/);
    if (m) latest = m[1];
  }
  assert.ok(latest, 'the newest kind list was found');
  const kinds = [...latest.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
  assert.ok(kinds.length >= 17, `the kinds were read (${kinds.join(',')})`);
  for (const kind of kinds) assert.ok(templates.DISCREPANCY_KINDS[kind], `kind ${kind} has a sentence`);
});

test('every kind of message the purchase flow raises for the platform admin is known to the panel (a new alert never passes in silence, and the repeating ones are heard)', () => {
  const panel = read('admin-alerts.js');
  const block = panel.slice(panel.indexOf('const KINDS = {'), panel.indexOf('const kindOf'));
  const known = new Map();
  for (const m of block.matchAll(/^\s{4}([a-z_]+): \{([^}]*)\}/gm)) known.set(m[1], m[2]);
  const raised = new Set();
  // The catalog's own message (catalog_sync_held, another area) is left to the panel's general default: heard, called «رسالة».
  for (const file of fs.readdirSync(path.join(root, 'supabase/migrations')).filter((name) => !/catalog/.test(name))) {
    for (const m of read(`supabase/migrations/${file}`).matchAll(/notify_platform_admin\(\s*'([a-z_]+)'/g)) raised.add(m[1]);
  }
  assert.ok(raised.has('order_discrepancy_reminder') && raised.has('store_frozen') && raised.has('second_notice_reminder'), 'the three kinds of stage 3 were found');
  for (const type of raised) assert.ok(known.has(type), `the panel knows the message kind ${type}`);
  assert.match(known.get('order_discrepancy_reminder'), /sound: true/, 'each reminder round is heard');
  assert.match(known.get('order_discrepancy_reminder'), /href: '#payments'/);
  assert.match(known.get('store_frozen'), /sound: true/);
  assert.match(known.get('second_notice_reminder'), /sound: false/, 'the merchant reminders (up to 24 per order) are not heard one by one');
});

test('the repeat interval is one number, thirty minutes, in the database; the mail and the panel text say the same', () => {
  const sql = read('supabase/migrations/20261208123427_stage3_discrepancy_alerts.sql');
  assert.match(sql, /discrepancy_alert_interval\(\)[^;]*interval '30 minutes'/);
  assert.match(sql, /تبقى تنبّه كل 30 دقيقة/);
  assert.match(templates.discrepancyDigest([CASE1]).text, /كل 30 دقيقة/);
});

test('the Cron run is the only caller, and the alert tables and functions are for the server alone (the rollback restores the earlier state)', () => {
  const sql = read('supabase/migrations/20261208123427_stage3_discrepancy_alerts.sql');
  assert.match(sql, /revoke all on table public\.discrepancy_alert_state from public, anon, authenticated, service_role/);
  assert.match(sql, /grant execute on function public\.claim_discrepancy_alerts\(integer\) to service_role/);
  assert.match(sql, /grant execute on function public\.note_discrepancy_alert_email\(uuid\[\]\) to service_role/);
  assert.doesNotMatch(sql, /grant [^;]*\b(anon|authenticated)\b/, 'no grant to a browser role');
  const rollback = read('supabase/rollback/20261208123427_stage3_discrepancy_alerts.sql');
  for (const name of ['discrepancy_alert_state', 'claim_discrepancy_alerts', 'note_discrepancy_alert_email', 'discrepancy_closed_quiets_alerts', 'discrepancy_alert_interval']) assert.match(rollback, new RegExp(name));
  assert.match(read('lib/merchant-dispatcher.js'), /runDiscrepancyAlerts\(context, options\)/);
});
