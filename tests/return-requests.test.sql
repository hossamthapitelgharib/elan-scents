-- Real-database test for supabase/migrations/20261223193854_stage4_return_requests.sql (the customer's return request, owner 21-22 December 2026) and for
-- supabase/migrations/<version>_stage4_return_response_deadline.sql (the merchant's three days to answer, owner 26 December 2026).
-- Run AFTER the migrations (or with their text first, in the same transaction), as the project owner. Everything is rolled back; nothing is left in Supabase.
-- Synthetic users only (@example.invalid); the store's integration row, the payment channel and the orders live and die inside the transaction.
-- (An assert never mixes a call that changes something with a subselect that reads it: Postgres evaluates the subselect first. Inside one transaction now() does not move,
-- so the clock is moved by changing the dates the rows carry.)
-- Order of the story: structure and grants; seven orders; what may be asked and what is refused; the number (its own counters, never the tracking number's); two requests on one
-- order (a chosen product, then the rest); the claim waits while they are open; the send to the merchant and its retry; the merchant's notices (accept, reject with a reason, complete)
-- and the commission that leaves the claim; the e-mail of a refusal; the two things the admin must hear (undelivered for a day, accepted and not completed for three days); the
-- platform's own claim waiting for the return window and for an open return; a return completed after a claim; the merchant's three days (the clock, the send twice a day, the
-- freeze of a silent store, the freeze lifted by the answer and only that one, the e-mail of an acceptance).
begin;

select public.platform_set_bank_account('Test Bank', 'Test Holder', '0000-0000-TEST', null, null, null, null, null); -- the platform bank account (synthetic): a claim cannot be issued without one

create function pg_temp.place2(p_user uuid, p_store uuid, p1 uuid, q1 integer, p2 uuid, q2 integer, p_key text) returns jsonb language plpgsql as $f$
declare v_sub numeric;
begin
  delete from public.cart_items where user_id = p_user;
  insert into public.cart_items (user_id, store_product_id, quantity) values (p_user, p1, q1);
  if p2 is not null then insert into public.cart_items (user_id, store_product_id, quantity) values (p_user, p2, q2); end if;
  select sum(price * case id when p1 then q1 else q2 end) into v_sub from public.store_products where id in (p1, coalesce(p2, p1));
  return public.place_store_order_server(jsonb_build_object('storeId', p_store, 'idempotencyKey', p_key, 'expectedSubtotal', v_sub), p_user);
end $f$;

-- A paid order (one or two products). p_days_ago null: no shipment at all; otherwise the parcel reached the customer that many days ago and, when p_proof, the CARRIER proved it.
create function pg_temp.order2(p_user uuid, p_store uuid, p1 uuid, q1 integer, p2 uuid, q2 integer, p_key text, p_days_ago integer, p_proof boolean) returns uuid language plpgsql as $f$
declare v_res jsonb; v_id uuid; v_trk text; v_sub numeric;
begin
  v_res := pg_temp.place2(p_user, p_store, p1, q1, p2, q2, p_key);
  v_id := (v_res->>'id')::uuid;
  select tracking_number, subtotal into v_trk, v_sub from public.store_order_requests where id = v_id;
  perform public.merchant_review_order(p_store, jsonb_build_object('trackingNumber', v_trk, 'decision', 'approve', 'paymentWindowUrl', 'https://pay.example.invalid/s/' || p_key));
  perform public.record_payment_event(p_store, jsonb_build_object('trackingNumber', v_trk, 'eventId', 'pay-' || p_key, 'eventType', 'payment.succeeded',
    'providerTransactionId', 'TX-' || p_key, 'paymentReference', 'REF-' || p_key, 'paymentMethod', 'card', 'amount', v_sub, 'currency', 'EGP', 'provider', 'testpay'));
  if p_days_ago is not null then
    insert into public.store_shipments (request_id, store_id, carrier_name, tracking_code, shipping_status) values (v_id, p_store, 'Aramex', 'WB-' || v_trk, 'in_transit');
    update public.store_shipments set shipping_status = 'delivered', delivered_at = now() - make_interval(days => p_days_ago) where request_id = v_id;
    if p_proof then perform private.apply_delivery_proof(v_id, 'carrier:' || p_key); end if;
  end if;
  return v_id;
end $f$;

create function pg_temp.expect(p_sql text, p_msg text) returns void language plpgsql as $f$
begin
  begin
    execute p_sql;
  exception when others then
    if position(p_msg in sqlerrm) > 0 then return; end if;
    raise exception 'expected an error containing "%" but got "%"', p_msg, sqlerrm;
  end;
  raise exception 'expected an error containing "%" but the statement succeeded', p_msg;
end $f$;

-- The merchant's notice, the way the Worker hands it to the database (event id fresh each time).
create function pg_temp.notice(p_store uuid, p_tracking text, p_return text, p_decision text, p_reason text, p_event text) returns jsonb language sql as $f$
  select public.merchant_return_decision(p_store, jsonb_strip_nulls(jsonb_build_object('trackingNumber', p_tracking, 'returnNumber', p_return, 'decision', p_decision, 'reason', p_reason, 'eventId', p_event)))
$f$;

do $$
declare
  v_u uuid[] := array[]::uuid[];
  v_store uuid; v_other uuid; a1 public.store_products; a2 public.store_products; v_code text; v_rate numeric; v_today text := to_char(now() at time zone 'Africa/Cairo', 'YYYYMMDD');
  v_x uuid; v_o uuid; v_un uuid; v_nopr uuid; v_e uuid; v_w uuid; v_m uuid;
  t_x text; t_e text; t_w text; t_m text; n1 text; n2 text; r1 jsonb; r2 jsonb; r3 jsonb; rn1 text; rn2 text; v_res jsonb; v_out jsonb; v_el jsonb; v_cust integer;
  v_orders_before bigint; v_orders_after bigint; v_pl_before bigint; v_st_before bigint; v_row public.order_return_requests;
  c_before numeric; c_after numeric; v_claim public.commission_claims; v_n integer; m_ids uuid[] := array[]::uuid[]; v_ret jsonb; v_id uuid; v_k integer; v_slot text; v_sends integer; rm3 text; rm4 text;
begin
  select sp.store_id into v_store from public.store_products sp join public.stores s on s.id = sp.store_id
   where s.status = 'active' group by sp.store_id order by sp.store_id limit 1;
  assert v_store is not null, 'an active store with products exists to test with';
  select id into v_other from public.stores where id <> v_store order by id limit 1;
  assert v_other is not null, 'a second store exists (for the refusals of another store''s notice)';
  select * into a1 from public.store_products where store_id = v_store order by id limit 1;
  select * into a2 from public.store_products where store_id = v_store and id <> a1.id order by id limit 1;
  assert a2.id is not null, 'the store has two products';
  update public.store_products set is_available = true, stock_quantity = 100, price = 120.00 where id = a1.id;
  update public.store_products set is_available = true, stock_quantity = 100, price = 150.00 where id = a2.id;
  perform public.platform_set_store_commercial_terms(v_store, 14, null);
  update public.stores set order_code = 'RETTEST' where id = v_store and order_code is null;
  select order_code into v_code from public.stores where id = v_store;
  for i in 1 .. 7 loop
    v_u := v_u || ('b0000000-0000-4000-8000-0000000001' || lpad(to_hex(192 + i), 2, '0'))::uuid;
    insert into auth.users (id, aud, role, email, email_confirmed_at, raw_user_meta_data)
    values (v_u[i], 'authenticated', 'authenticated', 'return-' || i || '@example.invalid', now(), '{"full_name":"Return Test"}'::jsonb);
    insert into public.customer_details (user_id, full_name, phone, governorate, city, address, building_no, ship_same)
    values (v_u[i], 'احمد محمد علي حسن', '01012345678', 'القاهرة', 'القاهرة', 'شارع التحرير', '5', true);
  end loop;
  insert into public.store_integrations (store_id, enabled, base_url, cart_url, api_base_url, catalog_endpoint, api_key, webhook_secret, notes, order_endpoint, payment_hosts)
  values (v_store, true, 'https://merchant.example.invalid', 'https://merchant.example.invalid/cart', 'https://merchant.example.invalid/api',
          '/catalog', 'fake-api-key-for-test', 'fake-webhook-secret-for-test-0000000000', '', 'https://merchant.example.invalid/elan/orders', array['pay.example.invalid']);
  insert into public.store_payment_channels (store_id, provider, verification_key, status, verified_at) values (v_store, 'testpay', 'fake-verification-key-0000', 'verified', now());

  -- 0. Structure and grants: the three tables and every function of the return flow are the server's.
  assert (select bool_and(relrowsecurity) from pg_class where oid in ('public.order_return_requests'::regclass, 'public.order_return_request_lines'::regclass, 'public.order_return_events'::regclass)), 'row level security is on for the three tables';
  assert not exists (select 1 from unnest(array['order_return_requests', 'order_return_request_lines', 'order_return_events']) t, unnest(array['anon', 'authenticated']) r,
                            unnest(array['select', 'insert', 'update', 'delete', 'truncate']) p where has_table_privilege(r, 'public.' || t, p)), 'no browser token reads or writes them';
  assert (select bool_and(has_table_privilege('service_role', 'public.' || t, 'select')) from unnest(array['order_return_requests', 'order_return_request_lines', 'order_return_events']) t)
     and not exists (select 1 from unnest(array['order_return_requests', 'order_return_request_lines', 'order_return_events']) t, unnest(array['insert', 'update', 'delete', 'truncate']) p
                      where has_table_privilege('service_role', 'public.' || t, p)), 'the server reads them, and only the database functions write';
  assert not exists (select 1 from unnest(array['public.customer_return_options(uuid, uuid)', 'public.request_order_return(uuid, uuid, text, jsonb, text, text)', 'public.merchant_return_decision(uuid, jsonb)',
                                                 'public.claim_return_request_sends(integer)', 'public.finish_return_request_send(uuid, integer, jsonb)', 'public.claim_return_rejection_mails(integer)',
                                                 'public.note_return_rejection_mail(uuid, boolean)', 'public.claim_return_acceptance_mails(integer)', 'public.note_return_acceptance_mail(uuid, boolean)', 'private.lift_return_freeze(uuid, text)',
                                                 'private.return_response_window()', 'private.allocate_return_number(uuid, uuid)', 'private.return_remaining(uuid)', 'private.return_eligibility(uuid)',
                                                 'private.claim_deferral(uuid)', 'private.order_blocks_claim(uuid)']) f,
                            unnest(array['anon', 'authenticated']) r where has_function_privilege(r, f::regprocedure, 'execute')), 'no browser token runs any of them';
  assert has_function_privilege('service_role', 'public.request_order_return(uuid, uuid, text, jsonb, text, text)', 'execute')
     and has_function_privilege('service_role', 'public.merchant_return_decision(uuid, jsonb)', 'execute')
     and has_function_privilege('service_role', 'public.claim_return_request_sends(integer)', 'execute'), 'the Worker (service role) runs them';

  -- 1. Seven paid orders. X: two products, delivered 5 days ago and proved by the carrier (the window of 14 days is open). O: delivered 20 days ago (window over).
  -- U: paid, never shipped. N: delivered but not proved by the carrier. E: delivered 5 days ago, its second notice will not come. W: delivered 5 days ago (a return completed after a claim).
  -- M: six units of one product, delivered 5 days ago (the cap on open requests, the admin's two alerts).
  v_x := pg_temp.order2(v_u[1], v_store, a1.id, 2, a2.id, 1, 'ret-key-0001', 5, true);
  v_o := pg_temp.order2(v_u[2], v_store, a1.id, 1, null, 0, 'ret-key-0002', 20, true);
  v_un := pg_temp.order2(v_u[3], v_store, a1.id, 1, null, 0, 'ret-key-0003', null, false);
  v_nopr := pg_temp.order2(v_u[4], v_store, a1.id, 1, null, 0, 'ret-key-0004', 5, false);
  v_e := pg_temp.order2(v_u[5], v_store, a1.id, 2, null, 0, 'ret-key-0005', 5, true);
  v_w := pg_temp.order2(v_u[6], v_store, a1.id, 2, null, 0, 'ret-key-0006', 5, true);
  v_m := pg_temp.order2(v_u[7], v_store, a1.id, 6, null, 0, 'ret-key-0007', 5, true);
  select tracking_number, commission_rate into t_x, v_rate from public.store_order_requests where id = v_x;
  select tracking_number into t_e from public.store_order_requests where id = v_e;
  select tracking_number into t_w from public.store_order_requests where id = v_w;
  select tracking_number into t_m from public.store_order_requests where id = v_m;
  select i.platform_order_number into n1 from public.store_order_request_items i where i.request_id = v_x and i.store_product_id = a1.id;
  select i.platform_order_number into n2 from public.store_order_request_items i where i.request_id = v_x and i.store_product_id = a2.id;
  assert n1 = t_x || '-1' or n1 = t_x || '-2', 'a product number is the tracking number plus a line number';
  assert v_rate is not null and v_rate > 0, 'the order froze a commission rate';
  select customer_number into v_cust from public.profiles where id = v_u[1];

  -- 2. What may be asked: the customer of a delivered order, inside the window, before any claim. The window is the store's own, counted from the carrier's delivery.
  v_res := public.customer_return_options(v_x, v_u[1]);
  assert (v_res ->> 'eligible')::boolean and v_res ->> 'trackingNumber' = t_x and jsonb_array_length(v_res -> 'lines') = 2 and v_res ->> 'reason' is null, 'the order may be returned';
  assert (select (e ->> 'orderedQuantity')::integer = 2 and (e ->> 'availableQuantity')::integer = 2 from jsonb_array_elements(v_res -> 'lines') e where e ->> 'platformOrderNumber' = n1), 'the product numbers and what is available are told';
  assert (v_res ->> 'deadline')::timestamptz > now() + interval '8 days' and (v_res ->> 'deadline')::timestamptz < now() + interval '10 days', 'the window ends 14 days after the delivery';
  perform pg_temp.expect(format($q$select public.customer_return_options(%L, %L)$q$, v_x, v_u[2]), 'Order not found');
  perform pg_temp.expect(format($q$select public.request_order_return(%L, %L, 'whole_order', null, null, null)$q$, v_x, v_u[2]), 'Order not found');
  assert public.customer_return_options(v_un, v_u[3]) ->> 'reason' = 'not_delivered' and public.customer_return_options(v_nopr, v_u[4]) ->> 'reason' = 'not_delivered', 'no shipment, or a delivery the carrier did not prove: not yet';
  assert public.customer_return_options(v_o, v_u[2]) ->> 'reason' = 'window_ended' and not (public.customer_return_options(v_o, v_u[2]) ->> 'eligible')::boolean, 'a window that ended: no';
  perform pg_temp.expect(format($q$select public.request_order_return(%L, %L, 'whole_order', null, null, null)$q$, v_un, v_u[3]), 'Order is not delivered yet');
  perform pg_temp.expect(format($q$select public.request_order_return(%L, %L, 'whole_order', null, null, null)$q$, v_nopr, v_u[4]), 'Order is not delivered yet');
  perform pg_temp.expect(format($q$select public.request_order_return(%L, %L, 'whole_order', null, null, null)$q$, v_o, v_u[2]), 'Return window has ended');
  perform pg_temp.expect(format($q$select public.request_order_return(%L, %L, 'everything', null, null, null)$q$, v_x, v_u[1]), 'Invalid return scope');
  perform pg_temp.expect(format($q$select public.request_order_return(%L, %L, 'whole_order', null, %L, null)$q$, v_x, v_u[1], repeat('a', 501)), 'Reason is too long');
  perform pg_temp.expect(format($q$select public.request_order_return(%L, %L, 'whole_order', null, null, 'short')$q$, v_x, v_u[1]), 'Invalid retry key');
  perform pg_temp.expect(format($q$select public.request_order_return(%L, %L, 'items', null, null, null)$q$, v_x, v_u[1]), 'Invalid return lines');
  perform pg_temp.expect(format($q$select public.request_order_return(%L, %L, 'items', '[]'::jsonb, null, null)$q$, v_x, v_u[1]), 'Invalid return lines');
  perform pg_temp.expect(format($q$select public.request_order_return(%L, %L, 'items', '[{"platformOrderNumber":"NOPE-1","quantity":1}]'::jsonb, null, null)$q$, v_x, v_u[1]), 'Invalid return lines');
  perform pg_temp.expect(format($q$select public.request_order_return(%L, %L, 'items', jsonb_build_array(jsonb_build_object('platformOrderNumber', %L, 'quantity', 0)), null, null)$q$, v_x, v_u[1], n1), 'Invalid return lines');
  perform pg_temp.expect(format($q$select public.request_order_return(%L, %L, 'items', jsonb_build_array(jsonb_build_object('platformOrderNumber', %L, 'quantity', 1), jsonb_build_object('platformOrderNumber', %L, 'quantity', 1)), null, null)$q$, v_x, v_u[1], n1, n1), 'Invalid return lines');
  perform pg_temp.expect(format($q$select public.request_order_return(%L, %L, 'items', jsonb_build_array(jsonb_build_object('platformOrderNumber', %L, 'quantity', 3)), null, null)$q$, v_x, v_u[1], n1), 'exceeds what is left');
  assert not exists (select 1 from public.order_return_requests where request_id = v_x), 'nothing was written by a refused request';

  -- 3. The first request: chosen products. It carries its own number (RET, never the tracking number's), the original order's tracking number and the product numbers.
  select last_value into v_orders_before from private.number_sequences where name = 'orders';
  r1 := public.request_order_return(v_x, v_u[1], 'items', jsonb_build_array(jsonb_build_object('platformOrderNumber', n1, 'quantity', 1)), 'المنتج لا يناسبني', 'ret-idem-0001');
  rn1 := r1 ->> 'returnNumber';
  assert not (r1 ->> 'duplicate')::boolean and r1 ->> 'trackingNumber' = t_x and r1 ->> 'scope' = 'items' and r1 ->> 'status' = 'requested', 'the answer names the order, the scope and the status';
  assert jsonb_array_length(r1 -> 'lines') = 1 and r1 -> 'lines' -> 0 ->> 'platformOrderNumber' = n1 and (r1 -> 'lines' -> 0 ->> 'quantity')::integer = 1, 'and the product number with its quantity';
  assert rn1 ~ ('^' || v_cust || '-' || v_today || '-RET-' || v_code || '-[0-9]{6,}-[0-9]{4,}$'), 'the number is <customer>-<day>-RET-<store code>-<platform seq>-<store seq>: ' || rn1;
  assert position('-ELAN-' in rn1) = 0 and rn1 <> t_x, 'it is never the tracking number''s shape, so a carrier reference can not be taken for it';
  select * into v_row from public.order_return_requests where return_number = rn1;
  assert v_row.platform_return_seq = split_part(rn1, '-', 5)::bigint and v_row.store_return_seq = split_part(rn1, '-', 6)::bigint and v_row.status = 'requested' and v_row.customer_reason = 'المنتج لا يناسبني'
     and v_row.request_id = v_x and v_row.user_id = v_u[1] and v_row.store_id = v_store, 'the two sequence numbers are the ones in the number';
  assert exists (select 1 from public.notifications where type = 'return_requested' and recipient_role = 'platform_admin' and request_id = v_x
                  and title like '%' || rn1 || '%' and body like '%' || rn1 || '%' and body like '%' || t_x || '%' and body like '%' || n1 || '%'), 'the admin is told, with the return number, the order''s tracking number and the product number';
  assert exists (select 1 from public.notifications where type = 'return_requested' and recipient_role = 'customer' and user_id = v_u[1] and request_id = v_x and body like '%' || rn1 || '%'), 'the customer is told in the app that it was taken';
  v_res := public.request_order_return(v_x, v_u[1], 'items', jsonb_build_array(jsonb_build_object('platformOrderNumber', n1, 'quantity', 1)), null, 'ret-idem-0001');
  assert (v_res ->> 'duplicate')::boolean and v_res ->> 'returnNumber' = rn1 and (select count(*) from public.order_return_requests where request_id = v_x) = 1, 'a repeated press with the same key returns the same request';

  -- 4. The second request: the rest of the order. Its number is the next of each counter; the tracking number's own counter did not move.
  select last_value into v_pl_before from private.number_sequences where name = 'returns';
  select last_value into v_st_before from private.number_sequences where name = 'returns:' || v_store::text;
  r2 := public.request_order_return(v_x, v_u[1], 'whole_order', null, null, null);
  rn2 := r2 ->> 'returnNumber';
  assert r2 ->> 'scope' = 'whole_order' and jsonb_array_length(r2 -> 'lines') = 2, 'the whole order is every product with something left';
  assert (select (e ->> 'quantity')::integer from jsonb_array_elements(r2 -> 'lines') e where e ->> 'platformOrderNumber' = n1) = 1
     and (select (e ->> 'quantity')::integer from jsonb_array_elements(r2 -> 'lines') e where e ->> 'platformOrderNumber' = n2) = 1, 'what the first request holds is not asked twice';
  assert split_part(rn2, '-', 5)::bigint = split_part(rn1, '-', 5)::bigint + 1 and split_part(rn2, '-', 6)::bigint = split_part(rn1, '-', 6)::bigint + 1
     and (select last_value from private.number_sequences where name = 'returns') = v_pl_before + 1 and (select last_value from private.number_sequences where name = 'returns:' || v_store::text) = v_st_before + 1,
     'each counter moved by one';
  select last_value into v_orders_after from private.number_sequences where name = 'orders';
  assert v_orders_after = v_orders_before, 'a return does not use a tracking number''s counter';
  assert public.customer_return_options(v_x, v_u[1]) ->> 'reason' = 'nothing_left', 'nothing is left to ask for while the two requests are open';
  perform pg_temp.expect(format($q$select public.request_order_return(%L, %L, 'whole_order', null, null, null)$q$, v_x, v_u[1]), 'Nothing is left to return');

  -- 5. The send to the merchant: each open request once, with the numbers and nothing secret; a failed send is tried again.
  v_out := public.claim_return_request_sends(20);
  assert jsonb_array_length(v_out) = 2, 'both requests go out, got ' || jsonb_array_length(v_out);
  select e into v_el from jsonb_array_elements(v_out) e where e ->> 'returnNumber' = rn1;
  assert v_el ->> 'sendNo' = '1' and v_el ->> 'endpoint' = 'https://merchant.example.invalid/elan/orders' and v_el ->> 'secret' = 'fake-webhook-secret-for-test-0000000000' and v_el ->> 'storeId' = v_store::text
     and v_el ->> 'trackingNumber' = t_x, 'the Worker gets where to send and what to sign with';
  assert v_el -> 'payload' ->> 'returnNumber' = rn1 and v_el -> 'payload' ->> 'trackingNumber' = t_x and v_el -> 'payload' ->> 'scope' = 'items' and v_el -> 'payload' ->> 'customerReason' = 'المنتج لا يناسبني'
     and jsonb_array_length(v_el -> 'payload' -> 'lines') = 1 and v_el -> 'payload' -> 'lines' -> 0 ->> 'platformOrderNumber' = n1 and (v_el -> 'payload' -> 'lines' -> 0 ->> 'quantity')::integer = 1, 'the message names the return, the original order and the chosen product';
  assert not exists (select 1 from jsonb_object_keys(v_el -> 'payload') k where k ~* '(secret|password|key|webhook|email|phone|address|name$)')
     and not exists (select 1 from jsonb_object_keys(v_el -> 'payload' -> 'lines' -> 0) k where k ~* '(secret|password|key|webhook|email|phone)'), 'no secret and nothing about the customer travels in it';
  select e into v_el from jsonb_array_elements(v_out) e where e ->> 'returnNumber' = rn2;
  assert v_el -> 'payload' ->> 'scope' = 'whole_order' and jsonb_array_length(v_el -> 'payload' -> 'lines') = 2, 'the second one says it is the whole order, with its products';
  assert jsonb_array_length(public.claim_return_request_sends(20)) = 0, 'nothing goes out twice in a row';
  select id into v_id from public.order_return_requests where return_number = rn1;
  v_res := public.finish_return_request_send(v_id, 1, '{"outcome":"responded"}'::jsonb);
  assert (v_res ->> 'ok')::boolean, 'the report of a store that answered is accepted';
  assert (select delivered_to_merchant_at is not null and last_send_outcome = 'responded' from public.order_return_requests where id = v_id), 'a store that answered has the request';
  assert (public.finish_return_request_send(v_id, 1, '{"outcome":"failed","failureKind":"timeout"}'::jsonb) ->> 'ignored')::boolean, 'a second report for the same send changes nothing';
  assert (public.finish_return_request_send(gen_random_uuid(), 1, '{"outcome":"responded"}'::jsonb) ->> 'ignored')::boolean, 'a request that does not exist is ignored';
  select id into v_id from public.order_return_requests where return_number = rn2;
  v_res := public.finish_return_request_send(v_id, 1, '{"outcome":"failed","failureKind":"made-up"}'::jsonb);
  assert not (v_res ->> 'ok')::boolean and (select last_send_outcome from public.order_return_requests where id = v_id) = 'network' and (select delivered_to_merchant_at from public.order_return_requests where id = v_id) is null,
     'a store that did not answer: recorded as a network failure, never as free text, and the request is still not delivered';
  update public.order_return_requests set next_send_at = now() - interval '1 minute' where id = v_id;
  v_out := public.claim_return_request_sends(20);
  assert jsonb_array_length(v_out) = 1 and v_out -> 0 ->> 'returnNumber' = rn2 and v_out -> 0 ->> 'sendNo' = '2', 'the undelivered one is sent again, numbered 2, and the delivered one is not';
  perform public.finish_return_request_send(v_id, 2, '{"outcome":"responded"}'::jsonb);
  assert (select delivered_to_merchant_at is not null from public.order_return_requests where id = v_id), 'delivered at last';
  update public.store_integrations set enabled = false where store_id = v_store;
  update public.order_return_requests set next_send_at = now() - interval '1 minute', delivered_to_merchant_at = null, last_send_outcome = 'x' where id = v_id;
  v_out := public.claim_return_request_sends(20);
  assert jsonb_array_length(v_out) = 0, 'a disabled integration sends nothing';
  assert (select last_send_outcome from public.order_return_requests where id = v_id) = 'integration_disabled', 'a disabled integration is recorded as such and nothing is sent';
  update public.store_integrations set enabled = true where store_id = v_store;
  update public.order_return_requests set delivered_to_merchant_at = now(), last_send_outcome = 'responded' where id = v_id;

  -- 6. The claim waits for an open return. The window of X is moved to the past and its commission dates with it; while the two requests are open, no claim.
  update public.store_shipments set delivered_at = now() - interval '20 days' where request_id = v_x;
  update public.commissions c set return_deadline_at = now() - interval '1 day' from public.store_order_request_items i where i.id = c.store_order_request_item_id and i.request_id = v_x;
  assert private.order_blocks_claim(v_x) and private.claim_deferral(v_x) = 'open_return', 'an open return holds the order';
  v_n := private.release_due_commissions();
  assert v_n >= 1 and exists (select 1 from public.commission_claims where request_id = v_o), 'the order whose window is over and has no return is claimed';
  assert not exists (select 1 from public.commission_claims where request_id = v_x), 'no claim for the order while a return is open';

  -- 7. The merchant's notices. Another store, another order's tracking number, a wrong decision, a missing reason: refused.
  perform pg_temp.expect(format($q$select pg_temp.notice(%L, %L, %L, 'accept', null, 'ev-bad-1')$q$, v_other, t_x, rn1), 'Return request not found');
  perform pg_temp.expect(format($q$select pg_temp.notice(%L, %L, %L, 'accept', null, 'ev-bad-2')$q$, v_store, t_e, rn1), 'Return request not found');
  perform pg_temp.expect(format($q$select pg_temp.notice(%L, %L, %L, 'accept', null, 'ev-bad-2b')$q$, v_store, t_x, 'NOPE'), 'Return request not found');
  perform pg_temp.expect(format($q$select pg_temp.notice(%L, %L, %L, 'maybe', null, 'ev-bad-3')$q$, v_store, t_x, rn1), 'Invalid return decision');
  perform pg_temp.expect(format($q$select public.merchant_return_decision(%L, %L::jsonb)$q$, v_store, jsonb_build_object('trackingNumber', t_x, 'returnNumber', rn1, 'decision', 'accept')), 'Invalid event id');
  perform pg_temp.expect(format($q$select pg_temp.notice(%L, %L, %L, 'reject', null, 'ev-bad-4')$q$, v_store, t_x, rn2), 'A reason is required');
  perform pg_temp.expect(format($q$select pg_temp.notice(%L, %L, %L, 'reject', %L, 'ev-bad-5')$q$, v_store, t_x, rn2, repeat('a', 501)), 'Reason is too long');
  assert (select status from public.order_return_requests where return_number in (rn1) ) = 'requested', 'a refused notice changed nothing';

  v_res := pg_temp.notice(v_store, t_x, rn1, 'accept', null, 'ev-accept-1');
  assert v_res ->> 'status' = 'accepted' and (v_res ->> 'applied')::boolean and v_res ->> 'outcome' = 'accepted' and not (v_res ->> 'duplicate')::boolean, 'the merchant accepts the first request';
  assert exists (select 1 from public.notifications where type = 'return_accepted' and recipient_role = 'platform_admin' and request_id = v_x and body like '%' || rn1 || '%')
     and exists (select 1 from public.notifications where type = 'return_accepted' and recipient_role = 'customer' and user_id = v_u[1] and request_id = v_x), 'the admin and the customer are told';
  v_res := pg_temp.notice(v_store, t_x, rn1, 'accept', null, 'ev-accept-1');
  assert (v_res ->> 'duplicate')::boolean and not (v_res ->> 'applied')::boolean, 'the same notice again is recognised';
  v_res := pg_temp.notice(v_store, t_x, rn1, 'accept', null, 'ev-accept-2');
  assert v_res ->> 'outcome' = 'already_accepted' and not (v_res ->> 'applied')::boolean and (select count(*) from public.notifications where type = 'return_accepted' and recipient_role = 'customer' and request_id = v_x) = 1,
     'accepting again changes nothing and tells nobody twice';
  perform pg_temp.expect(format($q$select pg_temp.notice(%L, %L, %L, 'reject', 'x', 'ev-late-reject')$q$, v_store, t_x, rn1), 'already decided');
  assert private.order_blocks_claim(v_x), 'an accepted return, not yet done, still holds the claim';

  v_res := pg_temp.notice(v_store, t_x, rn2, 'reject', 'المنتج مفتوح ولا نقبل إرجاعه', 'ev-reject-2');
  assert v_res ->> 'status' = 'rejected' and v_res ->> 'outcome' = 'rejected', 'the merchant rejects the second request';
  assert (select decision_reason from public.order_return_requests where return_number = rn2) = 'المنتج مفتوح ولا نقبل إرجاعه', 'with its reason';
  assert exists (select 1 from public.notifications where type = 'return_rejected' and recipient_role = 'customer' and user_id = v_u[1] and request_id = v_x and body like '%المنتج مفتوح ولا نقبل إرجاعه%' and body like '%' || rn2 || '%')
     and exists (select 1 from public.notifications where type = 'return_rejected' and recipient_role = 'platform_admin' and request_id = v_x and body like '%المنتج مفتوح ولا نقبل إرجاعه%'), 'the customer reads the reason in the app, and the admin too';
  v_res := pg_temp.notice(v_store, t_x, rn2, 'reject', 'سبب آخر', 'ev-reject-2b');
  assert v_res ->> 'outcome' = 'already_rejected' and (select count(*) from public.notifications where type = 'return_rejected' and recipient_role = 'customer' and request_id = v_x) = 1, 'a second refusal is recognised';
  perform pg_temp.expect(format($q$select pg_temp.notice(%L, %L, %L, 'complete', null, 'ev-complete-after-reject')$q$, v_store, t_x, rn2), 'already decided');
  assert private.order_blocks_claim(v_x), 'the first request is still open';

  -- The first request is done: the returned unit is returned, and its commission leaves the claim.
  select c.amount into c_before from public.commissions c join public.store_order_request_items i on i.id = c.store_order_request_item_id where i.request_id = v_x and i.store_product_id = a1.id;
  assert c_before = round(240 * v_rate / 100, 2), 'before: the commission of two units';
  v_res := pg_temp.notice(v_store, t_x, rn1, 'complete', null, 'ev-complete-1');
  assert v_res ->> 'status' = 'completed' and v_res ->> 'outcome' = 'completed', 'the merchant says the return is done';
  assert (select count(*) from public.store_order_item_adjustments a join public.store_order_request_items i on i.id = a.request_item_id where a.request_id = v_x and a.adjustment_type = 'return' and a.status = 'completed'
           and a.quantity = 1 and a.amount = 120 and i.store_product_id = a1.id and a.external_reference = rn1) = 1
     and (select count(*) from public.store_order_item_adjustments where request_id = v_x) = 1, 'one completed return, for the chosen product and its quantity, under the return number';
  select c.amount into c_after from public.commissions c join public.store_order_request_items i on i.id = c.store_order_request_item_id where i.request_id = v_x and i.store_product_id = a1.id;
  assert c_after = round(120 * v_rate / 100, 2) and c_after < c_before, 'the commission of the returned unit is gone from it';
  assert (select amount from public.commissions c join public.store_order_request_items i on i.id = c.store_order_request_item_id where i.request_id = v_x and i.store_product_id = a2.id) = round(150 * v_rate / 100, 2), 'the other product keeps its commission';
  assert exists (select 1 from public.notifications where type = 'return_completed' and recipient_role = 'platform_admin' and request_id = v_x and body like '%' || rn1 || '%' and body like '%' || t_x || '%' and body like '%' || n1 || '%')
     and exists (select 1 from public.notifications where type = 'return_completed' and recipient_role = 'customer' and user_id = v_u[1] and request_id = v_x), 'the admin and the customer are told, with the numbers';
  v_res := pg_temp.notice(v_store, t_x, rn1, 'complete', null, 'ev-complete-2');
  assert v_res ->> 'outcome' = 'already_completed' and (select count(*) from public.store_order_item_adjustments where request_id = v_x) = 1, 'completing again deducts nothing twice';
  assert (select count(*) from public.order_return_events where return_id = (select id from public.order_return_requests where return_number = rn1)) = 4, 'every notice is on record, by its event id';
  assert not private.order_blocks_claim(v_x) and private.claim_deferral(v_x) is null, 'with no open return the order is free';

  -- Now the claim: it carries the commission of what was kept.
  v_n := private.release_due_commissions();
  select * into v_claim from public.commission_claims where request_id = v_x;
  assert v_claim.id is not null and v_claim.basis = 'return_window_ended', 'the claim is issued when the last open return is decided';
  assert v_claim.amount = round(120 * v_rate / 100, 2) + round(150 * v_rate / 100, 2) and v_claim.amount < round(240 * v_rate / 100, 2) + round(150 * v_rate / 100, 2), 'and it is without the returned unit''s commission';

  -- 8. The e-mail of a refusal (the second request): the customer's address, the reason, both numbers; again in ten minutes if it did not leave; never again once it did.
  v_out := public.claim_return_rejection_mails(10);
  select e into v_el from jsonb_array_elements(v_out) e where e ->> 'returnNumber' = rn2;
  assert v_el is not null and v_el ->> 'trackingNumber' = t_x and v_el ->> 'reason' = 'المنتج مفتوح ولا نقبل إرجاعه' and v_el ->> 'email' like '%@example.invalid' and v_el ->> 'storeName' is not null
     and jsonb_array_length(v_el -> 'lines') = 2, 'the refusal to mail: the return number, the order, the reason, the address and the products';
  assert not exists (select 1 from jsonb_array_elements(v_out) e where e ->> 'returnNumber' = rn1), 'only a refused request is mailed';
  assert not exists (select 1 from jsonb_array_elements(public.claim_return_rejection_mails(10)) e where e ->> 'returnNumber' = rn2), 'not again in the same minute';
  update public.order_return_requests set mail_next_at = now() - interval '1 minute' where return_number = rn2;
  assert exists (select 1 from jsonb_array_elements(public.claim_return_rejection_mails(10)) e where e ->> 'returnNumber' = rn2), 'a mail that did not leave is tried again';
  perform public.note_return_rejection_mail((select id from public.order_return_requests where return_number = rn2), false);
  assert (select customer_mailed_at from public.order_return_requests where return_number = rn2) is null, 'a failed mail is not written down as sent';
  perform public.note_return_rejection_mail((select id from public.order_return_requests where return_number = rn2), true);
  update public.order_return_requests set mail_next_at = now() - interval '1 minute' where return_number = rn2;
  assert not exists (select 1 from jsonb_array_elements(public.claim_return_rejection_mails(10)) e where e ->> 'returnNumber' = rn2), 'a mail that left is never sent again';

  -- 9. A request that is never delivered (the admin hears once), and a request the merchant ACCEPTED and did not complete (the admin hears, then daily). A delivered request the merchant
  --    has not answered is not "undecided": it has its three days (section 13), and no such alert.
  alter table public.order_return_requests disable trigger order_return_requests_guard;
  for i in 1 .. 5 loop
    v_ret := public.request_order_return(v_m, v_u[7], 'items', jsonb_build_array(jsonb_build_object('platformOrderNumber', (select platform_order_number from public.store_order_request_items where request_id = v_m limit 1), 'quantity', 1)), null, 'ret-m-idem-' || i);
    m_ids := m_ids || (v_ret ->> 'returnId')::uuid;
  end loop;
  alter table public.order_return_requests enable trigger order_return_requests_guard;
  assert (select count(*) from public.order_return_requests where request_id = v_m and status = 'requested') = 5, 'five open requests on one order';
  assert public.customer_return_options(v_m, v_u[7]) ->> 'reason' = 'too_many', 'at most five open requests at once';
  perform pg_temp.expect(format($q$select public.request_order_return(%L, %L, 'whole_order', null, null, null)$q$, v_m, v_u[7]), 'Too many return requests');
  perform public.claim_return_request_sends(50);
  perform public.finish_return_request_send(m_ids[1], 1, '{"outcome":"responded"}'::jsonb);
  perform public.finish_return_request_send(m_ids[3], 1, '{"outcome":"responded"}'::jsonb);
  perform pg_temp.notice(v_store, t_m, (select return_number from public.order_return_requests where id = m_ids[1]), 'accept', null, 'ev-m1-accept');
  alter table public.order_return_requests disable trigger order_return_requests_guard;
  update public.order_return_requests set created_at = now() - interval '25 hours' where id = m_ids[2];
  update public.order_return_requests set created_at = now() - interval '4 days' where id = m_ids[3];
  update public.order_return_requests set decided_at = now() - interval '4 days' where id = m_ids[1];
  alter table public.order_return_requests enable trigger order_return_requests_guard;
  perform public.claim_return_request_sends(50);
  assert (select count(*) from public.notifications where type = 'return_delivery_failed' and recipient_role = 'platform_admin' and request_id = v_m) = 1
     and (select count(*) from public.notifications where type = 'return_undecided' and recipient_role = 'platform_admin' and request_id = v_m) = 1, 'one alert for the request nobody delivered, one for the accepted request nobody completed';
  assert exists (select 1 from public.notifications where type = 'return_undecided' and request_id = v_m and body like '%' || (select return_number from public.order_return_requests where id = m_ids[1]) || '%' and body like '%' || t_m || '%'), 'the alert names the return and the order';
  assert not exists (select 1 from public.notifications where type = 'return_undecided' and request_id = v_m and body like '%' || (select return_number from public.order_return_requests where id = m_ids[3]) || '%'),
     'a delivered request that is still inside its three days is not "undecided"';
  perform public.claim_return_request_sends(50);
  assert (select count(*) from public.notifications where type = 'return_delivery_failed' and request_id = v_m) = 1 and (select count(*) from public.notifications where type = 'return_undecided' and request_id = v_m) = 1, 'not again the same day';
  update public.order_return_requests set undecided_alerted_at = now() - interval '2 days' where id = m_ids[1];
  perform public.claim_return_request_sends(50);
  assert (select count(*) from public.notifications where type = 'return_undecided' and request_id = v_m) = 2, 'the accepted request is called out again the next day';

  -- 10. The record can not be rewritten: the number, the order and the customer stay; a decided request is not reopened.
  perform pg_temp.expect(format($q$update public.order_return_requests set return_number = 'X' where return_number = %L$q$, rn1), 'keeps its number');
  perform pg_temp.expect(format($q$update public.order_return_requests set request_id = %L where return_number = %L$q$, v_o, rn1), 'keeps its number');
  perform pg_temp.expect(format($q$update public.order_return_requests set status = 'requested' where return_number = %L$q$, rn2), 'not reopened');
  perform pg_temp.expect(format($q$update public.order_return_request_lines set quantity = 5 where return_id = %L$q$, (select id from public.order_return_requests where return_number = rn1)), 'append-only');

  -- 11. The platform's own claim (the second notice never came) waits for the end of the window and for an open return, then comes with the store's freeze.
  update public.second_notice_chase set deadline_at = now() - interval '1 minute' where request_id = v_e;
  v_res := private.advance_second_notice_chase();
  assert (v_res ->> 'overdue')::integer = 0 and (select state from public.second_notice_chase where request_id = v_e) = 'waiting', 'the window of E is open: the chase waits';
  assert private.claim_deferral(v_e) = 'return_window_open', 'because the return window is open';
  assert (select count(*) from public.order_discrepancies where request_id = v_e and kind = 'notice_missing' and status = 'open') = 1 and not exists (select 1 from public.commission_claims where request_id = v_e)
     and not exists (select 1 from public.store_freezes where request_id = v_e) and not exists (select 1 from public.notifications where type = 'notice_missing_no_claim' and request_id = v_e),
     'the missing notice is opened as a case now; no claim, no freeze, no "nothing due" alert';
  r3 := public.request_order_return(v_e, v_u[5], 'whole_order', null, null, null);
  update public.store_shipments set delivered_at = now() - interval '20 days' where request_id = v_e;
  v_res := private.advance_second_notice_chase();
  assert (v_res ->> 'overdue')::integer = 0 and private.claim_deferral(v_e) = 'open_return' and not exists (select 1 from public.commission_claims where request_id = v_e), 'the window is over but a return is open: still waiting';
  perform pg_temp.notice(v_store, t_e, r3 ->> 'returnNumber', 'reject', 'خارج سياسة الاسترجاع', 'ev-e-reject');
  v_res := private.advance_second_notice_chase();
  assert (v_res ->> 'overdue')::integer = 1 and (select state from public.second_notice_chase where request_id = v_e) = 'overdue', 'the return is decided and the window is over: the chase ends';
  select * into v_claim from public.commission_claims where request_id = v_e;
  assert v_claim.id is not null and v_claim.basis = 'platform_data' and v_claim.amount = round(240 * v_rate / 100, 2), 'the platform''s own claim is issued, the figure of the whole order';
  assert (select count(*) from public.store_freezes where request_id = v_e and reason = 'second_notice_missing' and lifted_at is null) = 1, 'and the store is frozen for the notice that never came';

  -- 12. A return the merchant completes after a claim exists (it should not happen: the claim waits for the return): nothing is deducted, the admin is told.
  r3 := public.request_order_return(v_w, v_u[6], 'whole_order', null, null, null);
  alter table public.commission_claims disable trigger commission_claims_guard;
  insert into public.commission_claims (request_id, store_id, amount, due_at, basis) values (v_w, v_store, 10, now() + interval '3 days', 'return_window_ended');
  alter table public.commission_claims enable trigger commission_claims_guard;
  v_res := pg_temp.notice(v_store, t_w, r3 ->> 'returnNumber', 'complete', null, 'ev-w-complete');
  assert v_res ->> 'outcome' = 'completed_after_claim' and v_res ->> 'status' = 'completed' and not exists (select 1 from public.store_order_item_adjustments where request_id = v_w), 'completed after the claim: nothing is deducted';
  assert exists (select 1 from public.notifications where type = 'claim_return_late' and recipient_role = 'platform_admin' and request_id = v_w and body like '%' || (r3 ->> 'returnNumber') || '%'), 'the admin is told';

  -- 13. The merchant's three days to answer (owner, 26 December): the clock, the send twice a day, the freeze of a silent store, the answer that lifts it, the mail of an acceptance.
  -- 13a. The clock starts when the request first REACHES the merchant (the first send it answered), not when the customer filed it.
  assert (select respond_by_at from public.order_return_requests where id = m_ids[3]) = now() + interval '3 days', 'the three days run from the first send the merchant answered';
  assert (select respond_by_at from public.order_return_requests where id = m_ids[5]) is null and (select respond_by_at from public.order_return_requests where id = m_ids[2]) is null, 'a request that never reached the merchant has no clock';
  assert (private.return_payload(m_ids[5]) ->> 'respondBy')::timestamptz > now() + interval '2 days 23 hours', 'and the first message already tells the merchant by when to answer';

  -- 13b. Inside the three days the request goes again once for each slot (09:00 and 21:00 Cairo), until the merchant answers; a failed resend waits for the next slot.
  update public.order_return_requests set respond_by_at = now() + interval '2 days' where id = m_ids[3];
  v_slot := private.commission_claim_send_slot();
  assert (select last_slot_key from public.order_return_requests where id = m_ids[3]) = v_slot, 'the slot of the first send is noted';
  v_out := public.claim_return_request_sends(50);
  assert not exists (select 1 from jsonb_array_elements(v_out) e where e ->> 'returnId' = m_ids[3]::text), 'in the slot of the first send nothing goes again';
  assert not exists (select 1 from jsonb_array_elements(v_out) e where e ->> 'returnId' in (m_ids[1]::text, m_ids[2]::text)), 'an accepted request, and one that never arrived, are not resent as reminders';
  update public.order_return_requests set last_slot_key = '2000-01-01T21' where id = m_ids[3];
  v_out := public.claim_return_request_sends(50);
  select e into v_el from jsonb_array_elements(v_out) e where e ->> 'returnId' = m_ids[3]::text;
  assert v_el is not null and (v_el ->> 'resend')::boolean and (v_el ->> 'sendNo')::integer = 2 and v_el ->> 'endpoint' = 'https://merchant.example.invalid/elan/orders'
     and (v_el -> 'payload' ->> 'respondBy')::timestamptz = (select respond_by_at from public.order_return_requests where id = m_ids[3]), 'in a new slot the request goes again, numbered, with the exact moment to answer by';
  assert (select last_slot_key from public.order_return_requests where id = m_ids[3]) = v_slot, 'and the slot is noted';
  assert not exists (select 1 from jsonb_array_elements(public.claim_return_request_sends(50)) e where e ->> 'returnId' = m_ids[3]::text), 'once for each slot';
  v_res := public.finish_return_request_send(m_ids[3], 2, '{"outcome":"responded"}'::jsonb);
  assert (v_res ->> 'ok')::boolean and (select respond_by_at from public.order_return_requests where id = m_ids[3]) = now() + interval '2 days', 'an answered resend leaves the clock where it was';
  update public.order_return_requests set last_slot_key = '2000-01-01T21' where id = m_ids[3];
  v_out := public.claim_return_request_sends(50);
  select (e ->> 'sendNo')::integer into v_k from jsonb_array_elements(v_out) e where e ->> 'returnId' = m_ids[3]::text;
  assert v_k = 3, 'the next slot, the next number';
  v_res := public.finish_return_request_send(m_ids[3], v_k, '{"outcome":"failed","failureKind":"timeout"}'::jsonb);
  assert not (v_res ->> 'ok')::boolean and (select last_send_outcome from public.order_return_requests where id = m_ids[3]) = 'timeout'
     and (select delivered_to_merchant_at from public.order_return_requests where id = m_ids[3]) is not null, 'a failed resend does not undo the delivery';
  assert not exists (select 1 from jsonb_array_elements(public.claim_return_request_sends(50)) e where e ->> 'returnId' = m_ids[3]::text), 'and it is not tried again before the next slot';
  assert (select count(*) from public.store_freezes where reason = 'return_unanswered') = 0, 'nothing is frozen while the three days run';

  -- 13c. The three days end with no answer: the store is frozen (one freeze for each unanswered request), the admin is told, nothing is sent again.
  assert private.lift_store_freeze(v_store, 'second_notice_missing', v_e, 'test: the notice came'), 'the notice came: the last freeze of the store is lifted';
  assert (select status from public.stores where id = v_store) = 'active' and not exists (select 1 from public.store_freezes where store_id = v_store and lifted_at is null), 'the store is clean and active before its three days run out';
  perform public.finish_return_request_send(m_ids[4], 1, '{"outcome":"responded"}'::jsonb);
  update public.order_return_requests set respond_by_at = now() - interval '1 minute' where id in (m_ids[3], m_ids[4]);
  select return_number into rm3 from public.order_return_requests where id = m_ids[3];
  select return_number into rm4 from public.order_return_requests where id = m_ids[4];
  v_out := public.claim_return_request_sends(50);
  assert not exists (select 1 from jsonb_array_elements(v_out) e where e ->> 'returnId' in (m_ids[3]::text, m_ids[4]::text)), 'after the three days nothing is sent again';
  assert (select count(*) from public.store_freezes where reason = 'return_unanswered' and store_id = v_store and request_id = v_m and return_id in (m_ids[3], m_ids[4]) and lifted_at is null) = 2, 'each unanswered request freezes the store once';
  assert (select status from public.stores where id = v_store) = 'inactive', 'the store is out of the display';
  assert (select count(*) from public.notifications where type = 'return_unanswered' and recipient_role = 'platform_admin' and request_id = v_m) = 2
     and exists (select 1 from public.notifications where type = 'return_unanswered' and recipient_role = 'platform_admin' and request_id = v_m and body like '%' || rm3 || '%' and body like '%' || t_m || '%'), 'the admin is told, for each request, with its number and its order';
  assert (select count(*) from public.notifications where type = 'store_frozen' and recipient_role = 'platform_admin' and request_id = v_m) = 1 and (select detail ->> 'returnNumber' from public.store_freezes where return_id = m_ids[3]) = rm3,
     'the first freeze tells the admin the store is frozen, and the freeze records the request';
  perform public.claim_return_request_sends(50);
  assert (select count(*) from public.store_freezes where reason = 'return_unanswered' and request_id = v_m) = 2 and (select count(*) from public.notifications where type = 'return_unanswered' and request_id = v_m) = 2, 'not frozen or told twice';

  -- 13d. The merchant's answer lifts the freeze its own silence caused, and only that one.
  v_res := pg_temp.notice(v_store, t_m, rm3, 'reject', 'لا نقبل ارتجاع هذا المنتج', 'ev-m3-reject');
  assert v_res ->> 'outcome' = 'rejected', 'the merchant rejects, with its reason';
  assert (select count(*) from public.store_freezes where return_id = m_ids[3] and lifted_at is not null and lift_basis like '%' || rm3 || '%') = 1
     and (select count(*) from public.store_freezes where return_id = m_ids[4] and lifted_at is null) = 1 and (select status from public.stores where id = v_store) = 'inactive',
     'its answer lifts its own freeze; the other unanswered request still keeps the store frozen';
  perform pg_temp.expect(format($q$update public.store_freezes set lifted_at = now(), lift_basis = 'by hand' where return_id = %L$q$, m_ids[3]), 'A lifted store freeze never changes');
  assert not private.lift_return_freeze(m_ids[2], 'nothing to lift'), 'a request with no freeze lifts nothing';
  v_res := pg_temp.notice(v_store, t_m, rm4, 'accept', null, 'ev-m4-accept');
  assert v_res ->> 'outcome' = 'accepted' and not exists (select 1 from public.store_freezes where return_id in (m_ids[3], m_ids[4]) and lifted_at is null) and (select status from public.stores where id = v_store) = 'active',
     'the last answer opens the store again';

  -- 13e. A store that another debt keeps frozen stays frozen when the request is answered.
  perform private.freeze_store(v_store, 'claim_unpaid', v_e, '{}'::jsonb);
  perform public.finish_return_request_send(m_ids[5], 1, '{"outcome":"responded"}'::jsonb);
  update public.order_return_requests set respond_by_at = now() - interval '1 minute' where id = m_ids[5];
  perform public.claim_return_request_sends(50);
  assert exists (select 1 from public.store_freezes where return_id = m_ids[5] and lifted_at is null), 'a store frozen for another reason is frozen for this one too';
  perform pg_temp.notice(v_store, t_m, (select return_number from public.order_return_requests where id = m_ids[5]), 'reject', 'خارج سياسة الارتجاع', 'ev-m5-reject');
  assert not exists (select 1 from public.store_freezes where return_id = m_ids[5] and lifted_at is null) and (select status from public.stores where id = v_store) = 'inactive'
     and exists (select 1 from public.store_freezes where store_id = v_store and reason = 'claim_unpaid' and lifted_at is null), 'the answer does not open a store another debt keeps frozen';
  assert private.lift_store_freeze(v_store, 'claim_unpaid', v_e, 'test: paid'), 'the debt is paid: the last freeze is lifted';
  assert (select status from public.stores where id = v_store) = 'active', 'and the store opens when the last reason is gone';

  -- 13f. The customer's e-mail of an acceptance (the same shape as a refusal's): the explicit acceptance and a completion the merchant sent straight away, never a refusal.
  assert (select accept_mail_next_at from public.order_return_requests where return_number = rn2) is null and (select accept_mail_next_at from public.order_return_requests where return_number = rm3) is null, 'a refusal queues no acceptance mail';
  v_out := public.claim_return_acceptance_mails(20);
  select e into v_el from jsonb_array_elements(v_out) e where e ->> 'returnNumber' = rm4;
  assert v_el is not null and v_el ->> 'trackingNumber' = t_m and v_el ->> 'email' like '%@example.invalid' and v_el ->> 'storeName' is not null and jsonb_array_length(v_el -> 'lines') = 1,
     'the acceptance to mail: the return number, the order, the address and the products';
  assert exists (select 1 from jsonb_array_elements(v_out) e where e ->> 'returnNumber' = rn1) and exists (select 1 from jsonb_array_elements(v_out) e where e ->> 'returnNumber' = r3 ->> 'returnNumber'),
     'an acceptance that was completed afterwards, and a completion sent straight away, are mailed too';
  assert not exists (select 1 from jsonb_array_elements(v_out) e where e ->> 'returnNumber' in (rn2, rm3)), 'a refused request is not mailed as accepted';
  assert not exists (select 1 from jsonb_array_elements(public.claim_return_acceptance_mails(20)) e where e ->> 'returnNumber' = rm4), 'not again in the same minute';
  update public.order_return_requests set accept_mail_next_at = now() - interval '1 minute' where return_number = rm4;
  assert exists (select 1 from jsonb_array_elements(public.claim_return_acceptance_mails(20)) e where e ->> 'returnNumber' = rm4), 'a mail that did not leave is tried again';
  perform public.note_return_acceptance_mail(m_ids[4], false);
  assert (select accept_mailed_at from public.order_return_requests where id = m_ids[4]) is null, 'a failed mail is not written down as sent';
  perform public.note_return_acceptance_mail(m_ids[4], true);
  update public.order_return_requests set accept_mail_next_at = now() - interval '1 minute' where return_number = rm4;
  assert not exists (select 1 from jsonb_array_elements(public.claim_return_acceptance_mails(20)) e where e ->> 'returnNumber' = rm4), 'a mail that left is never sent again';
end
$$;

rollback;
