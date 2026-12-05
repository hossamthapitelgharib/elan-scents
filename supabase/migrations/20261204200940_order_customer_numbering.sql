-- Order and customer numbering (owner decision 3 December 2026).
--
--   Tracking number   ELAN-<STORE CODE>-<platform seq, 6 digits min>-<store seq, 4 digits min>   e.g. ELAN-AFNAN-000123-0045
--     * the platform seq is this order's number among every order the platform has ever taken (all stores), the store seq among that store's orders;
--     * the two numbers are reserved when the customer presses "approve" on the order page (place_store_order), not when the page opens, and in the
--       same transaction as the order, so a rolled-back attempt burns nothing, a cancelled order keeps its numbers and no number is ever reused;
--     * a product line is the tracking number plus -1, -2, -3 ...
--   Customer number   the order in which customers registered on the platform, given when the account's e-mail is confirmed (the first customer is 1).
--     * a number is never reused: deleting an account leaves its number in private.deleted_customers, and the admin panel shows how many there are;
--     * private.customer_number_reservations holds numbers promised to an e-mail address (the owner's single test account is number 1);
--     * the number travels to the merchant inside the order (customerNumber), never the internal uuid; an admin account has no number.
--
-- Also fixes a latent bug found while wiping the trial accounts: deleting an account that still had cart rows failed, because the cart-revision
-- trigger tried to write a revision row for a user the cascade had just deleted.

-- ---------------------------------------------------------------------------------------------------------------------
-- 1. Counters (gap-free: a counter moves only inside the transaction that uses it)
-- ---------------------------------------------------------------------------------------------------------------------
create table if not exists private.number_sequences (
  name text primary key,
  last_value bigint not null default 0 check (last_value >= 0),
  updated_at timestamptz not null default now()
);
revoke all on table private.number_sequences from public, anon, authenticated;

create or replace function private.next_sequence(p_name text)
returns bigint
language plpgsql
security definer
set search_path to 'public', 'private', 'pg_temp'
as $function$
declare v_value bigint;
begin
  if p_name is null or btrim(p_name) = '' then raise exception 'A sequence name is required'; end if;
  insert into private.number_sequences as ns (name, last_value) values (p_name, 1)
  on conflict (name) do update set last_value = ns.last_value + 1, updated_at = now()
  returning ns.last_value into v_value;
  return v_value;
end;
$function$;

-- At least p_width digits, never truncated (lpad would cut a longer number).
create or replace function private.pad_number(p_n bigint, p_width integer)
returns text
language sql
immutable
set search_path to 'pg_temp'
as $function$
  select repeat('0', greatest(0, p_width - length(p_n::text))) || p_n::text;
$function$;

insert into private.number_sequences (name, last_value) values ('orders', 0), ('customers', 0) on conflict (name) do nothing;

-- ---------------------------------------------------------------------------------------------------------------------
-- 2. The store code
-- ---------------------------------------------------------------------------------------------------------------------
alter table public.stores add column if not exists order_code text;
alter table public.stores drop constraint if exists stores_order_code_format;
alter table public.stores add constraint stores_order_code_format check (order_code is null or order_code ~ '^[A-Z][A-Z0-9]{1,15}$');
create unique index if not exists stores_order_code_uq on public.stores (order_code) where order_code is not null;

update public.stores set order_code = 'AFNAN' where slug = 'afnan-egypt' and order_code is null;
update public.stores set order_code = 'EMARATI' where slug = 'emarati-scents' and order_code is null;

create or replace function private.guard_store_order_code()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'private', 'pg_temp'
as $function$
begin
  if old.order_code is not null and new.order_code is distinct from old.order_code
     and exists (select 1 from public.store_order_requests r where r.store_id = old.id) then
    raise exception 'The store order code cannot change once the store has orders' using errcode = 'P0001';
  end if;
  return new;
end;
$function$;
drop trigger if exists guard_store_order_code on public.stores;
create trigger guard_store_order_code before update of order_code on public.stores
  for each row execute function private.guard_store_order_code();

-- A store with no code cannot take orders: its tracking numbers would have nothing to carry.
create or replace function private.store_order_ready(p_store_id uuid)
returns boolean
language sql
stable security definer
set search_path to 'public', 'private', 'pg_temp'
as $function$
  select exists (
    select 1 from public.store_integrations i join public.stores s on s.id = i.store_id
    where i.store_id = p_store_id and s.status = 'active' and i.enabled
      and nullif(btrim(s.order_code), '') is not null
      and i.order_endpoint is not null and char_length(btrim(i.webhook_secret)) >= 16
      and cardinality(i.payment_hosts) > 0);
$function$;

create or replace function public.platform_set_store_order_code(p_store_id uuid, p_code text, p_actor uuid default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'private', 'pg_temp'
as $function$
declare v_store public.stores; v_code text := upper(btrim(coalesce(p_code, '')));
begin
  if v_code !~ '^[A-Z][A-Z0-9]{1,15}$' then raise exception 'Invalid store code'; end if;
  begin
    update public.stores set order_code = v_code, updated_at = now() where id = p_store_id returning * into v_store;
  exception when unique_violation then raise exception 'Store code already used';
  end;
  if not found then raise exception 'Store not found'; end if;
  insert into public.platform_audit_log(actor_id, action, target_type, target_id, details)
  values (p_actor, 'store_order_code_updated', 'store', v_store.id, jsonb_build_object('order_code', v_code));
  return jsonb_build_object('storeId', v_store.id, 'orderCode', v_store.order_code);
end;
$function$;
revoke all on function public.platform_set_store_order_code(uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.platform_set_store_order_code(uuid, text, uuid) to service_role;

-- ---------------------------------------------------------------------------------------------------------------------
-- 3. The numbers on the order
-- ---------------------------------------------------------------------------------------------------------------------
alter table public.store_order_requests add column if not exists platform_order_seq bigint;
alter table public.store_order_requests add column if not exists store_order_seq bigint;
create unique index if not exists store_order_requests_platform_seq_uq on public.store_order_requests (platform_order_seq) where platform_order_seq is not null;
create unique index if not exists store_order_requests_store_seq_uq on public.store_order_requests (store_id, store_order_seq) where store_order_seq is not null;

-- One call reserves both numbers and builds the tracking number. Platform counter first, then the store's, always in that order (no deadlock between
-- two orders); both rows stay locked until the order's transaction ends, so the numbers come out in the order the orders were committed.
create or replace function private.allocate_order_number(p_store_id uuid, out platform_seq bigint, out store_seq bigint, out tracking_number text)
language plpgsql
security definer
set search_path to 'public', 'private', 'pg_temp'
as $function$
declare v_code text;
begin
  select s.order_code into v_code from public.stores s where s.id = p_store_id;
  if v_code is null then raise exception 'Store has no order code'; end if;
  platform_seq := private.next_sequence('orders');
  store_seq := private.next_sequence('orders:' || p_store_id::text);
  tracking_number := 'ELAN-' || v_code || '-' || private.pad_number(platform_seq, 6) || '-' || private.pad_number(store_seq, 4);
end;
$function$;

-- The table keeps the two numbers as columns of their own. They are read back from the tracking number the order is created with (so create_store_order_request
-- needs no change) and the store code inside it must be the store's own. Another format (a legacy or fixture tracking number) leaves them empty.
create or replace function private.stamp_order_numbers()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'private', 'pg_temp'
as $function$
declare m text[]; v_code text;
begin
  m := regexp_match(new.tracking_number, '^ELAN-([A-Z][A-Z0-9]{1,15})-([0-9]{6,})-([0-9]{4,})$');
  if m is null then return new; end if;
  select s.order_code into v_code from public.stores s where s.id = new.store_id;
  if v_code is distinct from m[1] then raise exception 'The tracking number does not belong to this store' using errcode = 'P0001'; end if;
  new.platform_order_seq := m[2]::bigint;
  new.store_order_seq := m[3]::bigint;
  return new;
end;
$function$;
drop trigger if exists stamp_order_numbers on public.store_order_requests;
create trigger stamp_order_numbers before insert on public.store_order_requests
  for each row execute function private.stamp_order_numbers();

create or replace function private.protect_order_seq()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'private', 'pg_temp'
as $function$
begin
  if new.platform_order_seq is distinct from old.platform_order_seq or new.store_order_seq is distinct from old.store_order_seq then
    raise exception 'Order numbers are fixed once the order exists' using errcode = 'P0001';
  end if;
  return new;
end;
$function$;
drop trigger if exists protect_order_seq on public.store_order_requests;
create trigger protect_order_seq before update on public.store_order_requests
  for each row execute function private.protect_order_seq();

-- A product line is the tracking number and its position: -1, -2, -3.
create or replace function private.assign_platform_order_number()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'private', 'pg_temp'
as $function$
declare v_tracking text; v_seq integer;
begin
  if new.platform_order_number is not null then raise exception 'Platform item number is generated by the database'; end if;
  select tracking_number into v_tracking from public.store_order_requests where id=new.request_id for update;
  if v_tracking is null then raise exception 'Order request not found'; end if;
  select count(*)+1 into v_seq from public.store_order_request_items where request_id=new.request_id;
  new.platform_order_number := v_tracking || '-' || v_seq::text;
  return new;
end;$function$;

-- Nothing generates a tracking number any more except allocate_order_number (reserved at approval).
drop function if exists private.new_tracking_number();
alter table public.order_drafts alter column tracking_number drop not null;

-- ---------------------------------------------------------------------------------------------------------------------
-- 4. Customer numbers
-- ---------------------------------------------------------------------------------------------------------------------
alter table public.profiles add column if not exists customer_number integer;
alter table public.profiles drop constraint if exists profiles_customer_number_positive;
alter table public.profiles add constraint profiles_customer_number_positive check (customer_number is null or customer_number > 0);
create unique index if not exists profiles_customer_number_uq on public.profiles (customer_number) where customer_number is not null;

create table if not exists private.customer_number_reservations (
  email text primary key check (email = lower(btrim(email)) and email <> ''),
  customer_number integer not null unique check (customer_number > 0),
  created_at timestamptz not null default now()
);
revoke all on table private.customer_number_reservations from public, anon, authenticated;

create table if not exists private.deleted_customers (
  customer_number integer primary key check (customer_number > 0),
  deleted_at timestamptz not null default now()
);
revoke all on table private.deleted_customers from public, anon, authenticated;

-- The customer's number, given at the first call after the e-mail is confirmed (null for an unconfirmed account and for any account that is not a
-- customer). A reserved number is used once, never after the account that held it was deleted.
create or replace function private.ensure_customer_number(p_user_id uuid)
returns integer
language plpgsql
security definer
set search_path to 'public', 'private', 'pg_temp'
as $function$
declare v_num integer; v_role text; v_email text; v_confirmed timestamptz;
begin
  if p_user_id is null then return null; end if;
  select p.customer_number, p.role into v_num, v_role from public.profiles p where p.id = p_user_id for update;
  if not found or v_role is distinct from 'customer' then return null; end if;
  if v_num is not null then return v_num; end if;
  select lower(btrim(u.email)), u.email_confirmed_at into v_email, v_confirmed from auth.users u where u.id = p_user_id;
  if v_confirmed is null then return null; end if;
  select r.customer_number into v_num
  from private.customer_number_reservations r
  where r.email = v_email
    and not exists (select 1 from public.profiles p2 where p2.customer_number = r.customer_number)
    and not exists (select 1 from private.deleted_customers d where d.customer_number = r.customer_number);
  if v_num is null then
    loop
      v_num := private.next_sequence('customers')::integer;
      exit when not exists (select 1 from private.customer_number_reservations r where r.customer_number = v_num);
    end loop;
  end if;
  update public.profiles set customer_number = v_num where id = p_user_id;
  return v_num;
end;
$function$;

create or replace function private.assign_customer_number_on_confirm()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'private', 'pg_temp'
as $function$
begin
  begin
    perform private.ensure_customer_number(new.id);
  exception when others then
    -- never block a sign-up or a confirmation; the number is given at the first order at the latest
    raise warning 'customer number not assigned: %', sqlerrm;
  end;
  return new;
end;
$function$;
-- named so that it fires after on_auth_user_created (which creates the profile) for an account inserted already confirmed
drop trigger if exists z_assign_customer_number on auth.users;
create trigger z_assign_customer_number after insert or update of email_confirmed_at on auth.users
  for each row when (new.email_confirmed_at is not null) execute function private.assign_customer_number_on_confirm();

create or replace function private.log_deleted_customer()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'private', 'pg_temp'
as $function$
begin
  if old.customer_number is not null then
    insert into private.deleted_customers (customer_number) values (old.customer_number) on conflict do nothing;
  end if;
  return old;
end;
$function$;
drop trigger if exists log_deleted_customer on public.profiles;
create trigger log_deleted_customer before delete on public.profiles
  for each row execute function private.log_deleted_customer();

create or replace function public.platform_customer_numbers()
returns jsonb
language sql
stable security definer
set search_path to 'public', 'private', 'pg_temp'
as $function$
  select jsonb_build_object(
    'numbered', (select count(*) from public.profiles p where p.customer_number is not null),
    'deleted', (select count(*) from private.deleted_customers),
    'lastNumber', coalesce((select ns.last_value from private.number_sequences ns where ns.name = 'customers'), 0));
$function$;
revoke all on function public.platform_customer_numbers() from public, anon, authenticated;
grant execute on function public.platform_customer_numbers() to service_role;

-- The number rides in the frozen customer snapshot, so it is on the order for ever and goes to the merchant with it.
create or replace function private.build_customer_snapshot(p_user_id uuid, p_name text, p_phone text, p_email text, p_address text, p_notes text)
returns jsonb
language plpgsql
stable security definer
set search_path to 'public', 'private', 'pg_temp'
as $function$
declare
  v public.customer_details;
  v_number integer;
  v_delivery jsonb := jsonb_build_object('name', p_name, 'phone', p_phone, 'email', p_email, 'address', p_address, 'notes', p_notes);
begin
  select p.customer_number into v_number from public.profiles p where p.id = p_user_id;
  select * into v from public.customer_details cd where cd.user_id = p_user_id;
  if not found then
    return jsonb_build_object('source', 'order_columns', 'capturedAt', now(), 'customerNumber', v_number, 'delivery', v_delivery);
  end if;
  return jsonb_build_object(
    'source', 'customer_details',
    'capturedAt', now(),
    'customerNumber', v_number,
    'buyer', jsonb_build_object('name', v.full_name, 'phone', v.phone, 'email', p_email, 'governorate', v.governorate,
                                'city', v.city, 'address', v.address, 'building', v.building_no, 'floor', v.floor_no,
                                'apartment', v.apartment_no, 'lat', v.address_lat, 'lng', v.address_lng),
    'shipping', jsonb_build_object('sameAsBuyer', v.ship_same,
                                   'governorate', case when v.ship_same then v.governorate else v.ship_governorate end,
                                   'city', case when v.ship_same then v.city else v.ship_city end,
                                   'address', case when v.ship_same then v.address else v.ship_address end,
                                   'building', case when v.ship_same then v.building_no else v.ship_building_no end,
                                   'floor', case when v.ship_same then v.floor_no else v.ship_floor_no end,
                                   'apartment', case when v.ship_same then v.apartment_no else v.ship_apartment_no end,
                                   'addressLine', private.compose_ship_address(v),
                                   'lat', case when v.ship_same then v.address_lat else v.ship_lat end,
                                   'lng', case when v.ship_same then v.address_lng else v.ship_lng end),
    'recipient', case when v.recipient_name is not null or v.recipient_phone is not null
                      then jsonb_build_object('name', v.recipient_name, 'phone', v.recipient_phone) end,
    'deliveryNotes', v.delivery_notes,
    'delivery', v_delivery);
end;
$function$;

-- ---------------------------------------------------------------------------------------------------------------------
-- 5. The cart-revision trigger must not write a revision for a user the cascade has just deleted
-- ---------------------------------------------------------------------------------------------------------------------
create or replace function private.bump_customer_cart_revision()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'private', 'pg_temp'
as $function$
declare
  v_user_id uuid;
begin
  v_user_id := case when tg_op = 'DELETE' then old.user_id else new.user_id end;
  -- the account is being deleted and this row goes with it: there is no revision to keep (the foreign key would refuse it)
  if tg_op = 'DELETE' and not exists (select 1 from auth.users u where u.id = v_user_id) then
    return old;
  end if;
  insert into public.customer_cart_revisions(user_id, revision, updated_at)
  values (v_user_id, 1, now())
  on conflict (user_id) do update
    set revision = public.customer_cart_revisions.revision + 1,
        updated_at = now();
  if tg_op = 'UPDATE' and old.user_id <> new.user_id then
    insert into public.customer_cart_revisions(user_id, revision, updated_at)
    values (old.user_id, 1, now())
    on conflict (user_id) do update
      set revision = public.customer_cart_revisions.revision + 1, updated_at = now();
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$function$;

-- ---------------------------------------------------------------------------------------------------------------------
-- 6. The order page and the order: nothing is numbered until the customer approves
-- ---------------------------------------------------------------------------------------------------------------------
create or replace function public.reserve_order_draft(p_user_id uuid, p_store_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'private', 'pg_temp'
as $function$
declare v_d public.order_drafts; v_number integer;
begin
  if p_user_id is null then raise exception 'Authentication required'; end if;
  if not exists (select 1 from public.stores s where s.id = p_store_id and s.status = 'active') then raise exception 'Invalid or inactive store'; end if;
  if not private.store_order_ready(p_store_id) then raise exception 'Store is not connected'; end if;
  v_number := private.ensure_customer_number(p_user_id);
  if v_number is null then raise exception 'Account has no customer number'; end if;
  perform pg_advisory_xact_lock(hashtextextended('order_draft:' || p_user_id::text || ':' || p_store_id::text, 0));
  update public.order_drafts set used_at = now() where user_id = p_user_id and store_id = p_store_id and used_at is null and expires_at <= now();
  select * into v_d from public.order_drafts where user_id = p_user_id and store_id = p_store_id and used_at is null;
  if not found then
    insert into public.order_drafts (user_id, store_id) values (p_user_id, p_store_id) returning * into v_d;
  end if;
  return jsonb_build_object('draftId', v_d.id, 'expiresAt', v_d.expires_at, 'customerNumber', v_number);
end; $function$;

create or replace function public.place_store_order(p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'private', 'pg_temp'
as $function$
declare
  v_user_id uuid := auth.uid();
  v_store_id uuid;
  v_key text;
  v_draft public.order_drafts;
  v_draft_id uuid;
  v_cd public.customer_details;
  v_email text;
  v_customer jsonb;
  v_lat double precision;
  v_lng double precision;
  v_address text;
  v_notes text;
  v_lines jsonb := '[]'::jsonb;
  v_signature jsonb;
  v_subtotal numeric := 0;
  v_expected numeric;
  v_existing uuid;
  v_session jsonb;
  v_tracking text;
  v_alloc record;
  v_result jsonb;
  v_request_id uuid;
  r record;
begin
  if v_user_id is null then raise exception 'Authentication required'; end if;
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then raise exception 'Order payload is required'; end if;
  begin v_store_id := nullif(p_payload->>'storeId', '')::uuid; exception when others then v_store_id := null; end;
  if v_store_id is null or not exists (select 1 from public.stores s where s.id = v_store_id and s.status = 'active') then
    raise exception 'Invalid or inactive store';
  end if;
  v_key := nullif(trim(p_payload->>'idempotencyKey'), '');
  if v_key is null or char_length(v_key) not between 8 and 64 then raise exception 'Invalid retry key'; end if;
  begin v_draft_id := nullif(p_payload->>'draftId', '')::uuid; exception when others then raise exception 'Order page expired'; end;

  perform pg_advisory_xact_lock(hashtextextended('place_store_order:' || v_user_id::text, 0));

  select i.request_id into v_existing from private.store_order_idempotency i where i.user_id = v_user_id and i.idem_key = v_key;
  if found then
    if not exists (select 1 from public.store_order_requests q where q.id = v_existing and q.user_id = v_user_id and q.store_id = v_store_id) then
      raise exception 'Invalid retry key';
    end if;
    return private.order_result(v_existing) || jsonb_build_object('duplicate', true);
  end if;

  if (select count(*) from public.store_order_requests q where q.user_id = v_user_id and q.created_at > now() - interval '1 hour') >= 20 then
    raise exception 'Too many orders, try again later';
  end if;

  -- the merchant is told the customer's number, so an order always has one (an unconfirmed account or an admin account has none)
  if private.ensure_customer_number(v_user_id) is null then raise exception 'Account has no customer number'; end if;

  select * into v_cd from public.customer_details cd where cd.user_id = v_user_id;
  if not found or coalesce(btrim(v_cd.full_name), '') = '' or coalesce(btrim(v_cd.phone), '') = ''
     or coalesce(btrim(v_cd.governorate), '') = '' or coalesce(btrim(v_cd.address), '') = '' or coalesce(btrim(v_cd.ship_address), '') = '' then
    raise exception 'Account details are incomplete';
  end if;
  select u.email into v_email from auth.users u where u.id = v_user_id;
  v_lat := case when v_cd.ship_same then v_cd.address_lat else v_cd.ship_lat end;
  v_lng := case when v_cd.ship_same then v_cd.address_lng else v_cd.ship_lng end;
  v_address := private.compose_ship_address(v_cd);
  if v_lat is not null and v_lng is not null then
    v_address := v_address || E'\nhttps://www.google.com/maps?q=' || v_lat::text || ',' || v_lng::text;
  end if;
  v_notes := nullif(concat_ws(E'\n',
    case when nullif(btrim(v_cd.recipient_name), '') is not null or nullif(btrim(v_cd.recipient_phone), '') is not null
         then 'المشتري: ' || v_cd.full_name || ' - ' || v_cd.phone end,
    nullif(btrim(v_cd.delivery_notes), '')), '');
  v_customer := jsonb_build_object(
    'name', coalesce(nullif(btrim(v_cd.recipient_name), ''), v_cd.full_name),
    'phone', coalesce(nullif(btrim(v_cd.recipient_phone), ''), v_cd.phone),
    'email', coalesce(v_email, ''),
    'address', v_address,
    'notes', coalesce(v_notes, ''));

  for r in
    select ci.id as cart_item_id, ci.quantity, sp.id as store_product_id, sp.product_size_id, sp.price, sp.currency, sp.is_available, sp.stock_quantity
    from public.cart_items ci
    join public.store_products sp on sp.id = ci.store_product_id
    where ci.user_id = v_user_id and sp.store_id = v_store_id
    order by sp.id::text collate "C"
  loop
    if not exists (
      select 1 from public.catalog_platform_offers po
      where po.product_size_id = r.product_size_id and po.store_product_id = r.store_product_id and po.store_id = v_store_id
        and po.price = r.price and po.currency = r.currency
    ) then raise exception 'Product is not offered by this store'; end if;
    if not r.is_available or r.stock_quantity is null or r.stock_quantity <= 0 or r.stock_quantity < r.quantity then
      raise exception 'Product is unavailable or has insufficient stock';
    end if;
    if r.currency is distinct from 'EGP' then raise exception 'Only EGP orders are supported'; end if;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'cartItemId', r.cart_item_id, 'productSizeId', r.product_size_id, 'storeProductId', r.store_product_id,
      'quantity', r.quantity, 'unitPrice', r.price, 'total', round(r.price * r.quantity, 2)));
    v_subtotal := v_subtotal + round(r.price * r.quantity, 2);
  end loop;
  if jsonb_array_length(v_lines) = 0 then raise exception 'Cart is empty for this store'; end if;

  begin
    v_expected := coalesce(nullif(p_payload->>'expectedSubtotal', ''), nullif(p_payload->>'subtotal', ''))::numeric;
  exception when others then raise exception 'Subtotal mismatch';
  end;
  if v_expected is not null and abs(v_expected - v_subtotal) > 0.005 then raise exception 'Subtotal mismatch'; end if;

  select jsonb_agg(jsonb_build_array(e->>'storeProductId', (e->>'quantity')::integer, (e->>'unitPrice')::numeric) order by e->>'storeProductId')
    into v_signature from jsonb_array_elements(v_lines) e;
  select q.id into v_existing
  from public.store_order_requests q
  where q.user_id = v_user_id and q.store_id = v_store_id and q.status in ('awaiting_store_confirmation', 'store_confirmed')
    and not private.payment_executed(q.payment_status)
    and not exists (select 1 from public.payment_windows w where w.request_id = q.id and w.state in ('issued', 'opened') and w.idle_deadline_at <= now())
    and (select jsonb_agg(jsonb_build_array(i.store_product_id::text, i.quantity, i.unit_price) order by i.store_product_id::text)
         from public.store_order_request_items i where i.request_id = q.id) = v_signature
  order by q.created_at desc limit 1;
  if found then
    insert into private.store_order_idempotency (user_id, idem_key, request_id) values (v_user_id, v_key, v_existing);
    return private.order_result(v_existing) || jsonb_build_object('duplicate', true, 'sameOpenOrder', true);
  end if;

  if v_draft_id is not null then
    select * into v_draft from public.order_drafts d
    where d.id = v_draft_id and d.user_id = v_user_id and d.store_id = v_store_id and d.used_at is null and d.expires_at > now() for update;
    if not found then raise exception 'Order page expired'; end if;
  end if;

  -- Every check has passed: only now are the platform and store numbers reserved. They belong to this transaction, so a failure below gives them back.
  select a.platform_seq, a.store_seq, a.tracking_number into v_alloc from private.allocate_order_number(v_store_id) a;
  v_tracking := v_alloc.tracking_number;
  begin
    v_session := public.create_checkout_session(jsonb_build_object('trackingNumber', v_tracking, 'customer', v_customer, 'subtotal', v_subtotal));
  exception when unique_violation then raise exception 'Could not allocate a tracking number';
  end;

  v_result := public.create_store_order_request(jsonb_build_object(
    'storeId', v_store_id, 'trackingNumber', v_tracking, 'checkoutTrackingNumber', v_tracking,
    'checkoutSessionId', v_session->>'id', 'customer', v_customer, 'items', v_lines,
    'subtotal', v_subtotal, 'currency', 'EGP'));
  v_request_id := (v_result->>'id')::uuid;

  update public.store_order_request_items ri
  set source_cart_item_id = (select ci.id from public.cart_items ci where ci.user_id = v_user_id and ci.store_product_id = ri.store_product_id)
  where ri.request_id = v_request_id;

  insert into private.store_order_idempotency (user_id, idem_key, request_id) values (v_user_id, v_key, v_request_id);
  if v_draft.id is not null then update public.order_drafts set used_at = now(), request_id = v_request_id where id = v_draft.id; end if;

  insert into public.merchant_deliveries (request_id, store_id, kind) values (v_request_id, v_store_id, 'order');

  return private.order_result(v_request_id) || jsonb_build_object('duplicate', false);
end; $function$;

create or replace function private.order_result(p_request_id uuid)
returns jsonb
language sql
stable security definer
set search_path to 'public', 'private', 'pg_temp'
as $function$
  select jsonb_build_object(
    'id', r.id, 'elanOrderId', r.id, 'trackingNumber', r.tracking_number,
    'platformOrderSeq', r.platform_order_seq, 'storeOrderSeq', r.store_order_seq,
    'customerNumber', r.customer_snapshot->'customerNumber',
    'checkoutTrackingNumber', r.checkout_tracking_number, 'checkoutSessionId', r.checkout_session_id,
    'status', r.status, 'paymentStatus', r.payment_status, 'cancelReason', r.cancel_reason, 'failureReason', r.failure_reason,
    'subtotal', r.subtotal, 'currency', r.currency,
    'merchantOrderNumber', r.merchant_order_number, 'merchantInvoiceNumber', r.merchant_invoice_number,
    'createdFromCart', true, 'cartCleared', false,
    'items', (select coalesce(jsonb_agg(jsonb_build_object(
                'lineId', i.id, 'platformOrderNumber', i.platform_order_number, 'productName', i.product_name,
                'brandName', i.brand_name, 'sizeLabel', i.size_label, 'quantity', i.quantity,
                'unitPrice', i.unit_price, 'lineTotal', i.line_total) order by i.created_at, i.id), '[]'::jsonb)
              from public.store_order_request_items i where i.request_id = r.id))
  from public.store_order_requests r where r.id = p_request_id;
$function$;

create or replace function private.merchant_order_payload(p_request_id uuid)
returns jsonb
language sql
stable security definer
set search_path to 'public', 'private', 'pg_temp'
as $function$
  select jsonb_build_object(
    'type', 'elan_order', 'version', 1,
    'elanOrderId', r.id, 'trackingNumber', r.tracking_number,
    'platformOrderSeq', r.platform_order_seq, 'storeOrderSeq', r.store_order_seq,
    'customerNumber', r.customer_snapshot->'customerNumber',
    'store', jsonb_build_object('id', r.store_id, 'name', (select s.name from public.stores s where s.id = r.store_id)),
    'customer', r.customer_snapshot,
    'items', (select coalesce(jsonb_agg(jsonb_build_object('lineId', i.id, 'platformOrderNumber', i.platform_order_number,
                'productSizeId', i.product_size_id, 'storeProductId', i.store_product_id, 'productName', i.product_name, 'brandName', i.brand_name,
                'sizeLabel', i.size_label, 'quantity', i.quantity, 'unitPrice', i.unit_price, 'lineTotal', i.line_total) order by i.created_at, i.id), '[]'::jsonb)
              from public.store_order_request_items i where i.request_id = r.id),
    'subtotal', r.subtotal, 'shipping', r.shipping_amount, 'currency', r.currency, 'createdAt', r.created_at)
  from public.store_order_requests r where r.id = p_request_id;
$function$;

-- A carrier reference is ours when it starts with the platform's prefix: the new ELAN- and the old ELN-.
do $patch$
declare v_def text;
begin
  v_def := pg_get_functiondef('public.record_carrier_event(uuid,jsonb)'::regprocedure);
  if position('~* ''^ELN-''' in v_def) = 0 then raise exception 'record_carrier_event: the expected prefix test was not found'; end if;
  execute replace(v_def, '~* ''^ELN-''', '~* ''^(ELAN|ELN)-''');
end $patch$;

