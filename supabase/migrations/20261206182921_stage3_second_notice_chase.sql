-- Stage 3 (b) of docs/purchase-flow-correction-plan.ar.md (step 8 of docs/purchase-flow-final.ar.md): the merchant's second notice is MANDATORY, so Élan chases it.
--   * After the platform's first notice (platform_order_notices) Élan sends the merchant, and the platform dashboard, the data of the purchase "done, waiting for
--     your notice", eight times a day (every 3 hours) for 3 days: the first send is at once, the last 3 hours before the deadline (24 sends at most).
--   * A notice that does not come within 72 hours opens the discrepancy 'notice_missing' and FREEZES the store: it leaves the price comparison, its products
--     disappear and it takes no new orders (stores.status becomes 'inactive', which every storefront view and place_store_order already honour); its orders in
--     progress carry on (nothing that works on an existing order looks at the store's status).
--   * A freeze has registered REASONS (store_freezes): the store is frozen while any reason is open, and comes back only when every reason is lifted, by
--     private.lift_store_freeze(), never by a button. Lifting is stage 4's work (the commission claim paid); nothing here lifts a freeze by itself.
--   * The chase is its own small table (second_notice_chase), not a merchant_deliveries kind: a reminder that fails must never cancel an order (a failed 'order'
--     delivery does), and one order has up to 24 of them.
-- Tables are server-only. The Worker's Cron (lib/merchant-dispatcher.js) calls claim_notice_reminders / finish_notice_reminder every minute.

-- ---------------------------------------------------------------------------------------------------------------------
-- 1. The policy, in one place
-- ---------------------------------------------------------------------------------------------------------------------
create or replace function private.second_notice_interval() returns interval language sql immutable set search_path to 'pg_temp' as $$ select interval '3 hours' $$;
create or replace function private.second_notice_deadline() returns interval language sql immutable set search_path to 'pg_temp' as $$ select interval '72 hours' $$;
create or replace function private.second_notice_total() returns integer language sql immutable set search_path to 'pg_temp' as $$
  select ceil(extract(epoch from private.second_notice_deadline()) / extract(epoch from private.second_notice_interval()))::integer $$;

-- ---------------------------------------------------------------------------------------------------------------------
-- 2. The registry of freeze reasons, and the guard that keeps a frozen store frozen
-- ---------------------------------------------------------------------------------------------------------------------
create table public.store_freezes (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id),
  reason text not null check (reason in ('second_notice_missing')),
  request_id uuid references public.store_order_requests(id),
  status_before text not null check (status_before in ('active', 'inactive')),
  frozen_at timestamptz not null default now(),
  lifted_at timestamptz,
  lift_basis text,
  detail jsonb not null default '{}'::jsonb,
  constraint store_freezes_reason_has_order check (reason <> 'second_notice_missing' or request_id is not null),
  constraint store_freezes_lift_has_basis check ((lifted_at is null) = (lift_basis is null)),
  unique (store_id, reason, request_id)
);
create index store_freezes_open_by_store on public.store_freezes (store_id) where lifted_at is null;
alter table public.store_freezes enable row level security;
revoke all on table public.store_freezes from public, anon, authenticated, service_role;
grant select on table public.store_freezes to service_role;

create or replace function private.store_freezes_guard() returns trigger language plpgsql set search_path to 'public', 'private', 'pg_temp' as $$
begin
  if tg_op = 'DELETE' then raise exception 'A store freeze is never deleted'; end if;
  if old.lifted_at is not null then raise exception 'A lifted store freeze never changes'; end if;
  if coalesce(current_setting('elan.freeze_write', true), '') <> 'on' then raise exception 'A store freeze is lifted only by lift_store_freeze'; end if;
  if row(new.store_id, new.reason, new.request_id, new.status_before, new.frozen_at, new.detail)
     is distinct from row(old.store_id, old.reason, old.request_id, old.status_before, old.frozen_at, old.detail) then
    raise exception 'A store freeze keeps what it recorded';
  end if;
  return new;
end $$;
create trigger store_freezes_guard before update or delete on public.store_freezes for each row execute function private.store_freezes_guard();

-- A store with an open freeze cannot be made active again by anything but lift_store_freeze (which raises elan.freeze_write for the one statement).
create or replace function private.stores_frozen_guard() returns trigger language plpgsql set search_path to 'public', 'private', 'pg_temp' as $$
begin
  if new.status = 'active' and old.status is distinct from 'active'
     and exists (select 1 from public.store_freezes f where f.store_id = new.id and f.lifted_at is null)
     and coalesce(current_setting('elan.freeze_write', true), '') <> 'on' then
    raise exception 'Store is frozen: it is activated again only when every freeze reason is lifted';
  end if;
  return new;
end $$;
create trigger stores_frozen_guard before update of status on public.stores for each row execute function private.stores_frozen_guard();

