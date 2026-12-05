-- Tracking number, second decision (owner, 5 December 2026): the number now starts with the customer and the date.
--
--   <customer number>-<YYYYMMDD>-ELAN-<STORE CODE>-<platform seq, 6 digits min>-<store seq, 4 digits min>     e.g. 12-20261205-ELAN-AFNAN-000123-0045
--     * customer number: profiles.customer_number of the customer who approves (an account without one cannot order);
--     * date: the day the customer approves, by the clock in Cairo (the order page and "my orders" show Cairo time too);
--     * the rest is unchanged: platform seq among every order the platform has taken, store seq among the store's own orders, both reserved at
--       approval in the order's own transaction (nothing is burnt by a refused or double-pressed order, nothing is ever reused);
--     * a product line is the tracking number plus -1, -2, -3 ... (unchanged: private.assign_platform_order_number).
--   It replaces ELAN-<STORE CODE>-<platform seq>-<store seq> of 20261204200940, which no order ever carried (the orders table was empty).

-- 1. The allocator now needs the customer. The one-argument version could only make the old format, so it goes.
drop function if exists private.allocate_order_number(uuid);

create or replace function private.allocate_order_number(p_store_id uuid, p_user_id uuid, out platform_seq bigint, out store_seq bigint, out tracking_number text)
language plpgsql
security definer
set search_path to 'public', 'private', 'pg_temp'
as $function$
declare v_code text; v_customer integer;
begin
  select s.order_code into v_code from public.stores s where s.id = p_store_id;
  if v_code is null then raise exception 'Store has no order code'; end if;
  select p.customer_number into v_customer from public.profiles p where p.id = p_user_id;
  if v_customer is null then raise exception 'Account has no customer number'; end if;
  platform_seq := private.next_sequence('orders');
  store_seq := private.next_sequence('orders:' || p_store_id::text);
  tracking_number := v_customer::text || '-' || to_char(now() at time zone 'Africa/Cairo', 'YYYYMMDD') || '-ELAN-' || v_code
                     || '-' || private.pad_number(platform_seq, 6) || '-' || private.pad_number(store_seq, 4);
end;
$function$;
revoke all on function private.allocate_order_number(uuid, uuid) from public, anon, authenticated;

-- 2. The columns for the two sequence numbers are read back from the tracking number the order is created with. Besides the store code, the customer
--    number inside it must be the number of the customer the order belongs to. Another format (a legacy or fixture number) leaves them empty.
create or replace function private.stamp_order_numbers()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'private', 'pg_temp'
as $function$
declare m text[]; v_code text; v_customer integer;
begin
  m := regexp_match(new.tracking_number, '^([0-9]{1,9})-([0-9]{8})-ELAN-([A-Z][A-Z0-9]{1,15})-([0-9]{6,})-([0-9]{4,})$');
  if m is null then return new; end if;
  select s.order_code into v_code from public.stores s where s.id = new.store_id;
  if v_code is distinct from m[3] then raise exception 'The tracking number does not belong to this store' using errcode = 'P0001'; end if;
  select p.customer_number into v_customer from public.profiles p where p.id = new.user_id;
  if v_customer is distinct from m[1]::integer then raise exception 'The tracking number does not belong to this customer' using errcode = 'P0001'; end if;
  new.platform_order_seq := m[4]::bigint;
  new.store_order_seq := m[5]::bigint;
  return new;
end;
$function$;

-- 3. place_store_order reserves the numbers for the customer who approves. Patched in place so the rest of the function stays exactly as it is.
do $patch$
declare v_def text; v_old constant text := 'private.allocate_order_number(v_store_id) a'; v_new constant text := 'private.allocate_order_number(v_store_id, v_user_id) a';
begin
  v_def := pg_get_functiondef('public.place_store_order(jsonb)'::regprocedure);
  if position(v_old in v_def) = 0 then raise exception 'place_store_order: the allocator call was not found'; end if;
  execute replace(v_def, v_old, v_new);
end $patch$;

-- 4. A carrier reference is ours when it starts with the platform's own shape: the new <customer>-<date>-ELAN-, the ELAN- of the first draft, the old ELN-.
do $patch$
declare v_def text; v_old constant text := '~* ''^(ELAN|ELN)-'''; v_new constant text := '~* ''^((ELAN|ELN)-|[0-9]{1,9}-[0-9]{8}-ELAN-)''';
begin
  v_def := pg_get_functiondef('public.record_carrier_event(uuid,jsonb)'::regprocedure);
  if position(v_old in v_def) = 0 then raise exception 'record_carrier_event: the expected prefix test was not found'; end if;
  execute replace(v_def, v_old, v_new);
end $patch$;
