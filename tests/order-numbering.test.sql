-- Real-database test for supabase/migrations/<version>_order_customer_numbering.sql.
--   <customer number>-<YYYYMMDD>-ELAN-<STORE CODE>-<platform seq>-<store seq> tracking numbers reserved when the customer approves, product lines -1 -2 -3,
--   customer numbers given when the e-mail is confirmed (never reused, a reserved number kept for one e-mail), and the cart-trigger fix.
-- Run AFTER the migration, as the project owner, inside one transaction; everything is rolled back. The users are synthetic (example.invalid);
-- the catalog rows and the stores are only read, and the few that are changed (stock, price, a store code) are changed inside the transaction.
-- Every number is compared with the counter as it stands now, so the test passes on a database that already holds real orders and customers.
begin;

do $$
declare
  v_u1 constant uuid := 'a1000000-0000-4000-8000-0000000000d1';
  v_u2 constant uuid := 'a1000000-0000-4000-8000-0000000000d2';
  v_u3 constant uuid := 'a1000000-0000-4000-8000-0000000000d3';
  v_u4 constant uuid := 'a1000000-0000-4000-8000-0000000000d4';
  v_u5 constant uuid := 'a1000000-0000-4000-8000-0000000000d5';
  v_adm constant uuid := 'a1000000-0000-4000-8000-0000000000d6';
  v_store_a uuid; v_store_b uuid;
  a1 public.store_products; a2 public.store_products; b1 public.store_products;
  v_code_a text; v_code_b text;
  v_c0 bigint; v_o0 bigint; v_sa0 bigint; v_sb0 bigint; v_del0 bigint;
  v_n1 integer; v_n2 integer; v_n3 integer;
  v_draft jsonb; v_res jsonb; v_res2 jsonb; v_res3 jsonb; v_resb jsonb; v_req public.store_order_requests;
  v_expected numeric; v_ok boolean; v_cnt integer;
  v_alloc record; v_alloc2 record; v_alloc3 record;
  v_day constant text := to_char(now() at time zone 'Africa/Cairo', 'YYYYMMDD');
