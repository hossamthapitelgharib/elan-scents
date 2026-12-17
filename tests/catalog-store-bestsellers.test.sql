-- Real-database test of BEST SELLERS FROM THE STORES' CATALOGS (owner, 12 Dec 2026: «يتم توثيق الأكثر مبيعا من كتالوجات المتاجر وتظهر بالمنصة طبقا لقواعد السعر والحجم
-- والتوفر وغيرها من القواعد، والأكثر تقيما تظل طبقا لما هو مثبت في القاعدة»; migration supabase/migrations/20261212185930_catalog_store_bestsellers.sql).
-- Run on the live database as the project owner inside this one transaction; every fixture row is synthetic and the final ROLLBACK discards all of it.
--
--   * ONE entry point, public.catalog_receive_items: a perfume item may carry `best_seller` (true / false / absent) and `best_seller_rank` (the place in the store's
--     own best-sellers section, 1 = first). Said now replaces what was kept; absent leaves it alone; a place alone says "in it"; a bad value never refuses the item
--     (price and stock are saved, the mark is skipped, the answer says flag_invalid);
--   * a perfume that waits for its brand card keeps the mark and gets it when the card is made;
--   * the sales rank of Masterpieces, as the owner's bar of 13 Dec 2026 and his price order of 16 Dec 2026 made it (supabase/migrations/20261214062904_best_seller_platform_bar.sql and
--     supabase/migrations/20261216062136_best_seller_price_order.sql, tested with them below): first the perfumes ONE size of which the platform sold MORE than 50 bottles of (exactly 50
--     does not pass), then the perfumes a store sent a sales figure for, then the perfumes the stores' sections name, by their PRICE, the dearest first (the price the platform
--     shows: the cheapest eligible offer of each size, the dearest of a perfume's sizes; ties share a rank; the place a store gives no longer orders anything); a perfume under the
--     bar that no store names has no sales rank; a perfume must be OFFERED (available, synced, priced, active store) and the mark counts only on an eligible offer, but not only on
--     the cheapest one; a sold-out offer, an inactive store and an unmarked perfume get no sales rank;
--   * views, searches and RATINGS are not touched by any of it;
--   * only the platform writes the mark and its place: a store member (who has table-level write on his own rows) is refused by the guard, on update and on insert.
begin;

create function pg_temp.must(ok boolean, msg text) returns void language plpgsql as $f$
begin
  if ok is not true then raise exception 'catalog store bestsellers: %', msg; end if;
end $f$;

-- a perfume item of the entry point with the fields a test adds
create function pg_temp.item(p_brand text, p_name text, p_price numeric, p_extra jsonb default '{}'::jsonb) returns jsonb language sql as $f$
  select jsonb_build_object('brand', p_brand, 'name', p_name, 'size_ml', 100, 'price', p_price, 'stock_quantity', 5, 'gender', 'unisex') || coalesce(p_extra, '{}'::jsonb)
$f$;

do $test$
declare
  v_a uuid := gen_random_uuid();
  v_b uuid := gen_random_uuid();
  v_c uuid := gen_random_uuid();
  v_tag text := substr(replace(gen_random_uuid()::text, '-', ''), 1, 8);
  v_brand text := 'Zzbest ' || v_tag;
  v_nocard text := 'Zznobestcard ' || v_tag;
  v_brand_id uuid;
  v_res jsonb; v_row record; v_n integer; v_base integer; v_pass integer; v_fig integer;
  v_size uuid;
  s_one uuid; s_two uuid; s_three uuid; s_four uuid; s_five uuid; s_six uuid; s_seven uuid; s_eight uuid; s_nine uuid; s_ten uuid;
  p_one uuid; p_two uuid; p_three uuid; p_four uuid; p_five uuid; p_six uuid; p_seven uuid; p_eight uuid; p_nine uuid; p_ten uuid; p_eleven uuid;
  v_member uuid := gen_random_uuid();
  v_stranger uuid := gen_random_uuid();
  v_sp uuid;
