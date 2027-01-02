-- Real-database test for supabase/migrations/<version>_stage4_best_seller_sale_proof.sql (the `completed` status item of docs/handoff.ar.md, stage 4).
-- A sale counts for the best sellers only when the CARRIER has proven the delivery (store_order_requests.sale_proven_at). A completed and matched order that only the merchant's own
-- second notice made `completed` adds nothing; the same order with sale_proven_at adds its units. The audit still adds up: the unproven units fall in the review bucket.
-- Run AFTER the migration (or with the migration text first, in the same transaction). Everything is synthetic and rolled back.
begin;

do $fixture$
declare
  v_user uuid := gen_random_uuid();
  v_store uuid; v_brand uuid; v_product uuid; v_size uuid; v_offer uuid;
  v_req_a uuid; v_req_b uuid; v_req_c uuid;
  v_payload jsonb; v_res jsonb; v_base jsonb; v_audit jsonb; v_units bigint;
  v_name text := 'Sale proof fixture ' || gen_random_uuid()::text;
  v_slug text := 'fixture-' || replace(gen_random_uuid()::text, '-', '');
  v_price numeric := 100;
begin
  select id into v_store from public.stores where status = 'active' order by id limit 1;
  assert v_store is not null, 'an active store exists to test with';
  insert into auth.users (id, aud, role, email, encrypted_password, raw_app_meta_data, raw_user_meta_data, email_confirmed_at, created_at, updated_at)
  values (v_user, 'authenticated', 'authenticated', 'proof-' || v_user::text || '@example.invalid', '', '{}'::jsonb, '{"full_name":"sale-proof-fixture"}'::jsonb, now(), now(), now());
  perform set_config('request.jwt.claim.sub', v_user::text, true);
  v_base := public.platform_registered_customer_best_sellers('all', 100, 0)->'audit';

  insert into public.brands(name, slug, is_active) values ('Fixture brand ' || v_slug, v_slug || '-brand', true) returning id into v_brand;
  insert into public.products(brand_id, name, slug, short_description, official_description, gender, notes_source, content_source, status, is_active)
  values (v_brand, v_name, v_slug, 'fixture', 'fixture', 'unisex', 'store_catalog', 'sale_proof_fixture', 'published', true) returning id into v_product;
  insert into public.product_sizes(product_id, size_ml, size_label, sku) values (v_product, 50, '50 ml', 'SP-' || left(replace(v_product::text, '-', ''), 12)) returning id into v_size;
  insert into public.store_products(store_id, product_size_id, price, original_price, stock_quantity, is_available, currency, data_source, sync_status, product_url)
  values (v_store, v_size, v_price, 120, 100, true, 'EGP', 'store_catalog', 'synced', 'https://example.invalid/sale-proof') returning id into v_offer;

  -- three orders of a registered customer, all completed and matched the way the merchant's notice leaves them: 2 units, 3 units, 5 units
  for i in 1 .. 3 loop
    v_payload := jsonb_build_object('storeId', v_store, 'trackingNumber', 'SALEPROOF-' || replace(gen_random_uuid()::text, '-', ''),
      'customer', jsonb_build_object('name', 'Synthetic Test', 'phone', '0000000000', 'address', 'Rollback fixture'),
      'items', jsonb_build_array(jsonb_build_object('productSizeId', v_size, 'storeProductId', v_offer, 'quantity', case i when 1 then 2 when 2 then 3 else 5 end,
        'unitPrice', v_price, 'total', v_price * case i when 1 then 2 when 2 then 3 else 5 end, 'name', 'untrusted client name')));
    v_res := public.create_store_order_request(v_payload);
    if i = 1 then v_req_a := (v_res->>'id')::uuid; elsif i = 2 then v_req_b := (v_res->>'id')::uuid; else v_req_c := (v_res->>'id')::uuid; end if;
  end loop;
  perform set_config('elan.pay_write', 'on', true);
  update public.store_order_requests set status = 'completed', reconciliation_status = 'matched' where id in (v_req_a, v_req_b, v_req_c);

  -- 1. Reported complete by the merchant, proven by nobody: nothing counts, and the units are accounted for in the review bucket.
  assert not exists (select 1 from public.registered_customer_best_sellers where product_id = v_product), 'the merchant''s word alone puts no perfume in the ranking';
  v_audit := public.platform_registered_customer_best_sellers('all', 100, 0)->'audit';
  assert (v_audit->>'eligibleUnits')::bigint = (v_base->>'eligibleUnits')::bigint, 'no eligible unit was added';
  assert (v_audit->>'excludedReviewOrMismatchUnits')::bigint - (v_base->>'excludedReviewOrMismatchUnits')::bigint = 10, 'the ten unproven units are in the review bucket: ' || v_audit::text;
  assert (v_audit->>'registeredUnits')::bigint - (v_base->>'registeredUnits')::bigint = 10, 'the audit still counts them as registered units';

  -- 2. The carrier proves the first order (2 units): only those count.
  update public.store_order_requests set sale_proven_at = now() where id = v_req_a;
  select units_sold into v_units from public.registered_customer_best_sellers where product_id = v_product;
  assert v_units = 2, 'a proven delivery adds exactly its units: ' || coalesce(v_units::text, 'null');
  v_res := public.platform_registered_customer_best_sellers('all', 100, 0);
  assert exists (select 1 from jsonb_array_elements(v_res->'records') r where r->'product'->>'id' = v_product::text and (r->>'unitsSold')::bigint = 2), 'the ranking page agrees with the view';
  v_audit := v_res->'audit';
  assert (v_audit->>'eligibleUnits')::bigint - (v_base->>'eligibleUnits')::bigint = 2 and (v_audit->>'excludedReviewOrMismatchUnits')::bigint - (v_base->>'excludedReviewOrMismatchUnits')::bigint = 8, 'two counted, eight still waiting for the carrier: ' || v_audit::text;

  -- 3. A delivered order (the carrier moved it) still needs the proof; with it, and a pending reconciliation, it counts.
  update public.store_order_requests set status = 'delivered', reconciliation_status = 'pending', payment_status = 'cod_selected', payment_method = 'cod' where id = v_req_b;
  select units_sold into v_units from public.registered_customer_best_sellers where product_id = v_product;
  assert v_units = 2, 'delivered without the proof adds nothing';
  update public.store_order_requests set sale_proven_at = now() where id = v_req_b;
  select units_sold into v_units from public.registered_customer_best_sellers where product_id = v_product;
  assert v_units = 5, 'delivered with the proof adds its three units: ' || coalesce(v_units::text, 'null');

  -- 4. A proven order that the merchant's notice contradicts (mismatched) still does not count; a completed return comes off a proven one.
  update public.store_order_requests set reconciliation_status = 'mismatched', sale_proven_at = now() where id = v_req_c;
  select units_sold into v_units from public.registered_customer_best_sellers where product_id = v_product;
  assert v_units = 5, 'a mismatching order adds nothing even when delivered';
end
$fixture$;

rollback;
