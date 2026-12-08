-- Stage 3 (d) of docs/purchase-flow-correction-plan.ar.md (step 9 of docs/purchase-flow-final.ar.md): a discrepancy that nobody has closed must keep calling for attention.
--   * Every OPEN discrepancy is alerted again every 30 minutes until it is closed (private.discrepancy_alert_interval()):
--       - in the admin panel: a new message of the kind 'order_discrepancy_reminder' (the panel chimes for every new message, so the sound repeats too);
--         the older unread message of the same case (its opening message or the previous reminder) is marked read when the new one arrives, so a case never piles up
--         unread messages;
--       - by e-mail to PLATFORM_NOTIFY_EMAIL: the Worker's Cron asks claim_discrepancy_alerts() every minute, sends ONE mail for the cases that came due in that call
--         (lib/discrepancy-alerts.js) and reports back with note_discrepancy_alert_email() only when the mail really left.
--   * A case that has never been alerted gets its first MAIL at once (its opening message is already in the panel, so no second panel message yet); every later round
--     is mail and panel message together. The clock of a case is its own (the 30 minutes run from its last alert), so each case is reminded every 30 minutes whatever
--     the others do.
--   * Closing a case (close_order_discrepancy) ends it: the unread messages about it are marked read, and it is never alerted again (only OPEN cases are claimed).
-- The state of the alerts is its own server-only table: order_discrepancies is guarded and a case keeps what it recorded, so counters do not live there.

-- ---------------------------------------------------------------------------------------------------------------------
-- 1. The policy, in one place
-- ---------------------------------------------------------------------------------------------------------------------
create or replace function private.discrepancy_alert_interval() returns interval language sql immutable set search_path to 'pg_temp' as $$ select interval '30 minutes' $$;

-- ---------------------------------------------------------------------------------------------------------------------
-- 2. What was alerted, per case
-- ---------------------------------------------------------------------------------------------------------------------
create table public.discrepancy_alert_state (
  discrepancy_id uuid primary key references public.order_discrepancies(id) on delete cascade,
  first_alert_at timestamptz not null default now(),
  last_alert_at timestamptz not null default now(),
  alert_count integer not null default 1 check (alert_count >= 1),
  panel_reminders integer not null default 0 check (panel_reminders >= 0),
  last_emailed_at timestamptz,
  emails_sent integer not null default 0 check (emails_sent >= 0)
);
create index discrepancy_alert_state_due on public.discrepancy_alert_state (last_alert_at);
alter table public.discrepancy_alert_state enable row level security;
revoke all on table public.discrepancy_alert_state from public, anon, authenticated, service_role;
grant select on table public.discrepancy_alert_state to service_role;

-- ---------------------------------------------------------------------------------------------------------------------
-- 3. The cases that are due: records the round, writes the panel reminder, and returns what the mail needs
-- ---------------------------------------------------------------------------------------------------------------------
create or replace function public.claim_discrepancy_alerts(p_limit integer default 100) returns jsonb
language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
declare d record; v_out jsonb := '[]'::jsonb; v_first boolean; v_count integer; v_tracking text; v_store text;
begin
  for d in
    select o.id, o.request_id, o.store_id, o.kind, o.opened_at, a.discrepancy_id as has_state
      from public.order_discrepancies o
      left join public.discrepancy_alert_state a on a.discrepancy_id = o.id
     where o.status = 'open' and (a.discrepancy_id is null or a.last_alert_at <= now() - private.discrepancy_alert_interval())
     order by coalesce(a.last_alert_at, o.opened_at)
     limit greatest(1, least(coalesce(p_limit, 100), 200))
       for update of o skip locked
  loop
    select r.tracking_number, s.name into v_tracking, v_store
      from public.store_order_requests r left join public.stores s on s.id = d.store_id where r.id = d.request_id;
    v_first := d.has_state is null;
    if v_first then
      insert into public.discrepancy_alert_state (discrepancy_id) values (d.id) on conflict (discrepancy_id) do nothing;
      v_count := 1;
    else
      update public.discrepancy_alert_state
         set last_alert_at = now(), alert_count = alert_count + 1, panel_reminders = panel_reminders + 1
       where discrepancy_id = d.id returning alert_count into v_count;
      -- The new message replaces the unread ones of this case (its opening message, the last reminder): one unread message per case, and a new chime every round.
      update public.notifications set is_read = true, read_at = now()
       where recipient_role = 'platform_admin' and is_read = false and type in ('order_discrepancy', 'order_discrepancy_reminder') and payload ->> 'discrepancyId' = d.id::text;
      perform private.notify_platform_admin('order_discrepancy_reminder',
        'تذكير: حالة اختلاف ما زالت مفتوحة: ' || coalesce(v_tracking, ''),
        'المتجر ' || coalesce(v_store, '') || '، فُتحت ' || to_char(d.opened_at at time zone 'Africa/Cairo', 'YYYY-MM-DD HH24:MI') || ' بتوقيت القاهرة (التذكير ' || (v_count - 1)
          || '). تبقى تنبّه كل 30 دقيقة حتى تُغلق بدليل تجده المنصة في سجلاتها، من صفحة «قنوات الدفع والشحن» ← «الاختلافات».',
        jsonb_build_object('trackingNumber', v_tracking, 'kind', d.kind, 'discrepancyId', d.id, 'reminderNo', v_count - 1), d.request_id, d.store_id);
    end if;
    v_out := v_out || jsonb_build_array(jsonb_build_object('discrepancyId', d.id, 'trackingNumber', v_tracking, 'storeName', v_store, 'kind', d.kind,
                                                           'openedAt', d.opened_at, 'alertNo', v_count, 'first', v_first));
  end loop;
  return v_out;
end $$;

-- The Worker reports a mail that really left (nothing is recorded for a mail that failed: the next round tries again).
create or replace function public.note_discrepancy_alert_email(p_ids uuid[]) returns integer
language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
declare v_n integer;
begin
  update public.discrepancy_alert_state set last_emailed_at = now(), emails_sent = emails_sent + 1
   where discrepancy_id = any(coalesce(p_ids, '{}'::uuid[]));
  get diagnostics v_n = row_count;
  return v_n;
end $$;

-- ---------------------------------------------------------------------------------------------------------------------
-- 4. A closed case stops calling: its unread messages are read
-- ---------------------------------------------------------------------------------------------------------------------
create or replace function private.discrepancy_closed_quiets_alerts() returns trigger
language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
begin
  update public.notifications set is_read = true, read_at = now()
   where recipient_role = 'platform_admin' and is_read = false and type in ('order_discrepancy', 'order_discrepancy_reminder') and payload ->> 'discrepancyId' = new.id::text;
  return new;
end $$;
create trigger discrepancy_closed_quiets_alerts after update of status on public.order_discrepancies
  for each row when (old.status = 'open' and new.status = 'closed') execute function private.discrepancy_closed_quiets_alerts();

-- ---------------------------------------------------------------------------------------------------------------------
-- 5. Who may call
-- ---------------------------------------------------------------------------------------------------------------------
revoke all on function public.claim_discrepancy_alerts(integer) from public, anon, authenticated;
revoke all on function public.note_discrepancy_alert_email(uuid[]) from public, anon, authenticated;
grant execute on function public.claim_discrepancy_alerts(integer) to service_role;
grant execute on function public.note_discrepancy_alert_email(uuid[]) to service_role;
revoke all on function private.discrepancy_closed_quiets_alerts(), private.discrepancy_alert_interval() from public, anon, authenticated;
