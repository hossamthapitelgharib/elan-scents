-- Real-database test for supabase/migrations/<version>_stage4_notice_amounts_pinned.sql (F7 in docs/handoff.ar.md, stage 4).
-- The merchant's second notice used to rewrite shipping_amount and total_amount on every notice, even one that did not match. Now only a MATCHED notice records them;
-- the payload of a notice that does not match stays in latest_store_payload (and in the notification log) for the reconciliation.
-- Run AFTER the migration (or with the migration text first, in the same transaction), as the project owner. Everything is rolled back.
-- Synthetic users only; the integration row, the payment channel and the carrier channel (fake addresses, fake keys) live and die inside the transaction.
begin;

create function pg_temp.place(p_user uuid, p_store uuid, p_prod uuid, p_qty integer, p_key text) returns jsonb language plpgsql as $f$
declare v_sub numeric;
begin
  delete from public.cart_items where user_id = p_user;
  insert into public.cart_items (user_id, store_product_id, quantity) values (p_user, p_prod, p_qty);
  select price * p_qty into v_sub from public.store_products where id = p_prod;
  return public.place_store_order_server(jsonb_build_object('storeId', p_store, 'idempotencyKey', p_key, 'expectedSubtotal', v_sub), p_user);
end $f$;

-- An order the merchant approved (waiting for its customer's choice of payment); returns its id.
create function pg_temp.approved(p_user uuid, p_store uuid, p_prod uuid, p_qty integer, p_key text) returns uuid language plpgsql as $f$
declare v_res jsonb; v_id uuid; v_trk text;
begin
  v_res := pg_temp.place(p_user, p_store, p_prod, p_qty, p_key);
  v_id := (v_res->>'id')::uuid;
  select tracking_number into v_trk from public.store_order_requests where id = v_id;
  perform public.merchant_review_order(p_store, jsonb_build_object('trackingNumber', v_trk, 'decision', 'approve', 'paymentWindowUrl', 'https://pay.example.invalid/s/' || p_key));
  return v_id;
end $f$;

-- The provider's sealed success for an order, the way the Worker hands it to the database (the channel 'testpay' is verified below).
create function pg_temp.pay(p_store uuid, p_id uuid, p_amount numeric, p_key text) returns jsonb language plpgsql as $f$
declare v_trk text;
begin
  select tracking_number into v_trk from public.store_order_requests where id = p_id;
  return public.record_payment_event(p_store, jsonb_build_object('trackingNumber', v_trk, 'eventId', 'pay-' || p_key, 'eventType', 'payment.succeeded',
    'providerTransactionId', 'TX-' || p_key, 'paymentReference', 'REF-' || p_key, 'paymentMethod', 'card', 'amount', p_amount, 'currency', 'EGP', 'provider', 'testpay'));
end $f$;

-- The merchant's second notice for an order: complete and matching, with numbers and a waybill that stay the same for the order (the key only names the delivery).
create function pg_temp.notice(p_id uuid, p_key text, p_extra jsonb default '{}'::jsonb) returns jsonb language plpgsql as $f$
declare r public.store_order_requests; v_items jsonb;
begin
  select * into r from public.store_order_requests where id = p_id;
  select coalesce(jsonb_agg(jsonb_build_object('productSizeId', i.product_size_id, 'quantity', i.quantity, 'unitPrice', i.unit_price, 'currency', i.currency,
           'total', i.line_total, 'platformOrderNumber', i.platform_order_number, 'merchantOrderReference', 'ML-' || i.platform_order_number) order by i.id), '[]'::jsonb) into v_items
    from public.store_order_request_items i where i.request_id = p_id;
  return jsonb_build_object('trackingNumber', r.tracking_number, 'idempotencyKey', p_key, 'status', 'completed',
    'subtotal', r.subtotal, 'shipping', r.payable_amount - r.subtotal, 'total', r.payable_amount, 'currency', 'EGP',
    'merchantOrderNumber', 'M-' || r.tracking_number, 'merchantInvoiceNumber', 'INV-' || r.tracking_number, 'paymentReference', r.payment_reference,
    'customer', jsonb_build_object('id', r.user_id, 'name', 'احمد محمد علي حسن', 'phone', '01012345678', 'address', 'القاهرة'),
    'items', v_items, 'shipment', jsonb_build_object('carrier', 'Aramex', 'trackingCode', 'WB-' || r.tracking_number, 'status', 'in_transit')) || p_extra;
end $f$;

do $$
declare
  v_actor constant uuid := 'b0000000-0000-4000-8000-0000000000f8';
  v_user constant uuid := 'b0000000-0000-4000-8000-0000000000c1';
  v_store uuid; a1 public.store_products;
  v_r jsonb; v_a uuid; v_t0 numeric; v_s0 numeric; r public.store_order_requests;
begin
  select sp.store_id into v_store from public.store_products sp join public.stores s on s.id = sp.store_id
   where s.status = 'active' group by sp.store_id order by sp.store_id limit 1;
  assert v_store is not null, 'an active store with products exists to test with';
  select * into a1 from public.store_products where store_id = v_store order by id limit 1;
  update public.store_products set is_available = true, stock_quantity = 100, price = 120.00 where id = a1.id;
  -- A store is ready for an order only with its commercial terms and an order code (the live stores get them when the owner links them; these are synthetic values inside the rollback).
  perform public.platform_set_store_commercial_terms(v_store, 14, null);
  update public.stores set order_code = 'AMOUNTSTEST' where id = v_store and order_code is null;
  insert into auth.users (id, aud, role, email, raw_user_meta_data) values (v_actor, 'authenticated', 'authenticated', 'amounts-admin@example.invalid', '{"full_name":"Amounts Admin"}'::jsonb);
  insert into auth.users (id, aud, role, email, email_confirmed_at, raw_user_meta_data) values (v_user, 'authenticated', 'authenticated', 'amounts-1@example.invalid', now(), '{"full_name":"Amounts Test"}'::jsonb);
  insert into public.customer_details (user_id, full_name, phone, governorate, city, address, building_no, ship_same)
  values (v_user, 'احمد محمد علي حسن', '01012345678', 'القاهرة', 'القاهرة', 'شارع التحرير', '5', true);
  insert into public.store_integrations (store_id, enabled, base_url, cart_url, api_base_url, catalog_endpoint, api_key, webhook_secret, notes, order_endpoint, payment_hosts)
  values (v_store, true, 'https://merchant.example.invalid', 'https://merchant.example.invalid/cart', 'https://merchant.example.invalid/api',
          '/catalog', 'fake-api-key-for-test', 'fake-webhook-secret-for-test-0000000000', '', 'https://merchant.example.invalid/elan/orders', array['pay.example.invalid']);
  insert into public.store_payment_channels (store_id, provider, verification_key, status, verified_at) values (v_store, 'testpay', 'fake-verification-key-0000', 'verified', now());
  perform public.platform_issue_carrier_secret(v_store, 'bosta', repeat('a1', 32), '', v_actor);

  -- An approved and paid order: 2 x 120 = 240, the price of the products is what the customer was asked to pay.
  v_a := pg_temp.approved(v_user, v_store, a1.id, 2, 'amounts-key-0001');
  v_r := pg_temp.pay(v_store, v_a, 240, 'a');
  assert (v_r->>'applied')::boolean, 'the provider''s success is applied: ' || v_r::text;
  select * into r from public.store_order_requests where id = v_a;
  assert r.payable_amount = 240, 'the total the customer was asked to pay is fixed at approval';
  v_t0 := r.total_amount; v_s0 := r.shipping_amount;

  -- 1. A notice whose total and shipping are not what was approved does not match and pins nothing.
  v_r := public.receive_store_order_notification(pg_temp.notice(v_a, 'amounts-n1', jsonb_build_object('total', 999, 'shipping', 759)));
  assert (v_r->>'matched')::boolean is false, 'a notice with another total does not match: ' || v_r::text;
  assert v_r->'mismatches' ? 'total', 'the total is named in the mismatches: ' || v_r::text;
  select * into r from public.store_order_requests where id = v_a;
  assert r.total_amount is not distinct from v_t0, 'the total the merchant claimed did not replace the pinned one: ' || coalesce(r.total_amount::text, 'null');
  assert r.shipping_amount is not distinct from v_s0, 'the shipping the merchant claimed was not recorded: ' || coalesce(r.shipping_amount::text, 'null');
  assert (r.latest_store_payload->>'total')::numeric = 999, 'the payload stays in the order for the reconciliation';
  assert r.reconciliation_status = 'mismatched', 'the order is marked mismatched';

  -- 2. The matching notice records the merchant's own shipping and total (they equal what was approved).
  v_r := public.receive_store_order_notification(pg_temp.notice(v_a, 'amounts-n2'));
  assert (v_r->>'matched')::boolean, 'the matching notice matches: ' || v_r::text;
  select * into r from public.store_order_requests where id = v_a;
  assert r.status = 'completed' and r.reconciliation_status = 'matched', 'the matching notice completes the merchant''s report';
  assert r.total_amount = 240 and r.shipping_amount = 0, 'a matched notice records the total and the shipping: ' || coalesce(r.total_amount::text, 'null') || '/' || coalesce(r.shipping_amount::text, 'null');

  -- 3. A later notice that changes the shipping does not match and does not rewrite what was accepted.
  v_r := public.receive_store_order_notification(pg_temp.notice(v_a, 'amounts-n3', jsonb_build_object('shipping', 30)));
  assert (v_r->>'matched')::boolean is false and v_r->'mismatches' ? 'shipping', 'a changed shipping is a mismatch: ' || v_r::text;
  select * into r from public.store_order_requests where id = v_a;
  assert r.shipping_amount = 0 and r.total_amount = 240, 'the accepted amounts were not rewritten: ' || coalesce(r.total_amount::text, 'null') || '/' || coalesce(r.shipping_amount::text, 'null');
end
$$;

rollback;
