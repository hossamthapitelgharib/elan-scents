-- Real-database test for supabase/migrations/20261219193725_stage4_claim_bank_account.sql (owner decisions of 19 Dec 2026 on two questions of stage 4):
--   the platform bank account goes into every claim (no claim is issued without one; the account is a database row, never code), and
--   a claim made from the platform's own data is accepted by the database only when the order has no second notice from the merchant.
-- Run AFTER the migration (or with the migration text first, in the same transaction), as the project owner. Everything is rolled back; nothing is left in Supabase.
-- Synthetic users and synthetic bank details only. A bank account the project owner recorded for real is set aside INSIDE the transaction (the table refuses a delete outside it).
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

-- Set aside any account recorded for real, for this transaction only (the append-only trigger is switched off and back on inside it).
alter table public.platform_bank_accounts disable trigger platform_bank_accounts_append_only;
delete from public.platform_bank_accounts;
alter table public.platform_bank_accounts enable trigger platform_bank_accounts_append_only;

do $$
declare
  v_actor constant uuid := 'b0000000-0000-4000-8000-0000000000fb';
  v_u uuid[] := array[]::uuid[]; v_store uuid; a1 public.store_products;
  v_a uuid; v_b uuid; v_c uuid; v_e uuid; v_n integer; v_res jsonb; v_out jsonb; v_el jsonb; v_claim public.commission_claims; v_acc jsonb; v_chase public.second_notice_chase;
  v_num text := '0000-1111-2222';
