-- Real-database test of «قريبًا» / «إصدارات مرتقب وصولها» as a NEW perfume only (migrations supabase/migrations/<version>_soon_only_new_perfumes.sql, 30 Nov 2026, and <version>_new_arrivals_exclusive.sql, 1 Dec 2026, which moved the memory to one row per perfume AND store).
-- Run on the live database as the project owner inside this one transaction; every fixture row is synthetic and the final ROLLBACK discards all of it.
--
--   * a store's "coming soon" perfume is announced only if no store offers it for sale NOW at ANY size (it used to be only at the same size), and the platform never had a sale row for it BEFORE;
--   * a perfume that was on sale and is flipped back to "coming soon" is not new: it is not announced;
--   * the memory of what was shown (private.product_store_offered) is written when a store's row becomes a real sale row (price, not "coming soon"), judged on the row as it is when the
--     transaction ends (the entry point inserts a row and sets its "coming soon" word in a second statement), and is filled for every perfume that already had such a row;
--   * the memory is server-only: no client role can read or write it.
begin;

create function pg_temp.must(ok boolean, msg text) returns void language plpgsql as $f$
begin
  if ok is not true then raise exception 'soon only new: %', msg; end if;
end $f$;

do $test$
declare
  v_a uuid := gen_random_uuid();
  v_b uuid := gen_random_uuid();
  v_tag text := substr(replace(gen_random_uuid()::text, '-', ''), 1, 8);
  v_brand text := 'Zzsoon ' || v_tag;
  v_res jsonb;
  v_p uuid;
  v_announced boolean;
  v_size_sale boolean;
  n_unmarked integer;
