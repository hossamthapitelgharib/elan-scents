-- Stage 2 hardening: a channel is switched on only by a notice that arrived AFTER its current secret / key was set.
-- Until now the admin's «activate» needed any logged test notice. After a payment key (or a carrier secret) was changed, an OLD test notice,
-- which proved the old key, still let the admin switch the channel on, although nothing had shown that the NEW key works.
--   * store_carrier_channels.secret_issued_at   when the current secret was set (moves only when the secret itself changes)
--   * store_payment_channels.key_changed_at     the same for the verification key
--   * verify_payment_channel / platform_set_carrier_channel_state   need a logged test notice received at or after that moment
-- A trigger moves the clock, so none of the functions that change a key or a secret is replaced. A verified channel whose key is changed stays verified
-- (a wrong new key makes the provider's or carrier's notices fail loudly with 401; dropping it back to pending would swallow real ones silently).
-- Nothing lives in either table yet (checked on the live database), so adding the columns changes no state.

alter table public.store_carrier_channels add column if not exists secret_issued_at timestamptz not null default now();
alter table public.store_payment_channels add column if not exists key_changed_at timestamptz not null default now();

create or replace function private.carrier_channel_secret_clock() returns trigger language plpgsql set search_path to 'public', 'private', 'pg_temp' as $$
begin
  if new.secret_hash is distinct from old.secret_hash then new.secret_issued_at := now(); end if;
  return new;
end; $$;
drop trigger if exists carrier_channel_secret_clock on public.store_carrier_channels;
create trigger carrier_channel_secret_clock before update of secret_hash on public.store_carrier_channels
  for each row execute function private.carrier_channel_secret_clock();

create or replace function private.payment_channel_key_clock() returns trigger language plpgsql set search_path to 'public', 'private', 'pg_temp' as $$
begin
  if new.verification_key is distinct from old.verification_key then new.key_changed_at := now(); end if;
  return new;
end; $$;
drop trigger if exists payment_channel_key_clock on public.store_payment_channels;
create trigger payment_channel_key_clock before update of verification_key on public.store_payment_channels
  for each row execute function private.payment_channel_key_clock();

revoke all on function private.carrier_channel_secret_clock(), private.payment_channel_key_clock() from public, anon, authenticated;

create or replace function public.verify_payment_channel(p_channel_id uuid)
returns jsonb language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
declare v_ch public.store_payment_channels;
begin
  select * into v_ch from public.store_payment_channels where id = p_channel_id for update;
  if not found or v_ch.status = 'disabled' then raise exception 'Payment channel not found' using errcode = 'P0001'; end if;
  if v_ch.status = 'verified' then return jsonb_build_object('status', 'verified', 'changed', false); end if;
  if not exists (select 1 from public.payment_channel_log l where l.channel_id = v_ch.id and l.outcome = 'test_received' and l.received_at >= v_ch.key_changed_at) then
    raise exception 'No signed test notice has arrived on this channel' using errcode = 'P0001';
  end if;
  update public.store_payment_channels set status = 'verified', verified_at = now(), updated_at = now() where id = v_ch.id;
  return jsonb_build_object('status', 'verified', 'changed', true);
end; $$;

create or replace function public.platform_set_carrier_channel_state(p_channel_id uuid, p_state text, p_actor uuid)
returns jsonb language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
declare v_ch public.store_carrier_channels; v_changed boolean;
begin
  if p_state not in ('verify', 'disable') then raise exception 'Invalid state' using errcode = 'P0001'; end if;
  select * into v_ch from public.store_carrier_channels where id = p_channel_id for update;
  if not found then raise exception 'Carrier channel not found' using errcode = 'P0001'; end if;
  if p_state = 'verify' then
    if v_ch.status = 'disabled' then raise exception 'Carrier channel not found' using errcode = 'P0001'; end if;
    if not exists (select 1 from public.carrier_notice_log l where l.channel_id = v_ch.id and l.outcome = 'test_received' and l.received_at >= v_ch.secret_issued_at) then
      raise exception 'No notice from the carrier has arrived on this channel' using errcode = 'P0001';
    end if;
    v_changed := v_ch.status <> 'verified';
    update public.store_carrier_channels set status = 'verified', verified_at = coalesce(verified_at, now()), updated_at = now() where id = v_ch.id;
  else
    v_changed := v_ch.status <> 'disabled';
    update public.store_carrier_channels set status = 'disabled', updated_at = now() where id = v_ch.id;
  end if;
  insert into public.platform_audit_log (actor_id, action, target_type, target_id, details)
  values (p_actor, case p_state when 'verify' then 'carrier_channel_verified' else 'carrier_channel_disabled' end, 'carrier_channel', v_ch.id,
          jsonb_build_object('store_id', v_ch.store_id, 'carrier', v_ch.carrier, 'changed', v_changed));
  return jsonb_build_object('id', v_ch.id, 'status', (select status from public.store_carrier_channels where id = v_ch.id), 'changed', v_changed);
end; $$;

revoke all on function public.verify_payment_channel(uuid), public.platform_set_carrier_channel_state(uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.verify_payment_channel(uuid), public.platform_set_carrier_channel_state(uuid, text, uuid) to service_role;
