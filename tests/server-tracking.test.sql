-- Real-database test for supabase/migrations/20261227061259_stage4_server_tracking.sql
-- (owner decision 26 Dec 2026: the SERVER follows each shipment by its waybill on the carrier's own tracking and records every step; that tracking, not a
--  notice the carrier sends us, is what proves a delivery, starts the return window and starts the commission claim.)
-- Run AFTER the migration (or with the migration text first, in the same transaction), as the project owner. Everything is rolled back.
-- Synthetic users only; the integration rows, waybills and addresses are fake and live and die inside the transaction.
-- Order of the story: structure and grants; which shipments are due (and the ten-minute lease); a carrier the server cannot follow; the carrier's steps move the
-- shipment in order and prove the delivery; a replay changes nothing; cash on delivery opens no case (the page carries no amount); a parcel that came back;
-- problems (unknown waybill, a wrong kind of number, a stale shipment) are told to the admin once; a waybill corrected meanwhile; the carrier's pause.
begin;

create function pg_temp.place(p_user uuid, p_store uuid, p_prod uuid, p_qty integer, p_key text) returns jsonb language plpgsql as $f$
declare v_sub numeric;
begin
  delete from public.cart_items where user_id = p_user;
  insert into public.cart_items (user_id, store_product_id, quantity) values (p_user, p_prod, p_qty);
  select price * p_qty into v_sub from public.store_products where id = p_prod;
  return public.place_store_order_server(jsonb_build_object('storeId', p_store, 'idempotencyKey', p_key, 'expectedSubtotal', v_sub), p_user);
end $f$;

-- An order the merchant approved and whose customer chose cash on delivery (money side settled for shipping); returns its id.
create function pg_temp.cod_order(p_user uuid, p_store uuid, p_prod uuid, p_qty integer, p_key text) returns uuid language plpgsql as $f$
declare v_res jsonb; v_id uuid; v_trk text;
begin
  v_res := pg_temp.place(p_user, p_store, p_prod, p_qty, p_key);
  v_id := (v_res->>'id')::uuid;
  select tracking_number into v_trk from public.store_order_requests where id = v_id;
  perform public.merchant_review_order(p_store, jsonb_build_object('trackingNumber', v_trk, 'decision', 'approve', 'paymentWindowUrl', 'https://pay.example.invalid/s/' || p_key));
  perform public.record_cod_selection(p_store, jsonb_build_object('trackingNumber', v_trk, 'eventId', 'cod-' || p_key));
  return v_id;
end $f$;

-- The merchant's own notice that it handed the parcel over, with the carrier's name and the waybill (what makes a shipment followable).
create function pg_temp.handed(p_store uuid, p_id uuid, p_carrier text, p_way text, p_event text) returns void language plpgsql as $f$
declare v_trk text;
begin
  select tracking_number into v_trk from public.store_order_requests where id = p_id;
  perform public.record_shipment_event(p_store, jsonb_build_object('trackingNumber', v_trk, 'eventId', p_event, 'status', 'handed_to_carrier', 'carrier', p_carrier, 'trackingCode', p_way));
end $f$;

-- One step of the carrier's own tracking, the way the Worker hands it to the database.
create function pg_temp.step(p_way text, p_code integer, p_status text, p_at text, p_extra jsonb default '{}'::jsonb) returns jsonb language sql as $f$
  select jsonb_strip_nulls(jsonb_build_object('eventKey', 'poll:' || p_way || ':SEND:' || p_code || ':' || p_at, 'waybill', p_way, 'stateCode', p_code, 'status', p_status, 'occurredAt', p_at)) || p_extra
$f$;

do $$
declare
  v_u uuid[] := array[]::uuid[];
  v_store uuid;
  a1 public.store_products;
  v_a uuid; v_b uuid; v_c uuid; v_d uuid; v_e uuid; v_f uuid; v_g uuid; v_h uuid; v_x uuid;
  v_r jsonb; v_s public.store_shipments; v_t public.shipment_tracking; v_n integer; v_ch public.store_carrier_channels; v_rows jsonb;
