-- Real-database test for supabase/migrations/20261210084002_stage4_retire_manual_delivery_verification.sql: the stage 4 retirement of manual delivery verification
-- (docs/purchase-flow-final.ar.md, rule 1 and step 10: a delivery is proven by the carrier's notice alone; owner decision of 10 Dec 2026).
-- The staff button "verify delivery" wrote delivery_verified_at with a reference a person typed, which started the return window and the commission clock.
-- It is gone, and the table itself now refuses any verification source but the carrier's notice.
-- Run AFTER the migration (or with the migration text first, in the same transaction), as the project owner. Everything is rolled back.
-- Synthetic users only; the integration row and the payment channel (fake addresses, fake keys) live and die inside the transaction.
begin;

create function pg_temp.place(p_user uuid, p_store uuid, p_prod uuid, p_qty integer, p_key text) returns jsonb language plpgsql as $f$
declare v_sub numeric;
begin
  delete from public.cart_items where user_id = p_user;
  insert into public.cart_items (user_id, store_product_id, quantity) values (p_user, p_prod, p_qty);
  select price * p_qty into v_sub from public.store_products where id = p_prod;
  return public.place_store_order_server(jsonb_build_object('storeId', p_store, 'idempotencyKey', p_key, 'expectedSubtotal', v_sub), p_user);
end $f$;

create function pg_temp.approved(p_user uuid, p_store uuid, p_prod uuid, p_qty integer, p_key text) returns uuid language plpgsql as $f$
declare v_res jsonb; v_id uuid; v_trk text;
begin
  v_res := pg_temp.place(p_user, p_store, p_prod, p_qty, p_key);
  v_id := (v_res->>'id')::uuid;
  select tracking_number into v_trk from public.store_order_requests where id = v_id;
  perform public.merchant_review_order(p_store, jsonb_build_object('trackingNumber', v_trk, 'decision', 'approve', 'paymentWindowUrl', 'https://pay.example.invalid/s/' || p_key));
  return v_id;
end $f$;

create function pg_temp.pay(p_store uuid, p_id uuid, p_amount numeric, p_key text) returns jsonb language plpgsql as $f$
declare v_trk text;
begin
  select tracking_number into v_trk from public.store_order_requests where id = p_id;
  return public.record_payment_event(p_store, jsonb_build_object('trackingNumber', v_trk, 'eventId', 'pay-' || p_key, 'eventType', 'payment.succeeded',
    'providerTransactionId', 'TX-' || p_key, 'paymentReference', 'REF-' || p_key, 'paymentMethod', 'card', 'amount', p_amount, 'currency', 'EGP', 'provider', 'testpay'));
end $f$;

do $$
declare
  v_u uuid := 'b0000000-0000-4000-8000-0000000000e1'; v_store uuid; a1 public.store_products;
  v_a uuid; v_ship public.store_shipments; v_req public.store_order_requests; v_hit boolean;
begin
  -- 1. The function is gone, and no function that verifies a delivery by hand is left in either schema.
  assert to_regprocedure('public.platform_verify_store_delivery(uuid,timestamp with time zone,text,uuid)') is null, 'the manual delivery verification function is dropped';
  assert not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                      where n.nspname in ('public', 'private') and p.proname ilike '%verify%deliver%'), 'no function verifies a delivery by hand';
  assert pg_get_constraintdef((select oid from pg_constraint where conname = 'store_shipments_delivery_verification_source_check')) !~ 'platform_manual',
         'the source check no longer allows a manual source';

  -- A paid order with a shipment (built the way the earlier stage 2 tests build one).
  select sp.store_id into v_store from public.store_products sp join public.stores s on s.id = sp.store_id
   where s.status = 'active' group by sp.store_id order by sp.store_id limit 1;
  assert v_store is not null, 'an active store with products exists to test with';
  select * into a1 from public.store_products where store_id = v_store order by id limit 1;
  update public.store_products set is_available = true, stock_quantity = 100, price = 120.00 where id = a1.id;
  perform public.platform_set_store_commercial_terms(v_store, 14, null);
  update public.stores set order_code = 'RETIRETEST' where id = v_store and order_code is null;
  insert into auth.users (id, aud, role, email, email_confirmed_at, raw_user_meta_data)
  values (v_u, 'authenticated', 'authenticated', 'retire-manual-1@example.invalid', now(), '{"full_name":"Retire Manual"}'::jsonb);
  insert into public.customer_details (user_id, full_name, phone, governorate, city, address, building_no, ship_same)
  values (v_u, 'احمد محمد علي حسن', '01012345678', 'القاهرة', 'القاهرة', 'شارع التحرير', '5', true);
  insert into public.store_integrations (store_id, enabled, base_url, cart_url, api_base_url, catalog_endpoint, api_key, webhook_secret, notes, order_endpoint, payment_hosts)
  values (v_store, true, 'https://merchant.example.invalid', 'https://merchant.example.invalid/cart', 'https://merchant.example.invalid/api',
          '/catalog', 'fake-api-key-for-test', 'fake-webhook-secret-for-test-0000000000', '', 'https://merchant.example.invalid/elan/orders', array['pay.example.invalid']);
  insert into public.store_payment_channels (store_id, provider, verification_key, status, verified_at) values (v_store, 'testpay', 'fake-verification-key-0000', 'verified', now());

  v_a := pg_temp.approved(v_u, v_store, a1.id, 1, 'retire-manual-key-0001');
  perform pg_temp.pay(v_store, v_a, 120, 'a');
  insert into public.store_shipments (request_id, store_id, carrier_name, tracking_code, shipping_status)
  values (v_a, v_store, 'Aramex', 'WB-RETIRE-1', 'in_transit');
  update public.store_shipments set shipping_status = 'delivered', delivered_at = now() where request_id = v_a;

  -- 2. The table refuses a manual source, whoever writes it (the owner role here, as the strongest writer there is).
  v_hit := false;
  begin
    update public.store_shipments set delivery_verified_at = now(), delivery_verification_source = 'platform_manual',
           delivery_verification_reference = 'portal screenshot 1' where request_id = v_a;
  exception when check_violation then v_hit := true; end;
  assert v_hit, 'a manual verification source is refused by the table itself';
  select * into v_ship from public.store_shipments where request_id = v_a;
  assert v_ship.delivery_verified_at is null, 'the refused write verified nothing';

  -- 3. A reference that is not the carrier's proves nothing, even to the function that does prove deliveries.
  perform private.apply_delivery_proof(v_a, 'manual:a staff member typed this');
  select * into v_ship from public.store_shipments where request_id = v_a;
  select * into v_req from public.store_order_requests where id = v_a;
  assert v_ship.delivery_verified_at is null and v_req.sale_proven_at is null, 'a typed reference neither verifies the delivery nor proves the sale';

  -- 4. The carrier's notice still proves it, with its own source.
  perform private.apply_delivery_proof(v_a, 'carrier:test-event-1');
  select * into v_ship from public.store_shipments where request_id = v_a;
  select * into v_req from public.store_order_requests where id = v_a;
  assert v_ship.delivery_verified_at is not null and v_ship.delivery_verification_source = 'carrier_api', 'the carrier proof verifies the delivery with the carrier source';
  assert v_req.sale_proven_at = v_ship.delivered_at, 'and proves the sale at the carrier''s delivery time';
end
$$;

rollback;
