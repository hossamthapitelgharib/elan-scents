-- Persist explicit cart-line removals so a stale tab cannot resurrect them while
-- reconciling a customer-cart CAS conflict. An explicit add clears the tombstone.
begin;

create table if not exists public.customer_cart_line_tombstones (
  user_id uuid not null references auth.users(id) on delete cascade,
  product_size_id uuid not null references public.product_sizes(id) on delete cascade,
  deleted_revision bigint not null check (deleted_revision >= 0),
  updated_at timestamptz not null default now(),
  primary key (user_id, product_size_id)
);

alter table public.customer_cart_line_tombstones enable row level security;
revoke all on table public.customer_cart_line_tombstones from public, anon, authenticated, service_role;

create or replace function public.read_customer_cart_server(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'private', 'pg_temp'
as $function$
declare
  v_revision bigint;
  v_items jsonb;
  v_removed jsonb;
begin
  if p_user_id is null then raise exception 'Authentication required'; end if;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_user_id::text, 'role', 'authenticated')::text, true);
  insert into public.customer_cart_revisions(user_id) values (p_user_id) on conflict (user_id) do nothing;
  select revision into v_revision from public.customer_cart_revisions where user_id = p_user_id;
  select coalesce(jsonb_agg(jsonb_build_object('storeProductId', ci.store_product_id, 'quantity', ci.quantity)
    order by ci.store_product_id), '[]'::jsonb)
    into v_items from public.cart_items ci where ci.user_id = p_user_id;
  select coalesce(jsonb_agg(t.product_size_id order by t.product_size_id), '[]'::jsonb)
    into v_removed from public.customer_cart_line_tombstones t where t.user_id = p_user_id;
  return jsonb_build_object('items', v_items, 'revision', v_revision, 'removedProductSizeIds', v_removed);
end;
$function$;

create or replace function public.replace_customer_cart_server_cas_v2(
  p_items jsonb,
  p_expected_revision bigint,
  p_user_id uuid,
  p_removed_product_size_ids uuid[] default '{}'::uuid[],
  p_added_product_size_ids uuid[] default '{}'::uuid[]
)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'private', 'pg_temp'
as $function$
declare
  v_revision bigint;
  v_items jsonb;
  v_cart jsonb;
  v_removed jsonb;
begin
  if p_user_id is null then raise exception 'Authentication required'; end if;
  if p_expected_revision is null or p_expected_revision < 0 then raise exception 'Invalid cart revision'; end if;
  if coalesce(cardinality(p_removed_product_size_ids), 0) > 100
     or coalesce(cardinality(p_added_product_size_ids), 0) > 100 then
    raise exception 'Too many cart line intents';
  end if;

  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_user_id::text, 'role', 'authenticated')::text, true);
  insert into public.customer_cart_revisions(user_id) values (p_user_id) on conflict (user_id) do nothing;
  select revision into v_revision from public.customer_cart_revisions where user_id = p_user_id for update;

  if v_revision <> p_expected_revision then
    select coalesce(jsonb_agg(jsonb_build_object('storeProductId', ci.store_product_id, 'quantity', ci.quantity)
      order by ci.store_product_id), '[]'::jsonb)
      into v_cart from public.cart_items ci where ci.user_id = p_user_id;
    select coalesce(jsonb_agg(t.product_size_id order by t.product_size_id), '[]'::jsonb)
      into v_removed from public.customer_cart_line_tombstones t where t.user_id = p_user_id;
    return jsonb_build_object('ok', false, 'conflict', true, 'items', v_cart,
      'revision', v_revision, 'removedProductSizeIds', v_removed);
  end if;

  -- An explicit add is newer intent than an old deletion. A removal wins if a
  -- malformed caller sends both intents for the same size in one request.
  delete from public.customer_cart_line_tombstones t
  where t.user_id = p_user_id and t.product_size_id = any(coalesce(p_added_product_size_ids, '{}'::uuid[]))
    and not (t.product_size_id = any(coalesce(p_removed_product_size_ids, '{}'::uuid[])));

  insert into public.customer_cart_line_tombstones(user_id, product_size_id, deleted_revision, updated_at)
  select p_user_id, x.product_size_id, v_revision + 1, now()
  from (select distinct unnest(coalesce(p_removed_product_size_ids, '{}'::uuid[])) as product_size_id) x
  where not (x.product_size_id = any(coalesce(p_added_product_size_ids, '{}'::uuid[])))
    and exists (select 1 from public.product_sizes ps where ps.id = x.product_size_id)
  on conflict (user_id, product_size_id) do update
    set deleted_revision = excluded.deleted_revision, updated_at = excluded.updated_at;

  -- Never let a stale full snapshot reinsert a line that has an active deletion
  -- marker. Filtering is by product size, not store product, so offer changes do
  -- not silently restore the same cart line through another store.
  select coalesce(jsonb_agg(e.value), '[]'::jsonb)
    into v_items
  from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) e(value)
  where not exists (
    select 1
    from public.store_products sp
    join public.customer_cart_line_tombstones t
      on t.user_id = p_user_id and t.product_size_id = sp.product_size_id
    where sp.id::text = e.value->>'storeProductId'
  );

  perform * from public.replace_customer_cart(coalesce(v_items, '[]'::jsonb));
  update public.customer_cart_revisions
    set revision = revision + 1, updated_at = now()
    where user_id = p_user_id
    returning revision into v_revision;

  select coalesce(jsonb_agg(jsonb_build_object('storeProductId', ci.store_product_id, 'quantity', ci.quantity)
    order by ci.store_product_id), '[]'::jsonb)
    into v_cart from public.cart_items ci where ci.user_id = p_user_id;
  update public.customer_cart_line_tombstones
    set deleted_revision = v_revision, updated_at = now()
    where user_id = p_user_id
      and product_size_id = any(coalesce(p_removed_product_size_ids, '{}'::uuid[]))
      and not (product_size_id = any(coalesce(p_added_product_size_ids, '{}'::uuid[])));
  select coalesce(jsonb_agg(t.product_size_id order by t.product_size_id), '[]'::jsonb)
    into v_removed from public.customer_cart_line_tombstones t where t.user_id = p_user_id;
  return jsonb_build_object('ok', true, 'items', v_cart, 'revision', v_revision,
    'removedProductSizeIds', v_removed);
