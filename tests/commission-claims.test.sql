-- Real-database test for the stage 4 commission claim (docs/stage4-settlement-design.ar.md, 3.1 / 3.2 / 3.4; owner decisions of 10 Dec 2026).
-- The commission comes from the platform's own data once the CARRIER proves the delivery of a paid order, never from the merchant's word (rule 3): an order the
-- merchant never reported on still accrues. When the return window ends ONE claim is issued for the order (the sum of its lines), unless the order holds an open
-- discrepancy other than the missing second notice. The claim is due 3 days after it is issued. Nothing but the database's own functions writes the claim.
-- Run AFTER the migration (or with the migration text first, in the same transaction), as the project owner. Everything is rolled back.
-- Synthetic users only; the integration row and the payment channel (fake addresses, fake keys) live and die inside the transaction.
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

-- A paid order whose parcel reached the customer p_days_ago days ago, as the shipment row says it; the CARRIER's proof is applied separately.
create function pg_temp.delivered(p_user uuid, p_store uuid, p_prod uuid, p_key text, p_days_ago integer) returns uuid language plpgsql as $f$
declare v_id uuid; v_trk text;
begin
  v_id := pg_temp.approved(p_user, p_store, p_prod, 2, p_key);
  perform pg_temp.pay(p_store, v_id, 240, p_key);
  select tracking_number into v_trk from public.store_order_requests where id = v_id;
  insert into public.store_shipments (request_id, store_id, carrier_name, tracking_code, shipping_status) values (v_id, p_store, 'Aramex', 'WB-' || v_trk, 'in_transit');
  update public.store_shipments set shipping_status = 'delivered', delivered_at = now() - make_interval(days => p_days_ago) where request_id = v_id;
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

do $$
declare
  v_u uuid[] := array[]::uuid[]; v_store uuid; a1 public.store_products;
  v_a uuid; v_b uuid; v_c uuid; v_d uuid; v_n integer; v_claim public.commission_claims; v_rate numeric; v_line numeric; v_com public.commissions;
