'use strict';
/* The owner's order of the best-sellers filter (16 Dec 2026: «واجعل الترتيب فى فلتر الاكثر مبيعا حسب السعر العطر من الاعلى للاقل»), pinned as text: what the migration, its
   rollback and the real-database test must keep saying. The behaviour itself is proved on the live database by tests/catalog-store-bestsellers.test.sql (run inside
   BEGIN ... ROLLBACK after any change to the ranking). Only the THIRD group of the sales rank changes (the perfumes a store's own best-sellers section names, with no figure
   behind them): the bar of 13 Dec (passed the bar first), the stores' figures second, views, searches and ratings are the same lines as before. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
const MIG = '20261216062136_best_seller_price_order.sql';
const PREV = '20261214062904_best_seller_platform_bar.sql';
const migration = read('supabase', 'migrations', MIG);
const rollback = read('supabase', 'rollback', MIG);
const previous = read('supabase', 'migrations', PREV);
const bodyOf = (sql, fn) => {
  const all = [...sql.matchAll(new RegExp('create or replace function ' + fn.replace(/[.()]/g, '\\$&') + '[\\s\\S]*?\\$function\\$([\\s\\S]*?)\\$function\\$', 'gi'))];
  assert.ok(all.length, 'the file defines ' + fn);
  return all[all.length - 1][1];
};
const ranking = (sql) => bodyOf(sql, 'private.fn_storefront_product_rankings()');
const sqlGroups = read('tests', 'catalog-store-bestsellers.test.sql');

test('the stores\' sections are ordered by PRICE, the dearest first, and ties share a rank', () => {
  const body = ranking(migration);
  assert.match(body, /rank\(\) over \(partition by \(not passed and not sfig and insec\) order by price desc nulls last\) as sect_r/);
  // the place a store gives a perfume orders nothing any more
  assert.doesNotMatch(body, /catalog_bestseller_rank|\bpos\b/);
  assert.doesNotMatch(body, /order by pos/);
  // RANK() (ties share a rank, the next one skips), not row_number(): the shelf breaks the tie with its own sort
  assert.doesNotMatch(body, /row_number\(\)/);
});

test('the price is the one the platform shows: the cheapest eligible offer of each size, and the dearest of a perfume\'s sizes', () => {
  const body = ranking(migration);
  assert.match(body, /select o\.product_id, max\(o\.price\) as price\s+from private\.fn_catalog_public_platform_offers\(\) o/);
  assert.match(body, /join public\.products p on p\.id = o\.product_id and p\.status = 'published' and p\.is_active/);
  // a perfume is "offered" through that view alone, and its price travels with it into the ranking
  assert.match(body, /from offered f\s+left join public\.product_stats s on s\.product_id = f\.product_id/);
  assert.match(body, /select f\.product_id, f\.price,/);
});

test('"in a store\'s section" is still an ELIGIBLE offer of an ACTIVE store that carries the mark, and the mark does not have to be on the cheapest offer', () => {
  const body = ranking(migration);
  assert.match(body, /select distinct e\.product_id\s+from private\.fn_catalog_eligible_offers\(\) e\s+where e\.is_catalog_bestseller and e\.store_status = 'active'/);
  assert.match(body, /\(t\.product_id is not null\) as insec/);
  assert.match(body, /left join sect t on t\.product_id = f\.product_id/);
});

test('the three groups keep their order and their sources: passed the bar, then a store\'s figure, then a store\'s section; any other perfume has no sales rank', () => {
  const body = ranking(migration);
  assert.match(body, /rank\(\) over \(partition by passed order by sales desc nulls last\) as pass_r/);
  assert.match(body, /rank\(\) over \(partition by \(not passed and sfig\) order by sales desc nulls last\) as fig_r/);
  assert.match(body, /when r\.passed then r\.pass_r::integer/);
  assert.match(body, /when r\.sfig then \(r\.n_pass \+ r\.fig_r\)::integer/);
  assert.match(body, /when r\.insec then \(r\.n_pass \+ r\.n_fig \+ r\.sect_r\)::integer/);
  assert.match(body, /\(coalesce\(s\.platform_top_size_units, 0\) > private\.best_seller_platform_bar\(\)\) as passed/);
  assert.match(body, /coalesce\(s\.sales_source in \('store_catalog', 'combined'\), false\) as sfig/);
  assert.match(body, /when r\.insec then 'store_catalog' end/);
  assert.match(body, /where r\.passed or r\.sfig or r\.insec or r\.vsrc is not null or r\.qsrc is not null or r\.rated/);
  // the bar is read from its one place, never repeated
  assert.doesNotMatch(body, /\b50\b/);
});

test('views, searches and ratings are the same lines as in the previous function (owner: «الأكثر تقييما تظل طبقا لما هو مثبت فى القاعدة»)', () => {
  const lines = (body) => body.split('\n').map((l) => l.trim().replace(/,$/, '')).filter((l) => /views_|searches_|rating_|rated|vsrc|qsrc|rsrc|\bar\b|\brn\b/.test(l) && !/sales|ssrc|passed|sfig/.test(l));
  const before = lines(ranking(previous));
  const after = lines(ranking(migration));
  assert.ok(before.length >= 8, 'the previous function has the views/searches/ratings lines');
  assert.deepEqual(after.filter((l) => !/where r\./.test(l)), before.filter((l) => !/where r\./.test(l)));
});

test('the function keeps its signature, its owner-level execution and its search path (a replacement, not a new object)', () => {
  assert.match(migration, /create or replace function private\.fn_storefront_product_rankings\(\)\s+returns table\(product_id uuid, sales_rank integer, sales_source text, views_rank integer, views_source text, searches_rank integer, searches_source text, rating_rank integer, rating_source text\)/);
  assert.match(migration, /language sql\s+stable security definer\s+set search_path to 'public', 'pg_temp'/);
  assert.doesNotMatch(migration, /\bgrant\b|\brevoke\b|\balter table\b|\bdrop\b/i, 'no privilege, table or drop change: the view and its grants are untouched');
});

test('the function comment says the third group is by price (owner, 16 Dec 2026), not by place', () => {
  const comment = migration.slice(migration.indexOf('comment on function private.fn_storefront_product_rankings()'));
  assert.match(comment, /PRICE/);
  assert.match(comment, /16 Dec 2026/);
  assert.doesNotMatch(comment, /best place any store gives/);
});

test('the rollback gives the function back the exact text of 20261214062904 (the place orders the third group again) and its comment', () => {
  assert.equal(ranking(rollback).trim(), ranking(previous).trim(), 'the restored function is the one of 20261214062904');
  assert.match(ranking(rollback), /order by pos asc nulls last\) as sect_r/);
  assert.match(ranking(rollback), /min\(sp\.catalog_bestseller_rank\) as pos/);
  const comment = (sql) => (sql.match(/comment on function private\.fn_storefront_product_rankings\(\) is\s+'[\s\S]*?';/) || [''])[0];
  assert.ok(comment(previous).length > 200, 'the previous comment is found');
  assert.equal(comment(rollback), comment(previous), 'the restored comment is the one of 20261214062904');
});

test('the real-database test is kept with this migration, runs inside one transaction and proves the price order (including the two things a place-based test could hide)', () => {
  assert.match(sqlGroups, /migrations\/20261216062136_best_seller_price_order\.sql/);
  assert.match(sqlGroups, /^begin;/m);
  assert.match(sqlGroups.trim(), /rollback;$/);
  // the live catalog carries the stores' real marks (loaded 15 Dec): the test clears them inside its own transaction so it counts only its fixtures
  assert.match(sqlGroups, /update public\.store_products set is_catalog_bestseller = false, catalog_bestseller_rank = null where is_catalog_bestseller;/);
  // a perfume with two sizes counts by its dearest; two perfumes at the same price share a rank; a mark with no place is not last; a place does not order anything
  assert.match(sqlGroups, /a perfume with several sizes counts by its dearest size/);
  assert.match(sqlGroups, /four ties with two whatever its places/);
  assert.match(sqlGroups, /a mark with no place is no longer last/);
  assert.match(sqlGroups, /although its place is 1/);
});
