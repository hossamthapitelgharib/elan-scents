-- Real-database test of «وصل حديثًا» (migration supabase/migrations/<version>_new_arrivals_exclusive.sql; owner, 1 Dec 2026).
-- Run on the live database as the project owner inside this one transaction; every fixture row is synthetic and the final ROLLBACK discards all of it.
--
-- The owner's rule: a perfume is «وصل حديثًا» while the store itself calls it new (the entry point's new_arrival), AND no OTHER store offers it now or ever offered it on the platform.
-- It leaves when the store takes it out of its own new section (the next sync sends new_arrival = false). What the storefront reads is the EFFECTIVE flag (is_new_arrival of
-- catalog_eligible_offers / catalog_platform_offers), so the rule is in the database and nothing in the page has to decide it.
--   * the memory is one row per (perfume, store): the first time that store had a real sale row (price, not "coming soon"); coming-soon rows and stores' removals never touch it;
--   * the memory is server-only.
begin;

create function pg_temp.must(ok boolean, msg text) returns void language plpgsql as $f$
begin
  if ok is not true then raise exception 'new arrivals: %', msg; end if;
end $f$;

do $test$
declare
  v_a uuid := gen_random_uuid();
  v_b uuid := gen_random_uuid();
  v_tag text := substr(replace(gen_random_uuid()::text, '-', ''), 1, 8);
  v_brand text := 'Zznew ' || v_tag;
  v_p uuid;
