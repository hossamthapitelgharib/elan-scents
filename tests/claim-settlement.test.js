// المرحلة 4 (ج): تسوية مطالبة العمولة بمستند وسداد تقبله القاعدة وحدها (الترحيل 20261213124435_stage4_claim_settlement،
// ويُختبر حيًّا في tests/claim-settlement.test.sql داخل ROLLBACK). هنا فحص ما لا تثبته القاعدة الحية: الملفان بإصدار واحد،
// والجداول للخادم وحده، وأن لا بابًا يقفل مديونية بكلمة، وأن مسار الرسائل والواجهة والتنبيهات موصول، وأن السلوك القديم الذي
// تلغيه مغلق، وأن ملفّي التراجع يعيدان ما كان بلا لمس بيانات.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const VERSION = '20261213124435';
const NAME = `${VERSION}_stage4_claim_settlement.sql`;
const CHASE = '20261212141918_stage4_commission_claim_chase.sql';
const migration = read(`supabase/migrations/${NAME}`);
const rollback = read(`supabase/rollback/${NAME}`);
const liveTest = read('tests/claim-settlement.test.sql');

test('the settlement migration and the chase migration each have one file and one rollback, and the rollback of the later one runs first', () => {
  const files = fs.readdirSync(path.join(root, 'supabase/migrations'));
  assert.deepEqual(files.filter(file => file.startsWith(VERSION)), [NAME]);
  assert.deepEqual(files.filter(file => file.startsWith('20261212141918')), [CHASE]);
  assert.ok(fs.existsSync(path.join(root, 'supabase/rollback', CHASE)), 'the chase migration has its rollback');
  assert.ok(files.indexOf(CHASE) < files.indexOf(NAME), 'the chase migration comes before the settlement one');
  const chaseRollback = read(`supabase/rollback/${CHASE}`);
  assert.match(chaseRollback, /claim_unpaid/, 'it says it fails while a claim_unpaid freeze exists instead of deleting history');
  assert.doesNotMatch(chaseRollback + rollback, /truncate|delete from public\.(commissions|commission_claims|store_freezes)/i);
});

test('the three new tables are for the server only: read by service_role, written by the settlement functions alone', () => {
  for (const table of ['commission_payment_evidence', 'commission_payments', 'commission_claim_entries']) {
    assert.match(migration, new RegExp(`alter table public\\.${table} enable row level security`, 'i'), `${table} has RLS on`);
    assert.doesNotMatch(migration, new RegExp(`grant (insert|update|delete)[^;]*${table}`, 'i'), `${table} is never granted for writing`);
    assert.match(read('tests/rls-attack-surface.test.sql'), new RegExp(`'${table}'`), `${table} is in the attack-surface list`);
  }
  assert.match(migration, /revoke all on public\.commission_payment_evidence, public\.commission_payments, public\.commission_claim_entries from public, anon, authenticated, service_role/i);
  assert.match(migration, /grant select on public\.commission_payment_evidence, public\.commission_payments, public\.commission_claim_entries to service_role/i);
  assert.match(migration, /commission_claim_entries[\s\S]{0,600}(no_update|append|immutable|cannot be changed)/i, 'the entries table cannot be edited or deleted');
});

test('only service_role may run the settlement and the claim-send functions', () => {
  for (const fn of ['claim_commission_claim_sends(integer)', 'finish_commission_claim_send(uuid, integer, jsonb)', 'platform_attach_payment_evidence(uuid, text, text, text, integer, text, uuid)', 'platform_accept_claim_payment(uuid, uuid[], numeric, text, text, date, uuid, uuid)']) {
    assert.ok(migration.includes(`public.${fn}`), fn);
  }
  assert.match(migration, /revoke all on function public\.claim_commission_claim_sends[\s\S]*?from public, anon, authenticated;/i);
  assert.match(migration, /grant execute on function public\.claim_commission_claim_sends[\s\S]*?to service_role;/i);
  assert.doesNotMatch(migration, /grant execute on function[^;]*\bto\s+(public|anon|authenticated)\b/i);
});

test('a debt closes only through the acceptance function: exact sum, a never-used reference and document, no refund or reference typed by a word', () => {
  const body = migration.slice(migration.indexOf('function public.platform_accept_claim_payment'));
  for (const reason of ['claims_invalid', 'already_paid', 'amount_mismatch', 'reference_invalid', 'reference_reused', 'method_invalid', 'date_invalid', 'evidence_missing', 'evidence_reused']) assert.ok(body.includes(`'${reason}'`), reason);
  assert.match(body, /p_amount is null or p_amount <> v_sum/, 'the amount must equal the sum exactly');
  assert.match(body, /lift_store_freeze/, 'a freeze is lifted by the one function that may lift it');
  assert.match(migration, /Commission belongs to a claim/, 'the older payment path refuses a commission that belongs to a claim');
  assert.match(migration, /commission_claims_paid_has_payment/, 'a claim cannot be marked paid without a payment');
  assert.match(migration, /payment_rejected/, 'a refusal is written to the ledger of attempts');
});

