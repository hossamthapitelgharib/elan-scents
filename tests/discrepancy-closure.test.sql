-- Real-database test for supabase/migrations/<version>_stage3_discrepancy_closure.sql
-- (stage 3 of docs/purchase-flow-correction-plan.ar.md, steps 8 and 9 of docs/purchase-flow-final.ar.md: a mismatch between the merchant's second notice and the
--  platform's notice opens a discrepancy; a discrepancy is closed ONLY by close_order_discrepancy(), and only when the DATABASE finds the evidence in its own records;
--  no commission becomes payable for an order with an open discrepancy).
-- Run AFTER the migration (or with the migration text first, in the same transaction), as the project owner. Everything is rolled back.
-- Synthetic users only; the integration row, the payment channel and the carrier channel (fake addresses, fake keys) live and die inside the transaction.
-- Order of the story: structure and grants; the numbers a notice lacks (what the closing function refuses and logs, then the evidence, then the closure);
-- a mismatching notice and the commission guard; a notice that never came; the carrier kinds with their evidence (each needs a record that arrived AFTER the case
-- was opened); a payment of less than the products; the kinds that have no evidence rule yet stay open; the log of attempts is append-only.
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

-- The open discrepancy of a kind for an order (the newest), or null.
create function pg_temp.disc(p_request uuid, p_kind text) returns uuid language sql as $f$
  select id from public.order_discrepancies where request_id = p_request and kind = p_kind and status = 'open' order by opened_at desc, id limit 1
$f$;

-- A closing attempt the way the server makes it (well-formed input; the database judges the evidence).
create function pg_temp.try_close(p_disc uuid, p_type text) returns jsonb language sql as $f$
  select public.close_order_discrepancy(p_disc, p_type, 'تصحيح بعد المراجعة', 'تمت المراجعة وفق الدليل المسجل في القاعدة', 'REF-TEST-1', 'b0000000-0000-4000-8000-0000000000f9'::uuid)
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
  v_actor constant uuid := 'b0000000-0000-4000-8000-0000000000f9';
  v_u uuid[] := array[]::uuid[];
  v_store uuid; a1 public.store_products;
  v_ch uuid; v_r jsonb;
  v_a uuid; v_b uuid; v_bc uuid; v_c uuid; v_d uuid; v_e uuid; v_f uuid; v_g uuid;
  v_trk text; v_x uuid; v_d1 uuid; v_d2 uuid; v_d3 uuid; v_d4 uuid; v_d5 uuid; v_d6 uuid;
  v_com public.commissions; v_comc public.commissions; v_kind text; v_type text;
