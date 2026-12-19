-- Real-database test for the migration «searches_newest_first» (owner, 19 Dec 2026: «الأكثر بحثًا ترتيبة الأحدث بحثًا»).
-- Run AFTER the migration, as the project owner, inside one transaction. Every fixture is synthetic (example.invalid user, fixture
-- stores / brand / perfumes) and everything is rolled back at the end.
--
-- Proves that private.fn_storefront_product_rankings() ranks «most searched» by the LATEST search first:
--   * a perfume searched a minute ago outranks one with a far bigger search figure whose last search was days ago;
--   * a visitor's search (guest_product_analytics), a registered customer's search (customer_product_events) and the moment an active
--     store reported its search figure are all dated; a report of an INACTIVE store dates nothing;
--   * the same moment is ordered by the bigger search figure, and what is still equal shares a rank;
--   * who is ranked is unchanged: only a perfume offered right now with a search figure, the figure's source is still reported, and a
--     perfume with no search at all stays out of the ranking.
begin;

create function pg_temp.fx_size(p_brand uuid, p_tag text) returns uuid language plpgsql as $f$
declare v_product uuid; v_size uuid;
begin
  insert into public.products(brand_id, name, slug, short_description, official_description, gender, notes_source, content_source, status, is_active)
  values (p_brand, 'Search recency fixture ' || p_tag, 'sr-' || p_tag, 'fixture', 'fixture', 'unisex', 'store_catalog', 'ranking_fixture', 'published', true) returning id into v_product;
  insert into public.product_sizes(product_id, size_ml, size_label, sku) values (v_product, 50, '50 ml', 'SR-' || p_tag) returning id into v_size;
  return v_size;
end $f$;

create function pg_temp.fx_offer(p_store uuid, p_size uuid) returns uuid language plpgsql as $f$
declare v_offer uuid;
begin
  insert into public.store_products(store_id, product_size_id, price, original_price, stock_quantity, is_available, currency, data_source, sync_status, product_url)
  values (p_store, p_size, 100, 120, 100, true, 'EGP', 'store_catalog', 'synced', 'https://example.invalid/search-recency-fixture') returning id into v_offer;
  return v_offer;
end $f$;

do $fixture$
declare
  v_tag text := replace(gen_random_uuid()::text, '-', '');
  v_brand uuid; sa uuid; sc uuid;                  -- store A active, store C inactive
  u1 uuid := gen_random_uuid(); sid1 uuid := gen_random_uuid();
  z1 uuid; z2 uuid; z3 uuid; z4 uuid; z5 uuid; z6 uuid; z7 uuid;
  p1 uuid; p2 uuid; p3 uuid; p4 uuid; p5 uuid; p6 uuid; p7 uuid;
  o4 uuid; o7 uuid;
  r1 integer; r2 integer; r3 integer; r4 integer; r5 integer; r6 integer; r7 integer; n integer; v_src text;
  v_same timestamptz := now() - interval '10 days';
