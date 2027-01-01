const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const VERSION = '20261231215809_stage4_notice_amounts_pinned';
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

// F7 (docs/handoff.ar.md, stage 4): the merchant's second notice records its shipping and total only when it MATCHES.
// The behaviour itself is proved on the live database by tests/notice-amounts-pinned.test.sql; this file keeps the files of the change together.

test('the migration changes the two amount lines by a guarded replacement and nothing else', () => {
  const sql = read(`supabase/migrations/${VERSION}.sql`);
  assert.match(sql, /shipping_amount = case when v_match and p_payload \? 'shipping'/);
  assert.match(sql, /total_amount = case when v_match and p_payload \? 'total'/);
  assert.match(sql, /was not found exactly once/, 'a definition that drifted is refused, not half-changed');
  assert.doesNotMatch(sql, /drop |delete from|truncate /i);
});

test('the rollback puts the old lines back, and the live test is in the repo', () => {
  const back = read(`supabase/rollback/${VERSION}.sql`);
  assert.match(back, /v_old_ship constant text := \$o\$shipping_amount = case when v_match and/);
  assert.match(back, /v_new_total constant text := \$o\$total_amount = case when p_payload \? 'total'/);
  const test = read('tests/notice-amounts-pinned.test.sql');
  assert.match(test, /\(v_r->>'matched'\)::boolean is false/);
  assert.match(test, /rollback;\s*$/, 'the live test leaves nothing behind');
});

test('no later migration puts the unconditional write back', () => {
  const later = fs.readdirSync(path.join(root, 'supabase', 'migrations')).filter(name => name > `${VERSION}.sql` && name.endsWith('.sql'));
  for (const name of later) {
    const sql = read(`supabase/migrations/${name}`);
    if (!/receive_store_order_notification/.test(sql)) continue;
    assert.doesNotMatch(sql, /shipping_amount = case when p_payload \? 'shipping'/, `${name} must keep the amounts behind a matched notice`);
    assert.doesNotMatch(sql, /total_amount = case when p_payload \? 'total'/, `${name} must keep the amounts behind a matched notice`);
  }
});