begin
  select sp.store_id into v_store from public.store_products sp join public.stores s on s.id = sp.store_id
   where s.status = 'active' group by sp.store_id order by sp.store_id limit 1;
  assert v_store is not null, 'an active store with products exists to test with';
  select * into a1 from public.store_products where store_id = v_store order by id limit 1;
  update public.store_products set is_available = true, stock_quantity = 100, price = 120.00 where id = a1.id;
  perform public.platform_set_store_commercial_terms(v_store, 14, null);
  update public.stores set order_code = 'CLAIMTEST' where id = v_store and order_code is null;
  for i in 1 .. 4 loop
    v_u := v_u || ('b0000000-0000-4000-8000-0000000000' || lpad(to_hex(240 + i), 2, '0'))::uuid;
    insert into auth.users (id, aud, role, email, email_confirmed_at, raw_user_meta_data)
    values (v_u[i], 'authenticated', 'authenticated', 'commission-claim-' || i || '@example.invalid', now(), '{"full_name":"Commission Claim"}'::jsonb);
    insert into public.customer_details (user_id, full_name, phone, governorate, city, address, building_no, ship_same)
    values (v_u[i], 'احمد محمد علي حسن', '01012345678', 'القاهرة', 'القاهرة', 'شارع التحرير', '5', true);
  end loop;
  insert into public.store_integrations (store_id, enabled, base_url, cart_url, api_base_url, catalog_endpoint, api_key, webhook_secret, notes, order_endpoint, payment_hosts)
  values (v_store, true, 'https://merchant.example.invalid', 'https://merchant.example.invalid/cart', 'https://merchant.example.invalid/api',
          '/catalog', 'fake-api-key-for-test', 'fake-webhook-secret-for-test-0000000000', '', 'https://merchant.example.invalid/elan/orders', array['pay.example.invalid']);
  insert into public.store_payment_channels (store_id, provider, verification_key, status, verified_at) values (v_store, 'testpay', 'fake-verification-key-0000', 'verified', now());

  -- 0. The table is the server's: no browser role reads or writes it.
  assert not has_table_privilege('anon', 'public.commission_claims', 'select') and not has_table_privilege('authenticated', 'public.commission_claims', 'select')
     and not has_table_privilege('authenticated', 'public.commission_claims', 'insert') and not has_table_privilege('authenticated', 'public.commission_claims', 'update')
     and not has_table_privilege('authenticated', 'public.commission_claims', 'delete'), 'no browser role touches the claims';

  -- Four paid orders, each delivered (as the shipment row says) and NONE of them ever reported on by the merchant:
  -- A: window over, no case.  B: window over, an open content case.  C: window over, only the missing-second-notice case.  D: window still running.
  v_a := pg_temp.delivered(v_u[1], v_store, a1.id, 'claim-key-0001', 20);
  v_b := pg_temp.delivered(v_u[2], v_store, a1.id, 'claim-key-0002', 20);
  v_c := pg_temp.delivered(v_u[3], v_store, a1.id, 'claim-key-0003', 20);
  v_d := pg_temp.delivered(v_u[4], v_store, a1.id, 'claim-key-0004', 1);
  insert into public.order_discrepancies (request_id, store_id, kind, status, source_ref, detail) values
    (v_b, v_store, 'notice_mismatch', 'open', 'test-b', '{}'::jsonb),
    (v_c, v_store, 'notice_missing', 'open', 'test-c', '{}'::jsonb);

  -- 1. Nothing accrues until the CARRIER proves the delivery: the shipment row alone (what a merchant could write) is not enough.
  assert not exists (select 1 from public.commissions c join public.store_order_request_items i on i.id = c.store_order_request_item_id
                      where i.request_id in (v_a, v_b, v_c, v_d)), 'no commission before a carrier-verified delivery';
  perform private.apply_delivery_proof(v_a, 'manual:typed by a person');
  assert not exists (select 1 from public.commissions c join public.store_order_request_items i on i.id = c.store_order_request_item_id where i.request_id = v_a), 'a typed reference accrues nothing';
  perform private.apply_delivery_proof(v_a, 'carrier:claims-a');
  perform private.apply_delivery_proof(v_b, 'carrier:claims-b');
  perform private.apply_delivery_proof(v_c, 'carrier:claims-c');
  perform private.apply_delivery_proof(v_d, 'carrier:claims-d');

  -- 2. The commission is the platform's own figure: the line's value x the rate frozen on the order, the window counted from the carrier's delivery time.
  select commission_rate into v_rate from public.store_order_requests where id = v_a;
  assert v_rate > 0, 'the order froze a commission rate';
  assert (select latest_store_payload from public.store_order_requests where id = v_a) is null, 'the merchant never reported on order A';
  select i.line_total into v_line from public.store_order_request_items i where i.request_id = v_a;
  select c.* into v_com from public.commissions c join public.store_order_request_items i on i.id = c.store_order_request_item_id where i.request_id = v_a;
  assert found and v_com.amount = round(v_line * v_rate / 100, 2) and v_com.status = 'pending', 'the commission accrues from the platform''s snapshot though the merchant said nothing, got ' || coalesce(v_com.amount::text, 'none');
  assert v_com.return_deadline_at = (select delivered_at + interval '14 days' from public.store_shipments where request_id = v_a), 'the window counts from the carrier''s delivery time';
  assert (select count(*) from public.commissions c join public.store_order_request_items i on i.id = c.store_order_request_item_id where i.request_id in (v_b, v_c, v_d)) = 3, 'every proven order accrued';

  -- 3. The claim: one per order, only for orders whose window is over and which hold no open case but the missing second notice.
  v_n := private.release_due_commissions();
  assert v_n = 2, 'two claims issued (A and C), got ' || v_n;
  select * into v_claim from public.commission_claims where request_id = v_a;
  assert found and v_claim.status = 'issued' and v_claim.currency = 'EGP' and v_claim.store_id = v_store and v_claim.amount = v_com.amount, 'the claim of A carries the order''s commission';
  assert v_claim.due_at - v_claim.issued_at = interval '3 days' and v_claim.send_count = 0 and v_claim.paid_at is null, 'due 3 days after it is issued, nothing sent yet';
  assert exists (select 1 from public.commission_claims where request_id = v_c), 'the missing second notice does not hold the claim back (it is what the claim is issued for)';
  assert not exists (select 1 from public.commission_claims where request_id in (v_b, v_d)), 'no claim for an order with an open content case or one whose window still runs';
  assert (select status from public.commissions c join public.store_order_request_items i on i.id = c.store_order_request_item_id where i.request_id = v_a) = 'payable'
     and (select status from public.commissions c join public.store_order_request_items i on i.id = c.store_order_request_item_id where i.request_id = v_b) = 'pending'
     and (select status from public.commissions c join public.store_order_request_items i on i.id = c.store_order_request_item_id where i.request_id = v_d) = 'pending', 'only the claimed order''s lines are payable';
  perform pg_temp.expect(format($q$update public.commissions set status = 'payable' where store_order_request_item_id in (select id from public.store_order_request_items where request_id = %L)$q$, v_b), 'Order has an open discrepancy');

  -- 4. One notice for the platform per claim (the store admins get theirs when the store has accounts), and a second run changes nothing.
  assert (select count(*) from public.notifications where type = 'commission_claim' and recipient_role = 'platform_admin' and payload->>'claimId' = v_claim.id::text) = 1, 'one platform notice for the claim';
  assert (select (payload->>'amount')::numeric from public.notifications where type = 'commission_claim' and recipient_role = 'platform_admin' and payload->>'claimId' = v_claim.id::text) = v_claim.amount
     and (select jsonb_array_length(payload->'lines') from public.notifications where type = 'commission_claim' and recipient_role = 'platform_admin' and payload->>'claimId' = v_claim.id::text) = 1, 'the notice carries the amount and the order''s lines';
  assert private.release_due_commissions() = 0 and (select count(*) from public.commission_claims where request_id in (v_a, v_b, v_c, v_d)) = 2
     and (select count(*) from public.notifications where type = 'commission_claim' and recipient_role = 'platform_admin' and request_id in (v_a, v_c)) = 2, 'a second run issues and notifies nothing again';

  -- 5. A claim is fixed: a late return changes no payable line (the window was the time for it); a pending line still follows a return inside the window.
  insert into public.store_order_item_adjustments (request_id, request_item_id, adjustment_type, status, quantity, amount, currency, reason)
  select v_a, id, 'return', 'completed', 1, 0, 'EGP', 'Synthetic late return' from public.store_order_request_items where request_id = v_a;
  assert (select c.amount from public.commissions c join public.store_order_request_items i on i.id = c.store_order_request_item_id where i.request_id = v_a) = v_claim.amount, 'a late return does not change a claimed line';
  insert into public.store_order_item_adjustments (request_id, request_item_id, adjustment_type, status, quantity, amount, currency, reason)
  select v_d, id, 'return', 'completed', 1, 0, 'EGP', 'Synthetic return inside the window' from public.store_order_request_items where request_id = v_d;
  assert (select c.amount from public.commissions c join public.store_order_request_items i on i.id = c.store_order_request_item_id where i.request_id = v_d) < v_claim.amount, 'a return inside the window still reduces a pending line';

  -- 6. Nothing but the database's own functions writes a claim.
  perform pg_temp.expect(format($q$update public.commission_claims set amount = 1 where id = %L$q$, v_claim.id), 'changes only through its functions');
  perform pg_temp.expect(format($q$update public.commission_claims set status = 'paid', paid_at = now() where id = %L$q$, v_claim.id), 'changes only through its functions');
  perform pg_temp.expect(format($q$delete from public.commission_claims where id = %L$q$, v_claim.id), 'is never deleted');
  assert (select amount from public.commission_claims where id = v_claim.id) = v_claim.amount, 'the refused writes changed nothing';
end
$$;

rollback;
