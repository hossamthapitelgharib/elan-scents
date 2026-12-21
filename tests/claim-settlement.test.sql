-- Real-database test for supabase/migrations/20261213124435_stage4_claim_settlement.sql (stage 4 (c): settling a commission claim by a document and a payment the DATABASE accepts;
-- docs/purchase-flow-correction-plan.ar.md, step 10 of docs/purchase-flow-final.ar.md) together with the claim chase it builds on (20261212141918: the twice-a-day send, the debt, the freeze).
-- Run AFTER the migrations (or with their text first, in the same transaction), as the project owner. Everything is rolled back; nothing is left in Supabase.
-- Synthetic users only; the integration row, the payment channel, the store account, the evidence rows (fake paths, fake hashes) live and die inside the transaction.
-- (An assert never mixes a call that changes something with a subselect that reads it: Postgres evaluates the subselect first.)
-- Order of the story: structure and grants; the evidence rows; eight orders (four claimed when their return window ends, one returned whole by the carrier, one held by a content case,
-- two whose second notice never came); the claims they produce; a return that comes after the claim; the send (twice a day, once per slot, any outcome recorded); the debt and its freeze;
-- every way the database refuses a payment; the accepted payment and everything that follows from it; the freeze lifted only by its own claim; a claim whose figure later differs.
begin;

select public.platform_set_bank_account('Test Bank', 'Test Holder', '0000-0000-TEST', null, null, null, null, null); -- the platform bank account (synthetic): a claim cannot be issued without one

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

-- An approved order, paid by the provider's sealed success (the platform's first notice is issued and the second-notice chase starts); returns its id. The price in this test is 120 a unit.
create function pg_temp.paid(p_user uuid, p_store uuid, p_prod uuid, p_qty integer, p_key text) returns uuid language plpgsql as $f$
declare v_id uuid;
begin
  v_id := pg_temp.approved(p_user, p_store, p_prod, p_qty, p_key);
  perform pg_temp.pay(p_store, v_id, 120 * p_qty, p_key);
  return v_id;
end $f$;

-- A paid order whose parcel reached the customer p_days_ago days ago, as the shipment row says it; the CARRIER's proof is applied separately.
create function pg_temp.delivered(p_user uuid, p_store uuid, p_prod uuid, p_qty integer, p_key text, p_days_ago integer) returns uuid language plpgsql as $f$
declare v_id uuid; v_trk text;
begin
  v_id := pg_temp.paid(p_user, p_store, p_prod, p_qty, p_key);
  select tracking_number into v_trk from public.store_order_requests where id = v_id;
  insert into public.store_shipments (request_id, store_id, carrier_name, tracking_code, shipping_status) values (v_id, p_store, 'Aramex', 'WB-' || v_trk, 'in_transit');
  update public.store_shipments set shipping_status = 'delivered', delivered_at = now() - make_interval(days => p_days_ago) where request_id = v_id;
  return v_id;
end $f$;

-- Runs one statement and requires it to fail with a message that contains this text.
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

-- A payment document the way the admin's upload records it (fake path and hash).
create function pg_temp.ev(p_store uuid, p_name text) returns uuid language sql as $f$
  select public.platform_attach_payment_evidence(p_store, 'payments/' || p_store::text || '/' || p_name || '.png', p_name || '.png', 'image/png', 1000, repeat('a', 64), 'b0000000-0000-4000-8000-0000000000fa'::uuid)
$f$;

-- The payment the way the Worker asks for it, always under the admin's own name.
create function pg_temp.accept(p_store uuid, p_ids uuid[], p_amount numeric, p_ref text, p_method text, p_date date, p_ev uuid) returns jsonb language sql as $f$
  select public.platform_accept_claim_payment(p_store, p_ids, p_amount, p_ref, p_method, p_date, p_ev, 'b0000000-0000-4000-8000-0000000000fa'::uuid)
$f$;

do $$
declare
  v_actor constant uuid := 'b0000000-0000-4000-8000-0000000000fa';
  v_u uuid[] := array[]::uuid[];
  v_store uuid; v_other uuid; a1 public.store_products; v_today date := (now() at time zone 'Africa/Cairo')::date;
  v_a uuid; v_b uuid; v_c uuid; v_d uuid; v_r uuid; v_s uuid; v_e uuid; v_g uuid; v_trk text;
  k_a uuid; k_b uuid; k_c uuid; k_d uuid; k_e uuid; k_g uuid;
  am_a numeric; am_b numeric; am_c numeric; am_d numeric; am_e numeric; am_g numeric; v_rate numeric;
  ev1 uuid; ev2 uuid; ev3 uuid; ev4 uuid; ev_other uuid;
  v_n integer; v_res jsonb; v_out jsonb; v_el jsonb; v_claim public.commission_claims; v_pay public.commission_payments; v_ids uuid[];
