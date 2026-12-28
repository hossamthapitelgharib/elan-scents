-- Rollback of the server-side shipment tracking migration (20261227061259_stage4_server_tracking): removes the two tracking functions and the
-- tracking table, deletes the platform's own "poll" channels, drops the channel `source` column and puts the cash-on-delivery check of
-- record_carrier_event back to what it was (the patched text is removed exactly once).
-- It refuses (raises) while a poll channel still owns carrier notice log rows, because deleting the channel would delete that history.

do $guard$
begin
  if exists (select 1 from public.carrier_notice_log l join public.store_carrier_channels c on c.id = l.channel_id where c.source = 'poll') then
    raise exception 'Cannot roll back: the server tracking already recorded carrier steps';
  end if;
end $guard$;

drop function if exists public.claim_shipment_tracking(integer);
drop function if exists public.record_carrier_poll(uuid, jsonb);
drop table if exists public.shipment_tracking;

delete from public.store_carrier_channels where source = 'poll';

do $m$
declare
  v_def text := pg_get_functiondef('public.record_carrier_event(uuid, jsonb)'::regprocedure);
  v_new constant text := 'if v_req.payment_status = ''cod_selected'' and not coalesce((p_event->>''codUnavailable'')::boolean, false) then';
begin
  if (length(v_def) - length(replace(v_def, v_new, ''))) <> length(v_new) then
    raise exception 'record_carrier_event: the patched cash-on-delivery check was not found exactly once';
  end if;
  execute replace(v_def, v_new, 'if v_req.payment_status = ''cod_selected'' then');
end $m$;

alter table public.store_carrier_channels drop constraint if exists store_carrier_channels_source_check;
alter table public.store_carrier_channels drop column if exists source;