end;
$function$;

-- Keep the old server-only RPC safe for any deployed caller during rollout.
create or replace function public.replace_customer_cart_server_cas(
  p_items jsonb, p_expected_revision bigint, p_user_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'private', 'pg_temp'
as $function$
begin
  return public.replace_customer_cart_server_cas_v2(
    p_items, p_expected_revision, p_user_id, '{}'::uuid[], '{}'::uuid[]);
end;
$function$;

-- The legacy non-CAS server wrapper is also server-only. It cannot explicitly
-- resurrect a line that has an active tombstone.
create or replace function public.replace_customer_cart_server(p_items jsonb, p_user_id uuid)
returns setof public.cart_items
language plpgsql
security definer
set search_path to 'public', 'private', 'pg_temp'
as $function$
declare
  v_items jsonb;
begin
  if p_user_id is null then raise exception 'Authentication required'; end if;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_user_id::text, 'role', 'authenticated')::text, true);
  select coalesce(jsonb_agg(e.value), '[]'::jsonb) into v_items
  from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) e(value)
  where not exists (
    select 1 from public.store_products sp
    join public.customer_cart_line_tombstones t
      on t.user_id = p_user_id and t.product_size_id = sp.product_size_id
    where sp.id::text = e.value->>'storeProductId'
  );
  return query select * from public.replace_customer_cart(coalesce(v_items, '[]'::jsonb));
end;
$function$;

revoke all on function public.read_customer_cart_server(uuid) from public, anon, authenticated;
revoke all on function public.replace_customer_cart_server_cas_v2(jsonb, bigint, uuid, uuid[], uuid[]) from public, anon, authenticated;
revoke all on function public.replace_customer_cart_server_cas(jsonb, bigint, uuid) from public, anon, authenticated;
revoke all on function public.replace_customer_cart_server(jsonb, uuid) from public, anon, authenticated;
grant execute on function public.read_customer_cart_server(uuid) to service_role;
grant execute on function public.replace_customer_cart_server_cas_v2(jsonb, bigint, uuid, uuid[], uuid[]) to service_role;
grant execute on function public.replace_customer_cart_server_cas(jsonb, bigint, uuid) to service_role;
grant execute on function public.replace_customer_cart_server(jsonb, uuid) to service_role;

commit;
