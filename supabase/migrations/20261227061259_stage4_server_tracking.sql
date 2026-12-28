-- Stage 4 (owner decision 26 Dec 2026): the SERVER follows each shipment by its waybill on the carrier's own tracking, and records every step.
-- «احنا مش منتظرين من شركة الشحن تعرفنا خطوات الشحن والتسليم وتعتمد على الخادم فى متابعة رقم البوليصة وتسجيلها فى طلباتى ولوحة الإدارة
--  وهي السند الاصلى فى التسليم واحتساب مدة الارتجاع واحتساب بداية مطالبة العمولة».
-- The tracking a Cron Trigger reads (lib/shipment-tracker.js) is fed into the SAME state machine the carrier's webhook uses (record_carrier_event),
-- through a channel the platform itself owns (source = 'poll'), so the shipment, its events, the delivery proof, the return window and the claim follow one path.

-- 1. A channel can be the platform's own reading of a carrier (no secret anyone knows); the admin's list of webhook channels never shows it.
alter table public.store_carrier_channels add column if not exists source text not null default 'webhook';
alter table public.store_carrier_channels drop constraint if exists store_carrier_channels_source_check;
alter table public.store_carrier_channels add constraint store_carrier_channels_source_check check (source in ('webhook', 'poll'));

-- 2. Where each shipment stands in the server's own follow-up: when to ask again, what the carrier last said, and a problem raised once.
create table if not exists public.shipment_tracking (
  request_id uuid primary key references public.store_order_requests(id) on delete cascade,
  store_id uuid not null references public.stores(id) on delete cascade,
  carrier text not null check (carrier ~ '^[a-z][a-z0-9_-]{1,39}$'),
  waybill text not null check (char_length(waybill) between 1 and 160),
  next_poll_at timestamptz not null default now(),
  last_polled_at timestamptz,
  last_outcome text check (last_outcome is null or last_outcome in ('ok', 'not_found', 'rate_limited', 'unreadable', 'other_shipment', 'draft', 'error', 'invalid_waybill')),
  last_state_code integer,
  last_scan_at timestamptz,
  failures integer not null default 0,
  problem text check (problem is null or problem in ('not_found', 'unreadable', 'other_shipment', 'draft', 'invalid_waybill', 'unsupported', 'stalled')),
  problem_alerted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists shipment_tracking_due_idx on public.shipment_tracking (next_poll_at);
alter table public.shipment_tracking enable row level security;
revoke all on public.shipment_tracking from anon, authenticated;
grant all on public.shipment_tracking to service_role;

-- 3. The platform's reading of a carrier carries no collected amount, so it cannot say anything about cash on delivery: that check belongs to the carrier's own notice.
do $m$
declare
  v_def text := pg_get_functiondef('public.record_carrier_event(uuid, jsonb)'::regprocedure);
  v_old constant text := 'if v_req.payment_status = ''cod_selected'' then';
  v_new text;
begin
  if (length(v_def) - length(replace(v_def, v_old, ''))) <> length(v_old) then
    raise exception 'record_carrier_event: expected exactly one cash-on-delivery check';
  end if;
  v_new := replace(v_def, v_old, 'if v_req.payment_status = ''cod_selected'' and not coalesce((p_event->>''codUnavailable'')::boolean, false) then');
  execute v_new;
end $m$;

-- 4. Hands out the shipments that are due for a look at the carrier (at most p_limit, and none while the carrier asks for a pause).
create or replace function public.claim_shipment_tracking(p_limit integer default 2)
returns jsonb language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
declare
  v_rows jsonb := '[]'::jsonb; r record; v_limit integer := least(greatest(coalesce(p_limit, 2), 0), 10);
begin
  if v_limit = 0 then return v_rows; end if;
  -- The carrier's public tracking answers ten lookups per address in five minutes and then asks for a pause: nobody asks while it is waiting.
  if exists (select 1 from public.shipment_tracking where last_outcome = 'rate_limited' and last_polled_at > now() - interval '6 minutes') then return v_rows; end if;

  -- A shipment on a carrier the server cannot follow is told to the admin once: nothing will ever prove its delivery.
  for r in
    select s.request_id, s.store_id, btrim(s.tracking_code) as waybill, left(lower(regexp_replace(coalesce(s.carrier_name, ''), '[^a-zA-Z0-9]+', '-', 'g')), 40) as carrier_key,
           coalesce(nullif(btrim(s.carrier_name), ''), '—') as carrier_name
    from public.store_shipments s
    join public.store_order_requests q on q.id = s.request_id
    left join public.shipment_tracking t on t.request_id = s.request_id
    where nullif(btrim(coalesce(s.tracking_code, '')), '') is not null
      and coalesce(s.carrier_name, '') !~* '(bosta|بوسطة)'
      and s.delivery_verified_at is null and s.shipping_status not in ('returned', 'cancelled', 'preparing')
      and private.payment_executed(q.payment_status)
      and q.status not in ('store_rejected', 'store_cancelled', 'cancelled', 'restored', 'awaiting_store_confirmation')
      and s.updated_at < now() - interval '3 days' and s.created_at > now() - interval '60 days'
      and (t.request_id is null or t.problem_alerted_at is null)
    limit 20
  loop
    insert into public.shipment_tracking (request_id, store_id, carrier, waybill, next_poll_at, last_outcome, problem, problem_alerted_at)
    values (r.request_id, r.store_id, case when r.carrier_key ~ '^[a-z][a-z0-9_-]{1,39}$' then r.carrier_key else 'other' end, r.waybill, now() + interval '30 days', null, 'unsupported', now())
    on conflict (request_id) do update set problem = 'unsupported', problem_alerted_at = now(), updated_at = now();
    perform private.notify_platform_admin('carrier_tracking_problem', 'شحنة على شركة شحن لا يتابعها الخادم',
      'شحنة طلب ' || (select tracking_number from public.store_order_requests where id = r.request_id) || ' عند «' || r.carrier_name
        || '» وهي شركة لا يتابع الخادم رقم بوليصتها، فلن يثبت تسليمها من تلقاء نفسه. تابعها يدويًا مع المتجر.',
      jsonb_build_object('problem', 'unsupported', 'carrier', r.carrier_name, 'waybill', r.waybill), r.request_id, r.store_id);
  end loop;

  for r in
    select s.request_id, s.store_id, btrim(s.tracking_code) as waybill
    from public.store_shipments s
    join public.store_order_requests q on q.id = s.request_id
    left join public.shipment_tracking t on t.request_id = s.request_id
    where nullif(btrim(coalesce(s.tracking_code, '')), '') is not null
      and s.carrier_name ~* '(bosta|بوسطة)'
      and s.delivery_verified_at is null and s.shipping_status not in ('returned', 'cancelled')
      and private.payment_executed(q.payment_status)
      and q.status not in ('store_rejected', 'store_cancelled', 'cancelled', 'restored', 'awaiting_store_confirmation')
      and s.created_at > now() - interval '60 days'
      and (t.request_id is null or t.waybill is distinct from btrim(s.tracking_code) or t.problem = 'unsupported' or t.next_poll_at <= now())
    order by coalesce(t.next_poll_at, s.created_at)
    limit v_limit
    for update of s skip locked
  loop
    -- The lease: the same shipment is not handed out again for ten minutes, so two runs never ask the carrier about it together.
    insert into public.shipment_tracking (request_id, store_id, carrier, waybill, next_poll_at)
    values (r.request_id, r.store_id, 'bosta', r.waybill, now() + interval '10 minutes')
    on conflict (request_id) do update set
      failures = case when public.shipment_tracking.waybill is distinct from excluded.waybill or public.shipment_tracking.problem = 'unsupported' then 0 else public.shipment_tracking.failures end,
      problem = case when public.shipment_tracking.waybill is distinct from excluded.waybill or public.shipment_tracking.problem = 'unsupported' then null else public.shipment_tracking.problem end,
      problem_alerted_at = case when public.shipment_tracking.waybill is distinct from excluded.waybill or public.shipment_tracking.problem = 'unsupported' then null else public.shipment_tracking.problem_alerted_at end,
      carrier = 'bosta', waybill = excluded.waybill, next_poll_at = excluded.next_poll_at, updated_at = now();
    v_rows := v_rows || jsonb_build_object('requestId', r.request_id, 'storeId', r.store_id, 'carrier', 'bosta', 'waybill', r.waybill);
  end loop;
  return v_rows;
end; $$;

-- 5. Takes what the server read from the carrier for one shipment: the carrier's steps (oldest first) go through the one state machine, then the next look is scheduled.
create or replace function public.record_carrier_poll(p_request_id uuid, p_result jsonb)
returns jsonb language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
declare
  v_req public.store_order_requests; v_ship public.store_shipments; v_t public.shipment_tracking; v_ch uuid;
  v_outcome text := coalesce(nullif(p_result->>'outcome', ''), 'error');
  v_way text := btrim(coalesce(p_result->>'waybill', ''));
  v_ev jsonb; v_res jsonb; v_applied integer := 0; v_state integer; v_at timestamptz; v_failures integer; v_problem text; v_next interval;
  v_status text; v_retry integer; v_threshold integer; v_title text; v_body text; v_proven boolean;
begin
  if v_outcome not in ('ok', 'not_found', 'rate_limited', 'unreadable', 'other_shipment', 'draft', 'error', 'invalid_waybill') then v_outcome := 'error'; end if;
  select * into v_req from public.store_order_requests where id = p_request_id for update;
  select * into v_ship from public.store_shipments where request_id = p_request_id;
  select * into v_t from public.shipment_tracking where request_id = p_request_id for update;
  if v_req.id is null or v_ship.id is null or v_t.request_id is null then return jsonb_build_object('outcome', 'unknown_request'); end if;
  -- The waybill that was asked about must still be the shipment's: the merchant may have corrected it while the carrier was answering.
  if v_way is distinct from btrim(coalesce(v_ship.tracking_code, '')) then
    update public.shipment_tracking set next_poll_at = now(), updated_at = now() where request_id = p_request_id;
    return jsonb_build_object('outcome', 'waybill_changed');
  end if;
  v_failures := v_t.failures;

  if v_outcome = 'ok' then
    insert into public.store_carrier_channels (store_id, carrier, secret_hash, status, verified_at, source, notes)
    values (v_req.store_id, v_t.carrier || '-poll', encode(sha256(convert_to(gen_random_uuid()::text || clock_timestamp()::text, 'UTF8')), 'hex'), 'verified', now(), 'poll',
            'The platform follows this carrier by the waybill itself; there is no secret and no webhook.')
    on conflict (store_id, carrier) do update set updated_at = now()
    returning id into v_ch;
    for v_ev in select e from jsonb_array_elements(coalesce(p_result->'events', '[]'::jsonb)) e loop
      begin
        v_res := public.record_carrier_event(v_ch, v_ev || jsonb_build_object('reference', v_req.tracking_number, 'codUnavailable', true));
        if coalesce((v_res->>'applied')::boolean, false) then v_applied := v_applied + 1; end if;
        v_state := coalesce(nullif(v_ev->>'stateCode', '')::integer, v_state);
        begin v_at := coalesce(nullif(v_ev->>'occurredAt', '')::timestamptz, v_at); exception when others then null; end;
      exception when others then
        v_outcome := 'unreadable';
      end;
    end loop;
  end if;

  if v_outcome = 'ok' then
    v_failures := 0; v_problem := null;
  elsif v_outcome = 'rate_limited' then
    null;
  else
    v_failures := v_failures + 1;
    v_threshold := case when v_outcome = 'invalid_waybill' then 1 when v_outcome = 'error' then 1000000 else 4 end;
    if v_failures >= v_threshold then v_problem := case v_outcome when 'error' then null else v_outcome end; end if;
  end if;

  select shipping_status into v_status from public.store_shipments where request_id = p_request_id;
  select sale_proven_at is not null into v_proven from public.store_order_requests where id = p_request_id;
  v_retry := least(greatest(coalesce(nullif(p_result->>'retryAfterSeconds', '')::integer, 360), 60), 900);
  v_next := case
    when v_outcome = 'rate_limited' then make_interval(secs => v_retry)
    when v_outcome <> 'ok' then interval '60 minutes'
    when v_status = 'out_for_delivery' then interval '10 minutes'
    when v_status in ('handed_to_carrier', 'in_transit', 'delayed') then interval '30 minutes'
    when v_status = 'delivered' then interval '1 day'
    else interval '60 minutes' end;

  update public.shipment_tracking set
    last_polled_at = now(), last_outcome = v_outcome, failures = v_failures, next_poll_at = now() + v_next, updated_at = now(),
    last_state_code = coalesce(v_state, last_state_code), last_scan_at = coalesce(v_at, last_scan_at),
    problem = coalesce(v_problem, case when v_outcome = 'ok' and problem is distinct from 'stalled' then null else problem end)
  where request_id = p_request_id returning * into v_t;

  -- A problem is told to the platform dashboard once (again only if it is a different problem).
  if v_problem is not null and (v_t.problem_alerted_at is null or v_t.problem is distinct from v_problem) then
    v_title := case v_problem
      when 'not_found' then 'شركة الشحن لا تعرف رقم بوليصة الشحنة'
      when 'draft' then 'بوليصة الشحنة ما زالت مسوّدة عند شركة الشحن'
      when 'other_shipment' then 'شركة الشحن ردّت عن شحنة أخرى لرقم البوليصة'
      when 'invalid_waybill' then 'رقم بوليصة الشحنة ليس رقم بوليصة بوسطة'
      else 'تعذّرت قراءة ردّ شركة الشحن' end;
    v_body := 'تتبّع الخادم بوليصة طلب ' || v_req.tracking_number || ' فلم يستطع قراءة شحنتها بعد عدة محاولات. راجع رقم البوليصة مع المتجر؛ ما لم يتأكد التسليم من شركة الشحن لا تبدأ مدة الارتجاع ولا مطالبة العمولة.';
    perform private.notify_platform_admin('carrier_tracking_problem', v_title, v_body,
      jsonb_build_object('problem', v_problem, 'waybill', v_way, 'carrier', v_t.carrier), v_req.id, v_req.store_id);
    update public.shipment_tracking set problem_alerted_at = now() where request_id = p_request_id;
  end if;

  -- A shipment that has not been delivered after three weeks is told once too.
  if v_status is distinct from 'delivered' and v_status not in ('returned', 'cancelled') and v_ship.created_at < now() - interval '21 days'
     and v_t.problem is null and v_problem is null then
    update public.shipment_tracking set problem = 'stalled', problem_alerted_at = now() where request_id = p_request_id;
    perform private.notify_platform_admin('carrier_tracking_problem', 'شحنة لم تُسلَّم بعد ثلاثة أسابيع',
      'شحنة طلب ' || v_req.tracking_number || ' مرّ عليها أكثر من 21 يومًا بلا تسليم من شركة الشحن. راجعها مع المتجر.',
      jsonb_build_object('problem', 'stalled', 'waybill', v_way, 'shippingStatus', v_status), v_req.id, v_req.store_id);
  end if;

  return jsonb_build_object('outcome', v_outcome, 'applied', v_applied, 'shippingStatus', v_status, 'saleProven', coalesce(v_proven, false), 'nextPollInSeconds', extract(epoch from v_next)::integer);
end; $$;

revoke all on function public.claim_shipment_tracking(integer) from public, anon, authenticated;
revoke all on function public.record_carrier_poll(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.claim_shipment_tracking(integer) to service_role;
grant execute on function public.record_carrier_poll(uuid, jsonb) to service_role;