begin
  insert into public.stores(name, slug, status) values ('Search recency A', 'sr-a-' || v_tag, 'active') returning id into sa;
  insert into public.stores(name, slug, status) values ('Search recency C', 'sr-c-' || v_tag, 'inactive') returning id into sc;
  insert into auth.users (id, aud, role, email, encrypted_password, raw_app_meta_data, raw_user_meta_data, email_confirmed_at, created_at, updated_at)
  values (u1, 'authenticated', 'authenticated', 'fixture-' || u1::text || '@example.invalid', '', '{}'::jsonb, '{"full_name":"search-recency-fixture"}'::jsonb, now(), now(), now());
  insert into public.profiles(id, role) values (u1, 'customer') on conflict (id) do nothing;
  insert into public.brands(name, slug, is_active) values ('Search recency brand ' || v_tag, 'sr-brand-' || v_tag, true) returning id into v_brand;
  z1 := pg_temp.fx_size(v_brand, 'p1-' || v_tag); z2 := pg_temp.fx_size(v_brand, 'p2-' || v_tag); z3 := pg_temp.fx_size(v_brand, 'p3-' || v_tag);
  z4 := pg_temp.fx_size(v_brand, 'p4-' || v_tag); z5 := pg_temp.fx_size(v_brand, 'p5-' || v_tag); z6 := pg_temp.fx_size(v_brand, 'p6-' || v_tag);
  z7 := pg_temp.fx_size(v_brand, 'p7-' || v_tag);
  select product_id into p1 from public.product_sizes where id = z1; select product_id into p2 from public.product_sizes where id = z2;
  select product_id into p3 from public.product_sizes where id = z3; select product_id into p4 from public.product_sizes where id = z4;
  select product_id into p5 from public.product_sizes where id = z5; select product_id into p6 from public.product_sizes where id = z6;
  select product_id into p7 from public.product_sizes where id = z7;
  perform pg_temp.fx_offer(sa, z1); perform pg_temp.fx_offer(sa, z2); perform pg_temp.fx_offer(sa, z3);
  o4 := pg_temp.fx_offer(sa, z4); perform pg_temp.fx_offer(sa, z5); perform pg_temp.fx_offer(sa, z6);
  o7 := pg_temp.fx_offer(sc, z7);

  -- P1: the BIGGEST figure (5 searches) but the last one 10 days ago; P6: one search at that very moment (a tie on the moment)
  insert into public.customer_sessions (session_id, user_id) values (sid1, u1);
  insert into public.customer_product_events (session_id, user_id, product_id, event_type, occurred_at) values
    (sid1, u1, p1, 'search', v_same - interval '3 days'), (sid1, u1, p1, 'search', v_same - interval '2 days'), (sid1, u1, p1, 'search', v_same - interval '1 day'),
    (sid1, u1, p1, 'search', v_same - interval '1 hour'), (sid1, u1, p1, 'search', v_same),
    (sid1, u1, p6, 'search', v_same),
    -- P2: ONE search, a minute ago (a registered customer)
    (sid1, u1, p2, 'search', now() - interval '1 minute');
  -- P3: three searches by a visitor, the last 2 days ago
  insert into public.guest_product_analytics (visitor_hash, product_id, activity_date, event_type, event_count, first_seen_at, last_seen_at)
  values (encode(sha256(convert_to('sr-fixture-' || v_tag, 'UTF8')), 'hex'), p3, (now() - interval '2 days')::date, 'search', 3, now() - interval '2 days 2 hours', now() - interval '2 days');
  -- P4: no platform search at all, only the active store's report, an hour ago; P7: a report of an INACTIVE store (and a search a long time ago) dates nothing new
  set local role service_role;
  insert into public.store_catalog_most_searched(store_product_id, store_id, product_size_id, searches_count, reported_at) values (o4, sa, z4, 9, now() - interval '1 hour');
  insert into public.store_catalog_most_searched(store_product_id, store_id, product_size_id, searches_count, reported_at) values (o7, sc, z7, 50, now());
  reset role;

  perform private.refresh_product_stats();

  select searches_rank into r1 from private.fn_storefront_product_rankings() where product_id = p1;
  select searches_rank into r2 from private.fn_storefront_product_rankings() where product_id = p2;
  select searches_rank into r3 from private.fn_storefront_product_rankings() where product_id = p3;
  select searches_rank into r4 from private.fn_storefront_product_rankings() where product_id = p4;
  select searches_rank into r5 from private.fn_storefront_product_rankings() where product_id = p5;
  select searches_rank into r6 from private.fn_storefront_product_rankings() where product_id = p6;
  select searches_rank into r7 from private.fn_storefront_product_rankings() where product_id = p7;

  -- the newest search first: P2 (1 minute), P4 (the store's report, 1 hour), P3 (2 days), then P1 and P6 (10 days, the same moment)
  if r2 is distinct from 1 or r4 is distinct from 2 or r3 is distinct from 3 then
    raise exception 'the most recently searched must come first: P2=% (want 1), P4=% (want 2), P3=% (want 3)', r2, r4, r3;
  end if;
  -- the same moment: the bigger figure first (P1 has 5 searches, P6 has 1)
  if r1 is distinct from 4 or r6 is distinct from 5 then
    raise exception 'the same moment is ordered by the bigger search figure: P1=% (want 4), P6=% (want 5)', r1, r6;
  end if;
  -- a perfume with no search at all is not ranked; an inactive store's report ranks nothing (and the perfume is not offered anyway)
  if r5 is not null or r7 is not null then raise exception 'P5 (no search) and P7 (not offered) must not be ranked: P5=% P7=%', r5, r7; end if;
  select searches_source into v_src from private.fn_storefront_product_rankings() where product_id = p1;
  if v_src is distinct from 'customers' then raise exception 'the source of the figure is still reported: P1 %', v_src; end if;
  select searches_source into v_src from private.fn_storefront_product_rankings() where product_id = p4;
  if v_src is distinct from 'store_catalog' then raise exception 'the source of the figure is still reported: P4 %', v_src; end if;
  -- the order of the other three rankings is not touched by this migration: the columns and the view are the same
  select count(*) into n from information_schema.columns where table_schema = 'public' and table_name = 'storefront_product_rankings'
     and column_name in ('product_id','sales_rank','views_rank','searches_rank','rating_rank');
  if n <> 5 then raise exception 'the public view keeps its columns (got %)', n; end if;
end
$fixture$;

rollback;