begin
  select sp.store_id into v_store from public.store_products sp join public.stores s on s.id = sp.store_id
   where s.status = 'active' group by sp.store_id order by sp.store_id limit 1;
  assert v_store is not null, 'an active store with products exists to test with';
  select id into v_other from public.stores where id <> v_store order by id limit 1;
  assert v_other is not null, 'a second store exists (for the claims-of-another-store refusals)';
  select * into a1 from public.store_products where store_id = v_store order by id limit 1;
  update public.store_products set is_available = true, stock_quantity = 100, price = 120.00 where id = a1.id;
  perform public.platform_set_store_commercial_terms(v_store, 14, null);
  update public.stores set order_code = 'SETTLETEST' where id = v_store and order_code is null;
  insert into auth.users (id, aud, role, email, raw_user_meta_data) values (v_actor, 'authenticated', 'authenticated', 'settle-admin@example.invalid', '{"full_name":"Settle Admin"}'::jsonb);
  for i in 1 .. 9 loop
    v_u := v_u || ('b0000000-0000-4000-8000-0000000000' || lpad(to_hex(192 + i), 2, '0'))::uuid;
    insert into auth.users (id, aud, role, email, email_confirmed_at, raw_user_meta_data)
    values (v_u[i], 'authenticated', 'authenticated', 'settle-' || i || '@example.invalid', now(), '{"full_name":"Settle Test"}'::jsonb);
    insert into public.customer_details (user_id, full_name, phone, governorate, city, address, building_no, ship_same)
    values (v_u[i], 'احمد محمد علي حسن', '01012345678', 'القاهرة', 'القاهرة', 'شارع التحرير', '5', true);
  end loop;
  insert into public.store_integrations (store_id, enabled, base_url, cart_url, api_base_url, catalog_endpoint, api_key, webhook_secret, notes, order_endpoint, payment_hosts)
  values (v_store, true, 'https://merchant.example.invalid', 'https://merchant.example.invalid/cart', 'https://merchant.example.invalid/api',
          '/catalog', 'fake-api-key-for-test', 'fake-webhook-secret-for-test-0000000000', '', 'https://merchant.example.invalid/elan/orders', array['pay.example.invalid']);
  insert into public.store_payment_channels (store_id, provider, verification_key, status, verified_at) values (v_store, 'testpay', 'fake-verification-key-0000', 'verified', now());
  insert into public.store_accounts (store_id, user_id) values (v_store, v_u[9]);

  -- 0. Structure and grants: the three tables and every function of the settlement are the server's.
  assert (select bool_and(relrowsecurity) from pg_class where oid in ('public.commission_payment_evidence'::regclass, 'public.commission_payments'::regclass, 'public.commission_claim_entries'::regclass)), 'row level security is on for the three tables';
  assert not exists (select 1 from unnest(array['commission_payment_evidence', 'commission_payments', 'commission_claim_entries']) t, unnest(array['anon', 'authenticated']) r,
                            unnest(array['select', 'insert', 'update', 'delete', 'truncate']) p where has_table_privilege(r, 'public.' || t, p)), 'no browser token reads or writes them';
  assert (select bool_and(has_table_privilege('service_role', 'public.' || t, 'select')) from unnest(array['commission_payment_evidence', 'commission_payments', 'commission_claim_entries']) t)
     and not exists (select 1 from unnest(array['commission_payment_evidence', 'commission_payments', 'commission_claim_entries']) t, unnest(array['insert', 'update', 'delete', 'truncate']) p
                      where has_table_privilege('service_role', 'public.' || t, p)), 'the server reads them, and only the database functions write';
  assert not exists (select 1 from unnest(array['public.claim_commission_claim_sends(integer)', 'public.finish_commission_claim_send(uuid, integer, jsonb)',
                                                 'public.platform_attach_payment_evidence(uuid, text, text, text, integer, text, uuid)',
                                                 'public.platform_accept_claim_payment(uuid, uuid[], numeric, text, text, date, uuid, uuid)',
                                                 'private.apply_carrier_return(uuid, text, timestamptz)', 'private.issue_platform_data_claim(uuid)', 'private.attach_claim_commissions(uuid)']) f,
                            unnest(array['anon', 'authenticated']) r where has_function_privilege(r, f::regprocedure, 'execute')), 'no browser token runs any of the settlement functions';
  assert has_function_privilege('service_role', 'public.platform_accept_claim_payment(uuid, uuid[], numeric, text, text, date, uuid, uuid)', 'execute')
     and has_function_privilege('service_role', 'public.claim_commission_claim_sends(integer)', 'execute'), 'the Worker (service role) runs them';
  assert (select pg_get_constraintdef(oid) from pg_constraint where conname = 'carrier_notice_log_outcome_check') like '%return_proven%'
     and (select pg_get_constraintdef(oid) from pg_constraint where conname = 'carrier_notice_log_outcome_check') like '%return_not_applied%', 'the carrier log can say a return was proven or not applied';

  -- 1. The payment document: recorded for its own store, under its own store's folder, with a real type, size and hash; never changed.
  ev1 := pg_temp.ev(v_store, 'slip-1'); ev2 := pg_temp.ev(v_store, 'slip-2'); ev3 := pg_temp.ev(v_store, 'slip-3'); ev4 := pg_temp.ev(v_store, 'slip-4'); ev_other := pg_temp.ev(v_other, 'slip-other');
  assert ev1 is not null and (select store_id from public.commission_payment_evidence where id = ev1) = v_store and (select uploaded_by from public.commission_payment_evidence where id = ev1) = v_actor, 'recorded for the store, by the admin';
  perform pg_temp.expect(format($q$select public.platform_attach_payment_evidence(%L, 'payments/x/a.png', 'a.png', 'image/png', 1, repeat('a', 64), %L)$q$, gen_random_uuid(), v_actor), 'Store not found');
  perform pg_temp.expect(format($q$select public.platform_attach_payment_evidence(%L, %L, 'a.png', 'image/png', 1, repeat('a', 64), %L)$q$, v_store, 'payments/' || v_other::text || '/a.png', v_actor), 'Invalid evidence path');
  perform pg_temp.expect(format($q$select public.platform_attach_payment_evidence(%L, null, 'a.png', 'image/png', 1, repeat('a', 64), %L)$q$, v_store, v_actor), 'Invalid evidence path');
  perform pg_temp.expect(format($q$select public.platform_attach_payment_evidence(%L, %L, 'a.html', 'text/html', 1, repeat('a', 64), %L)$q$, v_store, 'payments/' || v_store::text || '/h.html', v_actor), 'violates check constraint');
  perform pg_temp.expect(format($q$select public.platform_attach_payment_evidence(%L, %L, 'a.png', 'image/png', 0, repeat('a', 64), %L)$q$, v_store, 'payments/' || v_store::text || '/z.png', v_actor), 'violates check constraint');
  perform pg_temp.expect(format($q$select public.platform_attach_payment_evidence(%L, %L, 'a.png', 'image/png', 10485761, repeat('a', 64), %L)$q$, v_store, 'payments/' || v_store::text || '/big.png', v_actor), 'violates check constraint');
  perform pg_temp.expect(format($q$select public.platform_attach_payment_evidence(%L, %L, 'a.png', 'image/png', 1, 'not-a-hash', %L)$q$, v_store, 'payments/' || v_store::text || '/h2.png', v_actor), 'violates check constraint');
  perform pg_temp.expect(format($q$select public.platform_attach_payment_evidence(%L, %L, 'a.png', 'image/png', 1, repeat('a', 64), %L)$q$, v_store, 'payments/' || v_store::text || '/slip-1.png', v_actor), 'duplicate key value');
  perform pg_temp.expect(format($q$update public.commission_payment_evidence set original_filename = 'x.png' where id = %L$q$, ev1), 'append-only');
  perform pg_temp.expect(format($q$delete from public.commission_payment_evidence where id = %L$q$, ev1), 'append-only');

  -- 2. Eight paid orders. A, B, C, D: the carrier proved the delivery 20 days ago (window over) and the merchant never reported -> a claim each. R: the carrier took the whole parcel back inside the window.
  -- S: window over but an open content case holds it. E, G: paid, never delivered, never noticed by the merchant -> their second notice will not come.
  v_a := pg_temp.delivered(v_u[1], v_store, a1.id, 2, 'settle-key-0001', 20);
  v_b := pg_temp.delivered(v_u[2], v_store, a1.id, 3, 'settle-key-0002', 20);
  v_c := pg_temp.delivered(v_u[3], v_store, a1.id, 1, 'settle-key-0003', 20);
  v_d := pg_temp.delivered(v_u[4], v_store, a1.id, 2, 'settle-key-0004', 20);
  v_r := pg_temp.delivered(v_u[5], v_store, a1.id, 2, 'settle-key-0005', 20);
  v_s := pg_temp.delivered(v_u[6], v_store, a1.id, 2, 'settle-key-0006', 20);
  v_e := pg_temp.paid(v_u[7], v_store, a1.id, 2, 'settle-key-0007');
  v_g := pg_temp.paid(v_u[8], v_store, a1.id, 2, 'settle-key-0008');
  insert into public.order_discrepancies (request_id, store_id, kind, status, source_ref, detail) values (v_s, v_store, 'notice_mismatch', 'open', 'test-s', '{}'::jsonb);
  perform private.apply_delivery_proof(v_a, 'carrier:settle-a'); perform private.apply_delivery_proof(v_b, 'carrier:settle-b'); perform private.apply_delivery_proof(v_c, 'carrier:settle-c');
  perform private.apply_delivery_proof(v_d, 'carrier:settle-d'); perform private.apply_delivery_proof(v_r, 'carrier:settle-r'); perform private.apply_delivery_proof(v_s, 'carrier:settle-s');

  -- 3. The carrier says the whole parcel of R came back, inside the window: every line becomes a completed return, the commission follows, nothing is claimed for R.
  assert private.apply_carrier_return(v_r, 'carrier:settle-return-r', (select delivered_at + interval '1 day' from public.store_shipments where request_id = v_r)) = 'applied', 'a whole parcel back inside the window is applied';
  assert (select sum(quantity) from public.store_order_item_adjustments where request_id = v_r and status = 'completed' and adjustment_type = 'return' and reason = 'carrier_return') = 2, 'every unit became a completed return';
  assert (select c.amount from public.commissions c join public.store_order_request_items i on i.id = c.store_order_request_item_id where i.request_id = v_r) = 0, 'the commission of a returned parcel is zero';
  assert exists (select 1 from public.notifications where type = 'commission_return_deducted' and recipient_role = 'platform_admin' and request_id = v_r), 'the admin is told the commission was deducted';
  assert private.apply_carrier_return(v_r, 'carrier:settle-return-r2', (select delivered_at + interval '2 days' from public.store_shipments where request_id = v_r)) = 'already_applied', 'the same parcel is not returned twice';
  assert (select count(*) from public.store_order_item_adjustments where request_id = v_r) = 1, 'and nothing new was written';

  -- 4. The claims: one per order whose window is over and which holds no open content case; the figure is the platform's own and is frozen with its number and rate.
  v_n := private.release_due_commissions();
  assert v_n = 4, 'four claims issued (A, B, C, D), got ' || v_n;
  select id, amount into k_a, am_a from public.commission_claims where request_id = v_a;
  select id, amount into k_b, am_b from public.commission_claims where request_id = v_b;
  select id, amount into k_c, am_c from public.commission_claims where request_id = v_c;
  select id, amount into k_d, am_d from public.commission_claims where request_id = v_d;
  assert k_a is not null and k_b is not null and k_c is not null and k_d is not null and am_a > 0 and am_b > am_a and am_c < am_a, 'each claim carries its own order''s commission';
  assert not exists (select 1 from public.commission_claims where request_id in (v_r, v_s)), 'no claim for a returned parcel or an order held by a content case';
  select * into v_claim from public.commission_claims where id = k_a;
  select tracking_number, commission_rate into v_trk, v_rate from public.store_order_requests where id = v_a;
  assert v_claim.claim_number = 'CLM-' || v_trk and v_claim.basis = 'return_window_ended' and v_claim.rate = v_rate and v_claim.status = 'issued' and v_claim.payment_id is null, 'the claim is numbered after its order and keeps the rate frozen on the order';
  assert (select count(*) from public.commission_claim_entries where kind = 'issued' and claim_id in (k_a, k_b, k_c, k_d)) = 4, 'every issue is written down';

  -- 5. A return that comes after the claim changes nothing in it (the window was the time for it); the admin is told, and the claim says so.
  assert private.apply_carrier_return(v_c, 'carrier:settle-late-c', now()) = 'after_claim', 'a return after the claim is not applied';
  assert not exists (select 1 from public.store_order_item_adjustments where request_id = v_c) and (select amount from public.commission_claims where id = k_c) = am_c, 'the claim is as it was';
  assert (select count(*) from public.commission_claim_entries where kind = 'late_return' and claim_id = k_c) = 1 and exists (select 1 from public.notifications where type = 'claim_return_late' and recipient_role = 'platform_admin' and request_id = v_c), 'written down and told';
  assert private.apply_carrier_return(v_s, 'carrier:settle-late-s', now()) = 'outside_window', 'a return after the window is not applied either';
  assert not exists (select 1 from public.store_order_item_adjustments where request_id = v_s) and exists (select 1 from public.notifications where type = 'claim_return_late' and recipient_role = 'platform_admin' and request_id = v_s), 'and the admin is told';

  -- 6. The second notice that never comes: the platform's own figure is claimed (the carrier did not say the parcel failed), the store is frozen for it, and the case stays open.
  update public.second_notice_chase set deadline_at = now() - interval '1 minute' where request_id in (v_e, v_g);
  v_res := private.advance_second_notice_chase();
  assert (v_res ->> 'overdue')::integer = 2, 'the two chases ran out';
  select id, amount into k_e, am_e from public.commission_claims where request_id = v_e;
  select id, amount into k_g, am_g from public.commission_claims where request_id = v_g;
  assert k_e is not null and k_g is not null and am_e = round(240 * (select commission_rate from public.store_order_requests where id = v_e) / 100, 2), 'a claim from the platform''s own data: the order''s value x the frozen rate';
  select * into v_claim from public.commission_claims where id = k_e;
  assert v_claim.basis = 'platform_data' and jsonb_array_length(v_claim.basis_detail -> 'items') = 1 and v_claim.basis_detail ->> 'trackingNumber' = (select tracking_number from public.store_order_requests where id = v_e), 'it says what it was made from';
  assert (select count(*) from public.store_freezes where store_id = v_store and reason = 'second_notice_missing' and lifted_at is null and request_id in (v_e, v_g)) = 2
     and (select status from public.stores where id = v_store) = 'inactive', 'the store is frozen once for each of the two orders';
  assert (select count(*) from public.commission_claim_entries where kind = 'issued' and claim_id in (k_e, k_g)) = 2, 'both issues are written down';

  -- 7. The send, twice a day: every open claim goes out once per slot, with its figure, its lines and nothing that is a secret or a bank detail; the debt is born when the date passes.
  alter table public.commission_claims disable trigger commission_claims_guard;
  update public.commission_claims set due_at = now() - interval '1 hour', issued_at = now() - interval '4 days' where id = k_e;
  alter table public.commission_claims enable trigger commission_claims_guard;
  v_out := public.claim_commission_claim_sends(50);
  assert jsonb_array_length(v_out) = 6 and (select count(distinct e ->> 'claimId') from jsonb_array_elements(v_out) e where (e ->> 'claimId')::uuid in (k_a, k_b, k_c, k_d, k_e, k_g)) = 6, 'six open claims go out';
  select e into v_el from jsonb_array_elements(v_out) e where e ->> 'claimId' = k_a::text;
  assert v_el ->> 'sendNo' = '1' and v_el ->> 'endpoint' = 'https://merchant.example.invalid/elan/orders' and v_el ->> 'secret' = 'fake-webhook-secret-for-test-0000000000' and v_el ->> 'storeId' = v_store::text, 'the Worker gets where to send and what to sign with';
  assert v_el -> 'payload' ->> 'claimNumber' = 'CLM-' || v_trk and (v_el -> 'payload' ->> 'amount')::numeric = am_a and v_el -> 'payload' ->> 'currency' = 'EGP' and v_el -> 'payload' ->> 'basis' = 'return_window_ended'
     and jsonb_array_length(v_el -> 'payload' -> 'lines') = 1 and (v_el -> 'payload' -> 'lines' -> 0 ->> 'amount')::numeric = am_a and (v_el -> 'payload' -> 'lines' -> 0 ->> 'quantity')::integer = 2, 'the message is the claim and its lines';
  assert not exists (select 1 from jsonb_object_keys(v_el -> 'payload') k where k ~* '(secret|password|key|webhook)')
     and not exists (select 1 from jsonb_object_keys(v_el -> 'payload' -> 'lines' -> 0) k where k ~* '(secret|iban|bank|account|password|key|webhook)')
     and v_el -> 'payload' -> 'bankAccount' ->> 'bankName' = 'Test Bank' and v_el -> 'payload' -> 'bankAccount' ->> 'accountNumber' = '0000-0000-TEST', 'no secret travels in it; the platform bank account does (owner decision 19 Dec 2026), and the lines carry none';
  select e into v_el from jsonb_array_elements(v_out) e where e ->> 'claimId' = k_e::text;
  assert v_el -> 'payload' ->> 'basis' = 'platform_data' and v_el -> 'payload' ->> 'status' = 'overdue' and (v_el -> 'payload' -> 'lines' -> 0 ->> 'amount')::numeric = am_e, 'a claim from platform data carries its own lines, and says it is overdue';
  assert (select count(*) from public.commission_claims where id in (k_a, k_b, k_c, k_d, k_e, k_g) and send_count = 1 and last_slot_key is not null and last_send_outcome is null) = 6, 'each was counted once and waits for the Worker''s report';
  assert (select status from public.commission_claims where id = k_e) = 'overdue' and (select overdue_at from public.commission_claims where id = k_e) is not null
     and exists (select 1 from public.store_freezes where store_id = v_store and request_id = v_e and reason = 'claim_unpaid' and lifted_at is null), 'the date passed: the claim is a debt and the store is frozen for it';
  assert (select count(*) from public.notifications where type = 'commission_claim_overdue' and recipient_role = 'platform_admin' and request_id = v_e) = 1
     and (select count(*) from public.notifications where type = 'commission_claim_reminder' and recipient_role = 'platform_admin' and request_id in (v_a, v_b, v_c, v_d, v_g)) = 5, 'the admin gets a reminder per open claim and one debt alert';
  assert (select count(*) from public.notifications where type = 'commission_claim_reminder' and recipient_role = 'store_admin' and store_id = v_store) = 6, 'the store''s own dashboard is told for every claim';
  v_out := public.claim_commission_claim_sends(50);
  assert jsonb_array_length(v_out) = 0, 'nothing goes out twice in one slot';

  -- 8. What the Worker reports: delivered when the store answered 2xx, otherwise the kind of failure; an old report or a wrong send number changes nothing.
  v_res := public.finish_commission_claim_send(k_a, 1, '{"outcome":"responded"}'::jsonb);
  assert (v_res ->> 'ok')::boolean and (select last_send_outcome from public.commission_claims where id = k_a) = 'responded', 'a store that answered';
  assert (public.finish_commission_claim_send(k_a, 1, '{"outcome":"failed","failureKind":"timeout"}'::jsonb) ->> 'ignored')::boolean and (select last_send_outcome from public.commission_claims where id = k_a) = 'responded', 'the same report twice changes nothing';
  v_res := public.finish_commission_claim_send(k_b, 1, '{"outcome":"failed","failureKind":"timeout"}'::jsonb);
  assert not (v_res ->> 'ok')::boolean and (select last_send_outcome from public.commission_claims where id = k_b) = 'timeout', 'a silent store is a timeout';
  v_res := public.finish_commission_claim_send(k_c, 1, '{"outcome":"failed","failureKind":"made-up"}'::jsonb);
  assert (select last_send_outcome from public.commission_claims where id = k_c) = 'network', 'an unknown failure kind is recorded as a network failure, never as free text';
  assert (public.finish_commission_claim_send(k_d, 2, '{"outcome":"responded"}'::jsonb) ->> 'ignored')::boolean and (select last_send_outcome from public.commission_claims where id = k_d) is null, 'a report for another send number is ignored';
  assert (public.finish_commission_claim_send(gen_random_uuid(), 1, '{"outcome":"responded"}'::jsonb) ->> 'ignored')::boolean, 'a claim that does not exist is ignored';
  -- the next slot: a store with no usable address, then a disabled one, is recorded as such; the debt alert is not repeated within its day.
  perform set_config('elan.claim_write', 'on', true);
  update public.commission_claims set last_slot_key = null where id in (k_a, k_b, k_c, k_d, k_e, k_g);
  perform set_config('elan.claim_write', 'off', true);
  update public.store_integrations set webhook_secret = 'short' where store_id = v_store;
  v_out := public.claim_commission_claim_sends(50);
  assert jsonb_array_length(v_out) = 0 and (select count(*) from public.commission_claims where id in (k_a, k_b, k_c, k_d, k_e, k_g) and send_count = 2 and last_send_outcome = 'not_connected') = 6, 'a store with no signing secret is not connected: counted, nothing sent';
  assert (select count(*) from public.notifications where type = 'commission_claim_overdue' and recipient_role = 'platform_admin' and request_id = v_e) = 1, 'the debt alert is not repeated the same day';
  assert (select count(*) from public.notifications where type = 'commission_claim_reminder' and recipient_role = 'platform_admin' and request_id = v_a and is_read = false) = 1
     and (select count(*) from public.notifications where type = 'commission_claim_reminder' and recipient_role = 'platform_admin' and request_id = v_a) = 2, 'one unread reminder per claim: the earlier one was marked read';
  update public.store_integrations set webhook_secret = 'fake-webhook-secret-for-test-0000000000', enabled = false where store_id = v_store;
  perform set_config('elan.claim_write', 'on', true);
  update public.commission_claims set last_slot_key = null where id in (k_a, k_b, k_c, k_d, k_e, k_g);
  perform set_config('elan.claim_write', 'off', true);
  v_out := public.claim_commission_claim_sends(50);
  assert jsonb_array_length(v_out) = 0 and (select count(*) from public.commission_claims where id in (k_a, k_b, k_c, k_d, k_e, k_g) and send_count = 3 and last_send_outcome = 'integration_disabled') = 6, 'a disabled integration is recorded as such';
  update public.store_integrations set enabled = true where store_id = v_store;

  -- 9. Every way the database refuses a payment: it answers with the reason, writes the attempt down, and changes nothing else.
  perform pg_temp.expect(format($q$select public.platform_accept_claim_payment(%L, %L, 1, 'BANK-1', 'bank_transfer', %L, %L, null)$q$, v_store, array[k_a], v_today, ev1), 'An actor is required');
  perform pg_temp.expect(format($q$select public.platform_accept_claim_payment(%L, %L, 1, 'BANK-1', 'bank_transfer', %L, %L, %L)$q$, gen_random_uuid(), array[k_a], v_today, ev1, v_actor), 'Store not found');
  v_res := pg_temp.accept(v_store, '{}'::uuid[], 1, 'BANK-TEST-0001', 'bank_transfer', v_today, ev1);
  assert not (v_res ->> 'accepted')::boolean and v_res ->> 'reason' = 'claims_invalid', 'no claim chosen';
  v_res := pg_temp.accept(v_store, null, 1, 'BANK-TEST-0001', 'bank_transfer', v_today, ev1);
  assert v_res ->> 'reason' = 'claims_invalid', 'no list at all';
  v_res := pg_temp.accept(v_other, array[k_a], am_a, 'BANK-TEST-0001', 'bank_transfer', v_today, ev_other);
  assert v_res ->> 'reason' = 'claims_invalid', 'a claim of another store';
  v_res := pg_temp.accept(v_store, array[gen_random_uuid()], 1, 'BANK-TEST-0001', 'bank_transfer', v_today, ev1);
  assert v_res ->> 'reason' = 'claims_invalid', 'a claim that does not exist';
  v_res := pg_temp.accept(v_store, (select array_agg(gen_random_uuid()) from generate_series(1, 51)), 1, 'BANK-TEST-0001', 'bank_transfer', v_today, ev1);
  assert v_res ->> 'reason' = 'claims_invalid', 'more than fifty at once';
  v_res := pg_temp.accept(v_store, array[k_a, k_b], am_a + am_b + 0.01, 'BANK-TEST-0001', 'bank_transfer', v_today, ev1);
  assert v_res ->> 'reason' = 'amount_mismatch', 'a piastre too much';
  v_res := pg_temp.accept(v_store, array[k_a, k_b], am_a + am_b - 0.01, 'BANK-TEST-0001', 'bank_transfer', v_today, ev1);
  assert v_res ->> 'reason' = 'amount_mismatch', 'a piastre too little';
  v_res := pg_temp.accept(v_store, array[k_a, k_b], am_a, 'BANK-TEST-0001', 'bank_transfer', v_today, ev1);
  assert v_res ->> 'reason' = 'amount_mismatch', 'the sum of one of the two is not the sum of both';
  v_res := pg_temp.accept(v_store, array[k_a, k_b], null, 'BANK-TEST-0001', 'bank_transfer', v_today, ev1);
  assert v_res ->> 'reason' = 'amount_mismatch', 'no amount';
  v_res := pg_temp.accept(v_store, array[k_a, k_b, k_a], am_a + am_b, 'BANK-TEST-0001', 'bank_transfer', v_today, null);
  assert v_res ->> 'reason' = 'evidence_missing', 'the same claim twice in the list counts once (the amount is right), and no document is no payment';
  foreach v_trk in array array['ab', '----', '   '] loop
    v_res := pg_temp.accept(v_store, array[k_a, k_b], am_a + am_b, v_trk, 'bank_transfer', v_today, ev1);
    assert v_res ->> 'reason' = 'reference_invalid', 'a reference that is too short or has no letter or digit: "' || v_trk || '"';
  end loop;
  v_res := pg_temp.accept(v_store, array[k_a, k_b], am_a + am_b, null, 'bank_transfer', v_today, ev1);
  assert v_res ->> 'reason' = 'reference_invalid', 'no reference';
  v_res := pg_temp.accept(v_store, array[k_a, k_b], am_a + am_b, 'BANK-TEST-0001', 'cheque', v_today, ev1);
  assert v_res ->> 'reason' = 'method_invalid', 'a method the platform does not know';
  v_res := pg_temp.accept(v_store, array[k_a, k_b], am_a + am_b, 'BANK-TEST-0001', null, v_today, ev1);
  assert v_res ->> 'reason' = 'method_invalid', 'no method';
  v_res := pg_temp.accept(v_store, array[k_a, k_b], am_a + am_b, 'BANK-TEST-0001', 'bank_transfer', v_today + 1, ev1);
  assert v_res ->> 'reason' = 'date_invalid', 'a payment dated tomorrow';
  v_res := pg_temp.accept(v_store, array[k_a, k_b], am_a + am_b, 'BANK-TEST-0001', 'bank_transfer', v_today - 1, ev1);
  assert v_res ->> 'reason' = 'date_invalid', 'a payment dated before the claim was issued';
  v_res := pg_temp.accept(v_store, array[k_a, k_b], am_a + am_b, 'BANK-TEST-0001', 'bank_transfer', null, ev1);
  assert v_res ->> 'reason' = 'date_invalid', 'no date';
  v_res := pg_temp.accept(v_store, array[k_a, k_b], am_a + am_b, 'BANK-TEST-0001', 'bank_transfer', v_today, gen_random_uuid());
  assert v_res ->> 'reason' = 'evidence_missing', 'a document that does not exist';
  v_res := pg_temp.accept(v_store, array[k_a, k_b], am_a + am_b, 'BANK-TEST-0001', 'bank_transfer', v_today, ev_other);
  assert v_res ->> 'reason' = 'evidence_missing', 'another store''s document';
  assert not exists (select 1 from public.commission_payments) and (select count(*) from public.commission_claims where id in (k_a, k_b, k_c, k_d, k_e, k_g) and status in ('issued', 'overdue') and payment_id is null) = 6
     and (select count(*) from public.commissions c join public.store_order_request_items i on i.id = c.store_order_request_item_id where i.request_id in (v_a, v_b, v_c, v_d) and c.status = 'payable') = 4
     and (select count(*) from public.store_freezes where store_id = v_store and lifted_at is null) = 3, 'a refusal changes nothing: no payment, claims still open, commissions still payable, freezes still there';
  assert (select count(distinct detail ->> 'reason') from public.commission_claim_entries where kind = 'payment_rejected') = 6
     and not exists (select 1 from public.commission_claim_entries where kind = 'payment_rejected' and actor is distinct from v_actor), 'every refusal is written down under the admin''s name, with its reason';
  assert exists (select 1 from public.commission_claim_entries where kind = 'payment_rejected' and claim_id = k_a and detail ->> 'reason' = 'amount_mismatch' and (detail ->> 'claimsTotal')::numeric = am_a + am_b and (detail ->> 'amount')::numeric = am_a + am_b + 0.01), 'the entry says what was typed against what was owed';
  assert exists (select 1 from public.commission_claim_entries where kind = 'payment_rejected' and claim_id is null and store_id = v_store and detail ->> 'reason' = 'claims_invalid'), 'a refusal that names no real claim is written against the store';

  -- 10. The old path to a payment is closed for a commission that belongs to a claim, and nothing marks a commission or a claim paid by hand.
  perform pg_temp.expect(format($q$select public.platform_request_commission_settlement(%L, %L)$q$, (select c.id from public.commissions c join public.store_order_request_items i on i.id = c.store_order_request_item_id where i.request_id = v_c), v_actor), 'Commission belongs to a claim');
  perform pg_temp.expect(format($q$update public.commissions set status = 'paid', paid_at = now(), payment_reference = 'HAND-1', paid_by = %L where store_order_request_item_id in (select id from public.store_order_request_items where request_id = %L)$q$, v_actor, v_c), 'Commission requires a paid settlement');
  perform set_config('elan.claim_write', 'on', true);
  perform pg_temp.expect(format($q$update public.commission_claims set status = 'paid', paid_at = now() where id = %L$q$, k_g), 'commission_claims_paid_has_payment');
  perform set_config('elan.claim_write', 'off', true);
  perform pg_temp.expect(format($q$update public.commission_claims set status = 'paid', paid_at = now() where id = %L$q$, k_g), 'changes only through its functions');

  -- 11. A payment the database accepts: the exact sum of the chosen claims, a reference and a document nobody used. It pays both claims and their commissions in one step, under the admin's name.
  v_res := pg_temp.accept(v_store, array[k_b, k_a], am_a + am_b, '  bank-test-0001 ', 'bank_transfer', v_today, ev1);
  assert (v_res ->> 'accepted')::boolean and not (v_res ->> 'duplicate')::boolean and (v_res ->> 'claims')::integer = 2 and (v_res ->> 'freezesLifted')::integer = 0 and v_res ->> 'storeStatus' = 'inactive', 'accepted; the store is still frozen for the other orders';
  select * into v_pay from public.commission_payments where id = (v_res ->> 'paymentId')::uuid;
  assert v_pay.store_id = v_store and v_pay.amount = am_a + am_b and v_pay.currency = 'EGP' and v_pay.reference = 'bank-test-0001' and v_pay.method = 'bank_transfer' and v_pay.paid_on = v_today
     and v_pay.evidence_id = ev1 and v_pay.claim_count = 2 and v_pay.accepted_by = v_actor, 'the payment is written as the admin typed it, the reference trimmed';
  assert (select count(*) from public.commission_claims where id in (k_a, k_b) and status = 'paid' and payment_id = v_pay.id and paid_at = v_pay.accepted_at) = 2, 'both claims are paid by it';
  assert (select count(*) from public.commissions c join public.store_order_request_items i on i.id = c.store_order_request_item_id
           where i.request_id in (v_a, v_b) and c.status = 'paid' and c.payment_reference = 'bank-test-0001' and c.paid_by = v_actor and c.paid_at = v_pay.accepted_at) = 2, 'and so are their commissions';
  assert (select count(*) from public.commissions c join public.store_order_request_items i on i.id = c.store_order_request_item_id where i.request_id in (v_c, v_d) and c.status = 'payable') = 2
     and (select count(*) from public.commission_claims where id in (k_c, k_d, k_e, k_g) and status in ('issued', 'overdue')) = 4, 'the other claims are untouched';
  assert (select count(*) from public.commission_claim_entries where kind = 'payment_accepted' and claim_id in (k_a, k_b) and (detail ->> 'paymentId')::uuid = v_pay.id and actor = v_actor) = 2, 'written down for each claim';
  assert exists (select 1 from public.platform_audit_log where action = 'commission_claims_paid' and target_id::text = v_pay.id::text and actor_id = v_actor and (details ->> 'amount')::numeric = am_a + am_b), 'the platform''s audit log has it';
  assert (select count(*) from public.notifications where type = 'commission_claim_paid' and recipient_role = 'store_admin' and store_id = v_store) = 1, 'the store''s dashboard is told';
  -- the same payment again (a double click, a retry) is accepted once and answered the same way
  v_res := pg_temp.accept(v_store, array[k_a, k_b], am_a + am_b, 'BANK-TEST-0001', 'bank_transfer', v_today, ev1);
  assert (v_res ->> 'accepted')::boolean and (v_res ->> 'duplicate')::boolean and (select count(*) from public.commission_payments) = 1
     and (select count(*) from public.commission_claim_entries where kind = 'payment_accepted') = 2, 'a repeat writes nothing new';
  v_res := pg_temp.accept(v_store, array[k_a, k_b], am_a + am_b, 'OTHER-REF-0001', 'bank_transfer', v_today, ev2);
  assert v_res ->> 'reason' = 'already_paid', 'the same claims with another reference are not paid twice';
  v_res := pg_temp.accept(v_store, array[k_a, k_c], am_a + am_c, 'OTHER-REF-0002', 'bank_transfer', v_today, ev2);
  assert v_res ->> 'reason' = 'already_paid', 'one paid claim among the chosen ones is enough to refuse';
  v_res := pg_temp.accept(v_store, array[k_c], am_c, 'BANK-TEST-0001', 'bank_transfer', v_today, ev2);
  assert v_res ->> 'reason' = 'reference_reused', 'a reference already used (any case, any spacing) pays nothing else';
  v_res := pg_temp.accept(v_store, array[k_c], am_c, 'BANK-TEST-0002', 'bank_transfer', v_today, ev1);
  assert v_res ->> 'reason' = 'evidence_reused', 'a document already used for a payment pays nothing else';
  assert (select count(distinct detail ->> 'reason') from public.commission_claim_entries where kind = 'payment_rejected') = 9, 'all nine reasons have been seen and written';
  v_res := pg_temp.accept(v_store, array[k_c], am_c, 'BANK-TEST-0002', 'wallet', v_today, ev2);
  assert (v_res ->> 'accepted')::boolean and (v_res ->> 'claims')::integer = 1, 'one claim can be paid alone';
  assert (select count(*) from public.notifications where type = 'commission_claim_paid' and recipient_role = 'store_admin' and store_id = v_store) = 2, 'a second notice to the store';

  -- 12. Paid is final, and the three records of money are append-only; the reference and the document are unique in the table itself, not only in the function.
  perform set_config('elan.claim_write', 'on', true);
  perform pg_temp.expect(format($q$update public.commission_claims set send_count = 99 where id = %L$q$, k_a), 'A paid commission claim never changes');
  perform set_config('elan.claim_write', 'off', true);
  perform pg_temp.expect(format($q$delete from public.commission_claims where id = %L$q$, k_a), 'is never deleted');
  perform pg_temp.expect(format($q$update public.commission_payments set amount = 1 where id = %L$q$, v_pay.id), 'append-only');
  perform pg_temp.expect(format($q$delete from public.commission_payments where id = %L$q$, v_pay.id), 'append-only');
  perform pg_temp.expect(format($q$update public.commission_claim_entries set kind = 'issued' where claim_id = %L$q$, k_a), 'append-only');
  perform pg_temp.expect(format($q$delete from public.commission_claim_entries where claim_id = %L$q$, k_a), 'append-only');
  perform pg_temp.expect(format($q$insert into public.commission_payments (store_id, amount, reference, method, paid_on, evidence_id, claim_count, accepted_by) values (%L, 1, 'BANK-TEST-0001', 'cash', %L, %L, 1, %L)$q$, v_store, v_today, ev3, v_actor), 'commission_payments_reference_key');
  perform pg_temp.expect(format($q$insert into public.commission_payments (store_id, amount, reference, method, paid_on, evidence_id, claim_count, accepted_by) values (%L, 1, 'BRAND-NEW-REF', 'cash', %L, %L, 1, %L)$q$, v_store, v_today, ev1, v_actor), 'duplicate key value');

  -- 13. One payment can cover claims of different kinds, and lifts what its claims caused: E's two freezes (the missing notice and the unpaid claim) go, the store stays frozen for G.
  v_res := pg_temp.accept(v_store, array[k_d, k_e], am_d + am_e, 'BANK-TEST-0003', 'instapay', v_today, ev3);
  assert (v_res ->> 'accepted')::boolean and (v_res ->> 'claims')::integer = 2 and (v_res ->> 'freezesLifted')::integer = 2 and v_res ->> 'storeStatus' = 'inactive', 'two freezes lifted, and the store waits for the third';
  assert (select count(*) from public.store_freezes where store_id = v_store and request_id = v_e and lifted_at is not null and lift_basis like '%BANK-TEST-0003%') = 2
     and (select count(*) from public.store_freezes where store_id = v_store and lifted_at is null) = 1, 'each lifted freeze keeps the claim and the reference as its basis';
  assert (select count(*) from public.commission_claim_entries where kind = 'freeze_lifted' and claim_id = k_e) = 2 and (select status from public.stores where id = v_store) = 'inactive', 'written down; the store is still out of the storefront';
  assert exists (select 1 from public.order_discrepancies where request_id = v_e and kind = 'notice_missing' and status = 'open'), 'paying does not close the missing-notice case: only evidence does';

  -- 14. A claim whose figure later differs: the carrier proves a delivery whose window is over after a return was recorded; the claim stays as issued and the admin is told.
  insert into public.store_order_item_adjustments (request_id, request_item_id, adjustment_type, status, quantity, amount, currency, reason)
  select v_g, id, 'return', 'completed', 1, 120, 'EGP', 'Synthetic return before the proof' from public.store_order_request_items where request_id = v_g;
  select tracking_number into v_trk from public.store_order_requests where id = v_g;
  insert into public.store_shipments (request_id, store_id, carrier_name, tracking_code, shipping_status) values (v_g, v_store, 'Aramex', 'WB-' || v_trk, 'in_transit');
  update public.store_shipments set shipping_status = 'delivered', delivered_at = now() - interval '20 days' where request_id = v_g;
  perform private.apply_delivery_proof(v_g, 'carrier:settle-g');
  v_n := private.release_due_commissions();
  assert v_n = 0 and (select amount from public.commission_claims where id = k_g) = am_g, 'no second claim for the order, and the issued figure stays';
  assert exists (select 1 from public.commission_claim_entries where kind = 'amount_differs' and claim_id = k_g and (detail ->> 'claimed')::numeric = am_g and (detail ->> 'reconciled')::numeric < am_g)
     and exists (select 1 from public.notifications where type = 'claim_amount_differs' and recipient_role = 'platform_admin' and request_id = v_g), 'the difference is written down and the admin is told';

  -- 15. The last claim is paid by its own (issued) figure; with it the last freeze goes and the store is back, with its own offers.
  v_res := pg_temp.accept(v_store, array[k_g], am_g, 'BANK-TEST-0004', 'cash', v_today, ev4);
  assert (v_res ->> 'accepted')::boolean and (v_res ->> 'freezesLifted')::integer = 1 and v_res ->> 'storeStatus' = 'active', 'the last freeze is lifted and the store is active again';
  assert (select count(*) from public.commissions c join public.store_order_request_items i on i.id = c.store_order_request_item_id where i.request_id = v_g and c.status = 'paid') = 1
     and not exists (select 1 from public.store_freezes where store_id = v_store and lifted_at is null), 'its commission is paid and nothing keeps the store frozen';
  assert (select count(*) from public.commission_claims where id in (k_a, k_b, k_c, k_d, k_e, k_g) and status = 'paid') = 6 and (select count(*) from public.commission_payments) = 4
     and (select count(*) from public.notifications where type = 'commission_claim_paid' and recipient_role = 'store_admin' and store_id = v_store) = 4, 'six claims, four payments, four notices';
  assert (select count(*) from public.commission_claims where status = 'paid' and payment_id is null) = 0, 'no claim is paid without a payment';
  assert jsonb_array_length(public.claim_commission_claim_sends(50)) = 0, 'a paid claim is never sent again';
end
$$;

rollback;
