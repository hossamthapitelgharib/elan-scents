-- Real-database test for supabase/migrations/<version>_stage3_second_notice_chase.sql
-- (stage 3 (b) of docs/purchase-flow-correction-plan.ar.md, step 8 of docs/purchase-flow-final.ar.md: the merchant's second notice is mandatory, so the platform chases it
--  eight times a day for three days; if it never comes the discrepancy 'notice_missing' opens and the store is FROZEN until every freeze reason is lifted).
-- Run AFTER the migration (or with the migration text first, in the same transaction), as the project owner. Everything is rolled back.
-- Synthetic users only; the integration row, the payment channel and the store account (fake addresses, fake keys) live and die inside the transaction.
-- (An assert never mixes a call that changes something with a subselect that reads it: Postgres evaluates the subselect first.)
-- Order of the story: structure and grants; the chase of an order (the reminder cycle, a failed send, a Cron that was away, an unreachable store); the cap of 24 sends;
-- a notice that never comes (discrepancy, freeze and everything a frozen store does and does not do); two freeze reasons and their lifting; a store that was already
-- inactive; the notices that end the chase and the ones that do not; an order that was cancelled needs no notice.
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

-- The provider's sealed success for an order, the way the Worker hands it to the database: it issues the platform's first notice, and the chase starts.
create function pg_temp.pay(p_store uuid, p_id uuid, p_amount numeric, p_key text) returns jsonb language plpgsql as $f$
declare v_trk text;
begin
  select tracking_number into v_trk from public.store_order_requests where id = p_id;
  return public.record_payment_event(p_store, jsonb_build_object('trackingNumber', v_trk, 'eventId', 'pay-' || p_key, 'eventType', 'payment.succeeded',
    'providerTransactionId', 'TX-' || p_key, 'paymentReference', 'REF-' || p_key, 'paymentMethod', 'card', 'amount', p_amount, 'currency', 'EGP', 'provider', 'testpay'));
end $f$;

-- An approved order, paid; returns its id.
create function pg_temp.paid(p_user uuid, p_store uuid, p_prod uuid, p_key text) returns uuid language plpgsql as $f$
declare v_id uuid;
begin
  v_id := pg_temp.approved(p_user, p_store, p_prod, 2, p_key);
  perform pg_temp.pay(p_store, v_id, 240, p_key);
  return v_id;
end $f$;

-- The merchant's second notice for an order: complete and matching.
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

-- What the Cron claims for one order (the claim hands out whatever is due, so the others are parked first by the caller when they must stay still).
create function pg_temp.claim(p_request uuid) returns jsonb language sql as $f$
  select j from jsonb_array_elements(public.claim_notice_reminders(50)) j where j->>'requestId' = p_request::text
$f$;

-- Makes every chase but one stand still (no reminder due), so a claim touches only the order under test.
create function pg_temp.park(p_except uuid) returns void language sql as $f$
  update public.second_notice_chase set next_reminder_at = null where request_id <> p_except and state = 'waiting'
$f$;

create function pg_temp.disc(p_request uuid, p_kind text) returns uuid language sql as $f$
  select id from public.order_discrepancies where request_id = p_request and kind = p_kind and status = 'open' order by opened_at desc, id limit 1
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
  v_r jsonb; v_job jsonb; v_trk text; v_n integer; v_first timestamptz;
  v_a uuid; v_b uuid; v_c uuid; v_d uuid; v_e uuid; v_f uuid; v_g uuid; v_h uuid;
  v_disc uuid; v_offers_before integer; v_chase public.second_notice_chase;
