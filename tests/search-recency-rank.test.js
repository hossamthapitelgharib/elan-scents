const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

/* Owner, 2026-12-18/19: «الأكثر بحثًا» is the most recently searched first, not the one with the biggest search figure.
   The real-database proof is tests/search-recency-rank.test.sql (run on the live database inside ROLLBACK); these keep the
   files that carry it honest: the migration changes the searches rank and nothing else, and its rollback restores the old order. */
const root = path.join(__dirname, '..');
const VERSION = '20261219141705_searches_newest_first';
const migration = fs.readFileSync(path.join(root, 'supabase/migrations', VERSION + '.sql'), 'utf8');
const rollback = fs.readFileSync(path.join(root, 'supabase/rollback', VERSION + '.sql'), 'utf8');
const previous = fs.readFileSync(path.join(root, 'supabase/migrations/20261216062136_best_seller_price_order.sql'), 'utf8');
const bodyOf = (t) => t.slice(t.indexOf('$function$') + 10, t.lastIndexOf('$function$')).replace(/--[^\n]*/g, '').replace(/\s+/g, ' ').trim();

test('the searches rank goes by the latest search first, then by the bigger figure', () => {
  assert.match(migration, /rank\(\) over \(partition by \(qsrc is not null\) order by lastq desc nulls last, searches desc\) as searches_r/);
  assert.doesNotMatch(migration, /order by searches desc\) as searches_r/, 'the old order is gone');
});

test('the latest search is dated by a visitor, a registered customer or an active store report; the archive dates nothing', () => {
  assert.match(migration, /from public\.guest_product_analytics a\s+where a\.event_type = 'search'/);
  assert.match(migration, /from public\.customer_product_events e\s+where e\.user_id is not null and e\.event_type = 'search'/);
  assert.match(migration, /from public\.store_catalog_most_searched t\s+join public\.stores st on st\.id = t\.store_id and st\.status = 'active'/);
  assert.doesNotMatch(bodyOf(migration), /product_activity_archive/, 'the archive carries the day it was archived, not the day of the searches');
});

test('nothing else in the rankings changes: the rollback is the text of the previous migration', () => {
  assert.equal(bodyOf(rollback), bodyOf(previous));
  const stripped = bodyOf(migration)
    .replace(/, lastq as \(.*?group by x\.product_id \)/, '')
    .replace(', q.at as lastq', '')
    .replace(' left join lastq q on q.product_id = f.product_id', '')
    .replace('order by lastq desc nulls last, searches desc', 'order by searches desc');
  assert.equal(stripped, bodyOf(previous), 'removing the three additions and restoring the old order gives the previous function exactly');
});

test('the signature and the public view stay the same', () => {
  const sig = /returns table\(product_id uuid, sales_rank integer, sales_source text, views_rank integer, views_source text, searches_rank integer, searches_source text, rating_rank integer, rating_source text\)/i;
  assert.match(migration, sig);
  assert.match(rollback, sig);
  assert.doesNotMatch(migration, /drop (function|view)/i);
});
