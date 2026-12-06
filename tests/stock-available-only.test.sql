-- Real-database test of "available is enough" (migration stock_available_is_enough, owner 6 Dec 2026: a store need not report how many bottles it has;
-- saying that an item is available is enough, and nothing is added by the platform). Run on the live database as the project owner inside this one
-- transaction; every fixture row is synthetic and the final ROLLBACK discards all of it.
--
--   * the door accepts an item (perfume or bundle) with `available` and NO count; with neither a count nor `available` it is refused (stock_invalid);
--     a count that is not a whole number >= 0 is still refused; a reported count keeps its old meaning (0 = not for sale);
--   * an available item without a count is for sale (eligible offers, public offers, size_is_available, the public read of store_products) and its
--     count is NULL (nothing is invented); an unavailable one is not;
--   * the trial catalog carries no placeholder count of ours;
--   * place_store_order refuses only what the store itself said: unavailable, or a REPORTED count that is too small.
begin;

create function pg_temp.must(ok boolean, msg text) returns void language plpgsql as $f$
begin
  if ok is not true then raise exception 'stock available only: %', msg; end if;
end $f$;

do $test$
declare
  v_s uuid := gen_random_uuid();
  v_tag text := substr(replace(gen_random_uuid()::text, '-', ''), 1, 8);
  v_brand text := 'Zzstock ' || v_tag;
  v_brand_id uuid;
  v_res jsonb;
  v_def text;
  v_n integer;
  v_stock integer;
  v_avail boolean;
