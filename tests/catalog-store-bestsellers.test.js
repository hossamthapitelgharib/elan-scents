'use strict';
/* The owner's rule of 12 Dec 2026 (best sellers come from the STORES' catalogs, shown on Masterpieces by the platform's rules; the ratings rank stays as it was),
   pinned as text: what the migration, its rollback, the real-database test and the storefront must keep saying. The behaviour itself is proved on the live database
   by tests/catalog-store-bestsellers.test.sql (run inside BEGIN ... ROLLBACK after any change to the ranking, the door or the guard). */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
const MIG = '20261212185930_catalog_store_bestsellers.sql';
const migration = read('supabase', 'migrations', MIG);
const rollback = read('supabase', 'rollback', MIG);
const sqlTest = read('tests', 'catalog-store-bestsellers.test.sql');
const core = read('app-core.js');

// the body of private.fn_storefront_product_rankings as a migration last wrote it
const rankingBody = (sql) => {
  const all = [...sql.matchAll(/create or replace function private\.fn_storefront_product_rankings\(\)[\s\S]*?\$function\$([\s\S]*?)\$function\$/gi)];
  assert.ok(all.length, 'the file defines the rankings function');
  return all[all.length - 1][1];
};
const rated = (body) => ({
  rule: (body.match(/coalesce\(s\.average_rating >= 3\.00 and s\.rating_top_source_count >= 3, false\) as rated/) || [])[0],
  rank: (body.match(/rank\(\) over \(partition by rated order by ar desc nulls last, rn desc nulls last\) as rating_r/) || [])[0],
  out: (body.match(/case when r\.rated then r\.rating_r::integer end, case when r\.rated then r\.rsrc end/) || [])[0]
});

test('the ratings rank is exactly what it was before the best-sellers change (owner: «الأكثر تقييما تظل طبقا لما هو مثبت في القاعدة»)', () => {
  const before = rated(rankingBody(read('supabase', 'migrations', '20261111122138_product_rating_participants_mean.sql')));
  const after = rated(rankingBody(migration));
  assert.ok(before.rule && before.rank && before.out, 'the previous function has the three rating lines');
  assert.deepEqual(after, before);
  // and the rollback gives the previous function back
  assert.deepEqual(rated(rankingBody(rollback)), before);
});

test('the sales rank: real figures first, then the stores\' best-sellers sections, only on an ELIGIBLE offer of an ACTIVE store, by the best place, ties sharing a rank', () => {
  const body = rankingBody(migration);
  assert.match(body, /private\.fn_catalog_eligible_offers\(\) e/);
  assert.match(body, /e\.is_catalog_bestseller and e\.store_status = 'active'/);
  assert.match(body, /min\(sp\.catalog_bestseller_rank\) as pos/);
  assert.match(body, /rank\(\) over \(partition by \(ssrc is null and insec\) order by pos asc nulls last\) as sect_r/);
  assert.match(body, /\(r\.n_sales \+ r\.sect_r\)::integer/, 'the stores\' section comes after every real figure');
  assert.match(body, /when r\.insec then 'store_catalog'/);
  // the perfume must still be one the platform offers right now (price, size, availability, active store, published)
  assert.match(body, /from private\.fn_catalog_public_platform_offers\(\) o/);
  // the sales figures of customers and stores keep their own rank and source
  assert.match(body, /case when r\.ssrc is not null then r\.sales_r::integer/);
});

test('the door takes best_seller and best_seller_rank, validates them without refusing the item, keeps them for a perfume that waits, and only the platform writes them', () => {
  assert.match(migration, /v_item -> 'best_seller_rank'/);
  assert.match(migration, /array\['new_arrival', 'coming_soon', 'best_seller'\]/);
  assert.match(migration, /p -> 'best_seller' = 'false'::jsonb then return 'flag_invalid'/);
  assert.match(migration, /is_catalog_bestseller = coalesce\(excluded\.is_catalog_bestseller, w\.is_catalog_bestseller\)/);
  assert.match(migration, /r\.is_catalog_bestseller, r\.catalog_bestseller_rank\)/, 'the waiting room hands both to the placing function');
  assert.match(migration, /new\.catalog_bestseller_rank is distinct from old\.catalog_bestseller_rank/, 'the guard covers the place like the flag');
  assert.match(migration, /check \(catalog_bestseller_rank is null or \(catalog_bestseller_rank between 1 and 100000 and is_catalog_bestseller\)\)/);
  assert.match(migration, /revoke all on function private\.catalog_place_item\([^)]*boolean, boolean, boolean, integer\) from public, anon, authenticated, service_role/);
});

test('the rollback restores every function the migration replaced, then drops the columns', () => {
  for (const fn of ['private.catalog_release_waiting', 'public.catalog_receive_items', 'private.catalog_content_problem', 'private.guard_store_product_platform_columns', 'private.fn_storefront_product_rankings'])
    assert.match(rollback, new RegExp('create or replace function ' + fn.replace('.', '\\.') + '\\('), fn);
  assert.match(rollback, /drop function private\.catalog_place_item\([^)]*boolean, boolean, boolean, integer\)/);
  assert.match(rollback, /create function private\.catalog_place_item\(/);
  assert.ok(rollback.indexOf('alter table public.store_products drop column catalog_bestseller_rank') > rollback.indexOf('create function private.catalog_place_item('), 'columns go last');
  assert.doesNotMatch(rollback, /best_seller/, 'the restored door does not know the fields');
});

test('the storefront page reads only the database\'s ranks: no flag, no place, no word search (the stores\' section reaches Masterpieces through the rank function)', () => {
  assert.doesNotMatch(core, /is_catalog_bestseller/);
  assert.doesNotMatch(core, /catalog_bestseller_rank/);
  assert.match(core, /rk\[r\.product_id\]=\{sales:/);
});

test('the real-database test is kept with the migration, runs inside one transaction, and checks the guard, the waiting room, the door and the ranking', () => {
  assert.match(sqlTest, /migrations\/20261212185930_catalog_store_bestsellers\.sql/);
  assert.match(sqlTest, /^begin;/m);
  assert.match(sqlTest.trim(), /rollback;$/);
  for (const part of ['catalog_receive_items', 'catalog_waiting_items', 'storefront_product_rankings', 'Only the platform can set the bestseller flag', 'the old sixteen-argument placing function is gone'])
    assert.ok(sqlTest.includes(part), part);
});