begin
  insert into public.stores (id, name, slug, status, commission_rate, priority_rank) values
    (v_a, 'Best A', 'sbs-a-' || v_a::text, 'active', 15, 100),
    (v_b, 'Best B', 'sbs-b-' || v_b::text, 'active', 15, 100),
    (v_c, 'Best C', 'sbs-c-' || v_c::text, 'inactive', 15, 100);
  insert into public.brands (name, slug) values (v_brand, 'zzbest-' || v_tag) returning id into v_brand_id;

  -----------------------------------------------------------------------------------------------------------------------
  -- 1. The two fields at the entry point.
  -----------------------------------------------------------------------------------------------------------------------
  v_res := public.catalog_receive_items(v_a, jsonb_build_array(pg_temp.item(v_brand, 'FIELD ONE', 500, '{"best_seller": true, "best_seller_rank": 3}')), 'trial_catalog');
  perform pg_temp.must((v_res ->> 'placed')::int = 1 and (v_res #>> '{items,0,note}') is null, 'placed without a note: ' || v_res::text);
  v_size := private.catalog_size_id(v_brand_id, 'FIELD ONE', 100);
  select * into v_row from public.store_products where store_id = v_a and product_size_id = v_size;
  perform pg_temp.must(v_row.is_catalog_bestseller is true and v_row.catalog_bestseller_rank = 3 and v_row.price = 500 and v_row.stock_quantity = 5,
    'the mark and its place are saved, price and stock are what the store sent: ' || to_jsonb(v_row)::text);

  -- not said: nothing is touched
  v_res := public.catalog_receive_items(v_a, jsonb_build_array(pg_temp.item(v_brand, 'FIELD ONE', 510)), 'trial_catalog');
  select * into v_row from public.store_products where store_id = v_a and product_size_id = v_size;
  perform pg_temp.must(v_row.is_catalog_bestseller is true and v_row.catalog_bestseller_rank = 3 and v_row.price = 510, 'an item that says nothing leaves the mark alone');

  -- a place alone says "in it"
  v_res := public.catalog_receive_items(v_a, jsonb_build_array(pg_temp.item(v_brand, 'FIELD ONE', 510, '{"best_seller_rank": 1}')), 'trial_catalog');
  select * into v_row from public.store_products where store_id = v_a and product_size_id = v_size;
  perform pg_temp.must(v_row.is_catalog_bestseller is true and v_row.catalog_bestseller_rank = 1, 'a place alone says in it, and replaces the old place');

  -- in it, with no place now: the old place goes (the store says it NOW)
  v_res := public.catalog_receive_items(v_a, jsonb_build_array(pg_temp.item(v_brand, 'FIELD ONE', 510, '{"best_seller": true}')), 'trial_catalog');
  select * into v_row from public.store_products where store_id = v_a and product_size_id = v_size;
  perform pg_temp.must(v_row.is_catalog_bestseller is true and v_row.catalog_bestseller_rank is null, 'in it without a place clears the old place');

  -- a bad value never refuses the item and never changes the mark
  v_res := public.catalog_receive_items(v_a, jsonb_build_array(pg_temp.item(v_brand, 'FIELD ONE', 520, '{"best_seller": true, "best_seller_rank": 4}')), 'trial_catalog');
  for v_row in select x.extra from (values ('{"best_seller_rank": 0}'), ('{"best_seller_rank": 1.5}'), ('{"best_seller_rank": "2"}'), ('{"best_seller_rank": 100001}'),
                                           ('{"best_seller": false, "best_seller_rank": 2}'), ('{"best_seller": "yes"}'), ('{"best_seller": 1}')) as x(extra) loop
    v_res := public.catalog_receive_items(v_a, jsonb_build_array(pg_temp.item(v_brand, 'FIELD ONE', 530, v_row.extra::jsonb)), 'trial_catalog');
    perform pg_temp.must((v_res ->> 'placed')::int = 1 and (v_res #>> '{items,0,note}') = 'content_not_saved: flag_invalid', 'a bad value ' || v_row.extra || ' is a note, not a refusal: ' || v_res::text);
    perform pg_temp.must((select price from public.store_products where store_id = v_a and product_size_id = v_size) = 530, 'the price of the item with a bad value is saved: ' || v_row.extra);
    perform pg_temp.must((select is_catalog_bestseller and catalog_bestseller_rank = 4 from public.store_products where store_id = v_a and product_size_id = v_size),
      'a bad value leaves the mark as it was: ' || v_row.extra);
  end loop;

  -- not in it any more: the mark and its place go
  v_res := public.catalog_receive_items(v_a, jsonb_build_array(pg_temp.item(v_brand, 'FIELD ONE', 540, '{"best_seller": false}')), 'trial_catalog');
  select * into v_row from public.store_products where store_id = v_a and product_size_id = v_size;
  perform pg_temp.must(v_row.is_catalog_bestseller is false and v_row.catalog_bestseller_rank is null, 'the store says it is not in the section now: the mark and the place go');

  -- the database itself refuses a place without the mark
  begin
    update public.store_products set is_catalog_bestseller = false, catalog_bestseller_rank = 2 where store_id = v_a and product_size_id = v_size;
    raise exception 'a place without the mark must be refused';
  exception when check_violation then null;
  end;

  -----------------------------------------------------------------------------------------------------------------------
  -- 2. A perfume that waits for its brand card keeps the mark and gets it when the card is made.
  -----------------------------------------------------------------------------------------------------------------------
  v_res := public.catalog_receive_items(v_a, jsonb_build_array(pg_temp.item(v_nocard, 'WAITING STAR', 700, '{"best_seller": true, "best_seller_rank": 2}')), 'trial_catalog');
  perform pg_temp.must((v_res ->> 'waiting')::int = 1, 'a perfume of a brand with no card waits: ' || v_res::text);
  perform pg_temp.must((select is_catalog_bestseller is true and catalog_bestseller_rank = 2 from public.catalog_waiting_items where store_id = v_a and name = 'WAITING STAR'),
    'the waiting row keeps the mark and the place');
  v_res := public.catalog_receive_items(v_a, jsonb_build_array(pg_temp.item(v_nocard, 'WAITING STAR', 710)), 'trial_catalog');
  perform pg_temp.must((select is_catalog_bestseller is true and catalog_bestseller_rank = 2 and price = 710 from public.catalog_waiting_items where store_id = v_a and name = 'WAITING STAR'),
    'a second item that says nothing keeps what the waiting row had');
  perform pg_temp.must(not exists (select 1 from public.store_products sp join public.product_sizes ps on ps.id = sp.product_size_id join public.products p on p.id = ps.product_id
                                    where p.name ilike 'Waiting Star' and sp.store_id = v_a), 'while it waits it is not in the catalog');
  insert into public.brands (name, slug) values (v_nocard, 'zznobest-' || v_tag) returning id into v_brand_id;
  select sp.* into v_row from public.store_products sp join public.product_sizes ps on ps.id = sp.product_size_id join public.products p on p.id = ps.product_id
   where p.brand_id = v_brand_id and sp.store_id = v_a;
  perform pg_temp.must(v_row.id is not null and v_row.is_catalog_bestseller is true and v_row.catalog_bestseller_rank = 2 and v_row.price = 710,
    'the released perfume carries the mark and the place it waited with');
  -- (taken out of the ranking now, so that section 3 counts only its own fixtures)
  update public.store_products set is_catalog_bestseller = false, catalog_bestseller_rank = null where id = v_row.id;
  select id into v_brand_id from public.brands where slug = 'zzbest-' || v_tag;

  -----------------------------------------------------------------------------------------------------------------------
  -- 3. The sales rank of Masterpieces (the stores' sections are ordered by PRICE, the dearest first: owner, 16 Dec 2026; the place a store gives orders nothing).
  --    one (A, place 2, 900)        two (A, place 1, 900)       three (A, marked, no place, 800)  four (A place 5, 900 + B place 1, 950)
  --    five (A, said "not in it")   six (A, place 1, SOLD OUT)  seven (store C, inactive, place 1) eight (A cheapest, 100, unmarked; B dearer, 200, marked place 4)
  --    nine (the platform sold 60 of ONE size, not marked)      ten (the platform sold exactly 50 of one size, A place 1, 600)
  --    eleven (A, two sizes, 300 and 1200, both marked)
  --    five also has platform sales (30, under the bar) and one also has a figure a store sent (8)
  -----------------------------------------------------------------------------------------------------------------------
  -- the live catalog carries the stores' real best-sellers marks (loaded 15 Dec 2026): this section counts only its own fixtures, so every mark that is not a fixture's is cleared
  -- here, inside the transaction that the final ROLLBACK discards
  update public.store_products set is_catalog_bestseller = false, catalog_bestseller_rank = null where is_catalog_bestseller;
  v_res := public.catalog_receive_items(v_a, jsonb_build_array(
    pg_temp.item(v_brand, 'RANK ONE', 900,   '{"best_seller": true, "best_seller_rank": 2}'),
    pg_temp.item(v_brand, 'RANK TWO', 900,   '{"best_seller": true, "best_seller_rank": 1}'),
    pg_temp.item(v_brand, 'RANK THREE', 800, '{"best_seller": true}'),
    pg_temp.item(v_brand, 'RANK FOUR', 900,  '{"best_seller": true, "best_seller_rank": 5}'),
    pg_temp.item(v_brand, 'RANK FIVE', 900,  '{"best_seller": false}'),
    pg_temp.item(v_brand, 'RANK SIX', 900,   '{"best_seller": true, "best_seller_rank": 1, "available": false}'),
    pg_temp.item(v_brand, 'RANK EIGHT', 100, '{"best_seller": false}'),
    pg_temp.item(v_brand, 'RANK NINE', 900,  '{}'),
    pg_temp.item(v_brand, 'RANK TEN', 600,   '{"best_seller": true, "best_seller_rank": 1}'),
    pg_temp.item(v_brand, 'RANK ELEVEN', 300,  '{"best_seller": true, "best_seller_rank": 6}'),
    pg_temp.item(v_brand, 'RANK ELEVEN', 1200, '{"best_seller": true, "best_seller_rank": 7, "size_ml": 200}')), 'trial_catalog');
  perform pg_temp.must((v_res ->> 'placed')::int = 11, 'eleven placed in store A: ' || v_res::text);
  v_res := public.catalog_receive_items(v_b, jsonb_build_array(
    pg_temp.item(v_brand, 'RANK FOUR', 950,  '{"best_seller": true, "best_seller_rank": 1}'),
    pg_temp.item(v_brand, 'RANK EIGHT', 200, '{"best_seller": true, "best_seller_rank": 4}')), 'trial_catalog');
  perform pg_temp.must((v_res ->> 'placed')::int = 2, 'two placed in store B: ' || v_res::text);
  v_res := public.catalog_receive_items(v_c, jsonb_build_array(pg_temp.item(v_brand, 'RANK SEVEN', 900, '{"best_seller": true, "best_seller_rank": 1}')), 'trial_catalog');
  perform pg_temp.must((v_res ->> 'placed')::int = 1, 'one placed in the inactive store C: ' || v_res::text);

  select p.id into p_one from public.products p where p.brand_id = v_brand_id and p.name ilike 'Rank One';
  select p.id into p_two from public.products p where p.brand_id = v_brand_id and p.name ilike 'Rank Two';
  select p.id into p_three from public.products p where p.brand_id = v_brand_id and p.name ilike 'Rank Three';
  select p.id into p_four from public.products p where p.brand_id = v_brand_id and p.name ilike 'Rank Four';
  select p.id into p_five from public.products p where p.brand_id = v_brand_id and p.name ilike 'Rank Five';
  select p.id into p_six from public.products p where p.brand_id = v_brand_id and p.name ilike 'Rank Six';
  select p.id into p_seven from public.products p where p.brand_id = v_brand_id and p.name ilike 'Rank Seven';
  select p.id into p_eight from public.products p where p.brand_id = v_brand_id and p.name ilike 'Rank Eight';
  select p.id into p_nine from public.products p where p.brand_id = v_brand_id and p.name ilike 'Rank Nine';
  select p.id into p_ten from public.products p where p.brand_id = v_brand_id and p.name ilike 'Rank Ten';
  select p.id into p_eleven from public.products p where p.brand_id = v_brand_id and p.name ilike 'Rank Eleven';
  perform pg_temp.must(p_one is not null and p_two is not null and p_three is not null and p_four is not null and p_five is not null and p_six is not null
                       and p_seven is not null and p_eight is not null and p_nine is not null and p_ten is not null and p_eleven is not null, 'all the perfumes exist');

  -- the platform's own sales in public.product_stats: nine sold 60 of one size (more than the bar), ten sold exactly 50 of one size (the bar is "more than": it does not pass, only
  -- its place in A's section speaks for it), five sold 30 (under the bar and unmarked: no sales rank at all), one has a figure a store sent (8)
  insert into public.product_stats (product_id, sales_count, sales_source, platform_top_size_units) values
    (p_nine, 60, 'customers', 51), (p_ten, 50, 'customers', 50), (p_five, 30, 'customers', 30), (p_one, 8, 'store_catalog', 0)
  on conflict (product_id) do update set sales_count = excluded.sales_count, sales_source = excluded.sales_source, platform_top_size_units = excluded.platform_top_size_units;
  perform pg_temp.must(private.best_seller_platform_bar() = 50, 'the bar is 50');

  select count(*)::integer into v_pass from public.product_stats s
   where s.platform_top_size_units > private.best_seller_platform_bar() and s.product_id in (select o.product_id from private.fn_catalog_public_platform_offers() o);
  perform pg_temp.must(v_pass >= 1, 'at least nine passed the bar and is offered: ' || v_pass);
  select count(*)::integer into v_fig from public.product_stats s
   where s.platform_top_size_units <= private.best_seller_platform_bar() and s.sales_source in ('store_catalog', 'combined')
     and s.product_id in (select o.product_id from private.fn_catalog_public_platform_offers() o);
  perform pg_temp.must(v_fig >= 1, 'at least one has a figure a store sent and is offered: ' || v_fig);
  v_base := v_pass + v_fig;

  create temp table rk on commit drop as select * from public.storefront_product_rankings where product_id in
    (p_one, p_two, p_three, p_four, p_five, p_six, p_seven, p_eight, p_nine, p_ten, p_eleven);

  perform pg_temp.must((select sales_rank from rk where product_id = p_nine) = (select count(*) + 1 from public.storefront_product_rankings r2
                         join public.product_stats s2 on s2.product_id = r2.product_id where s2.platform_top_size_units > private.best_seller_platform_bar() and s2.sales_count > 60)
                       and (select sales_source from rk where product_id = p_nine) = 'customers', 'a perfume with ONE size above the bar comes first, by its figure and with its source');
  perform pg_temp.must((select sales_rank from rk where product_id = p_one) = v_pass + (select count(*) + 1 from public.storefront_product_rankings r2
                         join public.product_stats s2 on s2.product_id = r2.product_id where s2.platform_top_size_units <= private.best_seller_platform_bar()
                           and s2.sales_source in ('store_catalog', 'combined') and s2.sales_count > 8)
                       and (select sales_source from rk where product_id = p_one) = 'store_catalog',
    'a figure a store sent comes after the perfumes that passed the bar and before the stores'' sections (one: figure 8, also marked place 2)');
  -- the stores' sections are ordered by PRICE, the dearest first (owner, 16 Dec 2026): eleven 1200 (its dearest size), two and four 900 (tied), three 800, ten 600, eight 100
  perform pg_temp.must((select sales_rank from rk where product_id = p_eleven) = v_base + 1 and (select sales_source from rk where product_id = p_eleven) = 'store_catalog',
    'the dearest perfume of the stores'' sections comes right after the perfumes above it, and a perfume with several sizes counts by its dearest size (eleven: 300 and 1200): ' ||
    coalesce((select sales_rank::text from rk where product_id = p_eleven), 'null') || ' vs ' || v_base);
  perform pg_temp.must((select sales_rank from rk where product_id = p_two) = v_base + 2 and (select sales_source from rk where product_id = p_two) = 'store_catalog',
    'two (900) follows eleven (1200), and its source says the stores'' catalogs: ' || coalesce((select sales_rank::text from rk where product_id = p_two), 'null') || ' vs ' || v_base);
  perform pg_temp.must((select sales_rank from rk where product_id = p_four) = v_base + 2,
    'four is 900 at A (950 at B): the price is the one the platform shows, the cheapest, so four ties with two whatever its places (5 at A, 1 at B)');
  perform pg_temp.must((select sales_rank from rk where product_id = p_three) = v_base + 4,
    'a mark with no place is no longer last: three (800) is behind the two tied at 900 and ahead of ten (600), which has place 1');
  perform pg_temp.must((select sales_rank from rk where product_id = p_ten) = v_base + 5 and (select sales_source from rk where product_id = p_ten) = 'store_catalog',
    'exactly 50 bottles of a size does not pass (the bar is MORE than 50): ten speaks only through A''s section, where its price (600) puts it behind three although its place is 1');
  perform pg_temp.must((select sales_rank from rk where product_id = p_eight) = v_base + 6,
    'eight is marked only by B, the dearer store: the mark counts on an eligible offer that is NOT the cheapest, and its price is what the platform shows (100 at A), so it is last');
  perform pg_temp.must(not exists (select 1 from rk where product_id in (p_five, p_six, p_seven) and sales_rank is not null),
    'a perfume under the bar that no store names (five: 30 bottles), a sold-out one and an inactive-store one get no sales rank');
  perform pg_temp.must(not exists (select 1 from rk where views_rank is not null or searches_rank is not null or rating_rank is not null or views_source is not null or searches_source is not null or rating_source is not null),
    'views, searches and ratings are not touched by the stores'' sections or the bar');

  -- availability is the same rule as the shelf: a marked offer that sells out leaves the chip, and returns when it is back
  update public.store_products set is_available = false where store_id = v_a and product_size_id = private.catalog_size_id(v_brand_id, 'RANK TWO', 100);
  perform pg_temp.must(not exists (select 1 from public.storefront_product_rankings where product_id = p_two and sales_rank is not null), 'a marked perfume that is sold out leaves the chip');
  update public.store_products set is_available = true where store_id = v_a and product_size_id = private.catalog_size_id(v_brand_id, 'RANK TWO', 100);
  perform pg_temp.must((select sales_rank from public.storefront_product_rankings where product_id = p_two) = v_base + 2, 'and returns when it is back');
  -- a store that stops being active no longer speaks for its perfumes
  update public.stores set status = 'inactive' where id = v_b;
  perform pg_temp.must((select sales_rank from public.storefront_product_rankings where product_id = p_eleven) = v_base + 1
                       and (select sales_rank from public.storefront_product_rankings where product_id = p_two) = v_base + 2
                       and (select sales_rank from public.storefront_product_rankings where product_id = p_four) = v_base + 2
                       and (select sales_rank from public.storefront_product_rankings where product_id = p_three) = v_base + 4
                       and (select sales_rank from public.storefront_product_rankings where product_id = p_ten) = v_base + 5,
    'four keeps only store A''s mark when store B stops being active (its price at A is the same 900), and the others stay where the prices put them');
  perform pg_temp.must(not exists (select 1 from public.storefront_product_rankings where product_id = p_eight and sales_rank is not null),
    'eight was marked only by store B: it leaves the chip when B is no longer active');
  update public.stores set status = 'active' where id = v_b;

  -----------------------------------------------------------------------------------------------------------------------
  -- 4. Only the platform writes the mark and its place.
  -----------------------------------------------------------------------------------------------------------------------
  insert into auth.users (id, aud, role, email, email_confirmed_at, raw_user_meta_data) values
    (v_member, 'authenticated', 'authenticated', 'sbs-member-' || v_tag || '@example.invalid', now(), '{"full_name":"Store Member"}'::jsonb),
    (v_stranger, 'authenticated', 'authenticated', 'sbs-stranger-' || v_tag || '@example.invalid', now(), '{"full_name":"Stranger"}'::jsonb);
  insert into public.store_accounts (store_id, user_id) values (v_a, v_member);
  select id into v_sp from public.store_products where store_id = v_a and product_size_id = private.catalog_size_id(v_brand_id, 'RANK FIVE', 100);

  perform set_config('request.jwt.claims', json_build_object('sub', v_member, 'role', 'authenticated')::text, true);
  perform pg_temp.must(private.is_store_member(v_a), 'the member belongs to store A');
  set local role authenticated;
  begin
    update public.store_products set catalog_bestseller_rank = 1, is_catalog_bestseller = true where id = v_sp;
    raise exception 'a store member must not set the mark and its place';
  exception when insufficient_privilege then
    assert sqlerrm = 'Only the platform can set the bestseller flag', 'refused by the guard, not by something else: ' || sqlerrm;
  end;
  update public.store_products set price = 901 where id = v_sp;
  get diagnostics v_n = row_count;
  reset role;
  perform pg_temp.must(v_n = 1 and (select price from public.store_products where id = v_sp) = 901, 'the member still changes his own price');
  perform pg_temp.must((select is_catalog_bestseller is false and catalog_bestseller_rank is null from public.store_products where id = v_sp), 'the mark and the place are unchanged');

  -- the place alone, on a row that is already marked, is the guard's case too
  select id into v_sp from public.store_products where store_id = v_a and product_size_id = private.catalog_size_id(v_brand_id, 'RANK TWO', 100);
  perform set_config('request.jwt.claims', json_build_object('sub', v_member, 'role', 'authenticated')::text, true);
  set local role authenticated;
  begin
    update public.store_products set catalog_bestseller_rank = 99 where id = v_sp;
    raise exception 'a store member must not change the place';
  exception when insufficient_privilege then
    assert sqlerrm = 'Only the platform can set the bestseller flag', 'the place is guarded like the flag: ' || sqlerrm;
  end;
  reset role;
  perform pg_temp.must((select catalog_bestseller_rank from public.store_products where id = v_sp) = 1, 'the place is unchanged');

  -- the insert path
  perform set_config('request.jwt.claims', json_build_object('sub', v_stranger, 'role', 'authenticated')::text, true);
  set local role authenticated;
  begin
    insert into public.store_products (store_id, product_size_id, price, stock_quantity, is_available, sync_status, is_catalog_bestseller, catalog_bestseller_rank)
    values (v_a, v_size, 10, 1, true, 'synced', true, 1);
    raise exception 'an insert with the mark must be refused';
  exception when insufficient_privilege then
    assert sqlerrm = 'Only the platform can set the bestseller flag', 'refused by the guard on insert: ' || sqlerrm;
  end;
  reset role;
  perform set_config('request.jwt.claims', '', true);

  -- the new column is not readable by the public, and the new function is not callable by the browser
  perform pg_temp.must(not has_column_privilege('anon', 'public.store_products', 'catalog_bestseller_rank', 'select'), 'anon cannot read the place');
  perform pg_temp.must(not has_function_privilege('anon', 'private.catalog_place_item(uuid,uuid,text,text,integer,numeric,integer,boolean,text,text,text,text,text[],text[],boolean,boolean,boolean,integer)', 'execute')
                       and not has_function_privilege('authenticated', 'private.catalog_place_item(uuid,uuid,text,text,integer,numeric,integer,boolean,text,text,text,text,text[],text[],boolean,boolean,boolean,integer)', 'execute'),
    'the placing function is for the entry point only');
  perform pg_temp.must(not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'private' and p.proname = 'catalog_place_item' and p.pronargs = 16),
    'the old sixteen-argument placing function is gone');
  perform pg_temp.must(has_function_privilege('service_role', 'public.catalog_receive_items(uuid,jsonb,text)', 'execute')
                       and not has_function_privilege('anon', 'public.catalog_receive_items(uuid,jsonb,text)', 'execute')
                       and not has_function_privilege('authenticated', 'public.catalog_receive_items(uuid,jsonb,text)', 'execute'), 'the entry point keeps its grants');
end
$test$;

rollback;