begin
  -- 1. pad_number never truncates, and pads to the width
  assert private.pad_number(1, 6) = '000001' and private.pad_number(123, 6) = '000123', 'platform seq is padded to 6';
  assert private.pad_number(1234567, 6) = '1234567', 'a seven-digit number is kept whole (lpad would cut it)';
  assert private.pad_number(45, 4) = '0045' and private.pad_number(12345, 4) = '12345', 'store seq is padded to 4, never cut';

  -- 2. The sequences are independent, and an attempt that is rolled back gives its number back
  v_c0 := coalesce((select last_value from private.number_sequences where name = 'customers'), 0);
  v_o0 := coalesce((select last_value from private.number_sequences where name = 'orders'), 0);
  assert private.next_sequence('numbering-test-x') = 1 and private.next_sequence('numbering-test-x') = 2, 'a new sequence starts at 1';
  assert coalesce((select last_value from private.number_sequences where name = 'orders'), 0) = v_o0, 'another sequence does not move the order counter';
  begin
    perform private.next_sequence('orders');
    raise exception 'give it back';
  exception when raise_exception then
    assert sqlerrm = 'give it back', sqlerrm;
  end;
  assert coalesce((select last_value from private.number_sequences where name = 'orders'), 0) = v_o0, 'a rolled-back attempt burns no order number';

  -- 3. The store code
  select sp.store_id into v_store_a from public.store_products sp join public.stores s on s.id = sp.store_id
    where s.status = 'active' group by sp.store_id having count(*) >= 2 order by sp.store_id limit 1;
  select sp.store_id into v_store_b from public.store_products sp join public.stores s on s.id = sp.store_id
    where s.status = 'active' and sp.store_id <> v_store_a group by sp.store_id order by sp.store_id limit 1;
  assert v_store_a is not null and v_store_b is not null, 'two active stores with products exist to test with';
  update public.stores set order_code = 'NUMTESTA' where id = v_store_a and order_code is null;
  update public.stores set order_code = 'NUMTESTB' where id = v_store_b and order_code is null;
  select order_code into v_code_a from public.stores where id = v_store_a;
  select order_code into v_code_b from public.stores where id = v_store_b;
  assert v_code_a ~ '^[A-Z][A-Z0-9]{1,15}$' and v_code_b ~ '^[A-Z][A-Z0-9]{1,15}$' and v_code_a <> v_code_b, 'both stores have their own code';
  begin update public.stores set order_code = 'lower' where id = v_store_a; raise exception 'a lower-case code must be refused';
  exception when check_violation then null; end;
  begin update public.stores set order_code = 'A' where id = v_store_a; raise exception 'a one-letter code must be refused';
  exception when check_violation then null; end;
  begin update public.stores set order_code = v_code_a where id = v_store_b; raise exception 'a code used by another store must be refused';
  exception when unique_violation then null; end;
  assert not has_function_privilege('authenticated', 'public.platform_set_store_order_code(uuid, text, uuid)', 'execute')
     and has_function_privilege('service_role', 'public.platform_set_store_order_code(uuid, text, uuid)', 'execute'), 'only the server sets a store code';
  assert not has_function_privilege('authenticated', 'public.platform_customer_numbers()', 'execute'), 'the customer counters are for the server';
  begin perform public.platform_set_store_order_code(v_store_a, 'bad code!'); raise exception 'an invalid code must be refused';
  exception when raise_exception then assert sqlerrm = 'Invalid store code', sqlerrm; end;

  -- 5. Customer numbers
  v_del0 := (select count(*) from private.deleted_customers);
  insert into auth.users (id, aud, role, email, raw_user_meta_data) values
    (v_u1, 'authenticated', 'authenticated', 'numbering-1@example.invalid', '{"full_name":"Number One"}'::jsonb),
    (v_adm, 'authenticated', 'authenticated', 'numbering-admin@example.invalid', '{"full_name":"Admin"}'::jsonb);
  assert (select customer_number from public.profiles where id = v_u1) is null, 'an unconfirmed account has no number';
  assert private.ensure_customer_number(v_u1) is null, 'asking for the number of an unconfirmed account gives none';
  assert (select coalesce(last_value, 0) from private.number_sequences where name = 'customers') = v_c0, 'an unconfirmed account burns no number';
  update auth.users set email_confirmed_at = now() where id = v_u1;
  v_n1 := (select customer_number from public.profiles where id = v_u1);
  assert v_n1 = v_c0 + 1, 'confirming the e-mail gives the next number: ' || coalesce(v_n1::text, 'null');
  update auth.users set email_confirmed_at = now() where id = v_u1;
  assert (select customer_number from public.profiles where id = v_u1) = v_n1 and private.ensure_customer_number(v_u1) = v_n1, 'the number is given once';
  -- an account inserted already confirmed
  insert into auth.users (id, aud, role, email, email_confirmed_at, raw_user_meta_data)
    values (v_u2, 'authenticated', 'authenticated', 'numbering-2@example.invalid', now(), '{"full_name":"Number Two"}'::jsonb);
  v_n2 := (select customer_number from public.profiles where id = v_u2);
  assert v_n2 = v_n1 + 1, 'the next confirmed account gets the next number: ' || coalesce(v_n2::text, 'null');
  -- an admin is not a customer
  update public.profiles set role = 'platform_admin' where id = v_adm;
  update auth.users set email_confirmed_at = now() where id = v_adm;
  assert (select customer_number from public.profiles where id = v_adm) is null and private.ensure_customer_number(v_adm) is null, 'an admin account has no customer number';
  assert (select last_value from private.number_sequences where name = 'customers') = v_n2, 'the admin burned no number';
  -- a number reserved for an e-mail address goes to that address only, once
  insert into private.customer_number_reservations (email, customer_number) values ('numbering-reserved@example.invalid', 900001);
  insert into auth.users (id, aud, role, email, email_confirmed_at) values (v_u3, 'authenticated', 'authenticated', 'Numbering-Reserved@Example.invalid', now());
  assert (select customer_number from public.profiles where id = v_u3) = 900001, 'the reserved e-mail gets the reserved number (any letter case)';
  assert (select last_value from private.number_sequences where name = 'customers') = v_n2, 'a reserved number does not move the counter';
  insert into auth.users (id, aud, role, email, email_confirmed_at) values (v_u4, 'authenticated', 'authenticated', 'numbering-4@example.invalid', now());
  v_n3 := (select customer_number from public.profiles where id = v_u4);
  assert v_n3 = v_n2 + 1, 'the next account carries on from the counter: ' || coalesce(v_n3::text, 'null');
  -- a customer with cart rows can be deleted (the cart-revision trigger used to fail here), and the number is never reused
  insert into public.cart_items (user_id, store_product_id, quantity) select v_u3, sp.id, 1 from public.store_products sp where sp.store_id = v_store_a order by sp.id limit 1;
  delete from auth.users where id = v_u3;
  assert not exists (select 1 from public.profiles where id = v_u3) and not exists (select 1 from public.cart_items where user_id = v_u3), 'the account and its cart rows are gone';
  assert exists (select 1 from private.deleted_customers where customer_number = 900001), 'the deleted number is kept';
  assert (select count(*) from private.deleted_customers) = v_del0 + 1 and (public.platform_customer_numbers()->>'deleted')::bigint = v_del0 + 1, 'the admin panel counts one deleted account more';
  insert into auth.users (id, aud, role, email, email_confirmed_at) values (v_u5, 'authenticated', 'authenticated', 'numbering-reserved@example.invalid', now());
  assert (select customer_number from public.profiles where id = v_u5) = v_n3 + 1, 'the same e-mail registering again gets a new number, not the deleted one';
  delete from auth.users where id = v_u5;
  assert (select count(*) from private.deleted_customers) = v_del0 + 2, 'a second deleted account is counted';
  assert (public.platform_customer_numbers()->>'numbered')::bigint = (select count(*) from public.profiles where customer_number is not null), 'the panel shows the numbered customers';

  -- 4. Allocation: both numbers, in order, per store; the store's own counter; the customer and the day in front
  v_sa0 := coalesce((select last_value from private.number_sequences where name = 'orders:' || v_store_a), 0);
  v_sb0 := coalesce((select last_value from private.number_sequences where name = 'orders:' || v_store_b), 0);
  begin
    select * into v_alloc from private.allocate_order_number(v_store_a, v_u1);
    select * into v_alloc2 from private.allocate_order_number(v_store_b, v_u2);
    select * into v_alloc3 from private.allocate_order_number(v_store_a, v_u1);
    raise exception 'take the numbers back';
  exception when raise_exception then
    assert sqlerrm = 'take the numbers back', sqlerrm;
  end;
  assert v_alloc.platform_seq = v_o0 + 1 and v_alloc2.platform_seq = v_o0 + 2 and v_alloc3.platform_seq = v_o0 + 3, 'the platform number counts every store';
  assert v_alloc.store_seq = v_sa0 + 1 and v_alloc3.store_seq = v_sa0 + 2 and v_alloc2.store_seq = v_sb0 + 1, 'each store counts its own orders';
  assert v_alloc.tracking_number = v_n1 || '-' || v_day || '-ELAN-' || v_code_a || '-' || private.pad_number(v_o0 + 1, 6) || '-' || private.pad_number(v_sa0 + 1, 4),
    'the format is customer-date-ELAN-store-platform-store: ' || v_alloc.tracking_number;
  assert v_alloc2.tracking_number = v_n2 || '-' || v_day || '-ELAN-' || v_code_b || '-' || private.pad_number(v_o0 + 2, 6) || '-' || private.pad_number(v_sb0 + 1, 4),
    'another customer and another store: ' || v_alloc2.tracking_number;
  assert v_alloc.tracking_number ~ '^[0-9]{1,9}-[0-9]{8}-ELAN-[A-Z][A-Z0-9]{1,15}-[0-9]{6,}-[0-9]{4,}$' and char_length(v_alloc.tracking_number) <= 60,
    'the format fits the tracking number column with room for a -NN line suffix';
  assert to_date(split_part(v_alloc.tracking_number, '-', 2), 'YYYYMMDD') = (now() at time zone 'Africa/Cairo')::date, 'the date is today in Cairo';
  assert to_regprocedure('private.allocate_order_number(uuid)') is null, 'the one-argument allocator, which made the old format, is gone';
  begin
    perform private.allocate_order_number(v_store_a, v_adm);
    raise exception 'an account without a customer number must not be numbered';
  exception when raise_exception then assert sqlerrm = 'Account has no customer number', sqlerrm; end;
  assert coalesce((select last_value from private.number_sequences where name = 'orders'), 0) = v_o0, 'the rolled-back allocations gave their numbers back';
  begin
    update public.stores set order_code = null where id = v_store_a;
    perform private.allocate_order_number(v_store_a, v_u1);
    raise exception 'a store without a code must not be numbered';
  exception when raise_exception then assert sqlerrm = 'Store has no order code', sqlerrm; end;

  -- 6. The order: nothing is numbered until the customer approves
  insert into public.store_integrations (store_id, enabled, base_url, cart_url, api_base_url, catalog_endpoint, api_key, webhook_secret, notes, order_endpoint, payment_hosts)
  select s, true, 'https://merchant.example.invalid', 'https://merchant.example.invalid/cart', 'https://merchant.example.invalid/api', '/catalog',
         'fake-api-key-for-test', 'fake-webhook-secret-for-test-0000000000', '', 'https://merchant.example.invalid/elan/orders', array['merchant.example.invalid']
  from unnest(array[v_store_a, v_store_b]) s
  on conflict (store_id) do update set enabled = true, webhook_secret = excluded.webhook_secret, order_endpoint = excluded.order_endpoint, payment_hosts = excluded.payment_hosts;
  -- A store is orderable only once the owner has set its return window (14 is only a synthetic value for this test, rolled back with the rest).
  perform public.platform_set_store_commercial_terms(v_store_a, 14, null);
  perform public.platform_set_store_commercial_terms(v_store_b, 14, null);
  select * into a1 from public.store_products where store_id = v_store_a order by id limit 1;
  select * into a2 from public.store_products where store_id = v_store_a and id <> a1.id order by id limit 1;
  select * into b1 from public.store_products where store_id = v_store_b order by id limit 1;
  update public.store_products set is_available = true, stock_quantity = 50, price = 120.00 where id = a1.id;
  update public.store_products set is_available = true, stock_quantity = 50, price = 80.50 where id = a2.id;
  update public.store_products set is_available = true, stock_quantity = 50, price = 200.00 where id = b1.id;
  select * into a1 from public.store_products where id = a1.id;
  select * into a2 from public.store_products where id = a2.id;
  select * into b1 from public.store_products where id = b1.id;
  insert into public.customer_details (user_id, full_name, phone, governorate, city, address, building_no, floor_no, apartment_no, ship_same)
  values (v_u1, 'احمد محمد علي حسن', '01012345678', 'القاهرة', 'القاهرة', 'شارع التحرير', '5', '3', '12', true);
  insert into public.cart_items (user_id, store_product_id, quantity) values (v_u1, a1.id, 2), (v_u1, a2.id, 1), (v_u1, b1.id, 2);
  v_expected := round(a1.price * 2, 2) + round(a2.price * 1, 2);

  -- an unconfirmed account cannot reach the order page
  insert into auth.users (id, aud, role, email) values ('a1000000-0000-4000-8000-0000000000d7', 'authenticated', 'authenticated', 'numbering-unconfirmed@example.invalid');
  begin perform public.reserve_order_draft('a1000000-0000-4000-8000-0000000000d7', v_store_a); raise exception 'an unconfirmed account must be refused';
  exception when raise_exception then assert sqlerrm = 'Account has no customer number', sqlerrm; end;
  -- a store without a code is not connected
  update public.stores set order_code = null where id = v_store_b;
  begin perform public.reserve_order_draft(v_u1, v_store_b); raise exception 'a store without a code must be refused';
  exception when raise_exception then assert sqlerrm = 'Store is not connected', sqlerrm; end;
  update public.stores set order_code = v_code_b where id = v_store_b;
  assert private.store_order_ready(v_store_b), 'a store with a code and a link is ready again';

  v_o0 := coalesce((select last_value from private.number_sequences where name = 'orders'), 0);
  v_sa0 := coalesce((select last_value from private.number_sequences where name = 'orders:' || v_store_a), 0);
  v_sb0 := coalesce((select last_value from private.number_sequences where name = 'orders:' || v_store_b), 0);
  v_draft := public.reserve_order_draft(v_u1, v_store_a);
  assert v_draft ? 'draftId' and not (v_draft ? 'trackingNumber'), 'the order page gets a draft and no tracking number';
  assert (v_draft->>'customerNumber')::integer = v_n1, 'the page shows the customer number';
  assert coalesce((select last_value from private.number_sequences where name = 'orders'), 0) = v_o0
     and coalesce((select last_value from private.number_sequences where name = 'orders:' || v_store_a), 0) = v_sa0, 'opening the order page reserves no number';
  assert public.reserve_order_draft(v_u1, v_store_a)->>'draftId' = v_draft->>'draftId', 'opening the page again gives the same draft';

  v_res := public.place_store_order_server(jsonb_build_object('storeId', v_store_a, 'idempotencyKey', 'numbering-key-0001', 'draftId', v_draft->>'draftId',
                                                              'expectedSubtotal', v_expected, 'trackingNumber', 'CLIENT-CHOSEN-1'), v_u1);
  assert v_res->>'trackingNumber' = v_n1 || '-' || v_day || '-ELAN-' || v_code_a || '-' || private.pad_number(v_o0 + 1, 6) || '-' || private.pad_number(v_sa0 + 1, 4),
    'approving reserves the next platform and store numbers: ' || (v_res->>'trackingNumber');
  assert (v_res->>'platformOrderSeq')::bigint = v_o0 + 1 and (v_res->>'storeOrderSeq')::bigint = v_sa0 + 1, 'the answer carries both numbers';
  assert (v_res->>'customerNumber')::integer = v_n1, 'the answer carries the customer number';
  select * into v_req from public.store_order_requests where id = (v_res->>'id')::uuid;
  assert v_req.platform_order_seq = v_o0 + 1 and v_req.store_order_seq = v_sa0 + 1, 'the order stores both numbers as columns';
  assert v_req.checkout_tracking_number = v_req.tracking_number and exists (select 1 from public.checkout_sessions where tracking_number = v_req.tracking_number), 'the checkout session carries the same number';
  assert v_req.customer_snapshot->'customerNumber' = to_jsonb(v_n1), 'the frozen snapshot keeps the customer number';
  assert private.merchant_order_payload(v_req.id)->>'trackingNumber' = v_req.tracking_number
     and (private.merchant_order_payload(v_req.id)->>'customerNumber')::integer = v_n1
     and (private.merchant_order_payload(v_req.id)->>'platformOrderSeq')::bigint = v_o0 + 1, 'the merchant receives the tracking number and the customer number';
  -- (the lines of one order share one created_at, so compare the set of numbers, not an order that depends on random ids)
  assert (select array_agg(platform_order_number order by platform_order_number) from public.store_order_request_items where request_id = v_req.id)
       = array[v_req.tracking_number || '-1', v_req.tracking_number || '-2'], 'the product lines are the tracking number and -1, -2';
  assert (select used_at is not null and request_id = v_req.id from public.order_drafts where id = (v_draft->>'draftId')::uuid), 'the draft is closed against the order';

  -- pressing again (the same retry key, or another key for the same cart) gives the same order and burns nothing
  v_res2 := public.place_store_order_server(jsonb_build_object('storeId', v_store_a, 'idempotencyKey', 'numbering-key-0001', 'expectedSubtotal', v_expected), v_u1);
  assert (v_res2->>'duplicate')::boolean and v_res2->>'trackingNumber' = v_res->>'trackingNumber', 'the same key is the same order';
  v_res2 := public.place_store_order_server(jsonb_build_object('storeId', v_store_a, 'idempotencyKey', 'numbering-key-0002', 'expectedSubtotal', v_expected), v_u1);
  assert (v_res2->>'sameOpenOrder')::boolean and v_res2->>'trackingNumber' = v_res->>'trackingNumber', 'another key for the same open cart is the same order';
  assert coalesce((select last_value from private.number_sequences where name = 'orders'), 0) = v_o0 + 1, 'a double press consumed one number only';

  -- a refused order burns nothing
  begin
    perform public.place_store_order_server(jsonb_build_object('storeId', v_store_b, 'idempotencyKey', 'numbering-key-bad1', 'expectedSubtotal', 1), v_u1);
    raise exception 'a wrong subtotal must be refused';
  exception when raise_exception then assert sqlerrm = 'Subtotal mismatch', sqlerrm; end;
  assert coalesce((select last_value from private.number_sequences where name = 'orders'), 0) = v_o0 + 1, 'a refused order burns no number';

  -- the second store: its own store number, the platform number carries on; the cancelled order keeps its numbers
  update public.store_order_requests set status = 'cancelled', cancel_reason = 'customer_requested_before_payment', cancelled_at = now() where id = v_req.id;
  v_resb := public.place_store_order_server(jsonb_build_object('storeId', v_store_b, 'idempotencyKey', 'numbering-key-0003', 'expectedSubtotal', round(b1.price * 2, 2)), v_u1);
  assert v_resb->>'trackingNumber' = v_n1 || '-' || v_day || '-ELAN-' || v_code_b || '-' || private.pad_number(v_o0 + 2, 6) || '-' || private.pad_number(v_sb0 + 1, 4),
    'store B counts its own orders, the platform counts both: ' || (v_resb->>'trackingNumber');
  update public.cart_items set quantity = 3 where user_id = v_u1 and store_product_id = a1.id;
  v_res3 := public.place_store_order_server(jsonb_build_object('storeId', v_store_a, 'idempotencyKey', 'numbering-key-0004', 'expectedSubtotal', round(a1.price * 3, 2) + round(a2.price, 2)), v_u1);
  assert v_res3->>'trackingNumber' = v_n1 || '-' || v_day || '-ELAN-' || v_code_a || '-' || private.pad_number(v_o0 + 3, 6) || '-' || private.pad_number(v_sa0 + 2, 4),
    'a new order after a cancelled one takes the next numbers, the cancelled order keeps its own: ' || (v_res3->>'trackingNumber');
  assert (select tracking_number from public.store_order_requests where id = v_req.id) = v_res->>'trackingNumber', 'the cancelled order keeps its number';

  -- the numbers cannot be changed afterwards, and the store code is frozen once the store has orders
  begin update public.store_order_requests set platform_order_seq = 777 where id = v_req.id; raise exception 'an order number must not change';
  exception when raise_exception then assert sqlerrm = 'Order numbers are fixed once the order exists', sqlerrm; end;
  begin update public.stores set order_code = 'CHANGED' where id = v_store_a; raise exception 'the code of a store with orders must not change';
  exception when raise_exception then assert sqlerrm = 'The store order code cannot change once the store has orders', sqlerrm; end;
  -- an order whose tracking number carries another store's code is refused
  begin
    insert into public.store_order_requests (tracking_number, store_id, user_id, customer_name, customer_phone, customer_address, subtotal, currency)
    values (v_n1 || '-' || v_day || '-ELAN-' || v_code_b || '-009999-0001', v_store_a, v_u1, 'x', '1', 'x', 1, 'EGP');
    raise exception 'a tracking number of another store must be refused';
  exception when raise_exception then assert sqlerrm = 'The tracking number does not belong to this store', sqlerrm; end;
  -- ... or another customer's number (the order is v_u1's, the number says v_u2's)
  begin
    insert into public.store_order_requests (tracking_number, store_id, user_id, customer_name, customer_phone, customer_address, subtotal, currency)
    values (v_n2 || '-' || v_day || '-ELAN-' || v_code_a || '-009998-0001', v_store_a, v_u1, 'x', '1', 'x', 1, 'EGP');
    raise exception 'a tracking number of another customer must be refused';
  exception when raise_exception then assert sqlerrm = 'The tracking number does not belong to this customer', sqlerrm; end;
  -- the first draft's shape (no customer, no date) is no longer a number of ours: stored as it comes, without sequence numbers
  insert into public.store_order_requests (tracking_number, store_id, user_id, customer_name, customer_phone, customer_address, subtotal, currency)
  values ('ELAN-' || v_code_a || '-009997-0001', v_store_a, v_u1, 'x', '1', 'x', 1, 'EGP');
  assert (select platform_order_seq is null from public.store_order_requests where tracking_number = 'ELAN-' || v_code_a || '-009997-0001'), 'the first draft shape is stored without sequence numbers';
  -- a legacy tracking number is still storable (no numbers stamped)
  insert into public.store_order_requests (tracking_number, store_id, customer_name, customer_phone, customer_address, subtotal, currency)
  values ('ELN-20261101-000001', v_store_a, 'x', '1', 'x', 1, 'EGP');
  assert (select platform_order_seq is null and store_order_seq is null from public.store_order_requests where tracking_number = 'ELN-20261101-000001'), 'a legacy number is stored without sequence numbers';

  -- a carrier reference with the new shape is ours (the old prefixes still are)
  assert pg_get_functiondef('public.record_carrier_event(uuid,jsonb)'::regprocedure) like '%^((ELAN|ELN)-|[0-9]{1,9}-[0-9]{8}-ELAN-)%', 'a carrier notice carrying the new shape is recognised (the old ones still are)';

  -- the counters are not readable from a browser
  assert not has_table_privilege('authenticated', 'private.number_sequences', 'select') and not has_table_privilege('anon', 'private.deleted_customers', 'select')
     and not has_table_privilege('authenticated', 'private.customer_number_reservations', 'select'), 'no browser access to the numbering tables';
  assert not has_column_privilege('authenticated', 'public.profiles', 'customer_number', 'update'), 'a customer cannot write the number column directly';
  assert not has_column_privilege('authenticated', 'public.store_order_requests', 'platform_order_seq', 'update'), 'a browser cannot write an order number';
end $$;

select 'ALL CHECKS PASSED' as result;

rollback;
