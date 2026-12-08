-- Real-database test for supabase/migrations/<version>_stage3_discrepancy_alerts.sql
-- (stage 3 (d) of docs/purchase-flow-correction-plan.ar.md, step 9 of docs/purchase-flow-final.ar.md: a discrepancy nobody has closed keeps calling for attention:
--  a new message in the admin panel every 30 minutes and ONE mail for the cases that came due, until the case is closed by evidence).
-- Run AFTER the migration (or with the migration text first, in the same transaction), as the project owner. Everything is rolled back.
-- Synthetic users only; the integration row, the payment channel and the carrier channel (fake addresses, fake keys) live and die inside the transaction.
-- Within one transaction now() does not move, so «30 minutes later» is made by moving a case's last alert back in time.
-- (An assert never mixes a call that changes something with a subselect that reads it: Postgres evaluates the subselect first.)
-- Order of the story: structure and grants; three open cases (their opening messages) and the first round (a mail at once, no second panel message); a round that is not
-- due; one case aging (reminder message, the old unread one read, one unread per case); two aging (own clocks); the batch limit; the mail report; refused closing attempts change
-- nothing; closing a case quiets it (and only its own messages) and the others go on; nothing is claimed once every case is closed.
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

-- How many unread messages about a case the admin has (its opening message and its reminders), and how many reminders it has had in all.
create function pg_temp.unread(p_disc uuid) returns integer language sql as $f$
  select count(*)::integer from public.notifications where recipient_role = 'platform_admin' and is_read = false
     and type in ('order_discrepancy', 'order_discrepancy_reminder') and payload->>'discrepancyId' = p_disc::text
$f$;
create function pg_temp.reminders(p_disc uuid) returns integer language sql as $f$
  select count(*)::integer from public.notifications where recipient_role = 'platform_admin' and type = 'order_discrepancy_reminder' and payload->>'discrepancyId' = p_disc::text
$f$;
-- Is the case in what claim_discrepancy_alerts returned?
create function pg_temp.has(p_claim jsonb, p_disc uuid) returns boolean language sql as $f$
  select exists (select 1 from jsonb_array_elements(p_claim) e where e->>'discrepancyId' = p_disc::text)
$f$;
create function pg_temp.entry(p_claim jsonb, p_disc uuid) returns jsonb language sql as $f$
  select e from jsonb_array_elements(p_claim) e where e->>'discrepancyId' = p_disc::text
$f$;
-- Time passes for one case: its last alert was this many minutes ago.
create function pg_temp.age(p_disc uuid, p_minutes integer) returns void language sql as $f$
  update public.discrepancy_alert_state set last_alert_at = now() - make_interval(mins => p_minutes) where discrepancy_id = p_disc
$f$;

do $$
declare
  v_actor constant uuid := 'b0000000-0000-4000-8000-0000000000f9';
  v_u uuid[] := array[]::uuid[];
  v_store uuid; a1 public.store_products;
  v_ch uuid; v_r jsonb; v_a uuid; v_d1 uuid; v_d2 uuid; v_d3 uuid; v_e jsonb; v_n integer;