test('the claim message reaches the merchant by the same signed door as the other messages and counts any 2xx as delivered', () => {
  const dispatcher = read('lib/merchant-dispatcher.js');
  assert.match(dispatcher, /event:\s*'commission_claim'/);
  assert.match(dispatcher, /type:\s*'elan_commission_claim'/);
  assert.match(dispatcher, /runClaimSends/);
  assert.match(dispatcher, /claim_commission_claim_sends/);
  assert.match(dispatcher, /finish_commission_claim_send/);
  assert.doesNotMatch(migration, /payment_hosts|iban|account_number|bank_account/i, 'no bank details or payment instructions in what is sent');
  assert.match(read('docs/merchant-linking-requirements.ar.md'), /elan_commission_claim/, 'the contract with the merchant says what the message is');
});

test('the admin door, the page and the alert kinds are wired: registry, body limit, kinds, menu', () => {
  assert.match(read('cloudflare/api-registry.js'), /'platform-commission-claims'/);
  assert.ok(fs.existsSync(path.join(root, 'api/platform-commission-claims.js')));
  for (const file of ['railway/server.js', 'cloudflare/worker-core.js']) assert.match(read(file), /\/api\/platform-commission-claims/, `${file} allows the document upload size`);
  const alerts = read('admin-alerts.js');
  for (const kind of ['commission_claim', 'commission_claim_reminder', 'commission_claim_overdue', 'claim_amount_differs', 'claim_return_late', 'commission_return_deducted', 'notice_missing_no_claim']) {
    assert.ok(migration.includes(`'${kind}'`) || read('supabase/migrations/20261211130641_stage4_commission_claims.sql').includes(`'${kind}'`) || read(`supabase/migrations/${CHASE}`).includes(`'${kind}'`), `${kind} is sent by the database`);
    assert.match(alerts, new RegExp(`${kind}:`), `${kind} is a known alert kind`);
  }
  assert.match(read('admin-shell.js'), /claims: \{ title: 'المطالبات والمديونيات', module: 'claims' \}/);
});

test('the evidence bucket takes only what the door allows and signs a short-lived link', () => {
  const lib = read('lib/payment-evidence.js');
  assert.match(lib, /EVIDENCE_URL_TTL_SECONDS\s*=\s*600/);
  assert.match(lib, /MAX_EVIDENCE_BYTES\s*=\s*10\s*\*\s*1024\s*\*\s*1024/);
  for (const type of ['application/pdf', 'image/jpeg', 'image/png']) assert.ok(lib.includes(type), type);
  assert.match(migration, /commission-payment-evidence/);
});

test('the carrier\'s return can only deduct a whole parcel, and a partial or late return only raises a notice', () => {
  assert.match(migration, /apply_carrier_return/);
  assert.match(migration, /return_proven/);
  assert.match(migration, /return_not_applied/);
  assert.match(migration, /claim_return_late/);
  assert.match(migration, /commission_return_deducted/);
});

test('the live test exists, rolls back, and uses no real data', () => {
  assert.match(liveTest, /rollback|ALL CHECKS PASSED/i);
  assert.doesNotMatch(liveTest, /[a-z0-9._-]+@(?!example\.invalid)[a-z0-9.-]+\.[a-z]{2,}/i, 'only @example.invalid addresses');
  assert.match(liveTest, /platform_accept_claim_payment/);
  assert.match(liveTest, /amount_mismatch/);
  assert.match(liveTest, /reference_reused/);
  assert.match(liveTest, /evidence_reused/);
});

test('the rollback undoes the migration in the order it was built and says what it cannot undo', () => {
  for (const table of ['commission_claim_entries', 'commission_payments', 'commission_payment_evidence']) assert.match(rollback, new RegExp(`drop table if exists public\\.${table}`, 'i'));
  for (const column of ['claim_number', 'basis', 'rate', 'basis_detail']) assert.match(rollback, new RegExp(`drop column if exists ${column}`, 'i'));
  assert.match(rollback, /carrier_notice_log_outcome_check/);
  assert.ok(rollback.indexOf('drop table if exists public.commission_claim_entries') < rollback.indexOf('drop table if exists public.commission_payments'), 'entries go before payments');
  assert.ok(rollback.indexOf('drop table if exists public.commission_payments') < rollback.indexOf('drop table if exists public.commission_payment_evidence'), 'payments go before their documents');
});