begin
  select sp.store_id into v_store from public.store_products sp join public.stores s on s.id = sp.store_id
   where s.status = 'active' group by sp.store_id order by sp.store_id limit 1;
  assert v_store is not null, 'an active store with products exists to test with';
  select * into a1 from public.store_products where store_id = v_store order by id limit 1;
  update public.store_products set is_available = true, stock_quantity = 100, price = 120.00 where id = a1.id;
  for i in 1 .. 10 loop
    v_u := v_u || ('b0000000-0000-4000-8000-0000000001' || lpad(to_hex(i), 2, '0'))::uuid;
    insert into auth.users (id, aud, role, email, email_confirmed_at, raw_user_meta_data)
    values (v_u[i], 'authenticated', 'authenticated', 'tracking-' || i || '@example.invalid', now(), '{"full_name":"Tracking Test"}'::jsonb);
    insert into public.customer_details (user_id, full_name, phone, governorate, city, address, building_no, ship_same)
    values (v_u[i], 'احمد محمد علي حسن', '01012345678', 'القاهرة', 'القاهرة', 'شارع التحرير', '5', true);
  end loop;
  insert into public.store_integrations (store_id, enabled, base_url, cart_url, api_base_url, catalog_endpoint, api_key, webhook_secret, notes, order_endpoint, payment_hosts)
  values (v_store, true, 'https://merchant.example.invalid', 'https://merchant.example.invalid/cart', 'https://merchant.example.invalid/api',
          '/catalog', 'fake-api-key-for-test', 'fake-webhook-secret-for-test-0000000000', '', 'https://merchant.example.invalid/elan/orders', array['pay.example.invalid']);
  perform public.platform_set_store_commercial_terms(v_store, 14, null);

  -- 0. Structure and grants: everything here is the server's.
  assert (select relrowsecurity from pg_class where oid = 'public.shipment_tracking'::regclass), 'row level security is on for the tracking table';
  assert not (has_table_privilege('anon', 'public.shipment_tracking', 'select') or has_table_privilege('authenticated', 'public.shipment_tracking', 'select')
              or has_table_privilege('authenticated', 'public.shipment_tracking', 'insert') or has_table_privilege('authenticated', 'public.shipment_tracking', 'update')
              or has_table_privilege('authenticated', 'public.shipment_tracking', 'delete')), 'no browser token reads or writes the tracking table';
  assert has_table_privilege('service_role', 'public.shipment_tracking', 'select') and has_table_privilege('service_role', 'public.shipment_tracking', 'insert'), 'the server reaches it';
  assert has_function_privilege('service_role', 'public.claim_shipment_tracking(integer)', 'execute') and has_function_privilege('service_role', 'public.record_carrier_poll(uuid, jsonb)', 'execute'), 'the server runs both functions';
  assert not (has_function_privilege('anon', 'public.claim_shipment_tracking(integer)', 'execute') or has_function_privilege('authenticated', 'public.claim_shipment_tracking(integer)', 'execute')
              or has_function_privilege('anon', 'public.record_carrier_poll(uuid, jsonb)', 'execute') or has_function_privilege('authenticated', 'public.record_carrier_poll(uuid, jsonb)', 'execute')),
         'no browser token can ask for a shipment to follow or feed the tracking in';
  begin
    insert into public.store_carrier_channels (store_id, carrier, secret_hash, source) values (v_store, 'zz', repeat('e5', 32), 'sideways');
    raise exception 'FAIL: a channel source outside the list';
  exception when check_violation then null; end;

  -- 1. Which shipments are due. A shipment with a Bosta waybill that is paid for (cash on delivery counts) and not yet delivered; the lease keeps two runs from asking together.
  v_a := pg_temp.cod_order(v_u[1], v_store, a1.id, 2, 'track-key-0001');
  assert not exists (select 1 from jsonb_array_elements(public.claim_shipment_tracking(10)) e where (e->>'requestId')::uuid = v_a), 'a shipment with no waybill is not followed';
  perform pg_temp.handed(v_store, v_a, 'Bosta', '48089608', 'h-a');
  v_rows := public.claim_shipment_tracking(10);
  assert (select count(*) from jsonb_array_elements(v_rows) e where (e->>'requestId')::uuid = v_a and e->>'waybill' = '48089608' and e->>'carrier' = 'bosta') = 1, 'the shipment with a Bosta waybill is handed out';
  select * into v_t from public.shipment_tracking where request_id = v_a;
  assert v_t.waybill = '48089608' and v_t.carrier = 'bosta' and v_t.next_poll_at = now() + interval '10 minutes', 'it is leased for ten minutes';
  assert not exists (select 1 from jsonb_array_elements(public.claim_shipment_tracking(10)) e where (e->>'requestId')::uuid = v_a), 'while it is leased nobody else gets it';
  assert jsonb_array_length(public.claim_shipment_tracking(0)) = 0, 'a limit of zero hands out nothing';
  update public.shipment_tracking set next_poll_at = now() where request_id = v_a;
  assert exists (select 1 from jsonb_array_elements(public.claim_shipment_tracking(10)) e where (e->>'requestId')::uuid = v_a), 'when its time comes it is handed out again';

  -- 2. A carrier the server cannot follow: the admin is told once, nothing is claimed.
  v_x := pg_temp.cod_order(v_u[2], v_store, a1.id, 1, 'track-key-0002');
  perform pg_temp.handed(v_store, v_x, 'Aramex', 'AR-1', 'h-x');
  assert not exists (select 1 from jsonb_array_elements(public.claim_shipment_tracking(10)) e where (e->>'requestId')::uuid = v_x), 'a shipment on another carrier is never handed to the Bosta follow-up';
  assert not exists (select 1 from public.shipment_tracking where request_id = v_x), 'and is not told while it is fresh (three days)';
  alter table public.store_shipments disable trigger set_store_shipments_updated_at;
  update public.store_shipments set updated_at = now() - interval '4 days' where request_id = v_x;
  alter table public.store_shipments enable trigger set_store_shipments_updated_at;
  perform public.claim_shipment_tracking(10);
  assert (select problem from public.shipment_tracking where request_id = v_x) = 'unsupported'
     and (select count(*) from public.notifications where type = 'carrier_tracking_problem' and request_id = v_x and recipient_role = 'platform_admin') = 1, 'after three days on a carrier we cannot follow the platform dashboard is told';
  perform public.claim_shipment_tracking(10);
  assert (select count(*) from public.notifications where type = 'carrier_tracking_problem' and request_id = v_x) = 1, 'and only once';

  -- 3. The carrier's steps move the shipment in order and prove the delivery. The page says nothing about the amount collected, so a cash on delivery order opens no case.
  v_r := public.record_carrier_poll(v_a, jsonb_build_object('outcome', 'ok', 'waybill', '48089608', 'events', jsonb_build_array(
           pg_temp.step('48089608', 21, 'handed_to_carrier', '2026-12-26T08:00:00Z'),
           pg_temp.step('48089608', 30, 'in_transit', '2026-12-26T10:00:00Z'),
           pg_temp.step('48089608', 41, 'out_for_delivery', '2026-12-26T12:00:00Z'),
           pg_temp.step('48089608', 45, 'delivered', '2026-12-26T14:00:00Z', '{"delivered":true}'))));
  assert v_r->>'outcome' = 'ok' and (v_r->>'applied')::integer >= 3 and v_r->>'shippingStatus' = 'delivered' and (v_r->>'saleProven')::boolean, 'the steps are applied and the sale is proven';
  select * into v_s from public.store_shipments where request_id = v_a;
  assert v_s.shipping_status = 'delivered' and v_s.delivered_at = '2026-12-26T14:00:00Z'::timestamptz, 'the delivery time is the carrier''s own';
  assert v_s.delivery_verified_at is not null and v_s.delivery_verification_source = 'carrier_api' and v_s.delivery_verification_reference like 'carrier:%', 'the delivery is verified, from the carrier';
  assert (select sale_proven_at from public.store_order_requests where id = v_a) = '2026-12-26T14:00:00Z'::timestamptz, 'the sale is proven at the carrier''s delivery time (the return window starts there)';
  assert (select count(*) from public.store_shipment_events where request_id = v_a and source = 'carrier_webhook' and shipping_status in ('in_transit', 'out_for_delivery', 'delivered')) = 3, 'every step is in the shipping log, as the carrier''s';
  assert not exists (select 1 from public.order_discrepancies where request_id = v_a), 'a cash on delivery order opens no case from a reading that carries no amount';
  select * into v_ch from public.store_carrier_channels where store_id = v_store and source = 'poll';
  assert v_ch.carrier = 'bosta-poll' and v_ch.status = 'verified' and v_ch.secret_hash ~ '^[0-9a-f]{64}$', 'the platform''s own reading is a verified channel nobody holds a secret for';
  assert (select count(*) from public.carrier_notice_log where channel_id = v_ch.id and request_id = v_a and outcome = 'applied') >= 3 and (select delivery_proven from public.carrier_notice_log where channel_id = v_ch.id and event_key like '%:45:%'), 'the log keeps each step and which one proved the delivery';
  select * into v_t from public.shipment_tracking where request_id = v_a;
  assert v_t.last_outcome = 'ok' and v_t.failures = 0 and v_t.last_state_code = 45 and v_t.last_scan_at = '2026-12-26T14:00:00Z'::timestamptz and v_t.problem is null, 'the follow-up remembers where the carrier is';
  assert not exists (select 1 from jsonb_array_elements(public.claim_shipment_tracking(10)) e where (e->>'requestId')::uuid = v_a), 'a delivered shipment is not followed any more';

  -- A replay changes nothing.
  v_n := (select count(*) from public.store_shipment_events where request_id = v_a);
  v_r := public.record_carrier_poll(v_a, jsonb_build_object('outcome', 'ok', 'waybill', '48089608', 'events', jsonb_build_array(
           pg_temp.step('48089608', 21, 'handed_to_carrier', '2026-12-26T08:00:00Z'), pg_temp.step('48089608', 45, 'delivered', '2026-12-26T14:00:00Z', '{"delivered":true}'))));
  assert (v_r->>'applied')::integer = 0 and (select count(*) from public.store_shipment_events where request_id = v_a) = v_n, 'the same steps again are duplicates';

  -- 4. A parcel out for delivery is looked at again soon; one that went back is final.
  v_b := pg_temp.cod_order(v_u[3], v_store, a1.id, 1, 'track-key-0003');
  perform pg_temp.handed(v_store, v_b, 'Bosta', '48089609', 'h-b');
  perform public.claim_shipment_tracking(10);
  v_r := public.record_carrier_poll(v_b, jsonb_build_object('outcome', 'ok', 'waybill', '48089609', 'events', jsonb_build_array(pg_temp.step('48089609', 41, 'out_for_delivery', '2026-12-26T12:00:00Z'))));
  assert v_r->>'shippingStatus' = 'out_for_delivery' and not (v_r->>'saleProven')::boolean, 'out for delivery proves no sale';
  assert (select next_poll_at from public.shipment_tracking where request_id = v_b) = now() + interval '10 minutes', 'and is asked about again in ten minutes';
  v_r := public.record_carrier_poll(v_b, jsonb_build_object('outcome', 'ok', 'waybill', '48089609', 'events', jsonb_build_array(
           pg_temp.step('48089609', 46, 'returned', '2026-12-27T09:00:00Z', jsonb_build_object('eventKey', 'poll:48089609:RTO:46:2026-12-27T09:00:00Z')))));
  assert v_r->>'shippingStatus' = 'returned' and (select sale_proven_at from public.store_order_requests where id = v_b) is null, 'a parcel that came back proves no sale';
  update public.shipment_tracking set next_poll_at = now() where request_id = v_b;
  assert not exists (select 1 from jsonb_array_elements(public.claim_shipment_tracking(10)) e where (e->>'requestId')::uuid = v_b), 'and is not followed any more';

  -- 5. Problems: an unknown waybill is told after four tries (once), a wrong kind of number at once, and a good reading clears the first.
  v_c := pg_temp.cod_order(v_u[4], v_store, a1.id, 1, 'track-key-0004');
  perform pg_temp.handed(v_store, v_c, 'بوسطة', '77000001', 'h-c');
  perform public.claim_shipment_tracking(10);
  for i in 1 .. 3 loop
    v_r := public.record_carrier_poll(v_c, '{"outcome":"not_found","waybill":"77000001"}'::jsonb);
  end loop;
  assert (select failures from public.shipment_tracking where request_id = v_c) = 3 and (select problem from public.shipment_tracking where request_id = v_c) is null
     and not exists (select 1 from public.notifications where type = 'carrier_tracking_problem' and request_id = v_c), 'three misses are not yet a problem';
  assert (select next_poll_at from public.shipment_tracking where request_id = v_c) = now() + interval '60 minutes', 'a miss is asked about again in an hour';
  perform public.record_carrier_poll(v_c, '{"outcome":"not_found","waybill":"77000001"}'::jsonb);
  assert (select problem from public.shipment_tracking where request_id = v_c) = 'not_found'
     and (select count(*) from public.notifications where type = 'carrier_tracking_problem' and request_id = v_c and recipient_role = 'platform_admin') = 1, 'the fourth miss tells the platform dashboard';
  perform public.record_carrier_poll(v_c, '{"outcome":"not_found","waybill":"77000001"}'::jsonb);
  assert (select count(*) from public.notifications where type = 'carrier_tracking_problem' and request_id = v_c) = 1, 'and not again';
  perform public.record_carrier_poll(v_c, '{"outcome":"error","waybill":"77000001"}'::jsonb);
  assert (select count(*) from public.notifications where type = 'carrier_tracking_problem' and request_id = v_c) = 1, 'a network error is never a problem to tell';
  perform public.record_carrier_poll(v_c, jsonb_build_object('outcome', 'ok', 'waybill', '77000001', 'events', jsonb_build_array(pg_temp.step('77000001', 21, 'handed_to_carrier', '2026-12-26T08:00:00Z'))));
  assert (select problem from public.shipment_tracking where request_id = v_c) is null and (select failures from public.shipment_tracking where request_id = v_c) = 0, 'a good reading clears the problem';
  assert (select next_poll_at from public.shipment_tracking where request_id = v_c) = now() + interval '30 minutes', 'a parcel with the carrier is asked about every half hour';

  v_d := pg_temp.cod_order(v_u[5], v_store, a1.id, 1, 'track-key-0005');
  perform pg_temp.handed(v_store, v_d, 'Bosta', 'WB-NOT-A-BOSTA-NUMBER', 'h-d');
  perform public.claim_shipment_tracking(10);
  perform public.record_carrier_poll(v_d, '{"outcome":"invalid_waybill","waybill":"WB-NOT-A-BOSTA-NUMBER"}'::jsonb);
  assert (select problem from public.shipment_tracking where request_id = v_d) = 'invalid_waybill'
     and (select count(*) from public.notifications where type = 'carrier_tracking_problem' and request_id = v_d) = 1, 'a number that cannot be Bosta''s is told at once';

  -- 6. The waybill was corrected while the carrier was answering: the answer is for the old number and is not applied.
  v_e := pg_temp.cod_order(v_u[6], v_store, a1.id, 1, 'track-key-0006');
  perform pg_temp.handed(v_store, v_e, 'Bosta', '55000001', 'h-e');
  perform public.claim_shipment_tracking(10);
  v_r := public.record_carrier_poll(v_e, jsonb_build_object('outcome', 'ok', 'waybill', '55000002', 'events', jsonb_build_array(pg_temp.step('55000002', 30, 'in_transit', '2026-12-26T10:00:00Z'))));
  assert v_r->>'outcome' = 'waybill_changed' and (select shipping_status from public.store_shipments where request_id = v_e) = 'handed_to_carrier', 'an answer for another waybill than the shipment''s applies nothing';
  assert public.record_carrier_poll(gen_random_uuid(), '{"outcome":"ok"}'::jsonb)->>'outcome' = 'unknown_request', 'an order we never followed is refused';

  -- 7. A shipment nobody has delivered after three weeks is told once.
  v_f := pg_temp.cod_order(v_u[7], v_store, a1.id, 1, 'track-key-0007');
  perform pg_temp.handed(v_store, v_f, 'Bosta', '66000001', 'h-f');
  update public.store_shipments set created_at = now() - interval '22 days' where request_id = v_f;
  perform public.claim_shipment_tracking(10);
  perform public.record_carrier_poll(v_f, jsonb_build_object('outcome', 'ok', 'waybill', '66000001', 'events', jsonb_build_array(pg_temp.step('66000001', 30, 'in_transit', '2026-12-10T10:00:00Z'))));
  perform public.record_carrier_poll(v_f, jsonb_build_object('outcome', 'ok', 'waybill', '66000001', 'events', jsonb_build_array(pg_temp.step('66000001', 30, 'in_transit', '2026-12-10T10:00:00Z'))));
  assert (select count(*) from public.notifications where type = 'carrier_tracking_problem' and request_id = v_f) = 1 and (select problem from public.shipment_tracking where request_id = v_f) = 'stalled', 'a shipment that has not arrived in three weeks is told once, however often it is read';

  -- 8. The carrier asks for a pause: nobody asks until it is over.
  v_g := pg_temp.cod_order(v_u[8], v_store, a1.id, 1, 'track-key-0008');
  perform pg_temp.handed(v_store, v_g, 'Bosta', '44000001', 'h-g');
  perform public.claim_shipment_tracking(10);
  v_r := public.record_carrier_poll(v_g, '{"outcome":"rate_limited","waybill":"44000001","retryAfterSeconds":400}'::jsonb);
  assert (select failures from public.shipment_tracking where request_id = v_g) = 0 and (select next_poll_at from public.shipment_tracking where request_id = v_g) = now() + interval '400 seconds', 'a pause is not a failure and is respected for that shipment';
  assert jsonb_array_length(public.claim_shipment_tracking(10)) = 0, 'and nobody is handed out for the next minutes';

  -- 9. The webhook path still checks cash on delivery when a notice carries (or lacks) the amount: the flag belongs to the platform's own reading alone.
  v_h := pg_temp.cod_order(v_u[9], v_store, a1.id, 1, 'track-key-0009');
  perform pg_temp.handed(v_store, v_h, 'Bosta', '33000001', 'h-h');
  insert into public.store_carrier_channels (store_id, carrier, secret_hash, status, verified_at) values (v_store, 'bosta', repeat('f6', 32), 'verified', now()) returning * into v_ch;
  v_r := public.record_carrier_event(v_ch.id, jsonb_build_object('eventKey', 'wh-1', 'reference', (select tracking_number from public.store_order_requests where id = v_h), 'waybill', '33000001', 'stateCode', 45, 'status', 'delivered', 'delivered', true));
  assert exists (select 1 from public.order_discrepancies where request_id = v_h and kind = 'cod_amount_missing'), 'a webhook delivery with no amount on a cash on delivery order is still a case';

end $$;

select 'ALL SERVER TRACKING CHECKS PASSED' as result;
rollback;