begin
  select sp.store_id into v_store from public.store_products sp join public.stores s on s.id = sp.store_id
   where s.status = 'active' group by sp.store_id order by sp.store_id limit 1;
  assert v_store is not null, 'an active store with products exists to test with';
  select * into a1 from public.store_products where store_id = v_store order by id limit 1;
  update public.store_products set is_available = true, stock_quantity = 100, price = 120.00 where id = a1.id;
  -- A commission accrues only for a store that has its commercial terms (15 percent and a return window, which the owner sets per store when the store is linked; 14 is only a synthetic value for this test). The live stores do not have them yet, and this changes nothing outside the rollback.
  perform public.platform_set_store_commercial_terms(v_store, 14, null);
  -- Tracking numbers carry the store's order code (a store without one cannot be numbered): a store that has none gets a test code, inside the rollback.
  update public.stores set order_code = 'CLOSURETEST' where id = v_store and order_code is null;
  insert into auth.users (id, aud, role, email, raw_user_meta_data) values (v_actor, 'authenticated', 'authenticated', 'closure-admin@example.invalid', '{"full_name":"Closure Admin"}'::jsonb);
  for i in 1 .. 8 loop
    v_u := v_u || ('b0000000-0000-4000-8000-0000000000' || lpad(to_hex(192 + i), 2, '0'))::uuid;
    -- Confirmed accounts: an order needs a customer number, and the number is given when the e-mail is confirmed.
    insert into auth.users (id, aud, role, email, email_confirmed_at, raw_user_meta_data)
    values (v_u[i], 'authenticated', 'authenticated', 'closure-' || i || '@example.invalid', now(), '{"full_name":"Closure Test"}'::jsonb);
    insert into public.customer_details (user_id, full_name, phone, governorate, city, address, building_no, ship_same)
    values (v_u[i], 'احمد محمد علي حسن', '01012345678', 'القاهرة', 'القاهرة', 'شارع التحرير', '5', true);
  end loop;
  insert into public.store_integrations (store_id, enabled, base_url, cart_url, api_base_url, catalog_endpoint, api_key, webhook_secret, notes, order_endpoint, payment_hosts)
  values (v_store, true, 'https://merchant.example.invalid', 'https://merchant.example.invalid/cart', 'https://merchant.example.invalid/api',
          '/catalog', 'fake-api-key-for-test', 'fake-webhook-secret-for-test-0000000000', '', 'https://merchant.example.invalid/elan/orders', array['pay.example.invalid']);
  insert into public.store_payment_channels (store_id, provider, verification_key, status, verified_at) values (v_store, 'testpay', 'fake-verification-key-0000', 'verified', now());
  v_r := public.platform_issue_carrier_secret(v_store, 'bosta', repeat('a1', 32), '', v_actor);
  v_ch := (v_r->>'id')::uuid;

  -- 0. Structure, grants and who may call what: everything here is server-only.
  assert (select relrowsecurity from pg_class where oid = 'public.order_discrepancy_entries'::regclass), 'row level security is on for the log of closing attempts';
  assert not has_table_privilege('anon', 'public.order_discrepancy_entries', 'select') and not has_table_privilege('authenticated', 'public.order_discrepancy_entries', 'select')
     and not has_table_privilege('authenticated', 'public.order_discrepancy_entries', 'insert') and not has_table_privilege('authenticated', 'public.order_discrepancy_entries', 'update')
     and not has_table_privilege('authenticated', 'public.order_discrepancy_entries', 'delete') and not has_table_privilege('anon', 'public.order_discrepancy_entries', 'insert'), 'no browser token reads or writes the log';
  assert has_table_privilege('service_role', 'public.order_discrepancy_entries', 'select') and has_table_privilege('service_role', 'public.order_discrepancy_entries', 'insert')
     and not has_table_privilege('service_role', 'public.order_discrepancy_entries', 'update') and not has_table_privilege('service_role', 'public.order_discrepancy_entries', 'delete')
     and not has_table_privilege('service_role', 'public.order_discrepancy_entries', 'truncate'), 'the server reads and appends, never rewrites or empties';
  assert has_function_privilege('service_role', 'public.close_order_discrepancy(uuid, text, text, text, text, uuid)', 'execute'), 'the server closes a discrepancy';
  assert not (has_function_privilege('anon', 'public.close_order_discrepancy(uuid, text, text, text, text, uuid)', 'execute')
           or has_function_privilege('authenticated', 'public.close_order_discrepancy(uuid, text, text, text, text, uuid)', 'execute')
           or has_function_privilege('authenticated', 'private.discrepancy_evidence(public.order_discrepancies)', 'execute')
           or has_function_privilege('authenticated', 'private.order_has_open_discrepancy(uuid)', 'execute')
           or has_function_privilege('authenticated', 'private.open_discrepancy(uuid, text, text, jsonb)', 'execute')), 'no browser token closes a discrepancy or reads its evidence';
  begin
    insert into public.order_discrepancies (request_id, store_id, kind, source_ref) values (gen_random_uuid(), v_store, 'made_up_kind', 'test:made-up');
    raise exception 'FAIL: a made-up kind of discrepancy was accepted';
  exception when check_violation then null; end;

  -- A. The numbers a notice lacks. A first notice without the invoice number opens ONE case; a second notice that also changes the quantity opens two more.
  v_a := pg_temp.approved(v_u[1], v_store, a1.id, 2, 'closure-key-0001');
  v_r := pg_temp.pay(v_store, v_a, 240, 'a');
  assert (v_r->>'applied')::boolean and (select payment_status from public.store_order_requests where id = v_a) = 'paid', 'the provider''s success is applied';
  assert not exists (select 1 from public.order_discrepancies where request_id = v_a), 'paying exactly the price of the products opens nothing';
  v_r := public.receive_store_order_notification(pg_temp.notice(v_a, 'a-n1') - 'merchantInvoiceNumber');
  assert (v_r->>'matched')::boolean is false, 'a notice without the invoice number does not match: ' || v_r::text;
  assert (select count(*) from public.order_discrepancies where request_id = v_a) = 1
     and (select count(*) from public.order_discrepancies where request_id = v_a and kind = 'merchant_numbers_missing' and status = 'open') = 1, 'it opens exactly one case, about the missing number';
  assert (select detail->'fields' from public.order_discrepancies where request_id = v_a) = '["merchantInvoiceNumber"]'::jsonb, 'the case names the field that is missing';
  assert (public.receive_store_order_notification(pg_temp.notice(v_a, 'a-n1') - 'merchantInvoiceNumber')->>'duplicate')::boolean
     and (select count(*) from public.order_discrepancies where request_id = v_a) = 1, 'a replayed notice opens no second case';
  v_r := public.receive_store_order_notification(jsonb_set(pg_temp.notice(v_a, 'a-n2') - 'merchantInvoiceNumber', '{items,0,quantity}', '99'::jsonb));
  assert (v_r->>'matched')::boolean is false, 'a notice with another quantity does not match';
  assert (select count(*) from public.order_discrepancies where request_id = v_a and kind = 'notice_mismatch' and status = 'open') = 1
     and (select count(*) from public.order_discrepancies where request_id = v_a and kind = 'merchant_numbers_missing' and status = 'open') = 2, 'the second notice opens a case for its content and a case for its missing number';
  assert (select detail->'fields' ? 'items' from public.order_discrepancies where request_id = v_a and kind = 'notice_mismatch'), 'the content case names the items';
  select id into v_d1 from public.order_discrepancies where request_id = v_a and kind = 'merchant_numbers_missing'
     and source_ref = 'notice:' || (select id from public.store_order_notifications where request_id = v_a and idempotency_key = 'a-n1') || ':numbers';
  select id into v_d2 from public.order_discrepancies where request_id = v_a and kind = 'merchant_numbers_missing'
     and source_ref = 'notice:' || (select id from public.store_order_notifications where request_id = v_a and idempotency_key = 'a-n2') || ':numbers';
  v_d3 := pg_temp.disc(v_a, 'notice_mismatch');
  assert v_d1 is not null and v_d2 is not null and v_d3 is not null and v_d1 <> v_d2, 'each case is tied to the notice that opened it';

  -- Malformed input is refused (nothing is logged); a well-formed attempt without the evidence is refused AND logged with its reason.
  perform pg_temp.expect(format($q$select public.close_order_discrepancy(%L::uuid, 'bogus', 'تصحيح بعد المراجعة', 'ملاحظة كافية للاختبار', 'REF-1', %L::uuid)$q$, v_d1, v_actor), 'Invalid reason type');
  perform pg_temp.expect(format($q$select public.close_order_discrepancy(%L::uuid, 'numbers_completed', 'x', 'ملاحظة كافية للاختبار', 'REF-1', %L::uuid)$q$, v_d1, v_actor), 'Invalid treatment');
  perform pg_temp.expect(format($q$select public.close_order_discrepancy(%L::uuid, 'numbers_completed', 'تصحيح بعد المراجعة', 'short', 'REF-1', %L::uuid)$q$, v_d1, v_actor), 'Invalid note');
  perform pg_temp.expect(format($q$select public.close_order_discrepancy(%L::uuid, 'numbers_completed', 'تصحيح بعد المراجعة', 'ملاحظة كافية للاختبار', '  ', %L::uuid)$q$, v_d1, v_actor), 'Invalid reference');
  perform pg_temp.expect(format($q$select public.close_order_discrepancy(%L::uuid, 'numbers_completed', 'تصحيح بعد المراجعة', 'ملاحظة كافية للاختبار', 'REF-1', %L::uuid)$q$, v_d1, null), 'An actor is required');
  perform pg_temp.expect(format($q$select public.close_order_discrepancy(%L::uuid, 'numbers_completed', 'تصحيح بعد المراجعة', 'ملاحظة كافية للاختبار', 'REF-1', %L::uuid)$q$, gen_random_uuid(), v_actor), 'Discrepancy not found');
  perform pg_temp.expect(format($q$select public.close_order_discrepancy(%L::uuid, 'numbers_completed', 'تصحيح بعد المراجعة', 'ملاحظة كافية للاختبار', 'REF-1', %L::uuid)$q$, null, v_actor), 'Discrepancy not found');
  assert (select count(*) from public.order_discrepancy_entries where request_id = v_a) = 0, 'malformed input logs nothing';
  v_r := pg_temp.try_close(v_d1, 'corrected_notice');
  assert not (v_r->>'accepted')::boolean and v_r->>'reason' = 'This kind of discrepancy is closed only by evidence of type numbers_completed', 'the wrong type of reason is refused: ' || v_r::text;
  v_r := pg_temp.try_close(v_d1, 'numbers_completed');
  assert not (v_r->>'accepted')::boolean and v_r->>'reason' = 'The database holds no evidence of that type for this order', 'the right type without the evidence is refused: ' || v_r::text;
  assert (select status from public.order_discrepancies where id = v_d1) = 'open', 'a refused attempt closes nothing';
  assert (select count(*) from public.order_discrepancy_entries where discrepancy_id = v_d1 and outcome = 'rejected' and actor = v_actor and rejection is not null) = 2
     and (select count(*) from public.order_discrepancy_entries where discrepancy_id = v_d1) = 2, 'both refused attempts are logged with who tried and why they failed';

  -- Nothing but close_order_discrepancy changes a discrepancy.
  perform pg_temp.expect(format($q$update public.order_discrepancies set status = 'closed', closed_at = now() where id = %L$q$, v_d1), 'A discrepancy is closed only by close_order_discrepancy');
  perform pg_temp.expect(format($q$update public.order_discrepancies set detail = '{}'::jsonb where id = %L$q$, v_d1), 'A discrepancy keeps what it recorded');
  perform pg_temp.expect(format($q$update public.order_discrepancies set kind = 'carrier_unpaid' where id = %L$q$, v_d1), 'A discrepancy keeps what it recorded');
  begin
    delete from public.order_discrepancies where id = v_d1;
    raise exception 'FAIL: a discrepancy was deleted';
  exception when raise_exception then
    assert sqlerrm not like 'FAIL:%', 'a discrepancy is never deleted: ' || sqlerrm;
  end;

  -- The complete notice arrives: the numbers are recorded by the match, and that is the evidence.
  v_r := public.receive_store_order_notification(pg_temp.notice(v_a, 'a-n3'));
  assert (v_r->>'matched')::boolean, 'the complete notice matches: ' || v_r::text;
  assert (select merchant_order_number is not null and merchant_invoice_number is not null from public.store_order_requests where id = v_a), 'the match records both merchant numbers';
  assert (select count(*) from public.order_discrepancies where request_id = v_a and kind in ('notice_mismatch', 'merchant_numbers_missing')) = 3, 'a matching notice opens no case';
  v_r := pg_temp.try_close(v_d1, 'numbers_completed');
  assert (v_r->>'accepted')::boolean and v_r->'evidence' ? 'merchantOrderNumber' and v_r->'evidence' ? 'merchantInvoiceNumber', 'with the numbers recorded the case closes: ' || v_r::text;
  assert (select status = 'closed' and closed_at is not null and closure->>'reasonType' = 'numbers_completed' and (closure->>'actor')::uuid = v_actor
                 and (closure->>'entryId')::uuid = (v_r->>'entryId')::uuid from public.order_discrepancies where id = v_d1), 'the closure records the type, the actor and the entry';
  assert (select count(*) from public.order_discrepancy_entries where discrepancy_id = v_d1) = 3
     and (select count(*) from public.order_discrepancy_entries where discrepancy_id = v_d1 and outcome = 'accepted') = 1, 'two refusals and the one acceptance are all in the log';
  perform pg_temp.expect(format($q$select pg_temp.try_close(%L::uuid, 'numbers_completed')$q$, v_d1), 'Discrepancy is already closed');
  perform pg_temp.expect(format($q$update public.order_discrepancies set status = 'open' where id = %L$q$, v_d1), 'A closed discrepancy never changes');
  assert (pg_temp.try_close(v_d2, 'numbers_completed')->>'accepted')::boolean, 'the second numbers case closes with the same evidence';
  -- The content case needs a CORRECTED notice that arrived AFTER it opened: the complete notice above came at the same instant, so it does not count yet.
  v_r := pg_temp.try_close(v_d3, 'numbers_completed');
  assert not (v_r->>'accepted')::boolean and v_r->>'reason' = 'This kind of discrepancy is closed only by evidence of type corrected_notice', 'numbers are not a corrected notice';
  v_r := pg_temp.try_close(v_d3, 'corrected_notice');
  assert not (v_r->>'accepted')::boolean and v_r->>'reason' = 'The database holds no evidence of that type for this order', 'a notice that did not arrive after the case is not its correction';
  update public.store_order_notifications set received_at = now() + interval '1 minute' where request_id = v_a and idempotency_key = 'a-n3';
  v_r := pg_temp.try_close(v_d3, 'corrected_notice');
  assert (v_r->>'accepted')::boolean and v_r->'evidence' ? 'notificationId', 'a matched notice that arrived after the case closes it: ' || v_r::text;

  -- B. No claim for an order with an open case: the daily release skips it, a direct change is refused, and closing the case lets it go.
  v_b := pg_temp.approved(v_u[2], v_store, a1.id, 2, 'closure-key-0002');
  v_bc := pg_temp.approved(v_u[3], v_store, a1.id, 2, 'closure-key-0003');
  perform pg_temp.pay(v_store, v_b, 240, 'b');
  perform pg_temp.pay(v_store, v_bc, 240, 'bc');
  insert into public.store_shipments (request_id, store_id, carrier_name, tracking_code, shipping_status)
    select r.id, v_store, 'Aramex', 'WB-' || r.tracking_number, 'in_transit' from public.store_order_requests r where r.id in (v_b, v_bc);
  assert (public.receive_store_order_notification(pg_temp.notice(v_b, 'b-n1'))->>'matched')::boolean
     and (public.receive_store_order_notification(pg_temp.notice(v_bc, 'bc-n1'))->>'matched')::boolean, 'both orders'' notices match';
  -- (stage 4) the commission is the platform's own figure and starts only when the CARRIER proves the delivery, whatever the notice said.
  assert not exists (select 1 from public.commissions c join public.store_order_request_items i on i.id = c.store_order_request_item_id where i.request_id in (v_b, v_bc)), 'a matched merchant notice accrues no commission';
  update public.store_shipments set shipping_status = 'delivered', delivered_at = now() - interval '20 days' where request_id in (v_b, v_bc);
  perform private.apply_delivery_proof(v_b, 'carrier:closure-b');
  perform private.apply_delivery_proof(v_bc, 'carrier:closure-bc');
  select * into v_com from public.commissions where store_order_request_item_id in (select id from public.store_order_request_items where request_id = v_b) limit 1;
  assert found and v_com.status = 'pending', 'the order accrues a pending commission';
  select * into v_comc from public.commissions where store_order_request_item_id in (select id from public.store_order_request_items where request_id = v_bc) limit 1;
  assert found and v_comc.status = 'pending', 'the control order accrues one too';
  update public.commissions set return_deadline_at = now() - interval '1 second' where id in (v_com.id, v_comc.id);
  v_r := public.receive_store_order_notification(pg_temp.notice(v_b, 'b-n2', jsonb_build_object('merchantOrderNumber', 'M-OTHER')));
  assert (v_r->>'matched')::boolean is false and v_r->'mismatches' ? 'merchantOrderNumber.conflict', 'another order number is a recorded conflict: ' || v_r::text;
  v_d4 := pg_temp.disc(v_b, 'notice_mismatch');
  assert v_d4 is not null and (select detail->'fields' ? 'merchantOrderNumber.conflict' from public.order_discrepancies where id = v_d4), 'the conflict opens a content case (not a missing-number case)';
  perform private.release_due_commissions();
  assert (select status from public.commissions where id = v_com.id) = 'pending', 'the open case holds the claim back';
  assert (select status from public.commissions where id = v_comc.id) = 'payable', 'an order with no case is released as before';
  perform pg_temp.expect(format($q$update public.commissions set status = 'payable' where id = %L$q$, v_com.id), 'Order has an open discrepancy');
  assert (public.receive_store_order_notification(pg_temp.notice(v_b, 'b-n3'))->>'matched')::boolean, 'the merchant sends the corrected notice';
  update public.store_order_notifications set received_at = now() + interval '1 minute' where request_id = v_b and idempotency_key = 'b-n3';
  assert (pg_temp.try_close(v_d4, 'corrected_notice')->>'accepted')::boolean, 'the corrected notice closes the case';
  perform private.release_due_commissions();
  assert (select status from public.commissions where id = v_com.id) = 'payable', 'once the case is closed the claim is released';

  -- C. A notice that never came: any store_completed notice that arrives AFTER the case closes it.
  v_c := pg_temp.approved(v_u[4], v_store, a1.id, 2, 'closure-key-0004');
  perform pg_temp.pay(v_store, v_c, 240, 'c');
  perform private.open_discrepancy(v_c, 'notice_missing', 'test:notice_missing:c', jsonb_build_object('hoursLate', 72));
  v_d5 := pg_temp.disc(v_c, 'notice_missing');
  assert v_d5 is not null, 'the case for a missing notice opens';
  v_r := pg_temp.try_close(v_d5, 'numbers_completed');
  assert not (v_r->>'accepted')::boolean and v_r->>'reason' = 'This kind of discrepancy is closed only by evidence of type notice_arrived', 'a missing notice is closed by an arrived notice only';
  v_r := pg_temp.try_close(v_d5, 'notice_arrived');
  assert not (v_r->>'accepted')::boolean and v_r->>'reason' = 'The database holds no evidence of that type for this order', 'no notice, no closure';
  assert (public.receive_store_order_notification(pg_temp.notice(v_c, 'c-n1'))->>'matched')::boolean, 'the late notice arrives and matches';
  update public.store_order_notifications set received_at = now() - interval '1 hour' where request_id = v_c and idempotency_key = 'c-n1';
  assert not (pg_temp.try_close(v_d5, 'notice_arrived')->>'accepted')::boolean, 'a notice from before the case does not count';
  update public.store_order_notifications set received_at = now() + interval '1 minute' where request_id = v_c and idempotency_key = 'c-n1';
  v_r := pg_temp.try_close(v_d5, 'notice_arrived');
  assert (v_r->>'accepted')::boolean and v_r->'evidence' ? 'notificationId', 'the notice that arrived after the case closes it: ' || v_r::text;

  -- D. The carrier reported an order that was not paid: closed only by a payment the database holds.
  v_d := pg_temp.approved(v_u[5], v_store, a1.id, 2, 'closure-key-0005');
  perform private.open_discrepancy(v_d, 'carrier_unpaid', 'test:carrier_unpaid:d', '{}');
  v_x := pg_temp.disc(v_d, 'carrier_unpaid');
  v_r := pg_temp.try_close(v_x, 'carrier_confirmed');
  assert not (v_r->>'accepted')::boolean and v_r->>'reason' = 'This kind of discrepancy is closed only by evidence of type payment_recorded', 'an unpaid order is closed by a recorded payment only';
  v_r := pg_temp.try_close(v_x, 'payment_recorded');
  assert not (v_r->>'accepted')::boolean and v_r->>'reason' = 'The database holds no evidence of that type for this order', 'still unpaid: nothing to show';
  perform pg_temp.pay(v_store, v_d, 240, 'd');
  v_r := pg_temp.try_close(v_x, 'payment_recorded');
  assert (v_r->>'accepted')::boolean and v_r->'evidence'->>'paymentStatus' = 'paid', 'once the provider confirms the payment the case closes: ' || v_r::text;

  -- E. The carrier kinds, each closed only by a record of the carrier that arrived AFTER the case opened.
  v_e := pg_temp.cod_order(v_u[6], v_store, a1.id, 2, 'closure-key-0006');
  insert into public.store_shipments (request_id, store_id, carrier_name, tracking_code, shipping_status) values (v_e, v_store, 'Bosta', 'W-E', 'in_transit');
  select tracking_number into v_trk from public.store_order_requests where id = v_e;
  --   delivery reported but not confirmed
  perform private.open_discrepancy(v_e, 'delivery_unconfirmed', 'test:delivery_unconfirmed:e', '{}');
  v_x := pg_temp.disc(v_e, 'delivery_unconfirmed');
  v_r := pg_temp.try_close(v_x, 'carrier_confirmed');
  assert not (v_r->>'accepted')::boolean and v_r->>'reason' = 'The database holds no evidence of that type for this order', 'no confirmed delivery, no closure';
  update public.store_shipments set shipping_status = 'delivered', delivered_at = now(), delivery_verified_at = now(), delivery_verification_source = 'carrier_api',
         delivery_verification_reference = 'carrier:test-e' where request_id = v_e;
  v_r := pg_temp.try_close(v_x, 'carrier_confirmed');
  assert (v_r->>'accepted')::boolean and v_r->'evidence' ? 'deliveryVerifiedAt', 'a delivery the carrier confirmed closes it: ' || v_r::text;
  --   cash on delivery: the amount the carrier collected must equal the order's amount
  perform private.open_discrepancy(v_e, 'cod_amount_missing', 'test:cod_amount_missing:e', '{}');
  perform private.open_discrepancy(v_e, 'cod_amount_mismatch', 'test:cod_amount_mismatch:e', '{}');
  v_x := pg_temp.disc(v_e, 'cod_amount_missing');
  v_d6 := pg_temp.disc(v_e, 'cod_amount_mismatch');
  insert into public.carrier_notice_log (channel_id, store_id, carrier, event_key, reference, status, request_id, cod_amount, outcome, received_at)
    values (v_ch, v_store, 'bosta', 'e-1', v_trk, 'delivered', v_e, 100, 'applied', now() + interval '1 minute');
  v_r := pg_temp.try_close(v_x, 'carrier_confirmed');
  assert not (v_r->>'accepted')::boolean, 'a collected amount that is not the order''s amount closes nothing';
  insert into public.carrier_notice_log (channel_id, store_id, carrier, event_key, reference, status, request_id, cod_amount, outcome, received_at)
    values (v_ch, v_store, 'bosta', 'e-2', v_trk, 'delivered', v_e, 240, 'applied', now() - interval '1 hour');
  assert not (pg_temp.try_close(v_x, 'carrier_confirmed')->>'accepted')::boolean, 'the right amount from before the case does not count';
  assert not (pg_temp.try_close(v_x, 'carrier_returned')->>'accepted')::boolean, 'another type of reason is refused';
  insert into public.carrier_notice_log (channel_id, store_id, carrier, event_key, reference, status, request_id, cod_amount, outcome, received_at)
    values (v_ch, v_store, 'bosta', 'e-3', v_trk, 'delivered', v_e, 240, 'applied', now() + interval '1 minute');
  v_r := pg_temp.try_close(v_x, 'carrier_confirmed');
  assert (v_r->>'accepted')::boolean and (v_r->'evidence'->>'collected')::numeric = 240, 'the carrier''s notice with the order''s amount closes it: ' || v_r::text;
  assert (pg_temp.try_close(v_d6, 'carrier_confirmed')->>'accepted')::boolean, 'the same notice closes the amount-mismatch case';
  --   the waybill the carrier reports must be the one recorded
  perform private.open_discrepancy(v_e, 'carrier_waybill_conflict', 'test:carrier_waybill_conflict:e', '{}');
  v_x := pg_temp.disc(v_e, 'carrier_waybill_conflict');
  insert into public.carrier_notice_log (channel_id, store_id, carrier, event_key, waybill, reference, status, request_id, outcome, received_at)
    values (v_ch, v_store, 'bosta', 'e-4', 'W-E', v_trk, 'in_transit', v_e, 'waybill_conflict', now() + interval '1 minute'),
           (v_ch, v_store, 'bosta', 'e-5', 'W-OTHER', v_trk, 'in_transit', v_e, 'applied', now() + interval '1 minute'),
           (v_ch, v_store, 'bosta', 'e-6', 'W-E', v_trk, 'in_transit', v_e, 'applied', now() - interval '1 hour');
  assert not (pg_temp.try_close(v_x, 'carrier_confirmed')->>'accepted')::boolean, 'a refused notice, another waybill or a notice from before the case do not close it';
  insert into public.carrier_notice_log (channel_id, store_id, carrier, event_key, waybill, reference, status, request_id, outcome, received_at)
    values (v_ch, v_store, 'bosta', 'e-7', 'W-E', v_trk, 'in_transit', v_e, 'applied', now() + interval '1 minute');
  v_r := pg_temp.try_close(v_x, 'carrier_confirmed');
  assert (v_r->>'accepted')::boolean and v_r->'evidence'->>'waybill' = 'W-E', 'an applied notice with the recorded waybill closes it: ' || v_r::text;
  --   the carrier reported an order that was cancelled
  perform private.open_discrepancy(v_e, 'carrier_after_cancel', 'test:carrier_after_cancel:e', '{}');
  v_x := pg_temp.disc(v_e, 'carrier_after_cancel');
  insert into public.carrier_notice_log (channel_id, store_id, carrier, event_key, reference, status, request_id, outcome, received_at)
    values (v_ch, v_store, 'bosta', 'e-8', v_trk, 'returned', v_e, 'logged_only', now() - interval '1 hour');
  assert not (pg_temp.try_close(v_x, 'carrier_returned')->>'accepted')::boolean, 'a return from before the case does not close it';
  assert not (pg_temp.try_close(v_x, 'carrier_confirmed')->>'accepted')::boolean, 'a cancelled order is closed by a return only';
  insert into public.carrier_notice_log (channel_id, store_id, carrier, event_key, reference, status, request_id, outcome, received_at)
    values (v_ch, v_store, 'bosta', 'e-9', v_trk, 'cancelled', v_e, 'logged_only', now() + interval '1 minute');
  assert (pg_temp.try_close(v_x, 'carrier_returned')->>'accepted')::boolean, 'the carrier''s own return or cancellation after the case closes it';

  -- F. The provider confirmed LESS than the products cost: the platform records what the provider said and opens a case that no word of anyone closes.
  v_f := pg_temp.approved(v_u[7], v_store, a1.id, 2, 'closure-key-0007');
  v_r := pg_temp.pay(v_store, v_f, 100, 'f');
  assert (v_r->>'applied')::boolean and (select payable_amount from public.store_order_requests where id = v_f) = 100, 'what the provider confirmed is recorded as it stated';
  assert (select count(*) from public.order_discrepancies where request_id = v_f) = 1
     and (select (detail->>'paid')::numeric = 100 and (detail->>'subtotal')::numeric = 240 from public.order_discrepancies where request_id = v_f and kind = 'payment_amount_mismatch' and status = 'open'),
     'a payment below the products opens one case with both amounts';
  v_x := pg_temp.disc(v_f, 'payment_amount_mismatch');
  foreach v_type in array array['corrected_notice', 'notice_arrived', 'numbers_completed', 'carrier_confirmed', 'carrier_returned', 'payment_recorded'] loop
    v_r := pg_temp.try_close(v_x, v_type);
    assert not (v_r->>'accepted')::boolean and v_r->>'reason' = 'No evidence rule is defined for this kind of discrepancy yet', 'no reason type closes it: ' || v_type;
  end loop;
  v_g := pg_temp.approved(v_u[8], v_store, a1.id, 2, 'closure-key-0008');
  perform pg_temp.pay(v_store, v_g, 270, 'g');
  assert not exists (select 1 from public.order_discrepancies where request_id = v_g), 'a payment above the products (the merchant''s shipping) opens no case';

  -- G. Kinds whose evidence would be a provider's refund notice have no rule yet: they stay open whatever is said.
  foreach v_kind in array array['payment_after_cancel', 'payment_without_approval', 'payment_after_cod', 'cod_after_payment', 'cod_after_cancel', 'double_payment', 'payment_currency'] loop
    perform private.open_discrepancy(v_a, v_kind, 'test:norule:' || v_kind, '{}');
    v_x := pg_temp.disc(v_a, v_kind);
    assert v_x is not null, 'the case opens: ' || v_kind;
    foreach v_type in array array['corrected_notice', 'notice_arrived', 'numbers_completed', 'carrier_confirmed', 'carrier_returned', 'payment_recorded'] loop
      v_r := pg_temp.try_close(v_x, v_type);
      assert not (v_r->>'accepted')::boolean and v_r->>'reason' = 'No evidence rule is defined for this kind of discrepancy yet', v_kind || ' is not closed by ' || v_type;
    end loop;
    assert (select status from public.order_discrepancies where id = v_x) = 'open'
       and (select count(*) from public.order_discrepancy_entries where discrepancy_id = v_x and outcome = 'rejected') = 6, 'it stays open and all six attempts are logged: ' || v_kind;
  end loop;

  -- H. The log of attempts is append-only.
  begin
    update public.order_discrepancy_entries set note = 'changed afterwards' where discrepancy_id = v_d1;
    raise exception 'FAIL: a closing entry changed';
  exception when raise_exception then
    assert sqlerrm like 'This record is append-only%', 'the log is append-only: ' || sqlerrm;
  end;
  begin
    delete from public.order_discrepancy_entries where discrepancy_id = v_d1;
    raise exception 'FAIL: a closing entry was deleted';
  exception when raise_exception then
    assert sqlerrm like 'This record is append-only%', 'the log is never deleted from: ' || sqlerrm;
  end;

  -- I. A browser token reaches none of it.
  perform set_config('request.jwt.claims', json_build_object('sub', v_u[1], 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_u[1]::text, true);
  execute 'set local role authenticated';
  begin
    execute 'select count(*) from public.order_discrepancy_entries';
    raise exception 'FAIL: a customer read the log of closing attempts';
  exception when insufficient_privilege then null; end;
  begin
    execute format($q$select public.close_order_discrepancy(%L::uuid, 'numbers_completed', 'تصحيح بعد المراجعة', 'ملاحظة كافية للاختبار', 'REF-1', %L::uuid)$q$, v_d1, v_u[1]);
    raise exception 'FAIL: a customer closed a discrepancy';
  exception when insufficient_privilege then null; end;
  execute 'reset role';
  perform set_config('request.jwt.claims', '{}', true);
  perform set_config('request.jwt.claim.sub', '', true);

  raise exception 'ALL CHECKS PASSED';
end $$;

rollback;
