-- Real-database test for supabase/migrations/<version>_store_ready_needs_return_window.sql
-- (owner, 5 December 2026: the return window differs per store and is fixed when each store is linked; a store without one takes no orders).
-- Run AFTER the migration, as the project owner. Everything is rolled back. Synthetic data only; 9 and 30 are test values, not a default.
begin;

do $$
declare
  v_u constant uuid := 'c0000000-0000-4000-8000-0000000000a1';
  v_store uuid; v_other uuid; a1 public.store_products; v_got text; v_res jsonb;
begin
  select sp.store_id into v_store from public.store_products sp join public.stores s on s.id = sp.store_id
   where s.status = 'active' group by sp.store_id order by sp.store_id limit 1;
  select sp.store_id into v_other from public.store_products sp join public.stores s on s.id = sp.store_id
   where s.status = 'active' and sp.store_id <> v_store group by sp.store_id order by sp.store_id limit 1;
  assert v_store is not null and v_other is not null, 'two active stores with products exist to test with';
  select * into a1 from public.store_products where store_id = v_store order by id limit 1;
  update public.store_products set is_available = true, stock_quantity = 100, price = 120.00 where id = a1.id;
  update public.stores set order_code = 'RWTESTA' where id = v_store and order_code is null;
  update public.stores set return_window_days = null where id in (v_store, v_other);
  insert into auth.users (id, aud, role, email, email_confirmed_at, raw_user_meta_data)
  values (v_u, 'authenticated', 'authenticated', 'return-window@example.invalid', now(), '{"full_name":"Return Window"}'::jsonb);
  insert into public.customer_details (user_id, full_name, phone, governorate, city, address, building_no, ship_same)
  values (v_u, 'احمد محمد علي حسن', '01012345678', 'القاهرة', 'القاهرة', 'شارع التحرير', '5', true);
  insert into public.store_integrations (store_id, enabled, base_url, cart_url, api_base_url, catalog_endpoint, api_key, webhook_secret, notes, order_endpoint, payment_hosts)
  values (v_store, true, 'https://merchant.example.invalid', 'https://merchant.example.invalid/cart', 'https://merchant.example.invalid/api',
          '/catalog', 'fake-api-key-for-test', 'fake-webhook-secret-for-test-0000000000', '', 'https://merchant.example.invalid/elan/orders', array['pay.example.invalid']);

  -- Linked, with its order code, endpoint, secret and payment hosts, but no return window: not ready, and no order is accepted.
  assert not private.store_order_ready(v_store), 'a store without a return window is not ready';
  assert not coalesce((select r.ready from public.store_order_readiness() r where r.store_id = v_store), false), 'the readiness list says not ready';
  delete from public.cart_items where user_id = v_u;
  insert into public.cart_items (user_id, store_product_id, quantity) values (v_u, a1.id, 2);
  begin
    v_res := public.place_store_order_server(jsonb_build_object('storeId', v_store, 'idempotencyKey', 'rw-key-0001', 'expectedSubtotal', 240), v_u);
    raise exception 'FAIL: an order was accepted for a store without a return window';
  exception when raise_exception then v_got := sqlerrm; end;
  assert v_got = 'Store is not connected', 'the order is refused as for any store that is not connected: ' || coalesce(v_got, 'null');
  assert not exists (select 1 from public.store_order_requests where user_id = v_u), 'no order was left behind';

  -- The window is per store: setting one store's leaves the other without.
  perform public.platform_set_store_commercial_terms(v_store, 9, null);
  assert private.store_order_ready(v_store), 'with its return window the store is ready';
  assert (select return_window_days from public.stores where id = v_store) = 9, 'the window is the store''s own number';
  assert (select return_window_days from public.stores where id = v_other) is null, 'another store is not given it';
  perform public.platform_set_store_commercial_terms(v_other, 30, null);
  assert (select return_window_days from public.stores where id = v_store) = 9 and (select return_window_days from public.stores where id = v_other) = 30, 'each store keeps its own window';

  -- Ready now: the order is placed.
  v_res := public.place_store_order_server(jsonb_build_object('storeId', v_store, 'idempotencyKey', 'rw-key-0002', 'expectedSubtotal', 240), v_u);
  assert v_res->>'id' is not null, 'the order is placed once the window is set: ' || v_res::text;

  -- Every other condition still counts.
  update public.stores set return_window_days = 9 where id = v_store;
  update public.store_integrations set payment_hosts = array[]::text[] where store_id = v_store;
  assert not private.store_order_ready(v_store), 'a window alone does not make a store ready';

  raise exception 'ALL CHECKS PASSED';
end $$;

rollback;