begin
  select sp.store_id into v_store from public.store_products sp join public.stores s on s.id = sp.store_id
   where s.status = 'active' group by sp.store_id order by sp.store_id limit 1;
  assert v_store is not null, 'an active store with products exists to test with';
  select * into a1 from public.store_products where store_id = v_store order by id limit 1;
  update public.store_products set is_available = true, stock_quantity = 100, price = 120.00 where id = a1.id;
  perform public.platform_set_store_commercial_terms(v_store, 14, null);
  update public.stores set order_code = 'BANKTEST' where id = v_store and order_code is null;
  insert into auth.users (id, aud, role, email, raw_user_meta_data) values (v_actor, 'authenticated', 'authenticated', 'bank-admin@example.invalid', '{"full_name":"Bank Admin"}'::jsonb);
  for i in 1 .. 4 loop
    v_u := v_u || ('b0000000-0000-4000-8000-0000000000' || lpad(to_hex(100 + i), 2, '0'))::uuid;
    insert into auth.users (id, aud, role, email, email_confirmed_at, raw_user_meta_data)
    values (v_u[i], 'authenticated', 'authenticated', 'bank-claim-' || i || '@example.invalid', now(), '{"full_name":"Bank Claim"}'::jsonb);
    insert into public.customer_details (user_id, full_name, phone, governorate, city, address, building_no, ship_same)
    values (v_u[i], 'احمد محمد علي حسن', '01012345678', 'القاهرة', 'القاهرة', 'شارع التحرير', '5', true);
  end loop;
  insert into public.store_integrations (store_id, enabled, base_url, cart_url, api_base_url, catalog_endpoint, api_key, webhook_secret, notes, order_endpoint, payment_hosts)
  values (v_store, true, 'https://merchant.example.invalid', 'https://merchant.example.invalid/cart', 'https://merchant.example.invalid/api',
          '/catalog', 'fake-api-key-for-test', 'fake-webhook-secret-for-test-0000000000', '', 'https://merchant.example.invalid/elan/orders', array['pay.example.invalid']);
  insert into public.store_payment_channels (store_id, provider, verification_key, status, verified_at) values (v_store, 'testpay', 'fake-verification-key-0000', 'verified', now());

  -- 0. The table and its functions are the server's.
  assert (select relrowsecurity from pg_class where oid = 'public.platform_bank_accounts'::regclass), 'row level security is on';
  assert not exists (select 1 from unnest(array['anon', 'authenticated']) r, unnest(array['select', 'insert', 'update', 'delete', 'truncate']) p where has_table_privilege(r, 'public.platform_bank_accounts', p)), 'no browser token reads or writes it';
  assert has_table_privilege('service_role', 'public.platform_bank_accounts', 'select')
     and not exists (select 1 from unnest(array['insert', 'update', 'delete', 'truncate']) p where has_table_privilege('service_role', 'public.platform_bank_accounts', p)), 'the server reads it, only the function writes it';
  assert not exists (select 1 from unnest(array['public.platform_set_bank_account(text, text, text, text, text, text, text, uuid)', 'public.platform_get_bank_account()',
                                                 'private.platform_bank_account()', 'private.claim_bank_account_ready(uuid)', 'private.bank_account_line(jsonb)']) f,
                            unnest(array['anon', 'authenticated']) r where has_function_privilege(r, f::regprocedure, 'execute')), 'no browser token runs any of them';
  assert has_function_privilege('service_role', 'public.platform_set_bank_account(text, text, text, text, text, text, text, uuid)', 'execute')
     and has_function_privilege('service_role', 'public.platform_get_bank_account()', 'execute'), 'the Worker (service role) records and reads the account';
  assert public.platform_get_bank_account() is null, 'no account is recorded at this point of the test';

  -- Two delivered, carrier-proven orders whose window is over (A, B) and one paid order nobody reported on whose chase is about to end (C).
  v_a := pg_temp.delivered(v_u[1], v_store, a1.id, 'bank-key-0001', 20);
  v_b := pg_temp.delivered(v_u[2], v_store, a1.id, 'bank-key-0002', 20);
  perform private.apply_delivery_proof(v_a, 'carrier:bank-a');
  perform private.apply_delivery_proof(v_b, 'carrier:bank-b');
  v_c := pg_temp.approved(v_u[3], v_store, a1.id, 2, 'bank-key-0003');
  perform pg_temp.pay(v_store, v_c, 240, 'bank-key-0003');
  -- E is built now, while the store still takes orders (step 4 freezes it): its merchant's second notice is in before the payment, so its chase is 'received'.
  v_e := pg_temp.approved(v_u[4], v_store, a1.id, 2, 'bank-key-0004');
  insert into public.store_order_notifications (request_id, tracking_number, event_type, store_status, match_status, mismatch_fields, payload, idempotency_key)
  select v_e, tracking_number, 'store_completed', 'completed', 'mismatched', '[]'::jsonb, '{}'::jsonb, 'e-notice' from public.store_order_requests where id = v_e;
  perform pg_temp.pay(v_store, v_e, 240, 'bank-key-0004');

  -- 1. Without an account no claim is issued: the window's end and the missing second notice both wait (nothing is lost), the admin is told once a day.
  assert private.release_due_commissions() = 0 and not exists (select 1 from public.commission_claims where request_id in (v_a, v_b)), 'no claim without a bank account';
  assert (select count(*) from public.commissions c join public.store_order_request_items i on i.id = c.store_order_request_item_id where i.request_id in (v_a, v_b) and c.status = 'pending') = 2, 'the commissions stay pending, to be released later';
  update public.second_notice_chase set deadline_at = now() - interval '1 minute' where request_id = v_c;
  v_res := private.advance_second_notice_chase();
  assert (v_res ->> 'overdue')::integer = 0 and (select state from public.second_notice_chase where request_id = v_c) = 'waiting', 'the chase of C does not end without an account';
  assert not exists (select 1 from public.commission_claims where request_id = v_c) and not exists (select 1 from public.order_discrepancies where request_id = v_c)
     and not exists (select 1 from public.store_freezes where request_id = v_c), 'no claim, no case and no freeze yet';
  assert private.release_due_commissions() = 0, 'a second run still waits';
  assert (select count(*) from public.notifications where type = 'claim_bank_account_missing' and recipient_role = 'platform_admin') = 1, 'the admin is told once, not once per run';
  perform pg_temp.expect(format($q$insert into public.commission_claims (request_id, store_id, amount, due_at) values (%L, %L, 10, now() + interval '3 days')$q$, v_a, v_store), 'needs the platform bank account');

  -- 2. Recording the account: what the database refuses, what it keeps.
  perform pg_temp.expect($q$select public.platform_set_bank_account('', null, '1234-5678', null, null, null, null, null)$q$, 'Invalid bank account');
  perform pg_temp.expect($q$select public.platform_set_bank_account('Bank One', null, null, null, null, null, null, null)$q$, 'Invalid bank account');
  perform pg_temp.expect($q$select public.platform_set_bank_account('Bank One', null, '1234-5678', 'XX', null, null, null, null)$q$, 'Invalid bank account');
  perform pg_temp.expect($q$select public.platform_set_bank_account('Bank One', null, '1234-5678', null, 'ABC', null, null, null)$q$, 'Invalid bank account');
  perform pg_temp.expect($q$select public.platform_set_bank_account('Bank One', 'X', '1234-5678', null, null, null, null, null)$q$, 'Invalid bank account');
  perform pg_temp.expect($q$select public.platform_set_bank_account('Bank One', null, '12', null, null, null, null, null)$q$, 'Invalid bank account');
  assert not exists (select 1 from public.platform_bank_accounts), 'the refused ones recorded nothing';
  v_acc := public.platform_set_bank_account('First Test Bank', null, null, ' eg38 0019 0005 0000 0000 2631 8000 2 ', null, null, null, v_actor);
  assert v_acc ->> 'iban' = 'EG380019000500000000263180002' and v_acc ->> 'bankName' = 'First Test Bank' and not (v_acc ? 'accountHolder') and not (v_acc ? 'accountNumber'), 'the IBAN is stored without spaces, in capitals; what was not given is absent';
  v_acc := public.platform_set_bank_account('  Second Test Bank  ', 'Test Holder', v_num, null, 'abcdeg2c', 'Main branch', 'Transfer note', v_actor);
  assert v_acc ->> 'bankName' = 'Second Test Bank' and v_acc ->> 'accountHolder' = 'Test Holder' and v_acc ->> 'accountNumber' = v_num and v_acc ->> 'swiftCode' = 'ABCDEG2C', 'the newest account is the current one';
  assert public.platform_get_bank_account() = v_acc and (select count(*) from public.platform_bank_accounts) = 2, 'the older one stays as history';
  perform pg_temp.expect(format($q$update public.platform_bank_accounts set bank_name = 'Changed' where id = %L$q$, v_acc ->> 'id'), 'append-only');
  perform pg_temp.expect(format($q$delete from public.platform_bank_accounts where id = %L$q$, v_acc ->> 'id'), 'append-only');
  assert exists (select 1 from public.platform_audit_log where action = 'platform_bank_account_set' and target_id = (v_acc ->> 'id')::uuid and actor_id = v_actor and details ->> 'last4' = '2222'
                   and not (details::text like '%0000-1111%')), 'the change is in the audit log under the admin''s name, with only the last four characters';

  -- 3. With the account recorded everything that waited is issued, and the account travels in every message.
  assert private.release_due_commissions() = 2, 'the two waiting claims are issued at once';
  select * into v_claim from public.commission_claims where request_id = v_a;
  assert found and v_claim.basis = 'return_window_ended', 'claim A exists';
  assert (select body from public.notifications where type = 'commission_claim' and recipient_role = 'platform_admin' and payload ->> 'claimId' = v_claim.id::text) like '%Second Test Bank%'
     and (select body from public.notifications where type = 'commission_claim' and recipient_role = 'platform_admin' and payload ->> 'claimId' = v_claim.id::text) like '%' || v_num || '%'
     and (select body from public.notifications where type = 'commission_claim' and recipient_role = 'platform_admin' and payload ->> 'claimId' = v_claim.id::text) like '%' || v_claim.claim_number || '%'
     and (select payload -> 'bankAccount' ->> 'accountNumber' from public.notifications where type = 'commission_claim' and recipient_role = 'platform_admin' and payload ->> 'claimId' = v_claim.id::text) = v_num, 'the issue notice says where to pay and what to write in the transfer';
  v_out := public.claim_commission_claim_sends(50);
  select e into v_el from jsonb_array_elements(v_out) e where e ->> 'claimId' = v_claim.id::text;
  assert v_el -> 'payload' -> 'bankAccount' ->> 'bankName' = 'Second Test Bank' and v_el -> 'payload' -> 'bankAccount' ->> 'accountNumber' = v_num
     and v_el -> 'payload' -> 'bankAccount' ->> 'accountHolder' = 'Test Holder' and v_el -> 'payload' ->> 'claimNumber' = v_claim.claim_number, 'the signed message carries the account and the claim number';
  assert not exists (select 1 from jsonb_object_keys(v_el -> 'payload' -> 'bankAccount') k where k ~* '(secret|password|key|webhook)'), 'and nothing secret';
  assert (select body from public.notifications where type = 'commission_claim_reminder' and recipient_role = 'platform_admin' and payload ->> 'claimId' = v_claim.id::text) like '%' || v_num || '%', 'each round''s reminder says it too';

  -- 4. The chase of C ends now: a claim from the platform's data, and the database says what it checked.
  v_res := private.advance_second_notice_chase();
  assert (v_res ->> 'overdue')::integer >= 1 and (select state from public.second_notice_chase where request_id = v_c) = 'overdue', 'the chase of C ends once the account exists';
  select * into v_claim from public.commission_claims where request_id = v_c;
  assert found and v_claim.basis = 'platform_data' and (v_claim.basis_detail -> 'noticeCheck' ->> 'merchantNotices')::integer = 0 and v_claim.basis_detail -> 'noticeCheck' ->> 'chaseState' = 'overdue'
     and v_claim.basis_detail -> 'noticeCheck' ->> 'checkedAt' is not null, 'the claim records that no merchant notice stood behind it';
  assert exists (select 1 from public.store_freezes where request_id = v_c and reason = 'second_notice_missing' and lifted_at is null), 'and the store is frozen for it';

  -- 5. A claim from the platform's data is refused by the table itself when the merchant's notice exists (E was set up above).
  assert (select state from public.second_notice_chase where request_id = v_e) = 'received', 'E''s second notice is in';
  perform pg_temp.expect(format($q$insert into public.commission_claims (request_id, store_id, amount, due_at, basis) values (%L, %L, 10, now() + interval '3 days', 'platform_data')$q$, v_e, v_store),
                         'needs an order with no merchant notice');
  assert not exists (select 1 from public.commission_claims where request_id = v_e), 'nothing was written';
  perform pg_temp.expect(format($q$select private.issue_platform_data_claim(%L)$q$, v_e), 'needs an order with no merchant notice');
end
$$;

rollback;