begin
  select sp.store_id into v_store from public.store_products sp join public.stores s on s.id = sp.store_id
   where s.status = 'active' group by sp.store_id order by sp.store_id limit 1;
  assert v_store is not null, 'an active store with products exists to test with';
  select * into a1 from public.store_products where store_id = v_store order by id limit 1;
  update public.store_products set is_available = true, stock_quantity = 100, price = 120.00 where id = a1.id;
  -- A commission accrues only for a store that has its commercial terms (15 percent and a return window, which the owner sets per store when the store is linked; 14 is only a synthetic value for this test). The live stores do not have them yet, and this changes nothing outside the rollback.
  perform public.platform_set_store_commercial_terms(v_store, 14, null);
  -- Tracking numbers carry the store's order code (a store without one cannot be numbered): a store that has none gets a test code, inside the rollback.
  update public.stores set order_code = 'ALERTSTEST' where id = v_store and order_code is null;
  insert into auth.users (id, aud, role, email, raw_user_meta_data) values (v_actor, 'authenticated', 'authenticated', 'alerts-admin@example.invalid', '{"full_name":"Alerts Admin"}'::jsonb);
  for i in 1 .. 8 loop
    v_u := v_u || ('b0000000-0000-4000-8000-0000000000' || lpad(to_hex(192 + i), 2, '0'))::uuid;
    -- Confirmed accounts: an order needs a customer number, and the number is given when the e-mail is confirmed.
    insert into auth.users (id, aud, role, email, email_confirmed_at, raw_user_meta_data)
    values (v_u[i], 'authenticated', 'authenticated', 'alerts-' || i || '@example.invalid', now(), '{"full_name":"Alerts Test"}'::jsonb);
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
  assert (select relrowsecurity from pg_class where oid = 'public.discrepancy_alert_state'::regclass), 'row level security is on for the alert state';
  assert not has_table_privilege('anon', 'public.discrepancy_alert_state', 'select') and not has_table_privilege('authenticated', 'public.discrepancy_alert_state', 'select')
     and not has_table_privilege('authenticated', 'public.discrepancy_alert_state', 'insert') and not has_table_privilege('authenticated', 'public.discrepancy_alert_state', 'update')
     and not has_table_privilege('authenticated', 'public.discrepancy_alert_state', 'delete'), 'no browser token reads or writes the alert state';
  assert has_table_privilege('service_role', 'public.discrepancy_alert_state', 'select') and not has_table_privilege('service_role', 'public.discrepancy_alert_state', 'insert')
     and not has_table_privilege('service_role', 'public.discrepancy_alert_state', 'update') and not has_table_privilege('service_role', 'public.discrepancy_alert_state', 'delete'),
     'the server reads the state; only the two functions write it';
  assert has_function_privilege('service_role', 'public.claim_discrepancy_alerts(integer)', 'execute') and has_function_privilege('service_role', 'public.note_discrepancy_alert_email(uuid[])', 'execute'), 'the Worker calls both';
  assert not (has_function_privilege('anon', 'public.claim_discrepancy_alerts(integer)', 'execute') or has_function_privilege('authenticated', 'public.claim_discrepancy_alerts(integer)', 'execute')
           or has_function_privilege('anon', 'public.note_discrepancy_alert_email(uuid[])', 'execute') or has_function_privilege('authenticated', 'public.note_discrepancy_alert_email(uuid[])', 'execute')
           or has_function_privilege('authenticated', 'private.discrepancy_closed_quiets_alerts()', 'execute')), 'no browser token raises or reports an alert';
  assert private.discrepancy_alert_interval() = interval '30 minutes', 'the interval is thirty minutes, set in one place';
  assert exists (select 1 from pg_trigger where tgname = 'discrepancy_closed_quiets_alerts' and tgrelid = 'public.order_discrepancies'::regclass and not tgisinternal), 'closing a case quiets its messages';
  -- Whatever real cases are open in this database are claimed once here (inside the rollback), so that the counts below depend only on the cases this test makes.
  v_r := public.claim_discrepancy_alerts(200);

  -- A. Three open cases: one case about the missing invoice number of a first notice, and a second notice that changes the quantity opens two more.
  v_a := pg_temp.approved(v_u[1], v_store, a1.id, 2, 'alerts-key-0001');
  v_r := pg_temp.pay(v_store, v_a, 240, 'a');
  assert (v_r->>'applied')::boolean, 'the provider''s success is applied';
  v_r := public.receive_store_order_notification(pg_temp.notice(v_a, 'a-n1') - 'merchantInvoiceNumber');
  v_r := public.receive_store_order_notification(jsonb_set(pg_temp.notice(v_a, 'a-n2') - 'merchantInvoiceNumber', '{items,0,quantity}', '99'::jsonb));
  select id into v_d1 from public.order_discrepancies where request_id = v_a and kind = 'merchant_numbers_missing'
     and source_ref = 'notice:' || (select id from public.store_order_notifications where request_id = v_a and idempotency_key = 'a-n1') || ':numbers';
  select id into v_d2 from public.order_discrepancies where request_id = v_a and kind = 'merchant_numbers_missing'
     and source_ref = 'notice:' || (select id from public.store_order_notifications where request_id = v_a and idempotency_key = 'a-n2') || ':numbers';
  v_d3 := pg_temp.disc(v_a, 'notice_mismatch');
  assert v_d1 is not null and v_d2 is not null and v_d3 is not null, 'three open cases exist';
  assert pg_temp.unread(v_d1) = 1 and pg_temp.unread(v_d2) = 1 and pg_temp.unread(v_d3) = 1, 'each case has its opening message in the panel, unread';
  assert pg_temp.reminders(v_d1) = 0 and pg_temp.reminders(v_d2) = 0 and pg_temp.reminders(v_d3) = 0, 'and no reminder yet';
  assert not exists (select 1 from public.discrepancy_alert_state), 'nothing has been alerted yet';

  -- B. The first round: every new case is claimed at once (so its first mail goes out), and gets NO second panel message (its opening message is already there).
  v_r := public.claim_discrepancy_alerts();
  assert pg_temp.has(v_r, v_d1) and pg_temp.has(v_r, v_d2) and pg_temp.has(v_r, v_d3), 'the three new cases are claimed at once: ' || v_r::text;
  v_e := pg_temp.entry(v_r, v_d1);
  assert (v_e->>'first')::boolean and (v_e->>'alertNo')::integer = 1 and v_e->>'kind' = 'merchant_numbers_missing' and v_e->>'trackingNumber' = (select tracking_number from public.store_order_requests where id = v_a)
     and v_e->>'storeName' is not null and v_e->>'openedAt' is not null, 'a claimed case carries what the mail needs: ' || v_e::text;
  assert pg_temp.reminders(v_d1) = 0 and pg_temp.reminders(v_d2) = 0 and pg_temp.reminders(v_d3) = 0, 'no panel reminder in the first round';
  assert pg_temp.unread(v_d1) = 1 and pg_temp.unread(v_d2) = 1 and pg_temp.unread(v_d3) = 1, 'the opening messages stay unread';
  assert (select count(*) from public.discrepancy_alert_state where discrepancy_id in (v_d1, v_d2, v_d3) and alert_count = 1 and panel_reminders = 0 and emails_sent = 0 and last_emailed_at is null) = 3, 'one state row each, nothing mailed yet';
  v_r := public.claim_discrepancy_alerts();
  assert not pg_temp.has(v_r, v_d1) and not pg_temp.has(v_r, v_d2) and not pg_temp.has(v_r, v_d3), 'a second call at once finds nothing due: ' || v_r::text;
  perform pg_temp.age(v_d1, 29); perform pg_temp.age(v_d2, 29); perform pg_temp.age(v_d3, 29);
  v_r := public.claim_discrepancy_alerts();
  assert not pg_temp.has(v_r, v_d1) and not pg_temp.has(v_r, v_d2) and not pg_temp.has(v_r, v_d3), 'twenty-nine minutes is not yet thirty';

  -- C. One case ages thirty-one minutes: it alone is due, its panel message is a new one, and the older unread one is read (one unread message per case).
  perform pg_temp.age(v_d1, 31);
  v_r := public.claim_discrepancy_alerts();
  assert pg_temp.has(v_r, v_d1) and not pg_temp.has(v_r, v_d2) and not pg_temp.has(v_r, v_d3), 'only the aged case is due: ' || v_r::text;
  v_e := pg_temp.entry(v_r, v_d1);
  assert not (v_e->>'first')::boolean and (v_e->>'alertNo')::integer = 2, 'its second round is not "first"';
  assert pg_temp.reminders(v_d1) = 1 and pg_temp.unread(v_d1) = 1, 'one reminder, and it is the only unread message of that case (the opening message was read)';
  assert (select is_read from public.notifications where recipient_role = 'platform_admin' and type = 'order_discrepancy' and payload->>'discrepancyId' = v_d1::text), 'the opening message was marked read';
  assert pg_temp.unread(v_d2) = 1 and pg_temp.unread(v_d3) = 1 and pg_temp.reminders(v_d2) = 0, 'the other cases are untouched';
  select to_jsonb(n) into v_e from public.notifications n where n.recipient_role = 'platform_admin' and n.type = 'order_discrepancy_reminder' and n.payload->>'discrepancyId' = v_d1::text;
  assert v_e->>'user_id' is null and v_e->>'recipient_role' = 'platform_admin' and (v_e->>'is_read')::boolean = false and v_e->>'title' like '%' || (select tracking_number from public.store_order_requests where id = v_a) || '%'
     and v_e->>'body' like '%30%' and v_e->>'store_id' = v_store::text and v_e->>'request_id' = v_a::text and v_e->>'tracking_number' = (select tracking_number from public.store_order_requests where id = v_a), 'the reminder is for the platform admin, names the order and the store: ' || v_e::text;
  assert (v_e->'payload'->>'reminderNo')::integer = 1 and v_e->'payload'->>'kind' = 'merchant_numbers_missing', 'its payload carries the reminder number and the kind';
  assert (select alert_count = 2 and panel_reminders = 1 and last_alert_at = now() from public.discrepancy_alert_state where discrepancy_id = v_d1), 'the state counted the round';

  -- D. The case ages again while its reminder was never read: a NEW reminder arrives (the chime repeats), the old one is read, still one unread.
  perform pg_temp.age(v_d1, 31); perform pg_temp.age(v_d2, 45);
  v_r := public.claim_discrepancy_alerts();
  assert pg_temp.has(v_r, v_d1) and pg_temp.has(v_r, v_d2) and not pg_temp.has(v_r, v_d3), 'two cases are due, each on its own clock: ' || v_r::text;
  assert (pg_temp.entry(v_r, v_d1)->>'alertNo')::integer = 3 and (pg_temp.entry(v_r, v_d2)->>'alertNo')::integer = 2, 'their rounds are counted separately';
  assert pg_temp.reminders(v_d1) = 2 and pg_temp.unread(v_d1) = 1 and pg_temp.reminders(v_d2) = 1 and pg_temp.unread(v_d2) = 1, 'a new reminder replaces the unread one';
  assert (select max((payload->>'reminderNo')::integer) from public.notifications where type = 'order_discrepancy_reminder' and payload->>'discrepancyId' = v_d1::text) = 2, 'the reminder numbers count up';

  -- E. The batch limit: three cases due, a call that takes one gets the one that has waited longest.
  perform pg_temp.age(v_d1, 31); perform pg_temp.age(v_d2, 40); perform pg_temp.age(v_d3, 90);
  v_r := public.claim_discrepancy_alerts(1);
  assert jsonb_array_length(v_r) = 1 and pg_temp.has(v_r, v_d3), 'a limit of one takes the case that waited longest: ' || v_r::text;
  v_r := public.claim_discrepancy_alerts(0);
  assert jsonb_array_length(v_r) = 1 and pg_temp.has(v_r, v_d2), 'a limit below one still takes one, the next longest waiting: ' || v_r::text;
  v_r := public.claim_discrepancy_alerts(5);
  assert jsonb_array_length(v_r) = 1 and pg_temp.has(v_r, v_d1), 'and the last one comes in the next call: ' || v_r::text;
  v_r := public.claim_discrepancy_alerts(5);
  assert jsonb_array_length(v_r) = 0, 'then nothing is due';

  -- F. The Worker reports a mail that really left.
  v_n := public.note_discrepancy_alert_email(array[v_d1, v_d2]);
  assert v_n = 2, 'both cases are noted: ' || v_n;
  assert (select count(*) from public.discrepancy_alert_state where discrepancy_id in (v_d1, v_d2) and emails_sent = 1 and last_emailed_at = now()) = 2
     and (select emails_sent from public.discrepancy_alert_state where discrepancy_id = v_d3) = 0, 'only the noted cases count a mail';
  assert public.note_discrepancy_alert_email(null) = 0 and public.note_discrepancy_alert_email(array[]::uuid[]) = 0 and public.note_discrepancy_alert_email(array[gen_random_uuid()]) = 0, 'nothing noted for nothing';

  -- G. Closing attempts that the database refuses change nothing about the alerts (the case is open and goes on calling).
  v_r := pg_temp.try_close(v_d1, 'numbers_completed');
  assert not (v_r->>'accepted')::boolean, 'no evidence yet: ' || v_r::text;
  assert (select status from public.order_discrepancies where id = v_d1) = 'open' and pg_temp.unread(v_d1) = 1, 'a refused attempt quiets nothing';
  -- A message of another kind that happens to carry the same case id in its payload: closing must never touch it.
  perform private.notify_platform_admin('payment_unmatched', 'اختبار', 'رسالة من نوع آخر', jsonb_build_object('discrepancyId', v_d1), v_a, v_store);
  v_n := pg_temp.reminders(v_d1);

  -- H. Closing a case by evidence quiets it; the others go on. The complete notice arrives (it is the evidence the numbers cases need).
  v_r := public.receive_store_order_notification(pg_temp.notice(v_a, 'a-n3'));
  assert (v_r->>'matched')::boolean, 'the complete notice matches: ' || v_r::text;
  v_r := pg_temp.try_close(v_d1, 'numbers_completed');
  assert (v_r->>'accepted')::boolean, 'with the numbers recorded the case closes: ' || v_r::text;
  assert pg_temp.unread(v_d1) = 0, 'every unread message about the closed case is read';
  assert (select count(*) from public.notifications where type = 'payment_unmatched' and payload->>'discrepancyId' = v_d1::text and is_read = false) = 1, 'a message of another kind is never marked read by closing a case';
  assert pg_temp.unread(v_d2) = 1 and pg_temp.unread(v_d3) = 1, 'the other open cases keep theirs';
  perform pg_temp.age(v_d1, 120); perform pg_temp.age(v_d2, 120); perform pg_temp.age(v_d3, 120);
  v_r := public.claim_discrepancy_alerts();
  assert not pg_temp.has(v_r, v_d1), 'a closed case is never claimed again, however long ago it was last alerted';
  assert pg_temp.has(v_r, v_d2) and pg_temp.has(v_r, v_d3), 'the open ones still are: ' || v_r::text;
  assert pg_temp.reminders(v_d1) = v_n, 'and the closed case got no new reminder';

  -- I. Closing the rest: the second numbers case, then the content case (it needs a corrected notice that arrived AFTER it opened).
  assert (pg_temp.try_close(v_d2, 'numbers_completed')->>'accepted')::boolean, 'the second numbers case closes with the same evidence';
  update public.store_order_notifications set received_at = now() + interval '1 minute' where request_id = v_a and idempotency_key = 'a-n3';
  assert (pg_temp.try_close(v_d3, 'corrected_notice')->>'accepted')::boolean, 'the content case closes with a matched notice that arrived after it';
  assert pg_temp.unread(v_d2) = 0 and pg_temp.unread(v_d3) = 0, 'all unread messages about the three cases are read';
  perform pg_temp.age(v_d1, 500); perform pg_temp.age(v_d2, 500); perform pg_temp.age(v_d3, 500);
  v_r := public.claim_discrepancy_alerts();
  assert not exists (select 1 from jsonb_array_elements(v_r) e where e->>'discrepancyId' in (v_d1::text, v_d2::text, v_d3::text)), 'no closed case is ever claimed: ' || v_r::text;
  assert (select count(*) from public.discrepancy_alert_state where discrepancy_id in (v_d1, v_d2, v_d3)) = 3, 'their history of alerts is kept';

  raise exception 'ALL CHECKS PASSED';
end $$;

rollback;