begin
  select sp.store_id into v_store from public.store_products sp join public.stores s on s.id = sp.store_id
   where s.status = 'active' group by sp.store_id order by sp.store_id limit 1;
  assert v_store is not null, 'an active store with products exists to test with';
  select * into a1 from public.store_products where store_id = v_store order by id limit 1;
  update public.store_products set is_available = true, stock_quantity = 100, price = 120.00 where id = a1.id;
  -- A synthetic return window and order code (the live stores get theirs when they are linked; this changes nothing outside the rollback).
  perform public.platform_set_store_commercial_terms(v_store, 14, null);
  update public.stores set order_code = 'CHASETEST' where id = v_store and order_code is null;
  insert into auth.users (id, aud, role, email, raw_user_meta_data) values (v_actor, 'authenticated', 'authenticated', 'chase-admin@example.invalid', '{"full_name":"Chase Admin"}'::jsonb);
  for i in 1 .. 10 loop
    v_u := v_u || ('b0000000-0000-4000-8000-0000000000' || lpad(to_hex(176 + i), 2, '0'))::uuid;
    insert into auth.users (id, aud, role, email, email_confirmed_at, raw_user_meta_data)
    values (v_u[i], 'authenticated', 'authenticated', 'chase-' || i || '@example.invalid', now(), '{"full_name":"Chase Test"}'::jsonb);
    insert into public.customer_details (user_id, full_name, phone, governorate, city, address, building_no, ship_same)
    values (v_u[i], 'احمد محمد علي حسن', '01012345678', 'القاهرة', 'القاهرة', 'شارع التحرير', '5', true);
  end loop;
  insert into public.store_integrations (store_id, enabled, base_url, cart_url, api_base_url, catalog_endpoint, api_key, webhook_secret, notes, order_endpoint, payment_hosts)
  values (v_store, true, 'https://merchant.example.invalid', 'https://merchant.example.invalid/cart', 'https://merchant.example.invalid/api',
          '/catalog', 'fake-api-key-for-test', 'fake-webhook-secret-for-test-0000000000', '', 'https://merchant.example.invalid/elan/orders', array['pay.example.invalid']);
  insert into public.store_payment_channels (store_id, provider, verification_key, status, verified_at) values (v_store, 'testpay', 'fake-verification-key-0000', 'verified', now());
  -- A store account, so the freeze can tell the store's own dashboard.
  insert into public.store_accounts (store_id, user_id) values (v_store, v_u[10]);
  select count(*) into v_offers_before from public.catalog_platform_offers where store_id = v_store;
  assert v_offers_before > 0, 'the store has offers on the storefront before anything is frozen';

  -- 0. Structure, grants and who may call what: everything here is server-only.
  assert (select relrowsecurity from pg_class where oid = 'public.second_notice_chase'::regclass) and (select relrowsecurity from pg_class where oid = 'public.store_freezes'::regclass), 'row level security is on for both tables';
  assert not (has_table_privilege('anon', 'public.second_notice_chase', 'select') or has_table_privilege('authenticated', 'public.second_notice_chase', 'select')
           or has_table_privilege('authenticated', 'public.second_notice_chase', 'insert') or has_table_privilege('authenticated', 'public.second_notice_chase', 'update')
           or has_table_privilege('authenticated', 'public.second_notice_chase', 'delete')
           or has_table_privilege('anon', 'public.store_freezes', 'select') or has_table_privilege('authenticated', 'public.store_freezes', 'select')
           or has_table_privilege('authenticated', 'public.store_freezes', 'insert') or has_table_privilege('authenticated', 'public.store_freezes', 'update')
           or has_table_privilege('authenticated', 'public.store_freezes', 'delete')), 'no browser token reads or writes the chase or the freeze registry';
  assert has_table_privilege('service_role', 'public.second_notice_chase', 'select') and has_table_privilege('service_role', 'public.store_freezes', 'select')
     and not (has_table_privilege('service_role', 'public.second_notice_chase', 'insert') or has_table_privilege('service_role', 'public.second_notice_chase', 'update')
           or has_table_privilege('service_role', 'public.second_notice_chase', 'delete') or has_table_privilege('service_role', 'public.second_notice_chase', 'truncate')
           or has_table_privilege('service_role', 'public.store_freezes', 'insert') or has_table_privilege('service_role', 'public.store_freezes', 'update')
           or has_table_privilege('service_role', 'public.store_freezes', 'delete') or has_table_privilege('service_role', 'public.store_freezes', 'truncate')), 'the server reads them, and only the database functions write';
  assert has_function_privilege('service_role', 'public.claim_notice_reminders(integer)', 'execute') and has_function_privilege('service_role', 'public.finish_notice_reminder(uuid, integer, jsonb)', 'execute'), 'the Cron''s two doors are open to the server';
  assert not (has_function_privilege('anon', 'public.claim_notice_reminders(integer)', 'execute') or has_function_privilege('authenticated', 'public.claim_notice_reminders(integer)', 'execute')
           or has_function_privilege('anon', 'public.finish_notice_reminder(uuid, integer, jsonb)', 'execute') or has_function_privilege('authenticated', 'public.finish_notice_reminder(uuid, integer, jsonb)', 'execute')
           or has_function_privilege('authenticated', 'private.freeze_store(uuid, text, uuid, jsonb)', 'execute') or has_function_privilege('authenticated', 'private.lift_store_freeze(uuid, text, uuid, text)', 'execute')
           or has_function_privilege('authenticated', 'private.advance_second_notice_chase()', 'execute')), 'no browser token chases, freezes or lifts';
  assert private.second_notice_total() = 24 and private.second_notice_interval() = interval '3 hours' and private.second_notice_deadline() = interval '72 hours', 'eight sends a day for three days: 24 sends, 3 hours apart, 72 hours in all';

  -- A. One order: the chase starts with the first notice, and the reminders come every three hours.
  v_e := pg_temp.approved(v_u[5], v_store, a1.id, 2, 'chase-key-unpaid');
  assert not exists (select 1 from public.second_notice_chase where request_id = v_e), 'an order that is not paid has no first notice, so no chase';
  v_a := pg_temp.paid(v_u[1], v_store, a1.id, 'chase-key-a');
  select * into v_chase from public.second_notice_chase where request_id = v_a;
  assert found and v_chase.state = 'waiting' and v_chase.reminders_sent = 0 and v_chase.last_failure is null, 'the first notice starts the chase: waiting, nothing sent yet';
  assert v_chase.first_notice_at = (select created_at from public.platform_order_notices where request_id = v_a)
     and v_chase.deadline_at = v_chase.first_notice_at + interval '72 hours' and v_chase.next_reminder_at = v_chase.first_notice_at, 'the first send is due at once, the deadline is 72 hours after the first notice';
  assert v_chase.tracking_number = (select tracking_number from public.store_order_requests where id = v_a) and v_chase.store_id = v_store, 'it names the order and the store';
  perform pg_temp.park(v_a);
  select tracking_number into v_trk from public.store_order_requests where id = v_a;
  v_job := pg_temp.claim(v_a);
  assert v_job is not null, 'the first reminder is handed out';
  assert (v_job->>'reminderNo')::integer = 1 and (v_job->>'remindersTotal')::integer = 24 and v_job->>'trackingNumber' = v_trk and v_job->>'storeId' = v_store::text
     and v_job->>'endpoint' = 'https://merchant.example.invalid/elan/orders' and char_length(v_job->>'secret') >= 16, 'the job carries the number, the address and the store''s secret: ' || v_job::text;
  assert v_job->'payload'->>'type' = 'elan_order' and v_job->'payload'->>'trackingNumber' = v_trk and (v_job->'payload'->>'total')::numeric = 240
     and v_job->'payload'->'payment'->>'status' = 'paid' and v_job->'payload'->'payment'->>'reference' = 'REF-chase-key-a' and v_job->'payload' ? 'platformNoticeHash'
     and jsonb_array_length(v_job->'payload'->'items') = 1 and v_job->'payload' ? 'customerNumber', 'the data of the purchase: order, items, total, how it was paid, the notice''s fingerprint';
  assert position(v_u[1]::text in v_job::text) = 0, 'the message never carries the customer''s account id';
  select * into v_chase from public.second_notice_chase where request_id = v_a;
  assert v_chase.reminders_sent = 1 and v_chase.next_reminder_at = v_chase.first_notice_at + interval '3 hours', 'the next one is three hours after the first notice';
  assert not exists (select 1 from public.notifications where request_id = v_a and type = 'second_notice_reminder'), 'the platform is told when the send ends, not before';
  v_r := public.finish_notice_reminder(v_a, 1, '{"outcome":"responded","httpStatus":200}'::jsonb);
  assert (v_r->>'ok')::boolean, 'the merchant answered 2xx: delivered';
  assert (select count(*) from public.notifications where request_id = v_a and type = 'second_notice_reminder' and recipient_role = 'platform_admin' and user_id is null) = 1
     and (select body from public.notifications where request_id = v_a and type = 'second_notice_reminder') like '%' || v_trk || '%المرة 1 من 24%', 'the platform dashboard is told, with the number of the send and the deadline';
  assert (public.finish_notice_reminder(v_a, 1, '{"outcome":"responded"}'::jsonb)->>'ignored')::boolean
     and (public.finish_notice_reminder(v_a, 2, '{"outcome":"responded"}'::jsonb)->>'ignored')::boolean
     and (public.finish_notice_reminder(gen_random_uuid(), 1, '{"outcome":"responded"}'::jsonb)->>'ignored')::boolean, 'a replayed, early or invented report is ignored';
  assert (select count(*) from public.notifications where request_id = v_a and type = 'second_notice_reminder') = 1, 'and tells the platform nothing more';
  assert pg_temp.claim(v_a) is null, 'nothing is due again before the three hours pass';
  update public.second_notice_chase set next_reminder_at = now() where request_id = v_a;
  v_job := pg_temp.claim(v_a);
  assert (v_job->>'reminderNo')::integer = 2, 'three hours later the second reminder is handed out';
  assert (select next_reminder_at from public.second_notice_chase where request_id = v_a) = (select first_notice_at + interval '6 hours' from public.second_notice_chase where request_id = v_a), 'the grid goes on: six hours after the first notice';
  v_r := public.finish_notice_reminder(v_a, 2, '{"outcome":"failed","failureKind":"timeout","httpStatus":null}'::jsonb);
  assert not (v_r->>'ok')::boolean and v_r->>'failureKind' = 'timeout' and (select last_failure from public.second_notice_chase where request_id = v_a) = 'timeout', 'a send that failed is recorded with its kind';
  assert (select body from public.notifications where request_id = v_a and type = 'second_notice_reminder' and payload->>'reminderNo' = '2') like '%انتهت مهلة الردّ%', 'and the platform is told why it failed';
  assert (select state from public.second_notice_chase where request_id = v_a) = 'waiting' and (select status from public.store_order_requests where id = v_a) not in ('cancelled', 'store_cancelled'), 'a failed reminder never cancels or changes the order';
  -- A Cron that was away: no burst of catch-up reminders.
  update public.second_notice_chase set first_notice_at = now() - interval '30 hours', deadline_at = now() + interval '42 hours', next_reminder_at = now() - interval '1 hour',
         reminders_sent = 3, noted_reminder_no = 3 where request_id = v_a;
  v_job := pg_temp.claim(v_a);
  assert (v_job->>'reminderNo')::integer = 4, 'the next send after the pause is number 4';
  assert (select next_reminder_at from public.second_notice_chase where request_id = v_a) = now() + interval '3 hours', 'after a pause the next one is three hours from now, not a pile of missed ones';
  v_r := public.finish_notice_reminder(v_a, 4, '{"outcome":"failed","failureKind":"made_up_kind"}'::jsonb);
  assert v_r->>'failureKind' = 'network' and (select last_failure from public.second_notice_chase where request_id = v_a) = 'network', 'an unknown kind of failure is recorded as a network failure';
  -- A store whose link is switched off or missing: nothing can be sent, the platform is told, the chase goes on (its clock is the deadline).
  update public.store_integrations set enabled = false where store_id = v_store;
  update public.second_notice_chase set next_reminder_at = now() where request_id = v_a;
  assert pg_temp.claim(v_a) is null, 'a store whose link is switched off gets nothing';
  assert (select last_failure from public.second_notice_chase where request_id = v_a) = 'integration_disabled' and (select reminders_sent from public.second_notice_chase where request_id = v_a) = 5
     and (select body from public.notifications where request_id = v_a and type = 'second_notice_reminder' and payload->>'reminderNo' = '5') like '%ربط المتجر معطَّل%', 'the send counts, and the platform is told the link is off';
  update public.store_integrations set enabled = true, order_endpoint = null where store_id = v_store;
  update public.second_notice_chase set next_reminder_at = now() where request_id = v_a;
  assert pg_temp.claim(v_a) is null, 'a store without an order address gets nothing';
  assert (select last_failure from public.second_notice_chase where request_id = v_a) = 'not_connected', 'and it is reported as not connected';
  update public.store_integrations set order_endpoint = 'https://merchant.example.invalid/elan/orders' where store_id = v_store;
  assert (select state from public.second_notice_chase where request_id = v_a) = 'waiting', 'still waiting for the notice';

  -- B. Several orders at once, then a notice that never comes.
  v_b := pg_temp.paid(v_u[2], v_store, a1.id, 'chase-key-b');
  v_c := pg_temp.paid(v_u[3], v_store, a1.id, 'chase-key-c');
  perform pg_temp.park(v_b);
  -- The cap: 24 sends and no more, three hours apart on the grid.
  for i in 1 .. 30 loop
    exit when (select next_reminder_at from public.second_notice_chase where request_id = v_b) is null;
    update public.second_notice_chase set next_reminder_at = now() where request_id = v_b;
    v_job := pg_temp.claim(v_b);
    exit when v_job is null;
    perform public.finish_notice_reminder(v_b, (v_job->>'reminderNo')::integer, '{"outcome":"responded"}'::jsonb);
  end loop;
  select * into v_chase from public.second_notice_chase where request_id = v_b;
  assert v_chase.reminders_sent = 24 and v_chase.next_reminder_at is null and v_chase.state = 'waiting', 'exactly 24 sends, then no more: ' || v_chase.reminders_sent;
  assert (select count(*) from public.notifications where request_id = v_b and type = 'second_notice_reminder') = 24, 'the platform dashboard was told 24 times';
  -- The deadline passes: a Cron run settles it.
  assert not exists (select 1 from public.order_discrepancies where request_id = v_b and kind = 'notice_missing') and (select status from public.stores where id = v_store) = 'active', 'before the deadline: no case, the store is active';
  update public.second_notice_chase set deadline_at = now() - interval '1 minute' where request_id in (v_b);
  perform public.claim_notice_reminders(1);
  select * into v_chase from public.second_notice_chase where request_id = v_b;
  assert v_chase.state = 'overdue' and v_chase.closed_at is not null and v_chase.next_reminder_at is null, 'the chase is overdue';
  v_disc := pg_temp.disc(v_b, 'notice_missing');
  assert v_disc is not null and (select detail->>'remindersSent' from public.order_discrepancies where id = v_disc) = '24', 'the case "notice missing" is open, with the number of sends in it';
  assert (select count(*) from public.notifications where request_id = v_b and type = 'order_discrepancy' and recipient_role = 'platform_admin') = 1, 'the platform is told once';
  assert (select count(*) from public.store_freezes where store_id = v_store and lifted_at is null) = 1
     and exists (select 1 from public.store_freezes where store_id = v_store and request_id = v_b and reason = 'second_notice_missing' and status_before = 'active' and lifted_at is null), 'one open freeze reason, naming the order';
  assert (select status from public.stores where id = v_store) = 'inactive', 'the store is frozen (inactive)';
  assert (select count(*) from public.notifications where type = 'store_frozen' and recipient_role = 'platform_admin' and store_id = v_store) = 1
     and (select count(*) from public.notifications where type = 'store_frozen' and recipient_role = 'store_admin' and user_id = v_u[10]) = 1, 'the platform and the store''s own account are told, once';
  -- What a frozen store does and does not do.
  assert not private.store_order_ready(v_store), 'the store takes no new orders (its readiness is gone)';
  assert (select count(*) from public.catalog_platform_offers where store_id = v_store) = 0, 'its products leave the storefront and the price comparison';
  execute 'set local role anon';
  v_n := (select count(*) from public.public_stores where id = v_store);
  execute 'reset role';
  assert v_n = 0, 'and the store itself leaves the public list of stores (what the storefront reads is hidden from visitors by the stores policy)';
  perform pg_temp.expect(format($q$select pg_temp.place(%L::uuid, %L::uuid, %L::uuid, 1, 'chase-key-frozen')$q$, v_u[8], v_store, a1.id), 'Store is not connected');
  assert (select status from public.store_order_requests where id = v_c) = 'store_confirmed' and (select payment_status from public.store_order_requests where id = v_c) = 'paid', 'an order in progress stays as it was';
  v_r := public.receive_store_order_notification(pg_temp.notice(v_b, 'b-n1'));
  assert (v_r->>'matched')::boolean, 'a frozen store''s order carries on: its late notice is received and matched: ' || v_r::text;
  assert (select status from public.store_order_requests where id = v_b) = 'completed', 'and the order completes';
  assert (select state from public.second_notice_chase where request_id = v_b) = 'overdue' and (select notice_received_at from public.second_notice_chase where request_id = v_b) is not null, 'a late notice is recorded but does not end the overdue state';
  assert (select status from public.stores where id = v_store) = 'inactive' and exists (select 1 from public.store_freezes where store_id = v_store and request_id = v_b and lifted_at is null), 'and it does not lift the freeze';
  -- Inside one transaction now() does not move, so the late notice is dated a minute after the case it answers.
  update public.store_order_notifications set received_at = now() + interval '1 minute' where request_id = v_b and idempotency_key = 'b-n1';
  v_r := public.close_order_discrepancy(v_disc, 'notice_arrived', 'تصحيح بعد المراجعة', 'وصل الإشعار المتأخر وطابق', 'REF-LATE-1', v_actor);
  assert (v_r->>'accepted')::boolean, 'the case closes by the evidence of the late notice: ' || v_r::text;
  assert exists (select 1 from public.store_freezes where store_id = v_store and request_id = v_b and lifted_at is null) and (select status from public.stores where id = v_store) = 'inactive', 'closing the case does not lift the freeze (only the freeze''s own reasons do)';
  -- Nothing but lift_store_freeze changes the freeze, and nothing activates a frozen store.
  perform pg_temp.expect(format($q$update public.stores set status = 'active' where id = %L$q$, v_store), 'Store is frozen: it is activated again only when every freeze reason is lifted');
  perform pg_temp.expect(format($q$update public.store_freezes set lifted_at = now(), lift_basis = 'by hand' where store_id = %L$q$, v_store), 'A store freeze is lifted only by lift_store_freeze');
  perform pg_temp.expect(format($q$delete from public.store_freezes where store_id = %L$q$, v_store), 'A store freeze is never deleted');
  assert (select status from public.stores where id = v_store) = 'inactive', 'the store is still frozen after the attempts';

  -- C. A second reason for the same store: it adds a reason, not a second freeze announcement; the store returns only when every reason is lifted.
  update public.second_notice_chase set deadline_at = now() - interval '1 minute' where request_id = v_c;
  perform public.claim_notice_reminders(1);
  assert (select state from public.second_notice_chase where request_id = v_c) = 'overdue' and pg_temp.disc(v_c, 'notice_missing') is not null, 'the second order is overdue too';
  assert (select count(*) from public.store_freezes where store_id = v_store and lifted_at is null) = 2, 'two open reasons';
  assert (select count(*) from public.notifications where type = 'store_frozen' and store_id = v_store) = 2, 'the freeze was announced once (to the platform and to the store account), not again for the second reason';
  perform pg_temp.expect(format($q$select private.lift_store_freeze(%L::uuid, 'second_notice_missing', %L::uuid, '  ')$q$, v_store, v_b), 'A lifted freeze records its basis');
  assert not private.lift_store_freeze(v_store, 'second_notice_missing', gen_random_uuid(), 'no such reason'), 'a reason that does not exist lifts nothing';
  assert not private.lift_store_freeze(v_store, 'second_notice_missing', v_b, 'سُدّدت المطالبة بمرجع TEST-1'), 'lifting one of two reasons leaves the store frozen';
  assert (select status from public.stores where id = v_store) = 'inactive' and (select count(*) from public.store_freezes where store_id = v_store and lifted_at is null) = 1, 'one reason is left';
  assert not private.lift_store_freeze(v_store, 'second_notice_missing', v_b, 'again'), 'a reason already lifted is not lifted twice';
  perform pg_temp.expect(format($q$update public.store_freezes set lift_basis = 'changed' where store_id = %L and request_id = %L$q$, v_store, v_b), 'A lifted store freeze never changes');
  assert private.lift_store_freeze(v_store, 'second_notice_missing', v_c, 'سُدّدت المطالبة بمرجع TEST-2'), 'lifting the last reason brings the store back';
  assert (select status from public.stores where id = v_store) = 'active' and not exists (select 1 from public.store_freezes where store_id = v_store and lifted_at is null), 'the store is active again';
  assert (select count(*) from public.store_freezes where store_id = v_store) = 2 and (select count(*) from public.store_freezes where store_id = v_store and lift_basis is not null and lifted_at is not null) = 2, 'both reasons stay on record with their basis';
  assert private.store_order_ready(v_store) and (select count(*) from public.catalog_platform_offers where store_id = v_store) = v_offers_before, 'its readiness and its offers are back';
  assert (pg_temp.place(v_u[8], v_store, a1.id, 1, 'chase-key-back')->>'id') is not null, 'and it takes orders again';

  -- D. A store that was inactive before keeps being inactive after its freeze is lifted.
  update public.stores set status = 'inactive' where id = v_store;
  assert private.freeze_store(v_store, 'second_notice_missing', v_a, '{}'::jsonb) is not null, 'a store that is already inactive can still have a freeze reason recorded';
  assert (select status_before from public.store_freezes where store_id = v_store and request_id = v_a) = 'inactive', 'it remembers the store was inactive';
  assert private.lift_store_freeze(v_store, 'second_notice_missing', v_a, 'سُدّدت المطالبة'), 'the last reason lifts';
  assert (select status from public.stores where id = v_store) = 'inactive', 'lifting does not activate a store that was not active';
  update public.stores set status = 'active' where id = v_store;
  assert (select status from public.stores where id = v_store) = 'active', 'with no open freeze the store can be activated by its owner';

  -- E. The notices that end the chase, the one that does not, and an order that needs no notice.
  v_d := pg_temp.paid(v_u[4], v_store, a1.id, 'chase-key-d');
  assert (select state from public.second_notice_chase where request_id = v_d) = 'waiting', 'the order waits';
  v_r := public.receive_store_order_notification(pg_temp.notice(v_d, 'd-n1', '{"status":"processing"}'::jsonb));
  assert (select event_type from public.store_order_notifications where request_id = v_d and idempotency_key = 'd-n1') = 'store_update'
     and (select state from public.second_notice_chase where request_id = v_d) = 'waiting', 'a mere status update is not the notice: the chase goes on';
  v_r := public.receive_store_order_notification(pg_temp.notice(v_d, 'd-n2'));
  select * into v_chase from public.second_notice_chase where request_id = v_d;
  assert v_chase.state = 'received' and v_chase.next_reminder_at is null and v_chase.closed_at is not null and v_chase.notice_received_at is not null, 'the purchase notice ends the chase at once';
  update public.second_notice_chase set deadline_at = now() - interval '1 minute' where request_id = v_d;
  perform public.claim_notice_reminders(1);
  assert (select state from public.second_notice_chase where request_id = v_d) = 'received' and not exists (select 1 from public.order_discrepancies where request_id = v_d and kind = 'notice_missing'), 'a notice that came is never overdue';
  assert pg_temp.claim(v_d) is null, 'and no reminder is sent for it';

  v_f := pg_temp.paid(v_u[6], v_store, a1.id, 'chase-key-f');
  v_r := public.receive_store_order_notification(pg_temp.notice(v_f, 'f-n1', '{"status":"rejected","reason":"نفد المخزون"}'::jsonb));
  assert (select event_type from public.store_order_notifications where request_id = v_f and idempotency_key = 'f-n1') = 'store_rejected'
     and (select state from public.second_notice_chase where request_id = v_f) = 'received', 'a rejection with its reason is also a notice: the chase ends';

  v_g := pg_temp.paid(v_u[7], v_store, a1.id, 'chase-key-g');
  update public.store_order_requests set status = 'store_cancelled' where id = v_g;
  update public.second_notice_chase set deadline_at = now() - interval '1 minute' where request_id = v_g;
  perform public.claim_notice_reminders(1);
  assert (select state from public.second_notice_chase where request_id = v_g) = 'void' and not exists (select 1 from public.order_discrepancies where request_id = v_g and kind = 'notice_missing')
     and (select status from public.stores where id = v_store) = 'active', 'an order that was cancelled needs no notice: no case and no freeze';

  -- A notice that arrived before the chase started (the order was already reported) starts it as received.
  v_h := pg_temp.approved(v_u[9], v_store, a1.id, 2, 'chase-key-h');
  insert into public.store_order_notifications (request_id, tracking_number, event_type, store_status, match_status, mismatch_fields, payload, idempotency_key)
  select v_h, tracking_number, 'store_completed', 'completed', 'mismatched', '[]'::jsonb, '{}'::jsonb, 'h-early' from public.store_order_requests where id = v_h;
  perform pg_temp.pay(v_store, v_h, 240, 'chase-key-h');
  assert (select state from public.second_notice_chase where request_id = v_h) = 'received', 'an order whose notice is already in starts its chase as received';

  -- The browser tokens cannot reach any of it.
  perform set_config('request.jwt.claims', json_build_object('sub', v_u[1], 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_u[1]::text, true);
  execute 'set local role authenticated';
  begin execute 'select count(*) from public.second_notice_chase'; raise exception 'FAIL: a customer read the chase';
  exception when insufficient_privilege then null; end;
  begin execute 'select count(*) from public.store_freezes'; raise exception 'FAIL: a customer read the freezes';
  exception when insufficient_privilege then null; end;
  begin execute 'select public.claim_notice_reminders(5)'; raise exception 'FAIL: a customer claimed reminders';
  exception when insufficient_privilege then null; end;
  execute 'reset role';
  perform set_config('request.jwt.claims', '{}', true);
  perform set_config('request.jwt.claim.sub', '', true);

  raise exception 'ALL CHECKS PASSED';
end $$;

rollback;
