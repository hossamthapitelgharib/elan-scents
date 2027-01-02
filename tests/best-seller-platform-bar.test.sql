-- Real-database test of the BEST-SELLERS BAR (owner, 13 Dec 2026: a perfume the platform sold goes ahead of the stores' best-sellers sections only when it passed 50 bottles
-- through the platform; his answers: MORE than 50, counted PER SIZE, and a perfume under the bar appears only if a store's section names it).
-- Migration supabase/migrations/20261214062904_best_seller_platform_bar.sql. The ranking side (groups, ties, availability) is proved with the stores' sections in
-- tests/catalog-store-bestsellers.test.sql; this file proves the figure the bar is measured on, from REAL order lines, end to end through private.refresh_product_stats:
--   * the figure is the bottles of the best-selling SIZE of the perfume (two sizes of 30 bottles each is 30, not 60: it does not pass);
--   * exactly 50 does not pass and 51 does (the rule is "more than");
--   * only what the platform counts as sold counts (a completed order of a registered customer that the carrier delivered: sale_proven_at); an order still in progress, rejected, or only reported by the merchant adds nothing;
--   * a perfume under the bar that no store names has no sales rank, a perfume above it has one with the source «customers».
-- Run on the live database as the project owner inside this one transaction; every fixture row is synthetic and the final ROLLBACK discards all of it.
begin;

create function pg_temp.must(ok boolean, msg text) returns void language plpgsql as $f$
begin
  if ok is not true then raise exception 'best seller platform bar: %', msg; end if;
end $f$;

-- one order line of the fixture customer; p_done = the platform counts it as sold (completed and matched), otherwise it stays in progress
create function pg_temp.order_line(p_store uuid, p_size uuid, p_offer uuid, p_qty integer, p_price numeric, p_done boolean) returns void language plpgsql as $f$
declare v_id uuid;
begin
  v_id := (public.create_store_order_request(jsonb_build_object(
    'storeId', p_store,
    'trackingNumber', 'BARFIX-' || replace(gen_random_uuid()::text, '-', ''),
    'customer', jsonb_build_object('name', 'Synthetic Test', 'phone', '0000000000', 'address', 'Rollback fixture'),
    'items', jsonb_build_array(jsonb_build_object('productSizeId', p_size, 'storeProductId', p_offer, 'quantity', p_qty, 'unitPrice', p_price, 'total', p_price * p_qty))
  )) ->> 'id')::uuid;
  if p_done then
    -- what the platform counts as sold: completed and matched AND delivered to the customer by the carrier (sale_proven_at; the merchant's notice alone proves nothing)
    perform set_config('elan.pay_write', 'on', true);
    update public.store_order_requests set status = 'completed', reconciliation_status = 'matched', sale_proven_at = now() where id = v_id;
  end if;
end $f$;

do $test$
declare
  v_user uuid := gen_random_uuid();
  v_tag text := substr(replace(gen_random_uuid()::text, '-', ''), 1, 8);
  v_store uuid;
  v_brand uuid;
  p_x uuid; p_y uuid; p_z uuid;
  x_a uuid; x_b uuid; y_a uuid; z_a uuid;
  o_x_a uuid; o_x_b uuid; o_y_a uuid; o_z_a uuid;
  v_row record;
begin
  select id into v_store from public.stores where status = 'active' order by id limit 1;
  perform pg_temp.must(v_store is not null, 'the fixture needs an active store');

  insert into auth.users (id, aud, role, email, encrypted_password, raw_app_meta_data, raw_user_meta_data, email_confirmed_at, created_at, updated_at)
  values (v_user, 'authenticated', 'authenticated', 'bar-fixture-' || v_user::text || '@example.invalid', '', '{}'::jsonb, '{"full_name":"bar-fixture"}'::jsonb, now(), now(), now());
  perform set_config('request.jwt.claim.sub', v_user::text, true);

  insert into public.brands (name, slug, is_active) values ('Zzbar ' || v_tag, 'zzbar-' || v_tag, true) returning id into v_brand;
  -- x: two sizes; y: one size; z: one size
  insert into public.products (brand_id, name, slug, short_description, official_description, gender, notes_source, content_source, status, is_active)
  values (v_brand, 'Bar X ' || v_tag, 'bar-x-' || v_tag, 'fixture', 'fixture', 'unisex', 'store_catalog', 'bar_fixture', 'published', true) returning id into p_x;
  insert into public.products (brand_id, name, slug, short_description, official_description, gender, notes_source, content_source, status, is_active)
  values (v_brand, 'Bar Y ' || v_tag, 'bar-y-' || v_tag, 'fixture', 'fixture', 'unisex', 'store_catalog', 'bar_fixture', 'published', true) returning id into p_y;
  insert into public.products (brand_id, name, slug, short_description, official_description, gender, notes_source, content_source, status, is_active)
  values (v_brand, 'Bar Z ' || v_tag, 'bar-z-' || v_tag, 'fixture', 'fixture', 'unisex', 'store_catalog', 'bar_fixture', 'published', true) returning id into p_z;
  insert into public.product_sizes (product_id, size_ml, size_label, sku) values (p_x, 50, '50 ml', 'BAR-XA-' || v_tag) returning id into x_a;
  insert into public.product_sizes (product_id, size_ml, size_label, sku) values (p_x, 100, '100 ml', 'BAR-XB-' || v_tag) returning id into x_b;
  insert into public.product_sizes (product_id, size_ml, size_label, sku) values (p_y, 100, '100 ml', 'BAR-YA-' || v_tag) returning id into y_a;
  insert into public.product_sizes (product_id, size_ml, size_label, sku) values (p_z, 100, '100 ml', 'BAR-ZA-' || v_tag) returning id into z_a;
  insert into public.store_products (store_id, product_size_id, price, original_price, stock_quantity, is_available, currency, data_source, sync_status, product_url)
  values (v_store, x_a, 200, 220, 1000, true, 'EGP', 'store_catalog', 'synced', 'https://example.invalid/bar-xa') returning id into o_x_a;
  insert into public.store_products (store_id, product_size_id, price, original_price, stock_quantity, is_available, currency, data_source, sync_status, product_url)
  values (v_store, x_b, 300, 330, 1000, true, 'EGP', 'store_catalog', 'synced', 'https://example.invalid/bar-xb') returning id into o_x_b;
  insert into public.store_products (store_id, product_size_id, price, original_price, stock_quantity, is_available, currency, data_source, sync_status, product_url)
  values (v_store, y_a, 300, 330, 1000, true, 'EGP', 'store_catalog', 'synced', 'https://example.invalid/bar-ya') returning id into o_y_a;
  insert into public.store_products (store_id, product_size_id, price, original_price, stock_quantity, is_available, currency, data_source, sync_status, product_url)
  values (v_store, z_a, 300, 330, 1000, true, 'EGP', 'store_catalog', 'synced', 'https://example.invalid/bar-za') returning id into o_z_a;

  -- x: 30 bottles of each of its two sizes (60 in all); y: 51 of one size; z: exactly 50 of one size, plus 10 more in an order that is still in progress
  perform pg_temp.order_line(v_store, x_a, o_x_a, 30, 200, true);
  perform pg_temp.order_line(v_store, x_b, o_x_b, 30, 300, true);
  perform pg_temp.order_line(v_store, y_a, o_y_a, 51, 300, true);
  perform pg_temp.order_line(v_store, z_a, o_z_a, 50, 300, true);
  perform pg_temp.order_line(v_store, z_a, o_z_a, 10, 300, false);

  perform private.refresh_product_stats(array[p_x, p_y, p_z]);
  perform pg_temp.must((select platform_top_size_units from public.product_stats where product_id = p_x) = 30,
    'two sizes of 30 bottles each: the figure is the best size (30), not the 60 together: ' || coalesce((select platform_top_size_units::text from public.product_stats where product_id = p_x), 'null'));
  perform pg_temp.must((select platform_top_size_units from public.product_stats where product_id = p_y) = 51, 'one size of 51 bottles: the figure is 51');
  perform pg_temp.must((select platform_top_size_units from public.product_stats where product_id = p_z) = 50,
    'exactly 50 completed bottles, and 10 more in an order still in progress that do not count: the figure is 50: ' || coalesce((select platform_top_size_units::text from public.product_stats where product_id = p_z), 'null'));

  -- the three are offered right now, and only the one with a size above the bar has a sales rank
  perform pg_temp.must((select count(*) from private.fn_catalog_public_platform_offers() o where o.product_id in (p_x, p_y, p_z)) >= 3, 'the three fixture perfumes are offered');
  perform pg_temp.must((select sales_rank is not null and sales_source = 'customers' from public.storefront_product_rankings where product_id = p_y), 'y passed the bar: it has a sales rank, from the customers');
  perform pg_temp.must(not exists (select 1 from public.storefront_product_rankings where product_id in (p_x, p_z) and sales_rank is not null),
    'x (60 bottles in two sizes) and z (exactly 50) have no sales rank: no store names them');

  -- one more completed bottle of z's only size: 51, it passes (the rule is MORE than 50)
  perform pg_temp.order_line(v_store, z_a, o_z_a, 1, 300, true);
  perform private.refresh_product_stats(array[p_z]);
  perform pg_temp.must((select platform_top_size_units from public.product_stats where product_id = p_z) = 51, 'z reaches 51 in one size');
  perform pg_temp.must((select sales_rank is not null and sales_source = 'customers' from public.storefront_product_rankings where product_id = p_z), 'and the 51st bottle puts z ahead of the stores'' sections');

  -- 21 more bottles of x's 50 ml size: that one size is now 51 and x passes, though its other size is unchanged
  perform pg_temp.order_line(v_store, x_a, o_x_a, 21, 200, true);
  perform private.refresh_product_stats(array[p_x]);
  perform pg_temp.must((select platform_top_size_units from public.product_stats where product_id = p_x) = 51, 'x: the best size is now 51');
  perform pg_temp.must((select sales_rank is not null from public.storefront_product_rankings where product_id = p_x), 'one size above the bar is enough for the perfume');

  -- the bar is one number in one place, and the browser cannot call it
  perform pg_temp.must(private.best_seller_platform_bar() = 50, 'the bar is 50');
  perform pg_temp.must(not has_function_privilege('anon', 'private.best_seller_platform_bar()', 'execute')
                       and not has_function_privilege('authenticated', 'private.best_seller_platform_bar()', 'execute'), 'the bar is not callable by the browser');
end
$test$;

rollback;
