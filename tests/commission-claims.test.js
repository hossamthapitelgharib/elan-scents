// المرحلة 4 (ب): مطالبة العمولة تُصدَر من بيانات المنصة وحدها (الترحيل 20261211130641_stage4_commission_claims، ويُختبر حيًّا في
// tests/commission-claims.test.sql). هنا فحص ما لا تثبته القاعدة الحية: ملفا الترحيل والتراجع بإصدار واحد، وأن الجدول للخادم وحده،
// وأن لا كود أو دالة جديدة تقرأ كلام التاجر أو العميل لبدء العمولة، وأن اختبار القاعدة الحي موجود ويُلغي أثره.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const VERSION = '20261211130641';
const NAME = `${VERSION}_stage4_commission_claims.sql`;
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const migration = read(`supabase/migrations/${NAME}`);
const rollback = read(`supabase/rollback/${NAME}`);
const liveTest = read('tests/commission-claims.test.sql');

test('the claims migration has a rollback with the same version and no other file claims that version', () => {
  const same = fs.readdirSync(path.join(root, 'supabase/migrations')).filter((f) => f.startsWith(VERSION));
  assert.deepEqual(same, [NAME]);
  assert.match(rollback, /drop table if exists public\.commission_claims/i);
  assert.match(rollback, /accrue_store_order_commission/);
  assert.match(rollback, /release_due_commissions/);
  assert.doesNotMatch(rollback, /truncate|delete from public\.commissions|drop table public\.commissions/i);
});

test('the claims table is for the server only and nothing but the claim functions changes it', () => {
  assert.match(migration, /enable row level security/i);
  assert.match(migration, /revoke all on table public\.commission_claims from public, anon, authenticated, service_role/i);
  assert.match(migration, /grant select on table public\.commission_claims to service_role/i);
  assert.doesNotMatch(migration, /grant (insert|update|delete)[^;]*commission_claims/i);
  assert.match(migration, /elan\.claim_write/);
  assert.match(migration, /commission_claims_guard/);
  assert.match(migration, /unique[^;]*request_id|request_id[^;]*unique/i, 'one claim for an order');
  assert.match(migration, /currency[^;]*'EGP'/i);
});

test('a commission starts only from the carrier\'s proof and from the platform\'s own figures', () => {
  assert.match(migration, /delivery_verification_source[^;]*'carrier_api'/i);
  assert.match(migration, /private\.payment_executed/);
  assert.match(migration, /return_window_days/);
  // لا قراءة لتأكيد العميل ولا لإجماليات التاجر في حساب العمولة
  assert.doesNotMatch(migration, /customer_confirmed/i);
  assert.doesNotMatch(migration, /merchant_total|merchant_subtotal/i);
});

test('the retired one-line claim notice is gone and the new one is deduplicated', () => {
  assert.match(migration, /drop function if exists private\.notify_commission_claim\(uuid\)/i);
  assert.match(migration, /notifications_commission_claim_issued_dedupe_idx/);
  assert.match(migration, /notify_commission_claim_issued/);
});

test('the live database test exists, is self-contained and rolls back', () => {
  assert.match(liveTest.trim().split('\n').filter((l) => !l.startsWith('--') && l.trim()).slice(-1)[0], /rollback;/i);
  assert.match(liveTest, /^begin;/im);
  assert.match(liveTest, /release_due_commissions/);
  assert.match(liveTest, /@example\.invalid/);
  assert.doesNotMatch(liveTest, /@(gmail|hotmail|outlook|yahoo)\./i, 'synthetic accounts only');
});