-- Freezing: records the reason (once per store, reason and order); the first open reason takes the store out of sight and tells the platform and the store.
create or replace function private.freeze_store(p_store_id uuid, p_reason text, p_request_id uuid, p_detail jsonb)
returns uuid language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
declare v_status text; v_before text; v_id uuid; v_name text; v_user uuid;
begin
  select status, name into v_status, v_name from public.stores where id = p_store_id for update;
  if not found then return null; end if;
  select f.status_before into v_before from public.store_freezes f where f.store_id = p_store_id and f.lifted_at is null order by f.frozen_at limit 1;
  insert into public.store_freezes (store_id, reason, request_id, status_before, detail)
  values (p_store_id, p_reason, p_request_id, coalesce(v_before, v_status), coalesce(p_detail, '{}'::jsonb))
  on conflict (store_id, reason, request_id) do nothing returning id into v_id;
  if v_id is null then return null; end if;
  if v_status <> 'inactive' then update public.stores set status = 'inactive' where id = p_store_id; end if;
  if v_before is null then
    perform private.notify_platform_admin('store_frozen', 'جُمِّد متجر: ' || v_name,
      'لم يصل إشعار المتجر الثاني خلال 3 أيام بعد ' || private.second_notice_total() || ' إرسالًا، فخرج المتجر من العرض ولا يستقبل طلبات جديدة. طلباته الجارية تكمل، ولا يُفك التجميد إلا بزوال أسبابه كلها.',
      jsonb_build_object('reason', p_reason, 'freezeId', v_id), p_request_id, p_store_id);
    for v_user in select sa.user_id from public.store_accounts sa where sa.store_id = p_store_id loop
      insert into public.notifications (user_id, recipient_role, request_id, store_id, type, title, body, payload)
      values (v_user, 'store_admin', p_request_id, p_store_id, 'store_frozen', 'تم تجميد متجركم',
              'لم يصل إشعار المتجر الثاني للطلب خلال 3 أيام رغم الإرسال المتكرر، فلا يستقبل المتجر طلبات جديدة وتخرج منتجاته من العرض حتى تُسوّى الأسباب. طلباتكم الجارية تكمل.',
              jsonb_build_object('reason', p_reason, 'freezeId', v_id));
    end loop;
  end if;
  return v_id;
end $$;

-- Lifting one reason; when it was the last open one the store goes back to the status it had before. Used by stage 4 (the paid claim) and by the tests only:
-- it is not exposed to any client role.
create or replace function private.lift_store_freeze(p_store_id uuid, p_reason text, p_request_id uuid, p_basis text)
returns boolean language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
declare v_before text; v_left integer;
begin
  if nullif(btrim(coalesce(p_basis, '')), '') is null then raise exception 'A lifted freeze records its basis'; end if;
  perform set_config('elan.freeze_write', 'on', true);
  update public.store_freezes set lifted_at = now(), lift_basis = left(btrim(p_basis), 300)
   where store_id = p_store_id and reason = p_reason and request_id is not distinct from p_request_id and lifted_at is null
  returning status_before into v_before;
  if not found then perform set_config('elan.freeze_write', 'off', true); return false; end if;
  select count(*) into v_left from public.store_freezes where store_id = p_store_id and lifted_at is null;
  if v_left = 0 and v_before = 'active' then update public.stores set status = 'active' where id = p_store_id and status = 'inactive'; end if;
  perform set_config('elan.freeze_write', 'off', true);
  return v_left = 0;
end $$;

-- ---------------------------------------------------------------------------------------------------------------------
-- 3. The chase of the second notice: one row per order that has a first notice
-- ---------------------------------------------------------------------------------------------------------------------
create table public.second_notice_chase (
  request_id uuid primary key references public.store_order_requests(id) on delete cascade,
  store_id uuid not null references public.stores(id),
  tracking_number text not null,
  first_notice_at timestamptz not null,
  deadline_at timestamptz not null,
  state text not null default 'waiting' check (state in ('waiting', 'received', 'void', 'overdue')),
  reminders_sent integer not null default 0 check (reminders_sent between 0 and 24),
  noted_reminder_no integer not null default 0,
  next_reminder_at timestamptz,
  last_reminder_at timestamptz,
  last_failure text,
  notice_received_at timestamptz,
  closed_at timestamptz,
  created_at timestamptz not null default now()
);
create index second_notice_chase_due on public.second_notice_chase (next_reminder_at) where state = 'waiting';
create index second_notice_chase_deadline on public.second_notice_chase (deadline_at) where state = 'waiting';
alter table public.second_notice_chase enable row level security;
revoke all on table public.second_notice_chase from public, anon, authenticated, service_role;
grant select on table public.second_notice_chase to service_role;

