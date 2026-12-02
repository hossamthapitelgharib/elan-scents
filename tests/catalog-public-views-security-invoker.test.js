const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const names = [
  'catalog_coming_soon_announcements',
  'catalog_eligible_offers',
  'catalog_platform_offers',
  'catalog_global_offers'
];
const migration = fs.readFileSync(path.join(root, 'supabase/migrations/20261202075441_public_catalog_views_security_invoker.sql'), 'utf8');
const rollback = fs.readFileSync(path.join(root, 'supabase/rollback/20261202075441_public_catalog_views_security_invoker.sql'), 'utf8');
const sqlTest = fs.readFileSync(path.join(__dirname, 'catalog-public-views-security-invoker.test.sql'), 'utf8');

function alteredNames(sql, option) {
  const pattern = new RegExp('^ALTER VIEW public\\.([a-z0-9_]+) SET \\(security_invoker = ' + option + '\\);$', 'gm');
  return [...sql.matchAll(pattern)].map((match) => match[1]);
}

test('live catalog view security migration and rollback cover exactly the four reviewed public views', () => {
  assert.deepEqual(alteredNames(migration, 'true'), names);
  assert.deepEqual(alteredNames(rollback, 'false'), names);
  assert.doesNotMatch(migration, /commission_rate|priority_rank/i);
});

test('SQL regression test verifies both client roles and always rolls back', () => {
  assert.match(sqlTest, /^BEGIN;\s/);
  assert.match(sqlTest, /SET LOCAL ROLE anon;/);
  assert.match(sqlTest, /SET LOCAL ROLE authenticated;/);
  assert.match(sqlTest, /security_invoker=true/);
  assert.match(sqlTest, /has_table_privilege\('anon'/);
  assert.match(sqlTest, /has_table_privilege\('authenticated'/);
  assert.match(sqlTest, /commission_rate.*priority_rank|priority_rank.*commission_rate/s);
  assert.match(sqlTest, /ROLLBACK;\s*$/);
});
