-- Rollback of 20261206182921_stage3_second_notice_chase: back to «no chase of the second notice, no store freeze».
-- WARNING: dropping second_notice_chase and store_freezes erases the record of the sends and of the freeze reasons (it cannot be rebuilt).
-- A store that is inactive BECAUSE of an open freeze is put back to the status it had before the freeze (status_before) first, so it is not left frozen with no registry to lift it.
-- Cases 'notice_missing' that the chase opened are NOT deleted (order_discrepancies has a delete guard); they stay open and are closed by evidence as before.
do $$
begin
  if to_regclass('public.store_freezes') is not null then
    perform set_config('elan.freeze_write', 'on', true);
    update public.stores s set status = 'active'
     where s.status = 'inactive'
       and exists (select 1 from public.store_freezes f where f.store_id = s.id and f.lifted_at is null and f.status_before = 'active')
       and not exists (select 1 from public.store_freezes f where f.store_id = s.id and f.lifted_at is null and f.status_before = 'inactive');
    perform set_config('elan.freeze_write', 'off', true);
  end if;
end $$;

drop trigger if exists notice_ends_second_notice_chase on public.store_order_notifications;
drop trigger if exists platform_notice_starts_chase on public.platform_order_notices;
drop trigger if exists stores_frozen_guard on public.stores;
drop function if exists public.finish_notice_reminder(uuid, integer, jsonb);
drop function if exists public.claim_notice_reminders(integer);
drop function if exists private.second_notice_payload(uuid);
drop function if exists private.note_second_notice_reminder(uuid, integer, boolean, text);
drop function if exists private.advance_second_notice_chase();
drop function if exists private.notice_ends_chase();
drop function if exists private.start_second_notice_chase();
drop table if exists public.second_notice_chase;
drop function if exists private.lift_store_freeze(uuid, text, uuid, text);
drop function if exists private.freeze_store(uuid, text, uuid, jsonb);
drop function if exists private.stores_frozen_guard();
drop trigger if exists store_freezes_guard on public.store_freezes;
drop table if exists public.store_freezes;
drop function if exists private.store_freezes_guard();
drop function if exists private.second_notice_total();
drop function if exists private.second_notice_deadline();
drop function if exists private.second_notice_interval();