begin
  insert into public.stores (id, name, slug, status, commission_rate, priority_rank) values
    (v_a, 'Soon A', 'ss-a-' || v_a::text, 'active', 15, 100),
    (v_b, 'Soon B', 'ss-b-' || v_b::text, 'active', 15, 200);
  insert into public.brands (name, slug) values (v_brand, 'zzsoon-' || v_tag);

  -- what one item looks like when the store sends it
  create function pg_temp.send(p_store uuid, p_name text, p_size int, p_price numeric, p_stock int, p_soon boolean) returns jsonb language sql as $s$
    select public.catalog_receive_items(p_store, jsonb_build_array(jsonb_build_object('brand', current_setting('soon.brand'), 'name', p_name, 'size_ml', p_size, 'price', p_price,
      'stock_quantity', p_stock, 'gender', 'unisex', 'product_url', 'https://' || p_store::text || '.example/products/' || lower(replace(p_name, ' ', '-')) || '-' || p_size,
      'coming_soon', p_soon)), 'trial_catalog');
  $s$;
  create function pg_temp.pid(p_name text) returns uuid language sql as $s$
    select p.id from public.products p join public.brands b on b.id = p.brand_id where b.name = current_setting('soon.brand') and p.name = initcap(lower(p_name));
  $s$;
  create function pg_temp.announced(p_product uuid) returns boolean language sql as $s$
    select exists (select 1 from private.fn_catalog_coming_soon_announcements() a where a.product_id = p_product);
  $s$;
  create function pg_temp.stamped(p_product uuid) returns boolean language sql as $s$
    select exists (select 1 from private.product_store_offered f where f.product_id = p_product);
  $s$;
  perform set_config('soon.brand', v_brand, true);

  -----------------------------------------------------------------------------------------------------------------------
  -- 1. A perfume no store sells and the platform never showed, announced by a store as coming soon: it IS announced, and nothing marks it as shown.
  -----------------------------------------------------------------------------------------------------------------------
  v_res := pg_temp.send(v_a, 'ZZ NEW ONE', 100, 900, 0, true);
  perform pg_temp.must((v_res ->> 'placed')::int = 1, 'the coming-soon perfume is placed: ' || v_res::text);
  v_p := pg_temp.pid('ZZ NEW ONE');
  set constraints all immediate;
  perform pg_temp.must(v_p is not null, 'the perfume exists');
  perform pg_temp.must(pg_temp.announced(v_p), 'a new perfume that a store announces is on the list');
  perform pg_temp.must(not pg_temp.stamped(v_p), 'an announcement is not a showing: nothing is marked as shown (the "coming soon" word comes in a second statement of the entry point)');
  set constraints all deferred;

  -----------------------------------------------------------------------------------------------------------------------
  -- 2. The same perfume later goes on sale: it leaves the list, and from then on it is marked as shown.
  -----------------------------------------------------------------------------------------------------------------------
  v_res := pg_temp.send(v_a, 'ZZ NEW ONE', 100, 900, 5, false);
  perform pg_temp.must((v_res ->> 'placed')::int = 1, 'the perfume goes on sale: ' || v_res::text);
  set constraints all immediate;
  perform pg_temp.must(not pg_temp.announced(v_p), 'a perfume on sale is not announced');
  perform pg_temp.must(pg_temp.stamped(v_p), 'its first sale row marks it as shown');
  set constraints all deferred;

  -----------------------------------------------------------------------------------------------------------------------
  -- 3. A perfume on sale at ANOTHER SIZE of the same store is not new: its coming-soon size is not announced (by size alone it would have been).
  -----------------------------------------------------------------------------------------------------------------------
  perform pg_temp.send(v_a, 'ZZ OTHER SIZE', 100, 700, 5, false);
  perform pg_temp.send(v_a, 'ZZ OTHER SIZE', 50, 400, 0, true);
  v_p := pg_temp.pid('ZZ OTHER SIZE');
  set constraints all immediate;
  select not exists (select 1 from private.fn_catalog_eligible_offers() e join public.product_sizes z on z.id = e.product_size_id where z.product_id = v_p and z.size_ml = 50) into v_size_sale;
  perform pg_temp.must(v_size_sale and exists (select 1 from public.store_products sp join public.product_sizes z on z.id = sp.product_size_id where z.product_id = v_p and z.size_ml = 50 and sp.is_coming_soon),
    'the 50 ml size is coming soon and has no sale offer of its own (the old rule would have announced it)');
  perform pg_temp.must(not pg_temp.announced(v_p), 'the perfume is on sale at 100 ml: its 50 ml is not announced');
  set constraints all deferred;

  -----------------------------------------------------------------------------------------------------------------------
  -- 4. Another store sells the perfume now: the first store's coming-soon size is not announced.
  -----------------------------------------------------------------------------------------------------------------------
  perform pg_temp.send(v_b, 'ZZ OTHER STORE', 50, 400, 5, false);
  perform pg_temp.send(v_a, 'ZZ OTHER STORE', 100, 800, 0, true);
  v_p := pg_temp.pid('ZZ OTHER STORE');
  set constraints all immediate;
  perform pg_temp.must(not pg_temp.announced(v_p), 'another store sells it: not announced');
  set constraints all deferred;

  -----------------------------------------------------------------------------------------------------------------------
  -- 5. A perfume that WAS on sale and is flipped back to coming soon (nobody sells it now) is not new: not announced (by "no sale offer now" alone it would have been).
  -----------------------------------------------------------------------------------------------------------------------
  perform pg_temp.send(v_a, 'ZZ SHOWN BEFORE', 100, 650, 5, false);
  v_p := pg_temp.pid('ZZ SHOWN BEFORE');
  set constraints all immediate;
  perform pg_temp.must(pg_temp.stamped(v_p), 'it was shown');
  set constraints all deferred;
  perform pg_temp.send(v_a, 'ZZ SHOWN BEFORE', 100, 650, 0, true);
  set constraints all immediate;
  perform pg_temp.must(not exists (select 1 from private.fn_catalog_eligible_offers() e where e.product_id = v_p), 'nobody sells it now');
  perform pg_temp.must(exists (select 1 from public.store_products sp join public.product_sizes z on z.id = sp.product_size_id where z.product_id = v_p and sp.is_coming_soon),
    'the store says coming soon');
  perform pg_temp.must(not pg_temp.announced(v_p), 'shown before: not new, not announced');
  set constraints all deferred;

  -----------------------------------------------------------------------------------------------------------------------
  -- 6. Two stores announce the same new perfume: it is announced, once per size.
  -----------------------------------------------------------------------------------------------------------------------
  perform pg_temp.send(v_a, 'ZZ BOTH SAY SOON', 100, 900, 0, true);
  perform pg_temp.send(v_b, 'ZZ BOTH SAY SOON', 100, 900, 0, true);
  v_p := pg_temp.pid('ZZ BOTH SAY SOON');
  set constraints all immediate;
  perform pg_temp.must((select count(*) from private.fn_catalog_coming_soon_announcements() a where a.product_id = v_p) = 1, 'one announcement for the size');
  perform pg_temp.must((select a.store_id from private.fn_catalog_coming_soon_announcements() a where a.product_id = v_p) = v_a, 'by the store the platform ranks first');
  set constraints all deferred;

  -----------------------------------------------------------------------------------------------------------------------
  -- 7. Every perfume that has a real sale row is marked as shown (what the migration filled, what the trigger keeps).
  -----------------------------------------------------------------------------------------------------------------------
  set constraints all immediate;
  select count(*) into n_unmarked from public.products p
   where exists (select 1 from public.store_products sp join public.product_sizes z on z.id = sp.product_size_id
                  where z.product_id = p.id and sp.is_coming_soon is not true and sp.price is not null and sp.price > 0)
     and not exists (select 1 from private.product_store_offered f where f.product_id = p.id);
  perform pg_temp.must(n_unmarked = 0, n_unmarked || ' perfumes have a sale row and are not marked as shown');
  set constraints all deferred;

  -----------------------------------------------------------------------------------------------------------------------
  -- 8. The memory is server-only.
  -----------------------------------------------------------------------------------------------------------------------
  perform pg_temp.must(not has_table_privilege('anon', 'private.product_store_offered', 'select') and not has_table_privilege('authenticated', 'private.product_store_offered', 'select')
                       and not has_table_privilege('anon', 'private.product_store_offered', 'insert') and not has_table_privilege('authenticated', 'private.product_store_offered', 'insert')
                       and not has_table_privilege('authenticated', 'private.product_store_offered', 'update') and not has_table_privilege('authenticated', 'private.product_store_offered', 'delete'),
    'no client role touches the memory');
  perform pg_temp.must(not has_function_privilege('anon', 'private.stamp_product_store_offered()', 'execute') and not has_function_privilege('authenticated', 'private.stamp_product_store_offered()', 'execute'),
    'no client role runs the trigger function');
  raise exception 'REPORT soon only new: all checks passed';
end
$test$;

rollback;
