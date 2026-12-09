-- Real-database test for supabase/migrations/20261209071831_notice_cannot_claim_delivery.sql
-- (docs/purchase-flow-final.ar.md, rule 3 and step 10: "arrived" is derived only from the carrier's delivery. The merchant's second notice may report what the
--  merchant owns (preparing, handed to the carrier, delayed, cancelled); transit, out for delivery, delivered and returned are the carrier's, so a notice
--  records them as "handed to the carrier", never writes a delivery time, and never moves back what the carrier has already reported.)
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

-- The merchant's second notice for an order: complete and matching (its shipment says "in_transit" unless p_extra replaces it).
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
  v_u uuid[] := array[]::uuid[]; v_store uuid; a1 public.store_products;
  v_a uuid; v_b uuid; v_c uuid; v_r jsonb; v_req public.store_order_requests; v_ship public.store_shipments; v_trk text;
begin
  select sp.store_id into v_store from public.store_products sp join public.stores s on s.id = sp.store_id
   where s.status = 'active' group by sp.store_id order by sp.store_id limit 1;
  assert v_store is not null, 'an active store with products exists to test with';
  select * into a1 from public.store_products where store_id = v_store order by id limit 1;
  update public.store_products set is_available = true, stock_quantity = 100, price = 120.00 where id = a1.id;
  perform public.platform_set_store_commercial_terms(v_store, 14, null);
  update public.stores set order_code = 'NOTICETEST' where id = v_store and order_code is null;
  for i in 1 .. 3 loop
    v_u := v_u || ('b0000000-0000-4000-8000-0000000000' || lpad(to_hex(208 + i), 2, '0'))::uuid;
    insert into auth.users (id, aud, role, email, email_confirmed_at, raw_user_meta_data)
    values (v_u[i], 'authenticated', 'authenticated', 'notice-ship-' || i || '@example.invalid', now(), '{"full_name":"Notice Ship"}'::jsonb);
    insert into public.customer_details (user_id, full_name, phone, governorate, city, address, building_no, ship_same)
    values (v_u[i], 'احمد محمد علي حسن', '01012345678', 'القاهرة', 'القاهرة', 'شارع التحرير', '5', true);
  end loop;
  insert into public.store_integrations (store_id, enabled, base_url, cart_url, api_base_url, catalog_endpoint, api_key, webhook_secret, notes, order_endpoint, payment_hosts)
  values (v_store, true, 'https://merchant.example.invalid', 'https://merchant.example.invalid/cart', 'https://merchant.example.invalid/api',
          '/catalog', 'fake-api-key-for-test', 'fake-webhook-secret-for-test-0000000000', '', 'https://merchant.example.invalid/elan/orders', array['pay.example.invalid']);
  insert into public.store_payment_channels (store_id, provider, verification_key, status, verified_at) values (v_store, 'testpay', 'fake-verification-key-0000', 'verified', now());

  -- 1. A merchant's notice that says "delivered": it matches (the numbers are right), but nothing arrived: the shipment is only handed to the carrier,
  --    no delivery time, no verification, no proven sale, and the order is not "delivered".
  v_a := pg_temp.approved(v_u[1], v_store, a1.id, 2, 'notice-ship-key-0001');
  perform pg_temp.pay(v_store, v_a, 240, 'a');
  v_r := public.receive_store_order_notification(pg_temp.notice(v_a, 'a-n1', jsonb_build_object('shipment',
           jsonb_build_object('carrier', 'Aramex', 'trackingCode', 'WB-A1', 'status', 'delivered'))));
  assert (v_r->>'matched')::boolean, 'the notice matches: only its shipment status is not believed';
  select * into v_req from public.store_order_requests where id = v_a;
  select * into v_ship from public.store_shipments where request_id = v_a;
  assert v_ship.id is not null and v_ship.shipping_status = 'handed_to_carrier', 'a merchant "delivered" is recorded as handed to the carrier, got ' || coalesce(v_ship.shipping_status, 'no shipment');
  assert v_ship.delivered_at is null and v_ship.delivery_verified_at is null, 'no delivery time and no verification from a merchant''s word';
  assert v_ship.carrier_name = 'Aramex' and v_ship.tracking_code = 'WB-A1', 'the carrier and the waybill the merchant reported are still recorded';
  assert v_req.sale_proven_at is null, 'the sale is not proven by a merchant''s word';
  assert v_req.status <> 'delivered', 'the order is not "delivered" because a merchant said so, got ' || v_req.status;
  assert not exists (select 1 from public.commissions c join public.store_order_request_items i on i.id = c.store_order_request_item_id
                      where i.request_id = v_a and c.return_deadline_at is not null), 'no return deadline starts from a merchant''s word';

  -- 2. The other carrier-owned statuses are treated the same way (a new order each, so the shipment row is created by the notice).
  v_b := pg_temp.approved(v_u[2], v_store, a1.id, 1, 'notice-ship-key-0002');
  perform pg_temp.pay(v_store, v_b, 120, 'b');
  perform public.receive_store_order_notification(pg_temp.notice(v_b, 'b-n1'));  -- the helper's default is 'in_transit'
  select * into v_ship from public.store_shipments where request_id = v_b;
  assert v_ship.shipping_status = 'handed_to_carrier', 'in_transit from a notice is recorded as handed to the carrier, got ' || coalesce(v_ship.shipping_status, 'none');
  perform public.receive_store_order_notification(pg_temp.notice(v_b, 'b-n2', jsonb_build_object('shipment',
           jsonb_build_object('carrier', 'Aramex', 'trackingCode', 'WB-' || (select tracking_number from public.store_order_requests where id = v_b), 'status', 'out_for_delivery'))));
  select * into v_ship from public.store_shipments where request_id = v_b;
  assert v_ship.shipping_status = 'handed_to_carrier' and v_ship.delivered_at is null, 'out_for_delivery from a notice moves nothing';

  -- 3. A status the merchant owns is still recorded as it is: "preparing" first, then "handed to the carrier" with its waybill.
  v_c := pg_temp.approved(v_u[3], v_store, a1.id, 1, 'notice-ship-key-0003');
  perform pg_temp.pay(v_store, v_c, 120, 'c');
  perform public.receive_store_order_notification(pg_temp.notice(v_c, 'c-n1', jsonb_build_object('shipment', jsonb_build_object('carrier', 'Aramex', 'status', 'preparing'))));
  select * into v_ship from public.store_shipments where request_id = v_c;
  assert v_ship.shipping_status = 'preparing', 'preparing is the merchant''s to report and is recorded as it is, got ' || coalesce(v_ship.shipping_status, 'none');
  perform public.receive_store_order_notification(pg_temp.notice(v_c, 'c-n2', jsonb_build_object('shipment',
           jsonb_build_object('carrier', 'Aramex', 'trackingCode', 'WB-C1', 'status', 'handed_to_carrier'))));
  select * into v_ship from public.store_shipments where request_id = v_c;
  assert v_ship.shipping_status = 'handed_to_carrier' and v_ship.tracking_code = 'WB-C1', 'handed_to_carrier is the merchant''s to report and is recorded as it is';

  -- 4. What the carrier reported stays: a notice saying "delivered" does not move an in-transit shipment, and a notice saying "in transit" does not move a
  --    carrier-verified delivery back. (The carrier's own path is tested in tests/carrier-notices.test.sql; here the carrier's rows are written directly.)
  update public.store_shipments set shipping_status = 'in_transit' where request_id = v_c;
  perform public.receive_store_order_notification(pg_temp.notice(v_c, 'c-n3', jsonb_build_object('shipment',
           jsonb_build_object('carrier', 'Aramex', 'trackingCode', 'WB-C1', 'status', 'delivered'))));
  select * into v_ship from public.store_shipments where request_id = v_c;
  assert v_ship.shipping_status = 'in_transit' and v_ship.delivered_at is null, 'a merchant "delivered" does not move a shipment the carrier has in transit';
  update public.store_shipments set shipping_status = 'delivered', delivered_at = now(), delivery_verified_at = now(),
         delivery_verification_source = 'carrier_api', delivery_verification_reference = 'carrier:test' where request_id = v_c;
  perform public.receive_store_order_notification(pg_temp.notice(v_c, 'c-n4', jsonb_build_object('shipment',
           jsonb_build_object('carrier', 'Aramex', 'trackingCode', 'WB-C1', 'status', 'in_transit'))));
  select * into v_ship from public.store_shipments where request_id = v_c;
  assert v_ship.shipping_status = 'delivered' and v_ship.delivery_verified_at is not null, 'a notice does not move a carrier-verified delivery back';

  -- 5. The statuses a notice may not carry at all are still refused as before (the mismatch is recorded, nothing is written).
  select tracking_number into v_trk from public.store_order_requests where id = v_a;
  v_r := public.receive_store_order_notification(pg_temp.notice(v_a, 'a-n2', jsonb_build_object('shipment',
           jsonb_build_object('carrier', 'Aramex', 'trackingCode', 'WB-A1', 'status', 'teleported'))));
  assert not (v_r->>'matched')::boolean and (v_r->'mismatches') ? 'shipment.status', 'an unknown shipment status is still a mismatch';
end $$;

rollback;
