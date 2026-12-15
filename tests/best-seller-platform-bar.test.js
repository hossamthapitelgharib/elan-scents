'use strict';
/* The owner's bar of 13–14 Dec 2026 on the best-sellers rule («العطور المباعة من خلال المنصة شرط تقدمها على كلام المتاجر أنها تحقق على الأقل عدد 50 زجاجة»;
   his answers: MORE than 50, counted PER SIZE, a perfume under the bar appears only through a store's section), pinned as text: what the migration, its rollback and
   the real-database tests must keep saying. The behaviour itself is proved on the live database by tests/best-seller-platform-bar.test.sql (real orders) and
   tests/catalog-store-bestsellers.test.sql (the groups), both run inside BEGIN ... ROLLBACK after any change to the ranking or to refresh_product_stats. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
const MIG = '20261214062904_best_seller_platform_bar.sql';
const migration = read('supabase', 'migrations', MIG);
const rollback = read('supabase', 'rollback', MIG);
const sectionsMigration = read('supabase', 'migrations', '20261212185930_catalog_store_bestsellers.sql');
const bodyOf = (sql, fn) => {
  const all = [...sql.matchAll(new RegExp('create or replace function ' + fn.replace(/[.()]/g, '\\$&') + '[\\s\\S]*?\\$function\\$([\\s\\S]*?)\\$function\\$', 'gi'))];
  assert.ok(all.length, 'the file defines ' + fn);
  return all[all.length - 1][1];
};
const ranking = (sql) => bodyOf(sql, 'private.fn_storefront_product_rankings()');
const refresh = (sql) => bodyOf(sql, 'private.refresh_product_stats(');
const sqlBar = read('tests', 'best-seller-platform-bar.test.sql');
const sqlGroups = read('tests', 'catalog-store-bestsellers.test.sql');

test('the bar is one number in one place, 50, private to the database', () => {
  assert.match(migration, /create or replace function private\.best_seller_platform_bar\(\)\s+returns integer[\s\S]*?\$function\$ select 50 \$function\$/);
  assert.match(migration, /revoke all on function private\.best_seller_platform_bar\(\) from public, anon, authenticated/);
  // the ranking reads the bar, it does not repeat the number
  assert.doesNotMatch(ranking(migration), /\b50\b/);
});

test('"passed" means MORE than the bar (51 and up; exactly 50 does not pass), on the best-selling SIZE of the perfume', () => {
  const body = ranking(migration);
  assert.match(body, /coalesce\(s\.platform_top_size_units, 0\) > private\.best_seller_platform_bar\(\)\) as passed/);
  assert.doesNotMatch(body, />= private\.best_seller_platform_bar\(\)/);
  // the per-size figure comes from the one definition of a platform sale, the registered customers' net units per size
  const r = refresh(migration);
  assert.match(r, /from public\.registered_customer_best_sellers b/);
  assert.match(r, /jsonb_array_elements\(b\.size_breakdown\)/);
  assert.match(r, /max\(\(e\.value ->> 'units'\)::bigint\) as units/);
  assert.match(r, /coalesce\(ts\.units, 0\) as top_size_units/);
  // written everywhere the other figures are (insert, update, and the "only when changed" comparison)
  assert.equal((r.match(/platform_top_size_units/g) || []).length >= 4, true);
});

test('the sales rank has three groups in this order: passed the bar, then a figure a store sent, then a store\'s best-sellers section; any other perfume has none', () => {
  const body = ranking(migration);
  assert.match(body, /rank\(\) over \(partition by passed order by sales desc nulls last\) as pass_r/);
  assert.match(body, /rank\(\) over \(partition by \(not passed and sfig\) order by sales desc nulls last\) as fig_r/);
  assert.match(body, /rank\(\) over \(partition by \(not passed and not sfig and insec\) order by pos asc nulls last\) as sect_r/);
  assert.match(body, /when r\.passed then r\.pass_r::integer/);
  assert.match(body, /when r\.sfig then \(r\.n_pass \+ r\.fig_r\)::integer/);
  assert.match(body, /when r\.insec then \(r\.n_pass \+ r\.n_fig \+ r\.sect_r\)::integer/);
  assert.match(body, /coalesce\(s\.sales_source in \('store_catalog', 'combined'\), false\) as sfig/);
  // a perfume in none of the three is not ranked on sales at all, however many bottles the platform sold
  assert.match(body, /where r\.passed or r\.sfig or r\.insec or r\.vsrc is not null or r\.qsrc is not null or r\.rated/);
  // the stores' section keeps its own rules (eligible offer of an active store, best place, ties share a rank)
  assert.match(body, /private\.fn_catalog_eligible_offers\(\) e/);
  assert.match(body, /e\.is_catalog_bestseller and e\.store_status = 'active'/);
  assert.match(body, /min\(sp\.catalog_bestseller_rank\) as pos/);
});

test('views, searches and ratings are the same lines as before this change (owner: «الأكثر تقييما تظل طبقا لما هو مثبت في القاعدة»)', () => {
  const lines = (body) => body.split('\n').map((l) => l.trim().replace(/,$/, '')).filter((l) => /views_|searches_|rating_|rated|vsrc|qsrc|rsrc|\bar\b|\brn\b/.test(l) && !/sales|ssrc|passed|sfig/.test(l));
  const before = lines(ranking(sectionsMigration));
  const after = lines(ranking(migration));
  assert.ok(before.length >= 8, 'the previous function has the views/searches/ratings lines');
  assert.deepEqual(after.filter((l) => !/where r\./.test(l)), before.filter((l) => !/where r\./.test(l)));
  const ratedRule = /coalesce\(s\.average_rating >= 3\.00 and s\.rating_top_source_count >= 3, false\) as rated/;
  assert.match(ranking(migration), ratedRule);
  assert.match(ranking(migration), /rank\(\) over \(partition by rated order by ar desc nulls last, rn desc nulls last\) as rating_r/);
});

test('the 9 Nov 2026 customer-sales rule (half of the customers\' and the stores\' units) is not touched: the final sales figure still orders the perfumes that passed', () => {
  const r = refresh(migration);
  assert.match(r, /round\(\(coalesce\(a\.sales, 0\) \+ coalesce\(ss\.v, 0\)\) \/ 2\.0\)::bigint as sales/);
  assert.match(r, /from public\.store_catalog_best_sellers t/);
  assert.match(r, /private\.fn_product_public_activity\(\) a/);
});

test('the new column is not negative and nothing but the refresh writes it', () => {
  assert.match(migration, /add column platform_top_size_units integer not null default 0/);
  assert.match(migration, /check \(platform_top_size_units >= 0\)/);
  assert.match(migration, /^select private\.refresh_product_stats\(\);$/m, 'the table is refreshed so the column holds today\'s figures');
});

test('the rollback gives the two functions their previous text, then drops the column and the bar (in that order)', () => {
  assert.match(rollback, /create or replace function private\.fn_storefront_product_rankings\(\)/);
  assert.match(rollback, /create or replace function private\.refresh_product_stats\(/);
  assert.doesNotMatch(ranking(rollback), /best_seller_platform_bar|passed|sfig/, 'the restored ranking does not know the bar');
  assert.doesNotMatch(refresh(rollback), /platform_top_size_units/, 'the restored refresh does not write the column');
  assert.equal(ranking(rollback).trim(), ranking(sectionsMigration).trim(), 'the restored ranking is the one of 20261212185930');
  const drop = rollback.indexOf('drop column platform_top_size_units');
  const dropBar = rollback.indexOf('drop function private.best_seller_platform_bar()');
  assert.ok(drop > rollback.lastIndexOf('create or replace function'), 'the column goes after the functions stop reading it');
  assert.ok(dropBar > drop, 'the bar goes last');
});

test('the real-database tests are kept with the migration and run inside one transaction', () => {
  for (const sql of [sqlBar, sqlGroups]) {
    assert.match(sql, /migrations\/20261214062904_best_seller_platform_bar\.sql/);
    assert.match(sql, /^begin;/m);
    assert.match(sql.trim(), /rollback;$/);
  }
  for (const part of ['create_store_order_request', 'platform_top_size_units', 'best_seller_platform_bar', 'storefront_product_rankings'])
    assert.ok(sqlBar.includes(part), part);
});
