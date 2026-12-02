-- Rollback of 20261202125903_stage2_channel_fresh_notice_gate: back to «any logged test notice switches a channel on».
-- Restores the two verify functions as the earlier migrations defined them, then drops the triggers and the two clock columns.
drop trigger if exists carrier_channel_secret_clock on public.store_carrier_channels;
drop trigger if exists payment_channel_key_clock on public.store_payment_channels;
drop function if exists private.carrier_channel_secret_clock();
drop function if exists private.payment_channel_key_clock();

create or replace function public.verify_payment_channel(p_channel_id uuid)
returns jsonb language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
declare v_ch public.store_payment_channels;
begin
  select * into v_ch from public.store_payment_channels where id = p_channel_id for update;
  if not found or v_ch.status = 'disabled' then raise exception 'Payment channel not found' using errcode = 'P0001'; end if;
  if v_ch.status = 'verified' then return jsonb_build_object('status', 'verified', 'changed', false); end if;
  if not exists (select 1 from public.payment_channel_log l where l.channel_id = v_ch.id and l.outcome = 'test_received') then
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
    if not exists (select 1 from public.carrier_notice_log l where l.channel_id = v_ch.id and l.outcome = 'test_received') then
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

alter table public.store_carrier_channels drop column if exists secret_issued_at;
alter table public.store_payment_channels drop column if exists key_changed_at;
