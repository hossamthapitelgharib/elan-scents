-- Real-database test for supabase/migrations/<version>_stage2_carrier_notices.sql
-- (stage 2 of docs/purchase-flow-correction-plan.ar.md, with the owner's clarification of 26 Nov 2026: the merchant is the one under contract with the carrier;
--  the carrier's own status notice reaches Élan's address with a secret the platform generated; the sale is proven by the carrier's delivery alone).
-- Run AFTER the migration (or with the migration text first, in the same transaction), as the project owner. Everything is rolled back.
-- Synthetic users only; the integration rows, channels and secrets (fake addresses, fake hashes) live and die inside the transaction.
-- Order of the story: structure and grants; the admin issues a secret; a channel that is not verified applies nothing; the carrier moves a shipment
-- (in order, by reference or by waybill); what Élan refuses and opens a case for; delivery is proven by the carrier alone (never by the merchant);
-- cash on delivery is compared with the order; input checks; rotating and disabling.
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

-- Approved, and the merchant reported that the customer chose cash on delivery.
create function pg_temp.cod_order(p_user uuid, p_store uuid, p_prod uuid, p_qty integer, p_key text) returns uuid language plpgsql as $f$
declare v_id uuid; v_trk text;
begin
  v_id := pg_temp.approved(p_user, p_store, p_prod, p_qty, p_key);
  select tracking_number into v_trk from public.store_order_requests where id = v_id;
  perform public.record_cod_selection(p_store, jsonb_build_object('trackingNumber', v_trk, 'eventId', 'cod-' || p_key));
  return v_id;
end $f$;

-- A normalised carrier event, the way the Worker hands it to the database.
create function pg_temp.cev(p_key text, p_ref text, p_way text, p_state integer, p_status text, p_extra jsonb default '{}'::jsonb) returns jsonb language sql as $f$
  select jsonb_strip_nulls(jsonb_build_object('eventKey', p_key, 'reference', p_ref, 'waybill', p_way, 'stateCode', p_state, 'status', p_status)) || p_extra
$f$;

-- Runs one statement and requires it to fail with exactly this message.
create function pg_temp.expect(p_sql text, p_msg text) returns void language plpgsql as $f$
declare v_got text;
begin
  begin
    execute p_sql;
  exception when raise_exception then v_got := sqlerrm;
  end;
  if v_got is null then raise exception 'FAIL: expected "%" but it succeeded: %', p_msg, p_sql; end if;
  if v_got <> p_msg then raise exception 'FAIL: expected "%" but got "%": %', p_msg, v_got, p_sql; end if;
end $f$;

do $$
declare
  v_u uuid[] := array[]::uuid[];
  v_actor constant uuid := 'b0000000-0000-4000-8000-0000000000f9';
  v_store uuid; v_store2 uuid;
  a1 public.store_products;
  v_h1 constant text := repeat('a1', 32); v_h2 constant text := repeat('b2', 32); v_h3 constant text := repeat('c3', 32); v_hx constant text := repeat('d4', 32);
  v_ch uuid; v_ch2 uuid; v_chx uuid; v_pch uuid;
  v_a uuid; v_b uuid; v_c uuid; v_d uuid; v_e uuid; v_f uuid; v_g uuid; v_h uuid; v_i uuid; v_j uuid;
  v_ta text; v_tb text; v_tc text; v_td text; v_te text; v_tf text; v_tg text; v_th text; v_ti text; v_tj text;
  v_r jsonb; v_o public.store_order_requests; v_s public.store_shipments; v_n integer; v_row record;
begin
  select sp.store_id into v_store from public.store_products sp join public.stores s on s.id = sp.store_id
   where s.status = 'active' group by sp.store_id order by sp.store_id limit 1;
  assert v_store is not null, 'an active store with products exists to test with';
  select id into v_store2 from public.stores where id <> v_store order by id limit 1;
  assert v_store2 is not null, 'a second store exists to test the store boundary with';
  select * into a1 from public.store_products where store_id = v_store order by id limit 1;
  update public.store_products set is_available = true, stock_quantity = 100, price = 120.00 where id = a1.id;
  insert into auth.users (id, aud, role, email, email_confirmed_at, raw_user_meta_data) values (v_actor, 'authenticated', 'authenticated', 'carrier-admin@example.invalid', now(), '{"full_name":"Carrier Admin"}'::jsonb);
  for i in 1 .. 10 loop
    v_u := v_u || ('b0000000-0000-4000-8000-0000000000' || lpad(to_hex(224 + i), 2, '0'))::uuid;
    insert into auth.users (id, aud, role, email, email_confirmed_at, raw_user_meta_data)
    values (v_u[i], 'authenticated', 'authenticated', 'carrier-' || i || '@example.invalid', now(), '{"full_name":"Carrier Test"}'::jsonb);
    insert into public.customer_details (user_id, full_name, phone, governorate, city, address, building_no, ship_same)
    values (v_u[i], 'احمد محمد علي حسن', '01012345678', 'القاهرة', 'القاهرة', 'شارع التحرير', '5', true);
  end loop;
  insert into public.store_integrations (store_id, enabled, base_url, cart_url, api_base_url, catalog_endpoint, api_key, webhook_secret, notes, order_endpoint, payment_hosts)
  values (v_store, true, 'https://merchant.example.invalid', 'https://merchant.example.invalid/cart', 'https://merchant.example.invalid/api',
          '/catalog', 'fake-api-key-for-test', 'fake-webhook-secret-for-test-0000000000', '', 'https://merchant.example.invalid/elan/orders', array['pay.example.invalid']);
  -- A store is orderable only once the owner has set its return window (14 is only a synthetic value for this test, rolled back with the rest).
  perform public.platform_set_store_commercial_terms(v_store, 14, null);

  -- 0. Structure, grants and who may call what: everything here is server-only.
  assert (select count(*) from pg_class where oid in ('public.store_carrier_channels'::regclass, 'public.carrier_notice_log'::regclass) and relrowsecurity) = 2, 'row level security is on for both tables';
  assert not has_table_privilege('anon', 'public.store_carrier_channels', 'select') and not has_table_privilege('authenticated', 'public.store_carrier_channels', 'select')
     and not has_table_privilege('authenticated', 'public.store_carrier_channels', 'insert') and not has_table_privilege('authenticated', 'public.store_carrier_channels', 'update')
     and not has_table_privilege('anon', 'public.carrier_notice_log', 'select') and not has_table_privilege('authenticated', 'public.carrier_notice_log', 'select')
     and not has_table_privilege('authenticated', 'public.carrier_notice_log', 'insert') and not has_table_privilege('authenticated', 'public.carrier_notice_log', 'delete'), 'no browser token reads or writes a carrier table';
  assert has_table_privilege('service_role', 'public.store_carrier_channels', 'select') and has_table_privilege('service_role', 'public.carrier_notice_log', 'insert'), 'the server reaches them';
  assert has_function_privilege('service_role', 'public.carrier_channel_by_secret(text, text)', 'execute') and has_function_privilege('service_role', 'public.record_carrier_event(uuid, jsonb)', 'execute')
     and has_function_privilege('service_role', 'public.platform_issue_carrier_secret(uuid, text, text, text, uuid)', 'execute')
     and has_function_privilege('service_role', 'public.platform_set_carrier_channel_state(uuid, text, uuid)', 'execute'), 'the server runs the carrier functions';
  assert not (has_function_privilege('anon', 'public.carrier_channel_by_secret(text, text)', 'execute') or has_function_privilege('authenticated', 'public.carrier_channel_by_secret(text, text)', 'execute')
              or has_function_privilege('anon', 'public.record_carrier_event(uuid, jsonb)', 'execute') or has_function_privilege('authenticated', 'public.record_carrier_event(uuid, jsonb)', 'execute')
              or has_function_privilege('anon', 'public.platform_issue_carrier_secret(uuid, text, text, text, uuid)', 'execute') or has_function_privilege('authenticated', 'public.platform_issue_carrier_secret(uuid, text, text, text, uuid)', 'execute')
              or has_function_privilege('anon', 'public.platform_set_carrier_channel_state(uuid, text, uuid)', 'execute') or has_function_privilege('authenticated', 'public.platform_set_carrier_channel_state(uuid, text, uuid)', 'execute')
              or has_function_privilege('authenticated', 'public.record_shipment_event(uuid, jsonb)', 'execute') or has_function_privilege('anon', 'public.record_shipment_event(uuid, jsonb)', 'execute')
              or has_function_privilege('authenticated', 'private.apply_delivery_proof(uuid, text)', 'execute')), 'no browser token can feed a carrier channel, issue a secret or prove a delivery';

  -- 1. The admin issues a secret (only its hash is kept); input is checked; reissuing rotates it.
  perform pg_temp.expect(format($q$select public.platform_issue_carrier_secret(%L::uuid, 'bosta', %L, '', %L::uuid)$q$, gen_random_uuid(), v_h1, v_actor), 'Store not found');
  perform pg_temp.expect(format($q$select public.platform_issue_carrier_secret(%L::uuid, 'Bad Name!', %L, '', %L::uuid)$q$, v_store, v_h1, v_actor), 'Invalid carrier');
  perform pg_temp.expect(format($q$select public.platform_issue_carrier_secret(%L::uuid, 'bosta', 'not-a-hash', '', %L::uuid)$q$, v_store, v_actor), 'Invalid secret hash');
  perform pg_temp.expect(format($q$select public.platform_issue_carrier_secret(%L::uuid, 'bosta', %L, '', %L::uuid)$q$, v_store, upper(v_h1), v_actor), 'Invalid secret hash');
  v_r := public.platform_issue_carrier_secret(v_store, ' Bosta ', v_h1, 'first note', v_actor);
  v_ch := (v_r->>'id')::uuid;
  assert v_r->>'status' = 'pending_test' and (v_r->>'created')::boolean and v_r->>'carrier' = 'bosta', 'a new channel starts untested, with a lower-case carrier name';
  assert (select secret_hash from public.store_carrier_channels where id = v_ch) = v_h1 and not (v_r::text like '%' || v_h1 || '%'), 'only the hash is kept, and it is not returned';
  assert (select count(*) from public.carrier_channel_by_secret('bosta', v_h1)) = 1 and (select store_id from public.carrier_channel_by_secret('bosta', v_h1)) = v_store, 'the door finds the channel by the hash of its secret';
  assert (select count(*) from public.carrier_channel_by_secret('bosta', v_h2)) = 0 and (select count(*) from public.carrier_channel_by_secret('other', v_h1)) = 0
     and (select count(*) from public.carrier_channel_by_secret('bosta', null)) = 0 and (select count(*) from public.carrier_channel_by_secret(null, v_h1)) = 0, 'another hash, another carrier or nothing finds no channel';
  begin
    insert into public.store_carrier_channels (store_id, carrier, secret_hash) values (v_store, 'bosta', v_h3);
    raise exception 'FAIL: a second channel for the same carrier';
  exception when unique_violation then null; end;
  begin
    insert into public.store_carrier_channels (store_id, carrier, secret_hash) values (v_store, 'aramex', v_h1);
    raise exception 'FAIL: the same secret on two channels';
  exception when unique_violation then null; end;
  v_r := public.platform_issue_carrier_secret(v_store, 'bosta', v_h2, null, v_actor);
  assert (v_r->>'id')::uuid = v_ch and not (v_r->>'created')::boolean and v_r->>'status' = 'pending_test', 'issuing again rotates the same channel';
  assert (select count(*) from public.carrier_channel_by_secret('bosta', v_h1)) = 0 and (select count(*) from public.carrier_channel_by_secret('bosta', v_h2)) = 1, 'the old secret stops working at once';
  assert (select notes from public.store_carrier_channels where id = v_ch) = 'first note', 'a rotation without a note keeps the note';
  v_r := public.platform_issue_carrier_secret(v_store2, 'bosta', v_h3, '', v_actor);
  v_ch2 := (v_r->>'id')::uuid;
  assert v_ch2 <> v_ch, 'another store has its own channel for the same carrier';

  -- 2. A channel that is not verified applies nothing: the first notice is logged and alerted, and that is all.
  v_a := pg_temp.cod_order(v_u[1], v_store, a1.id, 2, 'carrier-key-0001');
  select tracking_number into v_ta from public.store_order_requests where id = v_a;
  assert (select payment_status from public.store_order_requests where id = v_a) = 'cod_selected', 'the order is a cash on delivery order, the money side is settled for shipping';
  perform pg_temp.expect(format($q$select public.platform_set_carrier_channel_state(%L::uuid, 'verify', %L::uuid)$q$, v_ch, v_actor), 'No notice from the carrier has arrived on this channel');
  v_r := public.record_carrier_event(v_ch, pg_temp.cev('t-1', v_ta, 'W-A', 21, 'handed_to_carrier'));
  assert v_r->>'outcome' = 'test_received' and not (v_r->>'applied')::boolean, 'the first notice on a channel that is not verified is the test: logged, applied to nothing';
  assert not exists (select 1 from public.store_shipments where request_id = v_a), 'a test notice creates no shipment';
  assert (select count(*) from public.carrier_notice_log where channel_id = v_ch and event_key = 't-1' and outcome = 'test_received' and request_id is null) = 1
     and (select last_event_at from public.store_carrier_channels where id = v_ch) is not null, 'the test notice is kept in the channel log, bound to no order';
  assert (select count(*) from public.notifications where type = 'carrier_channel_test' and store_id = v_store and recipient_role = 'platform_admin') = 1, 'the admin is told once';
  v_r := public.record_carrier_event(v_ch, pg_temp.cev('t-1', v_ta, 'W-A', 21, 'handed_to_carrier'));
  assert (v_r->>'duplicate')::boolean and (select count(*) from public.carrier_notice_log where channel_id = v_ch and event_key = 't-1') = 1
     and (select count(*) from public.notifications where type = 'carrier_channel_test' and store_id = v_store) = 1, 'the same notice again is a duplicate: no second log line, no second alert';
  perform pg_temp.expect(format($q$select public.platform_set_carrier_channel_state(%L::uuid, 'sideways', %L::uuid)$q$, v_ch, v_actor), 'Invalid state');
  perform pg_temp.expect(format($q$select public.platform_set_carrier_channel_state(%L::uuid, 'verify', %L::uuid)$q$, gen_random_uuid(), v_actor), 'Carrier channel not found');
  v_r := public.platform_set_carrier_channel_state(v_ch, 'verify', v_actor);
  assert v_r->>'status' = 'verified' and (v_r->>'changed')::boolean and (select verified_at from public.store_carrier_channels where id = v_ch) is not null, 'a channel that received a notice is verified';
  assert not (public.platform_set_carrier_channel_state(v_ch, 'verify', v_actor)->>'changed')::boolean, 'verifying twice changes nothing';

  -- 3. A verified channel moves the shipment, in order. The merchant gave the waybill earlier or the carrier's notice carries it.
  v_r := public.record_carrier_event(v_ch, pg_temp.cev('e-1', v_ta, 'W-A', 21, 'handed_to_carrier', '{"occurredAt":"2026-11-30T08:00:00Z"}'));
  assert v_r->>'outcome' = 'applied' and (v_r->>'applied')::boolean and v_r->>'shippingStatus' = 'handed_to_carrier' and not (v_r->>'saleProven')::boolean, 'handed to the carrier: applied, the sale is not proven';
  select * into v_s from public.store_shipments where request_id = v_a;
  assert v_s.tracking_code = 'W-A' and v_s.carrier_name = 'Bosta' and v_s.shipping_status = 'handed_to_carrier', 'the shipment carries the waybill and the carrier''s name';
  assert (select count(*) from public.store_shipment_events where request_id = v_a and source = 'carrier_webhook' and shipping_status = 'handed_to_carrier'
            and occurred_at = '2026-11-30T08:00:00Z'::timestamptz and event_key = 'carrier:' || v_ch::text || ':e-1') = 1, 'the shipping log says the carrier said so, at the carrier''s time';
  assert (select count(*) from public.carrier_notice_log where channel_id = v_ch and event_key = 'e-1' and outcome = 'applied' and request_id = v_a and state_code = 21) = 1, 'the notice log says applied, for this order';
  v_r := public.record_carrier_event(v_ch, pg_temp.cev('e-1', v_ta, 'W-A', 21, 'handed_to_carrier'));
  assert (v_r->>'duplicate')::boolean and (select count(*) from public.store_shipment_events where request_id = v_a) = 1, 'a replayed notice changes nothing';
  v_r := public.record_carrier_event(v_ch, pg_temp.cev('e-2', v_ta, 'W-A', 30, 'in_transit'));
  assert v_r->>'outcome' = 'applied' and v_r->>'shippingStatus' = 'in_transit', 'in transit';
  v_r := public.record_carrier_event(v_ch, pg_temp.cev('e-3', v_ta, 'W-A', 21, 'handed_to_carrier'));
  assert v_r->>'outcome' = 'ignored_out_of_order' and (select shipping_status from public.store_shipments where request_id = v_a) = 'in_transit', 'an old status arriving late does not move the shipment back';
  assert (select count(*) from public.carrier_notice_log where channel_id = v_ch and event_key = 'e-3' and outcome = 'ignored_out_of_order') = 1 and (select count(*) from public.store_shipment_events where request_id = v_a) = 2, 'it is logged as ignored, and is not a shipping event';
  v_r := public.record_carrier_event(v_ch, pg_temp.cev('e-4', null, 'W-A', 41, 'out_for_delivery'));
  assert v_r->>'outcome' = 'applied' and v_r->>'trackingNumber' = v_ta and v_r->>'shippingStatus' = 'out_for_delivery', 'a notice with only the waybill finds the order by the waybill this store''s shipment already carries';
  v_r := public.record_carrier_event(v_ch, pg_temp.cev('e-5', v_ta, 'W-OTHER', 41, 'out_for_delivery'));
  assert v_r->>'outcome' = 'waybill_conflict' and (select tracking_code from public.store_shipments where request_id = v_a) = 'W-A'
     and (select count(*) from public.order_discrepancies where request_id = v_a and kind = 'carrier_waybill_conflict' and status = 'open') = 1, 'another waybill for the same order is a case; the recorded waybill stays';
  assert (select detail->>'waybill' from public.order_discrepancies where request_id = v_a and kind = 'carrier_waybill_conflict') = 'W-OTHER' and (select detail->>'recorded' from public.order_discrepancies where request_id = v_a and kind = 'carrier_waybill_conflict') = 'W-A', 'the case holds both waybills';

  -- 4. What does not concern Élan is not kept; what looks like Élan's but matches nothing is a case for the admin; another store's order is not found.
  v_n := (select count(*) from public.carrier_notice_log where channel_id = v_ch);
  v_r := public.record_carrier_event(v_ch, pg_temp.cev('x-1', 'SOME-SHOP-ORDER-77', 'W-777', 30, 'in_transit'));
  assert v_r->>'outcome' = 'not_ours' and (select count(*) from public.carrier_notice_log where channel_id = v_ch) = v_n, 'a shipment of the merchant''s own business is neither stored nor alerted';
  v_r := public.record_carrier_event(v_ch, pg_temp.cev('x-2', 'W-NOREF', null, 30, 'in_transit'));
  assert v_r->>'outcome' = 'not_ours', 'neither is a notice with no reference of ours and no waybill we know';
  v_r := public.record_carrier_event(v_ch, pg_temp.cev('x-3', 'ELN-DOES-NOT-EXIST', 'W-888', 30, 'in_transit'));
  assert v_r->>'outcome' = 'unmatched_reference' and (select count(*) from public.carrier_notice_log where channel_id = v_ch and event_key = 'x-3' and outcome = 'unmatched_reference' and request_id is null) = 1
     and (select count(*) from public.notifications where type = 'carrier_unmatched' and store_id = v_store) = 1, 'a reference that looks like ours and matches nothing is logged and alerted';
  v_r := public.record_carrier_event(v_ch2, pg_temp.cev('y-1', v_ta, 'W-A', 30, 'in_transit'));
  assert v_r->>'outcome' = 'test_received' and (select shipping_status from public.store_shipments where request_id = v_a) = 'out_for_delivery', 'another store''s channel (still untested) touches nothing';
  perform public.platform_set_carrier_channel_state(v_ch2, 'verify', v_actor);
  v_r := public.record_carrier_event(v_ch2, pg_temp.cev('y-2', v_ta, 'W-A', 45, 'delivered', '{"delivered":true}'));
  assert v_r->>'outcome' = 'unmatched_reference' and (select shipping_status from public.store_shipments where request_id = v_a) = 'out_for_delivery'
     and (select sale_proven_at from public.store_order_requests where id = v_a) is null, 'a verified channel of another store cannot move this store''s order';

  -- 5. The sale is proven by the carrier's confirmed delivery alone. The merchant cannot report the carrier's statuses at all.
  perform pg_temp.expect(format($q$select public.record_shipment_event(%L::uuid, %L::jsonb)$q$, v_store, jsonb_build_object('trackingNumber', v_ta, 'eventId', 'm-1', 'status', 'delivered', 'carrier', 'Bosta', 'trackingCode', 'W-A')),
                         'Only the carrier reports this shipping status');
  perform pg_temp.expect(format($q$select public.record_shipment_event(%L::uuid, %L::jsonb)$q$, v_store, jsonb_build_object('trackingNumber', v_ta, 'eventId', 'm-2', 'status', 'in_transit')), 'Only the carrier reports this shipping status');
  perform pg_temp.expect(format($q$select public.record_shipment_event(%L::uuid, %L::jsonb)$q$, v_store, jsonb_build_object('trackingNumber', v_ta, 'eventId', 'm-3', 'status', 'out_for_delivery')), 'Only the carrier reports this shipping status');
  perform pg_temp.expect(format($q$select public.record_shipment_event(%L::uuid, %L::jsonb)$q$, v_store, jsonb_build_object('trackingNumber', v_ta, 'eventId', 'm-4', 'status', 'returned')), 'Only the carrier reports this shipping status');
  assert (select shipping_status from public.store_shipments where request_id = v_a) = 'out_for_delivery' and (select sale_proven_at from public.store_order_requests where id = v_a) is null, 'the refused events changed nothing';
  v_r := public.record_shipment_event(v_store, jsonb_build_object('trackingNumber', v_ta, 'eventId', 'm-5', 'status', 'delayed', 'note', 'holiday'));
  assert v_r->>'shippingStatus' = 'delayed' and (select count(*) from public.store_shipment_events where request_id = v_a and event_key = v_store::text || ':m-5' and source = 'merchant_api' and shipping_status = 'delayed') = 1, 'the merchant may still report a delay, and the log says it was the merchant';
  v_r := public.record_carrier_event(v_ch, pg_temp.cev('e-6', v_ta, 'W-A', 45, 'delivered', '{"occurredAt":"2026-11-30T12:00:00Z","delivered":false}'));
  assert v_r->>'outcome' = 'applied' and v_r->>'shippingStatus' = 'delivered' and not (v_r->>'saleProven')::boolean, 'delivered but not confirmed: the status moves, the sale is not proven';
  assert (select sale_proven_at from public.store_order_requests where id = v_a) is null and (select delivery_verified_at from public.store_shipments where request_id = v_a) is null, 'no proof, no return window yet';
  assert (select count(*) from public.order_discrepancies where request_id = v_a and kind = 'delivery_unconfirmed' and status = 'open') = 1
     and (select count(*) from public.order_discrepancies where request_id = v_a and kind = 'cod_amount_missing' and status = 'open') = 1, 'an unconfirmed delivery and the missing collected amount are both cases';
  v_r := public.record_carrier_event(v_ch, pg_temp.cev('e-7', v_ta, 'W-A', 45, 'delivered', '{"occurredAt":"2026-11-30T12:05:00Z","delivered":true,"codAmount":"240.00"}'));
  assert v_r->>'outcome' = 'applied' and (v_r->>'saleProven')::boolean, 'the carrier confirms the delivery: the sale is proven';
  select * into v_o from public.store_order_requests where id = v_a;
  select * into v_s from public.store_shipments where request_id = v_a;
  assert v_o.sale_proven_at = '2026-11-30T12:05:00Z'::timestamptz and v_s.delivered_at = '2026-11-30T12:05:00Z'::timestamptz, 'the proof time is the carrier''s own time of the confirmed delivery';
  assert v_s.delivery_verified_at is not null and v_s.delivery_verification_source = 'carrier_api' and v_s.delivery_verification_reference like 'carrier:%', 'verified by the carrier''s notice, which the reference names';
  assert (select delivery_proven from public.carrier_notice_log where channel_id = v_ch and event_key = 'e-7') and not (select delivery_proven from public.carrier_notice_log where channel_id = v_ch and event_key = 'e-6'), 'the notice log says which notice proved the sale';
  assert (select count(*) from public.order_discrepancies where request_id = v_a and kind in ('cod_amount_mismatch')) = 0, 'the collected amount matches the order: no mismatch';
  v_r := public.record_carrier_event(v_ch, pg_temp.cev('e-8', v_ta, 'W-A', 46, 'returned', '{"occurredAt":"2026-12-02T10:00:00Z"}'));
  assert v_r->>'outcome' = 'return_proven' and (select shipping_status from public.store_shipments where request_id = v_a) = 'delivered', 'a delivered shipment stays delivered; a whole parcel the carrier says came back is a proven return (stage 4), not a state change';
  assert (select count(*) from public.store_order_item_adjustments where request_id = v_a and reason = 'carrier_return' and status = 'completed') >= 1, 'the returned lines are recorded for the commission';
  v_r := public.record_carrier_event(v_ch, pg_temp.cev('e-8b', v_ta, 'W-A', 46, 'returned', '{"occurredAt":"2026-12-02T10:05:00Z"}'));
  assert v_r->>'outcome' = 'return_proven' and (select count(*) from public.store_order_item_adjustments where request_id = v_a and reason = 'carrier_return') = (select count(*) from public.store_order_request_items where request_id = v_a), 'the same return said twice changes nothing more: one completed return per line';
  v_r := public.record_carrier_event(v_ch, pg_temp.cev('e-9', v_ta, 'W-A', 45, 'delivered', '{"occurredAt":"2026-12-01T12:00:00Z","delivered":true,"codAmount":"240.00"}'));
  assert (select sale_proven_at from public.store_order_requests where id = v_a) = '2026-11-30T12:05:00Z'::timestamptz, 'a second confirmation never moves the proof';

  -- 6. A clean delivery, and one whose collected amount differs from the order.
  v_c := pg_temp.cod_order(v_u[2], v_store, a1.id, 1, 'carrier-key-0003');
  select tracking_number into v_tc from public.store_order_requests where id = v_c;
  v_r := public.record_carrier_event(v_ch, pg_temp.cev('c-1', v_tc, 'W-C', 21, 'handed_to_carrier'));
  v_r := public.record_carrier_event(v_ch, pg_temp.cev('c-2', v_tc, 'W-C', 45, 'delivered', '{"delivered":true,"codAmount":"120.00"}'));
  assert (v_r->>'saleProven')::boolean and not exists (select 1 from public.order_discrepancies where request_id = v_c), 'a clean delivery opens no case';
  v_d := pg_temp.cod_order(v_u[3], v_store, a1.id, 1, 'carrier-key-0004');
  select tracking_number into v_td from public.store_order_requests where id = v_d;
  v_r := public.record_carrier_event(v_ch, pg_temp.cev('d-1', v_td, 'W-D', 21, 'handed_to_carrier'));
  v_r := public.record_carrier_event(v_ch, pg_temp.cev('d-2', v_td, 'W-D', 45, 'delivered', '{"delivered":true,"codAmount":"150.00"}'));
  assert (v_r->>'saleProven')::boolean, 'the delivery proves the sale whatever was collected';
  select * into v_row from public.order_discrepancies where request_id = v_d and kind = 'cod_amount_mismatch';
  assert v_row.id is not null and (v_row.detail->>'expected')::numeric = 120.00 and (v_row.detail->>'collected')::numeric = 150.00 and v_row.status = 'open', 'the amount that differs is a case holding both amounts';
  assert exists (select 1 from public.notifications where request_id = v_d and recipient_role = 'platform_admin' and type = 'order_discrepancy'), 'the admin is told';

  -- 7. An order paid by the provider (not cash on delivery) is delivered without any collected amount.
  v_e := pg_temp.approved(v_u[4], v_store, a1.id, 1, 'carrier-key-0005');
  select tracking_number into v_te from public.store_order_requests where id = v_e;
  insert into public.store_payment_channels (store_id, provider, verification_key) values (v_store, 'testpay', 'fake-verification-key-0000') returning id into v_pch;
  v_r := public.record_channel_event(v_pch, jsonb_build_object('trackingNumber', v_te, 'eventId', 'p-test', 'eventType', 'payment.succeeded', 'providerTransactionId', 'TXN-TEST', 'amount', '120.00', 'currency', 'EGP', 'paymentMethod', 'card'));
  assert v_r->>'outcome' = 'test_received', 'the payment channel needs its own test first';
  perform public.verify_payment_channel(v_pch);
  v_r := public.record_channel_event(v_pch, jsonb_build_object('trackingNumber', v_te, 'eventId', 'p-1', 'eventType', 'payment.succeeded', 'providerTransactionId', 'TXN-E1', 'amount', '120.00', 'currency', 'EGP', 'paymentMethod', 'card'));
  assert (select payment_status from public.store_order_requests where id = v_e) = 'paid', 'paid by the provider''s own notice';
  v_r := public.record_carrier_event(v_ch, pg_temp.cev('f-1', v_te, 'W-E', 21, 'handed_to_carrier'));
  v_r := public.record_carrier_event(v_ch, pg_temp.cev('f-2', v_te, 'W-E', 45, 'delivered', '{"delivered":true}'));
  assert (v_r->>'saleProven')::boolean and not exists (select 1 from public.order_discrepancies where request_id = v_e), 'a paid order delivered: the sale is proven and there is no amount to compare';

  -- 8. What cannot be applied is a case, and the order does not change: cancelled, rejected, and unpaid orders.
  v_f := pg_temp.approved(v_u[5], v_store, a1.id, 1, 'carrier-key-0006');
  select tracking_number into v_tf from public.store_order_requests where id = v_f;
  v_r := public.record_carrier_event(v_ch, pg_temp.cev('g-1', v_tf, 'W-F', 21, 'handed_to_carrier'));
  assert v_r->>'outcome' = 'state_rejected' and not exists (select 1 from public.store_shipments where request_id = v_f)
     and (select count(*) from public.order_discrepancies where request_id = v_f and kind = 'carrier_unpaid' and status = 'open') = 1, 'a carrier notice for an order nobody paid or chose cash for is a case, and creates no shipment';
  v_g := (pg_temp.place(v_u[6], v_store, a1.id, 1, 'carrier-key-0007')->>'id')::uuid;
  select tracking_number into v_tg from public.store_order_requests where id = v_g;
  perform public.merchant_review_order(v_store, jsonb_build_object('trackingNumber', v_tg, 'decision', 'reject', 'reason', 'out of stock', 'eventId', 'rej-g'));
  v_r := public.record_carrier_event(v_ch, pg_temp.cev('h-1', v_tg, 'W-G', 21, 'handed_to_carrier'));
  assert v_r->>'outcome' = 'state_rejected' and not exists (select 1 from public.store_shipments where request_id = v_g)
     and (select count(*) from public.order_discrepancies where request_id = v_g and kind = 'carrier_after_cancel' and status = 'open') = 1, 'a carrier notice for a rejected order is a case, and creates no shipment';
  assert (select status from public.store_order_requests where id = v_g) = 'store_rejected', 'the rejected order stays rejected';

  -- 9. A notice with no status (lost, damaged, on hold) changes no shipment; lost and damaged tell the admin.
  v_h := pg_temp.cod_order(v_u[7], v_store, a1.id, 1, 'carrier-key-0008');
  select tracking_number into v_th from public.store_order_requests where id = v_h;
  v_r := public.record_carrier_event(v_ch, pg_temp.cev('i-1', v_th, 'W-H', 30, 'in_transit'));
  v_r := public.record_carrier_event(v_ch, pg_temp.cev('i-2', v_th, 'W-H', 100, null, '{"alert":"lost"}'));
  assert v_r->>'outcome' = 'logged_only' and (select shipping_status from public.store_shipments where request_id = v_h) = 'in_transit'
     and (select count(*) from public.notifications where request_id = v_h and type = 'carrier_exception' and recipient_role = 'platform_admin') = 1, 'a lost shipment is logged and alerted, and moves nothing';
  v_r := public.record_carrier_event(v_ch, pg_temp.cev('i-3', v_th, 'W-H', 105, null));
  assert v_r->>'outcome' = 'logged_only' and (select count(*) from public.notifications where request_id = v_h and type = 'carrier_exception') = 1, 'a notice with no status and no alert is only logged';
  v_r := public.record_carrier_event(v_ch, pg_temp.cev('i-4', v_th, 'W-H', 46, 'returned'));
  assert v_r->>'outcome' = 'applied' and v_r->>'shippingStatus' = 'returned' and not (v_r->>'saleProven')::boolean and (select sale_proven_at from public.store_order_requests where id = v_h) is null, 'returned to the merchant: no proof of sale';

  -- 10. Only a carrier reference proves a delivery: the function itself refuses anything else, whoever calls it.
  v_i := pg_temp.cod_order(v_u[8], v_store, a1.id, 1, 'carrier-key-0009');
  insert into public.store_shipments (request_id, store_id, carrier_name, tracking_code, shipping_status, delivered_at) select v_i, v_store, 'Aramex', 'W-I', 'delivered', now();
  select tracking_number into v_ti from public.store_order_requests where id = v_i;
  perform private.apply_delivery_proof(v_i, null);
  perform private.apply_delivery_proof(v_i, 'event:m:1');
  perform private.apply_delivery_proof(v_i, 'notice:abc');
  assert (select sale_proven_at from public.store_order_requests where id = v_i) is null and (select delivery_verified_at from public.store_shipments where request_id = v_i) is null,
         'neither the merchant''s event nor the merchant''s notice nor an empty reference proves a delivery';
  perform private.apply_delivery_proof(v_i, 'carrier:x:y');
  assert (select sale_proven_at from public.store_order_requests where id = v_i) is not null and (select delivery_verification_reference from public.store_shipments where request_id = v_i) = 'carrier:x:y', 'a carrier reference does';

  -- 11. The merchant's notice (stage 3 will reshape it) may mark a shipment delivered, but only the carrier's word proves it.
  v_j := pg_temp.cod_order(v_u[9], v_store, a1.id, 1, 'carrier-key-0010');
  select tracking_number into v_tj from public.store_order_requests where id = v_j;
  insert into public.store_shipments (request_id, store_id, carrier_name, tracking_code, shipping_status, delivered_at) values (v_j, v_store, 'Bosta', 'W-J', 'delivered', '2026-11-29T10:00:00Z');
  v_r := public.record_carrier_event(v_ch, pg_temp.cev('j-1', v_tj, 'W-J', 45, 'delivered', '{"occurredAt":"2026-11-29T15:00:00Z","delivered":true,"codAmount":"120.00"}'));
  assert v_r->>'outcome' = 'applied' and (v_r->>'saleProven')::boolean, 'a shipment already marked delivered by the merchant is still proven by the carrier';
  assert (select sale_proven_at from public.store_order_requests where id = v_j) = '2026-11-29T15:00:00Z'::timestamptz, 'at the carrier''s time, not the merchant''s';

  -- 12. Input checks.
  perform pg_temp.expect(format($q$select public.record_carrier_event(%L::uuid, %L::jsonb)$q$, v_ch, '{"reference":"ELN-1"}'), 'Invalid event key');
  perform pg_temp.expect(format($q$select public.record_carrier_event(%L::uuid, %L::jsonb)$q$, v_ch, '{"eventKey":"z-1","stateCode":"abc"}'), 'Invalid state code');
  perform pg_temp.expect(format($q$select public.record_carrier_event(%L::uuid, %L::jsonb)$q$, v_ch, '{"eventKey":"z-2","codAmount":"12.345"}'), 'Invalid amount');
  perform pg_temp.expect(format($q$select public.record_carrier_event(%L::uuid, %L::jsonb)$q$, v_ch, '{"eventKey":"z-3","codAmount":"-5"}'), 'Invalid amount');
  perform pg_temp.expect(format($q$select public.record_carrier_event(%L::uuid, %L::jsonb)$q$, v_ch, jsonb_build_object('eventKey', repeat('k', 301))), 'Invalid event key');
  perform pg_temp.expect(format($q$select public.record_carrier_event(%L::uuid, %L::jsonb)$q$, gen_random_uuid(), '{"eventKey":"z-4"}'), 'Carrier channel not found');
  v_r := public.record_carrier_event(v_ch, pg_temp.cev('z-5', v_th, 'W-H', 45, 'sideways-status'));
  assert v_r->>'outcome' = 'logged_only', 'a status the database does not know is only logged';

  -- 13. Disabling stops a channel at once; a disabled channel is not found by its secret, and reissuing its secret starts it again from the test.
  v_r := public.platform_set_carrier_channel_state(v_ch2, 'disable', v_actor);
  assert v_r->>'status' = 'disabled' and (v_r->>'changed')::boolean and (select count(*) from public.carrier_channel_by_secret('bosta', v_h3)) = 0, 'a disabled channel is not found by its secret';
  perform pg_temp.expect(format($q$select public.record_carrier_event(%L::uuid, %L::jsonb)$q$, v_ch2, '{"eventKey":"z-6"}'), 'Carrier channel not found');
  perform pg_temp.expect(format($q$select public.platform_set_carrier_channel_state(%L::uuid, 'verify', %L::uuid)$q$, v_ch2, v_actor), 'Carrier channel not found');
  v_r := public.platform_issue_carrier_secret(v_store2, 'bosta', v_hx, '', v_actor);
  assert v_r->>'status' = 'pending_test' and (select verified_at from public.store_carrier_channels where id = v_ch2) is null and (select count(*) from public.carrier_channel_by_secret('bosta', v_hx)) = 1, 'a fresh secret on a disabled channel starts it again, untested';

  -- 14. The audit names the actor, and no secret hash is in it.
  select count(*) into v_n from public.platform_audit_log where target_type = 'carrier_channel' and target_id in (v_ch, v_ch2) and action in ('carrier_channel_secret_issued', 'carrier_channel_verified', 'carrier_channel_disabled');
  assert v_n >= 6, 'every issue, verification and disabling is in the audit: ' || v_n;
  assert not exists (select 1 from public.platform_audit_log where target_type = 'carrier_channel' and details::text ~ '[0-9a-f]{64}'), 'no secret hash in the audit';
  assert exists (select 1 from public.platform_audit_log where target_id = v_ch and action = 'carrier_channel_verified' and actor_id = v_actor), 'the audit names the actor';

  -- 15. The shipping log and the notice log stay what they are: append-only evidence, still unreachable for a browser token.
  begin
    update public.store_shipment_events set note = 'x' where request_id = v_a;
    raise exception 'FAIL: the shipping log changed';
  exception when raise_exception then
    assert sqlerrm like 'This record is append-only%', 'the shipping log is append-only: ' || sqlerrm;
  end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_u[1], 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_u[1]::text, true);
  execute 'set local role authenticated';
  begin
    execute 'select count(*) from public.carrier_notice_log';
    raise exception 'FAIL: a customer read the carrier log directly';
  exception when insufficient_privilege then null; end;
  begin
    execute 'select count(*) from public.store_carrier_channels';
    raise exception 'FAIL: a customer read the carrier channels directly';
  exception when insufficient_privilege then null; end;
  execute 'reset role';
  perform set_config('request.jwt.claims', '{}', true);
  perform set_config('request.jwt.claim.sub', '', true);

  raise exception 'ALL CHECKS PASSED';
end $$;

rollback;