-- The chase starts with the platform's first notice (the first reminder is due at once).
create or replace function private.start_second_notice_chase() returns trigger language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
declare v_notice timestamptz;
begin
  select min(n.received_at) into v_notice from public.store_order_notifications n
   where n.request_id = new.request_id and n.event_type in ('store_completed', 'store_rejected');
  insert into public.second_notice_chase (request_id, store_id, tracking_number, first_notice_at, deadline_at, state, next_reminder_at, notice_received_at, closed_at)
  values (new.request_id, new.store_id, new.tracking_number, new.created_at, new.created_at + private.second_notice_deadline(),
          case when v_notice is null then 'waiting' else 'received' end,
          case when v_notice is null then new.created_at end, v_notice, case when v_notice is not null then now() end)
  on conflict (request_id) do nothing;
  return new;
end $$;
create trigger platform_notice_starts_chase after insert on public.platform_order_notices for each row execute function private.start_second_notice_chase();

-- A purchase notice (or a rejection with its reason) from the merchant ends the chase; a late one does not unfreeze anything.
create or replace function private.notice_ends_chase() returns trigger language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
begin
  if new.event_type not in ('store_completed', 'store_rejected') then return new; end if;
  update public.second_notice_chase
     set notice_received_at = coalesce(notice_received_at, new.received_at),
         state = case when state = 'waiting' then 'received' else state end,
         closed_at = case when state = 'waiting' then now() else closed_at end,
         next_reminder_at = case when state = 'waiting' then null else next_reminder_at end
   where request_id = new.request_id;
  return new;
end $$;
create trigger notice_ends_second_notice_chase after insert on public.store_order_notifications for each row execute function private.notice_ends_chase();

-- ---------------------------------------------------------------------------------------------------------------------
-- 4. What the Cron does: settle the chases (received, void, overdue), then hand out the reminders that are due
-- ---------------------------------------------------------------------------------------------------------------------
create or replace function private.advance_second_notice_chase() returns jsonb language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
declare r public.second_notice_chase; v_received integer := 0; v_void integer := 0; v_overdue integer := 0;
begin
  for r in select * from public.second_notice_chase c where c.state = 'waiting' for update skip locked loop
    if exists (select 1 from public.store_order_notifications n where n.request_id = r.request_id and n.event_type in ('store_completed', 'store_rejected')) then
      update public.second_notice_chase set state = 'received', closed_at = now(), next_reminder_at = null,
             notice_received_at = coalesce(notice_received_at, now()) where request_id = r.request_id;
      v_received := v_received + 1;
    elsif exists (select 1 from public.store_order_requests q where q.id = r.request_id and q.status in ('cancelled', 'store_cancelled', 'store_rejected')) then
      update public.second_notice_chase set state = 'void', closed_at = now(), next_reminder_at = null where request_id = r.request_id;
      v_void := v_void + 1;
    elsif now() >= r.deadline_at then
      update public.second_notice_chase set state = 'overdue', closed_at = now(), next_reminder_at = null where request_id = r.request_id;
      perform private.open_discrepancy(r.request_id, 'notice_missing', 'chase:' || r.request_id::text || ':missing',
        jsonb_build_object('firstNoticeAt', r.first_notice_at, 'deadlineAt', r.deadline_at, 'remindersSent', r.reminders_sent));
      perform private.freeze_store(r.store_id, 'second_notice_missing', r.request_id,
        jsonb_build_object('trackingNumber', r.tracking_number, 'deadlineAt', r.deadline_at, 'remindersSent', r.reminders_sent));
      v_overdue := v_overdue + 1;
    end if;
  end loop;
  return jsonb_build_object('received', v_received, 'void', v_void, 'overdue', v_overdue);
end $$;

-- What the platform dashboard is told about each send.
create or replace function private.note_second_notice_reminder(p_request_id uuid, p_no integer, p_ok boolean, p_kind text)
returns void language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
declare r public.second_notice_chase; v_store text;
begin
  select * into r from public.second_notice_chase where request_id = p_request_id for update;
  if not found or r.noted_reminder_no >= p_no then return; end if;
  select name into v_store from public.stores where id = r.store_id;
  update public.second_notice_chase set noted_reminder_no = p_no, last_failure = case when p_ok then null else p_kind end where request_id = p_request_id;
  perform private.notify_platform_admin('second_notice_reminder',
    case when p_ok then 'أُرسلت بيانات عملية الشراء للمتجر وبانتظار إشعاره الثاني' else 'تعذّر إرسال بيانات عملية الشراء للمتجر' end,
    'الطلب ' || r.tracking_number || ' (' || coalesce(v_store, '') || '): المرة ' || p_no || ' من ' || private.second_notice_total()
      || case when p_ok then '، وتنتهي مهلة الإشعار ' || to_char(r.deadline_at at time zone 'Africa/Cairo', 'YYYY-MM-DD HH24:MI') || ' بتوقيت القاهرة.'
              else '، السبب: ' || private.delivery_failure_label(p_kind) || '.' end,
    jsonb_build_object('reminderNo', p_no, 'of', private.second_notice_total(), 'ok', p_ok, 'failureKind', p_kind, 'deadlineAt', r.deadline_at),
    r.request_id, r.store_id);