begin
  insert into public.stores (id, name, slug, status, commission_rate, priority_rank) values
    (v_a, 'New A', 'nn-a-' || v_a::text, 'active', 15, 100),
    (v_b, 'New B', 'nn-b-' || v_b::text, 'active', 15, 200);
  insert into public.brands (name, slug) values (v_brand, 'zznew-' || v_tag);

  create function pg_temp.send(p_store uuid, p_name text, p_price numeric, p_stock int, p_new boolean, p_soon boolean) returns jsonb language sql as $s$
    select public.catalog_receive_items(p_store, jsonb_build_array(jsonb_build_object('brand', current_setting('nn.brand'), 'name', p_name, 'size_ml', 100, 'price', p_price,
      'stock_quantity', p_stock, 'gender', 'unisex', 'product_url', 'https://' || p_store::text || '.example/products/' || lower(replace(p_name, ' ', '-')),
      'new_arrival', p_new, 'coming_soon', p_soon)), 'trial_catalog');
  $s$;
  create function pg_temp.pid(p_name text) returns uuid language sql as $s$
    select p.id from public.products p join public.brands b on b.id = p.brand_id where b.name = current_setting('nn.brand') and p.name = initcap(lower(p_name));
  $s$;
  -- the flag the storefront reads for one store's row of a perfume (null = the row is not on offer at all), from both public functions
  create function pg_temp.flag(p_product uuid, p_store uuid) returns boolean language sql as $s$
    select e.is_new_arrival from private.fn_catalog_public_eligible_offers() e where e.product_id = p_product and e.store_id = p_store;
  $s$;
  create function pg_temp.platform_flag(p_product uuid) returns boolean language sql as $s$
    select e.is_new_arrival from private.fn_catalog_public_platform_offers() e where e.product_id = p_product;
  $s$;
  perform set_config('nn.brand', v_brand, true);

  ---------------------------------------------------------------------------------------------------------------------------------------------------
  -- 1. One store sells a perfume and says it is new, nobody else ever offered it: it IS «وصل حديثًا», in both public views of the offers.
  ---------------------------------------------------------------------------------------------------------------------------------------------------
  perform pg_temp.send(v_a, 'ZZ FRESH ONE', 900, 5, true, false);
  v_p := pg_temp.pid('ZZ FRESH ONE');
  set constraints all immediate;
  perform pg_temp.must(pg_temp.flag(v_p, v_a) is true, 'a perfume only this store ever offered, called new by the store, is new');
  perform pg_temp.must(pg_temp.platform_flag(v_p) is true, 'and so is the platform offer the visitor sees');
  set constraints all deferred;

  ---------------------------------------------------------------------------------------------------------------------------------------------------
  -- 2. The store takes it out of its new section (its next sync says new_arrival = false): it leaves «وصل حديثًا» at once.
  ---------------------------------------------------------------------------------------------------------------------------------------------------
  perform pg_temp.send(v_a, 'ZZ FRESH ONE', 900, 5, false, false);
  set constraints all immediate;
  perform pg_temp.must(pg_temp.flag(v_p, v_a) is false, 'the store no longer calls it new: not new');
  set constraints all deferred;
  perform pg_temp.send(v_a, 'ZZ FRESH ONE', 900, 5, true, false);
  set constraints all immediate;
  perform pg_temp.must(pg_temp.flag(v_p, v_a) is true, 'and when the store calls it new again, it is');
  set constraints all deferred;

  ---------------------------------------------------------------------------------------------------------------------------------------------------
  -- 3. Another store starts selling it: it is no longer new, for either store's row.
  ---------------------------------------------------------------------------------------------------------------------------------------------------
  perform pg_temp.send(v_b, 'ZZ FRESH ONE', 950, 5, false, false);
  set constraints all immediate;
  perform pg_temp.must(pg_temp.flag(v_p, v_a) is false, 'another store offers it now: the first store row is not new');
  perform pg_temp.must(pg_temp.flag(v_p, v_b) is false, 'and the second store never called it new');
  perform pg_temp.must(pg_temp.platform_flag(v_p) is false, 'the platform offer is not new either');
  set constraints all deferred;

  ---------------------------------------------------------------------------------------------------------------------------------------------------
  -- 4. Another store offered it EARLIER and has nothing on offer now (out of stock): still not new, because it was offered on the platform before.
  ---------------------------------------------------------------------------------------------------------------------------------------------------
  perform pg_temp.send(v_b, 'ZZ OFFERED BEFORE', 500, 0, false, false);
  perform pg_temp.send(v_a, 'ZZ OFFERED BEFORE', 520, 5, true, false);
  v_p := pg_temp.pid('ZZ OFFERED BEFORE');
  set constraints all immediate;
  perform pg_temp.must(not exists (select 1 from private.fn_catalog_public_eligible_offers() e where e.product_id = v_p and e.store_id = v_b), 'the other store has nothing on offer now');
  perform pg_temp.must(pg_temp.flag(v_p, v_a) is false, 'but it offered the perfume before: not new');
  set constraints all deferred;

  ---------------------------------------------------------------------------------------------------------------------------------------------------
  -- 5. Another store only ANNOUNCES it (coming soon): an announcement is not an offering, so it stays new for the store that sells it.
  ---------------------------------------------------------------------------------------------------------------------------------------------------
  perform pg_temp.send(v_b, 'ZZ ONLY ANNOUNCED', 0, 0, false, true);
  perform pg_temp.send(v_a, 'ZZ ONLY ANNOUNCED', 610, 5, true, false);
  v_p := pg_temp.pid('ZZ ONLY ANNOUNCED');
  set constraints all immediate;
  perform pg_temp.must(pg_temp.flag(v_p, v_a) is true, 'a coming-soon row of another store does not make it old');
  set constraints all deferred;

  ---------------------------------------------------------------------------------------------------------------------------------------------------
  -- 6. A store that says nothing about new never makes a perfume new.
  ---------------------------------------------------------------------------------------------------------------------------------------------------
  perform pg_temp.send(v_a, 'ZZ NOT CALLED NEW', 300, 5, false, false);
  v_p := pg_temp.pid('ZZ NOT CALLED NEW');
  set constraints all immediate;
  perform pg_temp.must(pg_temp.flag(v_p, v_a) is false, 'not flagged by the store: not new');
  set constraints all deferred;

  ---------------------------------------------------------------------------------------------------------------------------------------------------
  -- 7. The memory: one row per perfume and store; every sale row has one; a coming-soon row has none; nothing is readable or writable by a client role.
  ---------------------------------------------------------------------------------------------------------------------------------------------------
  set constraints all immediate;
  perform pg_temp.must((select count(*) from private.product_store_offered h where h.store_id = v_a) = 4, 'store A offered 4 perfumes for sale in this test');
  perform pg_temp.must(not exists (select 1 from private.product_store_offered h where h.store_id = v_b and h.product_id = pg_temp.pid('ZZ ONLY ANNOUNCED')), 'an announcement leaves no trace');
  perform pg_temp.must(not exists (
    select 1 from public.store_products sp join public.product_sizes z on z.id = sp.product_size_id
     where sp.is_coming_soon is not true and sp.price is not null and sp.price > 0
       and not exists (select 1 from private.product_store_offered h where h.product_id = z.product_id and h.store_id = sp.store_id)),
    'every real sale row of every store has its memory row');
  perform pg_temp.must(not has_table_privilege('anon', 'private.product_store_offered', 'select') and not has_table_privilege('authenticated', 'private.product_store_offered', 'select')
                       and not has_table_privilege('anon', 'private.product_store_offered', 'insert') and not has_table_privilege('authenticated', 'private.product_store_offered', 'insert')
                       and not has_table_privilege('authenticated', 'private.product_store_offered', 'update') and not has_table_privilege('authenticated', 'private.product_store_offered', 'delete'),
    'no client role touches the memory');
  perform pg_temp.must(not has_function_privilege('anon', 'private.stamp_product_store_offered()', 'execute') and not has_function_privilege('authenticated', 'private.stamp_product_store_offered()', 'execute'),
    'no client role runs the trigger function');
  perform pg_temp.must(to_regclass('private.product_first_offered') is null, 'the one-row-per-perfume memory of 30 Nov is gone');
  raise exception 'REPORT new arrivals: all checks passed';
end
$test$;

rollback;
