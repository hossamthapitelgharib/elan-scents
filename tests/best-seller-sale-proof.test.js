const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const VERSION = '20270101192938_stage4_best_seller_sale_proof';
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

// Stage 4, the `completed` status (docs/handoff.ar.md item 8): a sale counts for the best sellers only when the CARRIER has proven the delivery
// (store_order_requests.sale_proven_at). The behaviour is proved on the live database by tests/best-seller-sale-proof.test.sql; this file keeps the files of the change together.

test('the migration adds the carrier proof to the view and to the platform function by a guarded replacement', () => {
  const sql = read(`supabase/migrations/${VERSION}.sql`);
  assert.match(sql, /AND r\.sale_proven_at IS NOT NULL AND \(r\.status = 'completed'/, 'the view needs the proof');
  assert.match(sql, /COALESCE\(sale_proven_at IS NOT NULL AND \(\(status = 'completed'/, 'the audit and ranking function need the proof');
  assert.match(sql, /r\.reconciliation_status, r\.sale_proven_at, r\.user_id/, 'the function reads the proof from the order');
  assert.match(sql, /was not found exactly once/, 'a definition that drifted is refused, not half-changed');
  assert.doesNotMatch(sql, /drop |delete from|truncate /i);
});

test('the rollback puts the old rule back, and the live tests are in the repo', () => {
  const back = read(`supabase/rollback/${VERSION}.sql`);
  assert.match(back, /v_n0 constant text := \$o\$AND \(r\.status = 'completed'/);
  assert.match(back, /v_n1 constant text := .*r\.reconciliation_status, r\.user_id,/);
  const test = read('tests/best-seller-sale-proof.test.sql');
  assert.match(test, /sale_proven_at/);
  assert.match(test, /rollback;\s*$/, 'the live test leaves nothing behind');
});

test('every live test that makes an order count as a sale gives it the carrier proof', () => {
  for (const file of [
    'tests/best-seller-platform-bar.test.sql',
    'tests/customer-best-sellers-audit.test.sql',
    'tests/customer-best-sellers-transactional.test.sql',
    'tests/store-order-bestseller.integration.sql',
    'tests/storefront-activity-from-customer-tables.test.sql',
    'tests/storefront-rankings.test.sql'
  ]) {
    assert.match(read(file), /sale_proven_at/, `${file} must carry the carrier proof for the orders it counts`);
  }
});

test('no later migration puts the merchant-only rule back', () => {
  const later = fs.readdirSync(path.join(root, 'supabase', 'migrations')).filter(name => name > `${VERSION}.sql` && name.endsWith('.sql'));
  for (const name of later) {
    const sql = read(`supabase/migrations/${name}`);
    if (!/registered_customer_best_sellers/.test(sql)) continue;
    assert.match(sql, /sale_proven_at/, `${name} redefines the best-seller count and must keep the carrier proof`);
  }
});
