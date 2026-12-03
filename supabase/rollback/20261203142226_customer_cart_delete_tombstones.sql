begin;

drop function if exists public.replace_customer_cart_server_cas_v2(jsonb, bigint, uuid, uuid[], uuid[]);

create or replace function public.read_customer_cart_server(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'private', 'pg_temp'
as $function$
declare
  v_revision bigint;
  v_items jsonb;
begin
  if p_user_id is null then raise exception 'Authentication required'; end if;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_user_id::text, 'role', 'authenticated')::text, true);
  insert into public.customer_cart_revisions(user_id) values (p_user_id) on conflict (user_id) do nothing;
  select revision into v_revision from public.customer_cart_revisions where user_id = p_user_id;
  select coalesce(jsonb_agg(jsonb_build_object('storeProductId', ci.store_product_id, 'quantity', ci.quantity)
    order by ci.store_product_id), '[]'::jsonb)
    into v_items from public.cart_items ci where ci.user_id = p_user_id;
  return jsonb_build_object('items', v_items, 'revision', v_revision);
end;
$function$;

create or replace function public.replace_customer_cart_server_cas(
  p_items jsonb, p_expected_revision bigint, p_user_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'private', 'pg_temp'
as $function$
declare
  v_revision bigint;
  v_items jsonb;
begin
  if p_user_id is null then raise exception 'Authentication required'; end if;
  if p_expected_revision is null or p_expected_revision < 0 then raise exception 'Invalid cart revision'; end if;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_user_id::text, 'role', 'authenticated')::text, true);
  insert into public.customer_cart_revisions(user_id) values (p_user_id) on conflict (user_id) do nothing;
  select revision into v_revision from public.customer_cart_revisions where user_id = p_user_id for update;
  if v_revision <> p_expected_revision then
    select coalesce(jsonb_agg(jsonb_build_object('storeProductId', ci.store_product_id, 'quantity', ci.quantity)
      order by ci.store_product_id), '[]'::jsonb)
      into v_items from public.cart_items ci where ci.user_id = p_user_id;
    return jsonb_build_object('ok', false, 'conflict', true, 'items', v_items, 'revision', v_revision);
  end if;
  perform * from public.replace_customer_cart(coalesce(p_items, '[]'::jsonb));
  update public.customer_cart_revisions
    set revision = revision + 1, updated_at = now()
    where user_id = p_user_id
    returning revision into v_revision;
  select coalesce(jsonb_agg(jsonb_build_object('storeProductId', ci.store_product_id, 'quantity', ci.quantity)
    order by ci.store_product_id), '[]'::jsonb)
    into v_items from public.cart_items ci where ci.user_id = p_user_id;
  return jsonb_build_object('ok', true, 'items', v_items, 'revision', v_revision);
end;
$function$;

create or replace function public.replace_customer_cart_server(p_items jsonb, p_user_id uuid)
returns setof public.cart_items
language plpgsql
security definer
set search_path to 'public', 'private', 'pg_temp'
as $function$
begin
  if p_user_id is null then raise exception 'Authentication required'; end if;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_user_id::text, 'role', 'authenticated')::text, true);
  return query select * from public.replace_customer_cart(p_items);
end;
$function$;

revoke all on function public.read_customer_cart_server(uuid) from public, anon, authenticated;
revoke all on function public.replace_customer_cart_server_cas(jsonb, bigint, uuid) from public, anon, authenticated;
revoke all on function public.replace_customer_cart_server(jsonb, uuid) from public, anon, authenticated;
grant execute on function public.read_customer_cart_server(uuid) to service_role;
grant execute on function public.replace_customer_cart_server_cas(jsonb, bigint, uuid) to service_role;
grant execute on function public.replace_customer_cart_server(jsonb, uuid) to service_role;

drop table if exists public.customer_cart_line_tombstones;
commit;