begin
  insert into public.stores (id, name, slug, status, commission_rate, priority_rank) values (v_s, 'Stock S', 'stock-s-' || v_s::text, 'active', 15, 100);
  insert into public.brands (name, slug) values (v_brand, 'zzstock-' || v_tag) returning id into v_brand_id;

  -- 1. the door
  v_res := public.catalog_receive_items(v_s, jsonb_build_array(
    jsonb_build_object('brand', v_brand, 'name', 'Open', 'size_ml', 100, 'price', 1000, 'available', true),
    jsonb_build_object('brand', v_brand, 'name', 'Closed', 'size_ml', 100, 'price', 1000, 'available', false),
    jsonb_build_object('brand', v_brand, 'name', 'Open Null', 'size_ml', 100, 'price', 1000, 'available', true, 'stock_quantity', null),
    jsonb_build_object('brand', v_brand, 'name', 'Neither', 'size_ml', 100, 'price', 1000),
    jsonb_build_object('brand', v_brand, 'name', 'Text Count', 'size_ml', 100, 'price', 1000, 'available', true, 'stock_quantity', '5'),
    jsonb_build_object('brand', v_brand, 'name', 'Negative', 'size_ml', 100, 'price', 1000, 'available', true, 'stock_quantity', -1),
    jsonb_build_object('brand', v_brand, 'name', 'Fraction', 'size_ml', 100, 'price', 1000, 'available', true, 'stock_quantity', 1.5),
    jsonb_build_object('brand', v_brand, 'name', 'Counted', 'size_ml', 100, 'price', 1000, 'stock_quantity', 4),
    jsonb_build_object('brand', v_brand, 'name', 'Counted Zero', 'size_ml', 100, 'price', 1000, 'stock_quantity', 0),
    jsonb_build_object('brand', v_brand, 'name', 'Zero But Open', 'size_ml', 100, 'price', 1000, 'stock_quantity', 0, 'available', true),
    jsonb_build_object('brand', v_brand, 'name', 'Bad Available', 'size_ml', 100, 'price', 1000, 'available', 'yes')), 'store_catalog');
  perform pg_temp.must((v_res ->> 'rejected')::int = 5 and (v_res ->> 'received')::int = 11, 'five refused (neither, text count, negative, fraction, text availability): ' || v_res::text);
  perform pg_temp.must((v_res -> 'items' -> 3 ->> 'reason') = 'stock_invalid', 'neither a count nor availability is refused');
  perform pg_temp.must((v_res -> 'items' -> 4 ->> 'reason') = 'stock_invalid' and (v_res -> 'items' -> 5 ->> 'reason') = 'stock_invalid' and (v_res -> 'items' -> 6 ->> 'reason') = 'stock_invalid',
                       'a count that is not a whole number >= 0 is still refused');
  perform pg_temp.must((v_res -> 'items' -> 10 ->> 'reason') = 'available_invalid', 'availability must be true or false');

  -- 2. what is stored: no count is invented
  select sp.stock_quantity, sp.is_available into v_stock, v_avail from public.store_products sp
    join public.product_sizes ps on ps.id = sp.product_size_id join public.products p on p.id = ps.product_id where sp.store_id = v_s and p.name = 'Open';
  perform pg_temp.must(v_stock is null and v_avail is true, 'an open item without a count is stored with NO count and available');
  select sp.stock_quantity, sp.is_available into v_stock, v_avail from public.store_products sp
    join public.product_sizes ps on ps.id = sp.product_size_id join public.products p on p.id = ps.product_id where sp.store_id = v_s and p.name = 'Closed';
  perform pg_temp.must(v_stock is null and v_avail is false, 'a closed item without a count is stored with no count and unavailable');

  -- 3. for sale: available (no count) and counted > 0 only
  perform pg_temp.must((select count(*) from private.fn_catalog_eligible_offers() o where o.store_id = v_s) = 3, 'for sale: Open, Open Null and Counted: ' ||
    (select string_agg(p.name, ',' order by p.name) from private.fn_catalog_eligible_offers() o join public.products p on p.id = o.product_id where o.store_id = v_s));
  perform pg_temp.must((select o.stock_quantity is null from private.fn_catalog_eligible_offers() o join public.products p on p.id = o.product_id where o.store_id = v_s and p.name = 'Open'),
                       'the offer of an open item carries no count');
  perform pg_temp.must((select o.stock_quantity = 4 from private.fn_catalog_eligible_offers() o join public.products p on p.id = o.product_id where o.store_id = v_s and p.name = 'Counted'),
                       'a reported count still travels with the offer');
  perform pg_temp.must(not exists (select 1 from private.fn_catalog_eligible_offers() o join public.products p on p.id = o.product_id where o.store_id = v_s and p.name in ('Closed', 'Counted Zero', 'Zero But Open')),
                       'closed, count 0, and count 0 even if "available" are not for sale');
  perform pg_temp.must((select private.size_is_available(ps.id) from public.product_sizes ps join public.products p on p.id = ps.product_id where p.brand_id = v_brand_id and p.name = 'Open'), 'size_is_available');
  perform pg_temp.must((select private.product_is_available(p.id) from public.products p where p.brand_id = v_brand_id and p.name = 'Open'), 'product_is_available');
  perform pg_temp.must(not (select private.size_is_available(ps.id) from public.product_sizes ps join public.products p on p.id = ps.product_id where p.brand_id = v_brand_id and p.name = 'Closed'), 'a closed size is not available');

  -- 4. what a visitor can read
  set local role anon;
  select count(*) into v_n from public.catalog_platform_offers o where o.store_id = v_s;
  perform pg_temp.must(v_n = 3, 'the visitor sees the three offers: ' || v_n);
  select count(*) into v_n from public.store_products sp where sp.store_id = v_s;
  perform pg_temp.must(v_n = 3, 'the public read of store_products shows the three sold items (not the closed ones): ' || v_n);
  reset role;

  -- 5. a bundle with availability only
  v_res := public.catalog_receive_items(v_s, jsonb_build_array(
    jsonb_build_object('kind', 'bundle', 'source_key', 'duo-' || v_tag, 'title', 'Open Duo', 'price', 2000, 'available', true, 'bundle', 'yes', 'pieces', jsonb_build_array('Open 100 ml', 'Counted 100 ml')),
    jsonb_build_object('kind', 'bundle', 'source_key', 'none-' || v_tag, 'title', 'No Say', 'price', 2000, 'bundle', 'yes')), 'store_catalog');
  perform pg_temp.must((v_res ->> 'bundles_published')::int = 1 and (v_res ->> 'rejected')::int = 1, 'the bundle with availability is published, the one with neither is refused: ' || v_res::text);
  perform pg_temp.must((select count(*) from private.fn_catalog_eligible_bundle_offers() b where b.store_id = v_s and b.stock_quantity is null) = 1, 'the open bundle is for sale with no count');

  -- 6. the order refuses only what the store said (the check lives in place_store_order: see the real order tests for the behaviour end to end)
  v_def := pg_get_functiondef('public.place_store_order(jsonb)'::regprocedure);
  perform pg_temp.must(position('r.stock_quantity is not null and (r.stock_quantity <= 0 or r.stock_quantity < r.quantity)' in v_def) > 0
                       and position('r.stock_quantity is null or' in v_def) = 0, 'place_store_order: an unreported count never refuses an order');
  v_def := pg_get_functiondef('private.order_item_price()'::regprocedure);
  perform pg_temp.must(position('stock_quantity is null or stock_quantity > 0' in v_def) > 0, 'order_item_price accepts an item with no count');

  -- 7. the trial catalog carries no count of ours
  perform pg_temp.must(not exists (select 1 from public.store_products where data_source = 'trial_catalog' and stock_quantity is not null)
                       and not exists (select 1 from public.store_bundles where data_source = 'trial_catalog' and stock_quantity is not null), 'no placeholder count in the trial catalog');
end
$test$;

rollback;
