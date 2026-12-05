begin;

-- Rollback of tracking_number_customer_date (5 December 2026).
-- Puts back the tracking number ELAN-<STORE CODE>-<platform seq>-<store seq> of order_customer_numbering (the form without the customer and the date).
-- Documentary: orders already created with the new form keep their tracking number and their two sequence columns as they are (an opaque reference), and
-- the old trigger would not stamp a new-form number on a later insert, so take a backup first if any order carries one.

-- the carrier test: the first draft's prefixes only
do $patch$
declare v_def text;
begin
  v_def := pg_get_functiondef('public.record_carrier_event(uuid,jsonb)'::regprocedure);
  if position('~* ''^((ELAN|ELN)-|[0-9]{1,9}-[0-9]{8}-ELAN-)''' in v_def) > 0 then
    execute replace(v_def, '~* ''^((ELAN|ELN)-|[0-9]{1,9}-[0-9]{8}-ELAN-)''', '~* ''^(ELAN|ELN)-''');
  end if;
end $patch$;

-- place_store_order asks the allocator without the customer
do $patch$
declare v_def text;
begin
  v_def := pg_get_functiondef('public.place_store_order(jsonb)'::regprocedure);
  if position('private.allocate_order_number(v_store_id, v_user_id) a' in v_def) > 0 then
    execute replace(v_def, 'private.allocate_order_number(v_store_id, v_user_id) a', 'private.allocate_order_number(v_store_id) a');
  end if;
end $patch$;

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

drop function if exists private.allocate_order_number(uuid, uuid);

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

commit;
