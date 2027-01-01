-- Real-database test for supabase/migrations/<version>_platform_store_marker.sql
-- (owner, 31 December 2026: Élan Store is the platform's own store, never linked as a merchant, and owes no commission to itself).
-- Run AFTER the migration, as the project owner. Everything is rolled back. Synthetic data only. Works whether or not the real platform store row exists yet:
-- it uses that row when it is there and otherwise makes a throwaway one inside the transaction.
begin;

do $$
declare
  v_plat uuid; v_other uuid; v_got text; v_pub integer;
begin
  -- The mark exists, defaults to false, and none of the merchant stores carries it.
  assert exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'stores' and column_name = 'is_platform_store' and column_default = 'false'),
    'stores.is_platform_store exists and defaults to false';
  assert (select count(*) from public.stores where is_platform_store and slug in ('afnan-egypt', 'emarati-scents', 'assaf-egypt', 'laverne-egypt', 'armaf-egypt', 'mazaya')) = 0,
    'no merchant store is marked as the platform store';

  select id into v_plat from public.stores where is_platform_store;
  if v_plat is null then
    insert into public.stores (name, slug, status, commission_rate, is_platform_store)
    values ('Platform Store Test', 'platform-store-test', 'active', 0, true) returning id into v_plat;
  end if;

  -- At most one platform store.
  begin
    insert into public.stores (name, slug, status, commission_rate, is_platform_store) values ('Second Platform Store', 'platform-store-test-2', 'active', 0, true);
    raise exception 'FAIL: a second platform store was accepted';
  exception when unique_violation then v_got := 'unique'; end;
  assert v_got = 'unique', 'a second platform store is refused by the one-store index';

  -- The platform owes itself no commission: a commission above zero is refused, for a new row and for an update.
  begin
    insert into public.stores (name, slug, status, commission_rate, is_platform_store) values ('Bad Platform Store', 'platform-store-test-3', 'active', 15, true);
    raise exception 'FAIL: a platform store with a commission was accepted';
  exception when check_violation then v_got := 'check'; end;
  assert v_got = 'check', 'the mark needs commission 0 (insert)';
  begin
    update public.stores set commission_rate = 15 where id = v_plat;
    raise exception 'FAIL: the platform store took a commission';
  exception when check_violation then v_got := 'check2'; end;
  assert v_got = 'check2', 'the mark needs commission 0 (update)';

  -- It is never linked as a merchant: no integration row, whichever way it is written.
  begin
    insert into public.store_integrations (store_id, enabled, base_url, cart_url, api_base_url, catalog_endpoint, api_key, webhook_secret, notes, order_endpoint, payment_hosts)
    values (v_plat, true, 'https://merchant.example.invalid', 'https://merchant.example.invalid/cart', 'https://merchant.example.invalid/api',
            '/catalog', 'fake-api-key-for-test', 'fake-webhook-secret-for-test-0000000000', '', 'https://merchant.example.invalid/elan/orders', array['pay.example.invalid']);
    raise exception 'FAIL: the platform store was linked as a merchant';
  exception when raise_exception then v_got := sqlerrm; end;
  assert v_got = 'The platform store is run by the platform and is never linked as a merchant', 'the integration is refused: ' || coalesce(v_got, 'null');
  assert not private.store_order_ready(v_plat), 'the platform store is not ready through the merchant cycle';

  -- The mark cannot be switched on for a store that is already linked (the guard fires before the one-store index does).
  select id into v_other from public.stores where not is_platform_store and slug = 'afnan-egypt';
  assert v_other is not null, 'a merchant store exists to test with';
  insert into public.store_integrations (store_id, enabled, base_url, cart_url, api_base_url, catalog_endpoint, api_key, webhook_secret, notes, order_endpoint, payment_hosts)
  values (v_other, true, 'https://merchant.example.invalid', 'https://merchant.example.invalid/cart', 'https://merchant.example.invalid/api',
          '/catalog', 'fake-api-key-for-test', 'fake-webhook-secret-for-test-0000000000', '', 'https://merchant.example.invalid/elan/orders', array['pay.example.invalid']);
  begin
    update public.stores set is_platform_store = true, commission_rate = 0 where id = v_other;
    raise exception 'FAIL: a linked store was marked as the platform store';
  exception when raise_exception then v_got := sqlerrm; end;
  assert v_got = 'The platform-store mark cannot change once the store has an integration or orders', 'the mark is refused for a linked store: ' || coalesce(v_got, 'null');

  -- The guards are not callable by customers or visitors.
  assert not has_function_privilege('authenticated', 'private.guard_platform_store_flag()', 'execute'), 'authenticated cannot call the flag guard';
  assert not has_function_privilege('anon', 'private.guard_platform_store_integration()', 'execute'), 'anon cannot call the integration guard';

  -- A visitor sees the store card like any other store.
  set local role anon;
  select count(*) into v_pub from public.public_stores where id = v_plat;
  reset role;
  assert v_pub = 1, 'the platform store card is visible to visitors';
end $$;

rollback;