end $$;

-- The message to the merchant: the order's own frozen data plus how it was paid (no customer id, no secret).
create or replace function private.second_notice_payload(p_request_id uuid) returns jsonb language sql stable security definer set search_path to 'public', 'private', 'pg_temp' as $$
  select private.merchant_order_payload(q.id) || jsonb_build_object(
    'total', q.payable_amount,
    'payment', jsonb_build_object('method', q.payment_method, 'provider', q.payment_provider,
                 'status', case when q.payment_status = 'paid' then 'paid' else 'cash_on_delivery' end, 'reference', q.payment_reference, 'paidAt', q.paid_at),
    'platformNoticeHash', (select n.payload_hash from public.platform_order_notices n where n.request_id = q.id))
  from public.store_order_requests q where q.id = p_request_id;
$$;

create or replace function public.claim_notice_reminders(p_limit integer default 10) returns jsonb
language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
declare r public.second_notice_chase; v_int public.store_integrations; v_out jsonb := '[]'::jsonb; v_no integer; v_next timestamptz;
begin
  perform private.advance_second_notice_chase();
  for r in
    select * from public.second_notice_chase c
    where c.state = 'waiting' and c.next_reminder_at <= now() and now() < c.deadline_at
    order by c.next_reminder_at limit greatest(1, least(coalesce(p_limit, 10), 50)) for update skip locked
  loop
    v_no := r.reminders_sent + 1;
    -- The next slot is 3 hours after this one's place on the grid; after a Cron that was away the grid slides (no burst of catch-up reminders).
    v_next := r.first_notice_at + v_no * private.second_notice_interval();
    if v_next <= now() then v_next := now() + private.second_notice_interval(); end if;
    update public.second_notice_chase
       set reminders_sent = v_no, last_reminder_at = now(),
           next_reminder_at = case when v_no < private.second_notice_total() and v_next < r.deadline_at then v_next end
     where request_id = r.request_id;
    select * into v_int from public.store_integrations i where i.store_id = r.store_id;
    if not found or v_int.order_endpoint is null or char_length(btrim(v_int.webhook_secret)) < 16 then
      perform private.note_second_notice_reminder(r.request_id, v_no, false, 'not_connected');
    elsif not v_int.enabled then
      perform private.note_second_notice_reminder(r.request_id, v_no, false, 'integration_disabled');
    else
      v_out := v_out || jsonb_build_array(jsonb_build_object(
        'requestId', r.request_id, 'storeId', r.store_id, 'trackingNumber', r.tracking_number,
        'reminderNo', v_no, 'remindersTotal', private.second_notice_total(), 'deadlineAt', r.deadline_at,
        'endpoint', v_int.order_endpoint, 'secret', v_int.webhook_secret, 'payload', private.second_notice_payload(r.request_id)));
    end if;
  end loop;
  return v_out;
end $$;

create or replace function public.finish_notice_reminder(p_request_id uuid, p_reminder_no integer, p_result jsonb) returns jsonb
language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
declare r public.second_notice_chase; v_ok boolean; v_kind text;
begin
  select * into r from public.second_notice_chase where request_id = p_request_id for update;
  if not found or r.reminders_sent <> p_reminder_no or r.noted_reminder_no >= p_reminder_no then return jsonb_build_object('ignored', true); end if;
  v_ok := coalesce(p_result->>'outcome', '') = 'responded';
  v_kind := coalesce(p_result->>'failureKind', 'network');
  if v_kind not in ('timeout', 'network', 'merchant_error', 'signature_rejected', 'invalid_response') then v_kind := 'network'; end if;
  perform private.note_second_notice_reminder(p_request_id, p_reminder_no, v_ok, case when v_ok then null else v_kind end);
  return jsonb_build_object('ok', v_ok, 'failureKind', case when v_ok then null else v_kind end);
end $$;

revoke all on function public.claim_notice_reminders(integer) from public, anon, authenticated;
revoke all on function public.finish_notice_reminder(uuid, integer, jsonb) from public, anon, authenticated;
grant execute on function public.claim_notice_reminders(integer) to service_role;
grant execute on function public.finish_notice_reminder(uuid, integer, jsonb) to service_role;
revoke all on function private.freeze_store(uuid, text, uuid, jsonb), private.lift_store_freeze(uuid, text, uuid, text), private.advance_second_notice_chase(),
  private.note_second_notice_reminder(uuid, integer, boolean, text), private.second_notice_payload(uuid) from public, anon, authenticated;
