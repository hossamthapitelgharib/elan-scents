-- المرحلة 4 (ب): المطالبة بالعمولة تُصدَر من بيانات المنصة وحدها (docs/purchase-flow-final.ar.md القاعدتان 1 و3 والخطوة 10،
-- وdocs/stage4-settlement-design.ar.md البنود 3.1 و3.2 و3.4 وقرارات المالك 10 ديسمبر 2026).
--
-- قبل هذا الترحيل كانت العمولة لا تُحسب إلا إن قال التاجر في إشعاره الثاني إن الطلب «مكتمل» وطابقت بنوده بنودنا، فمتجر لا يرسل إشعاره لا تُنشأ له عمولة أصلًا
-- (حلقة مسدودة)، وكانت المطالبة سطرًا لكل عمولة لا لكل طلب. بعده:
--   1) العمولة تُنشأ عند تسليم يثبته إشعار الناقل لطلب مدفوع (أو اختار دفعًا عند الاستلام)، من لقطة الطلب (قيمة البند × نسبة العمولة المثبَّتة عند الطلب)،
--      ومهلة الارتجاع من وقت تسليم الناقل. لا يُقرأ شيء من كلام التاجر في المبلغ ولا في الشرط.
--   2) عند انتهاء المهلة تُصدَر مطالبة واحدة للطلب (commission_claims) بمجموع عمولات بنوده، إلا إن كان فيه اختلاف مفتوح غير «لم يصل إشعار المتجر الثاني»
--      (غياب الإشعار هو بالذات ما تُصدَر المطالبة بسببه فلا يمنعها).
--   3) تُستحق المطالبة بعد 3 أيام من إصدارها (private.commission_claim_grace) وإلا صارت مديونية (يُضاف تنبيهها وتجميد المتجر في الترحيل التالي).

-- 1) سجل المطالبات (للخادم وحده)
create or replace function private.commission_claim_grace() returns interval language sql immutable set search_path to 'pg_temp' as $$ select interval '3 days' $$;

create table public.commission_claims (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null unique references public.store_order_requests(id),
  store_id uuid not null references public.stores(id),
  amount numeric(12,2) not null check (amount > 0),
  currency text not null default 'EGP' check (currency = 'EGP'),
  status text not null default 'issued' check (status in ('issued', 'overdue', 'paid')),
  issued_at timestamptz not null default now(),
  due_at timestamptz not null,
  overdue_at timestamptz,
  paid_at timestamptz,
  payment_id uuid,
  send_count integer not null default 0 check (send_count >= 0),
  last_sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((status = 'paid') = (paid_at is not null)),
  check (due_at > issued_at)
);
create index commission_claims_open_by_store on public.commission_claims (store_id, status) where status <> 'paid';
create index commission_claims_due on public.commission_claims (due_at) where status = 'issued';
alter table public.commission_claims enable row level security;
revoke all on table public.commission_claims from public, anon, authenticated, service_role;
grant select on table public.commission_claims to service_role;

create or replace function private.commission_claims_guard() returns trigger language plpgsql set search_path to 'public', 'private', 'pg_temp' as $$
begin
  if tg_op = 'DELETE' then raise exception 'A commission claim is never deleted'; end if;
  if coalesce(current_setting('elan.claim_write', true), '') <> 'on' then raise exception 'A commission claim changes only through its functions'; end if;
  if row(new.request_id, new.store_id, new.amount, new.currency, new.issued_at, new.due_at, new.created_at)
     is distinct from row(old.request_id, old.store_id, old.amount, old.currency, old.issued_at, old.due_at, old.created_at) then
    raise exception 'A commission claim keeps what it recorded';
  end if;
  if old.status = 'paid' then raise exception 'A paid commission claim never changes'; end if;
  if old.status = 'overdue' and new.status = 'issued' then raise exception 'An overdue commission claim does not go back'; end if;
  return new;
end $$;
create trigger commission_claims_guard before update or delete on public.commission_claims for each row execute function private.commission_claims_guard();
create trigger set_updated_at before update on public.commission_claims for each row execute function private.set_updated_at();

-- 2) الاختلاف الذي يمنع المطالبة: كل اختلاف مفتوح إلا غياب الإشعار الثاني
create or replace function private.order_blocks_claim(p_request uuid) returns boolean language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select exists (select 1 from public.order_discrepancies d where d.request_id = p_request and d.status = 'open' and d.kind <> 'notice_missing');
$$;

-- 3) العمولة تُنشأ من بيانات المنصة بعد تسليم الناقل (بدل كلام التاجر)
create or replace function private.accrue_store_order_commission(p_request_id uuid, p_evidence text, p_review boolean, p_reason text default null)
returns void language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
declare
  v_req public.store_order_requests;
  v_ship public.store_shipments;
  v_rate numeric(5,2);
  v_return_days integer;
  v_items jsonb;
begin
  select * into v_req from public.store_order_requests where id = p_request_id for update;
  if not found then return; end if;

  -- معلومة فقط: مرجع التاجر لكل بند يُنسخ إن طابق إشعاره؛ لا يمنع شيئًا ولا يدخل في أي مبلغ.
  if v_req.reconciliation_status = 'matched' then
    v_items := coalesce(v_req.latest_store_payload->'items', '[]'::jsonb);
    if jsonb_typeof(v_items) = 'array' and jsonb_array_length(v_items) > 0 then
      update public.store_order_request_items i set merchant_order_reference = nullif(trim(j->>'merchantOrderReference'), '')
        from jsonb_array_elements(v_items) j
       where i.request_id = v_req.id and j->>'platformOrderNumber' = i.platform_order_number and nullif(trim(j->>'merchantOrderReference'), '') is not null;
    end if;
  end if;

  -- العمولة لا تُنشأ إلا من تسليم يثبته إشعار الناقل لطلب مدفوع أو اختير دفعه عند الاستلام.
  select * into v_ship from public.store_shipments where request_id = v_req.id;
  if not found or v_ship.delivery_verified_at is null or v_ship.delivery_verification_source is distinct from 'carrier_api' or v_ship.delivered_at is null then return; end if;
  if not private.payment_executed(v_req.payment_status) then return; end if;
  v_rate := v_req.commission_rate;
  select return_window_days into v_return_days from public.stores where id = v_req.store_id;
  if v_rate is null or v_return_days is null then return; end if;

  insert into public.commissions (store_id, order_item_id, store_order_request_item_id, rate, amount, status, return_window_days, return_deadline_at)
  select v_req.store_id, null, i.id, v_rate,
         round(greatest(i.line_total - least(i.line_total, coalesce(adj.returned_amount, 0)), 0) * v_rate / 100, 2), 'pending', v_return_days,
         v_ship.delivered_at + make_interval(days => v_return_days)
    from public.store_order_request_items i
    left join lateral (select sum(case when a.quantity > 0 then least(a.quantity, i.quantity) * i.unit_price else a.amount end) returned_amount
                         from public.store_order_item_adjustments a where a.request_item_id = i.id and a.status = 'completed') adj on true
   where i.request_id = v_req.id and round(greatest(i.line_total - least(i.line_total, coalesce(adj.returned_amount, 0)), 0) * v_rate / 100, 2) > 0
  on conflict (store_order_request_item_id) where store_order_request_item_id is not null do nothing;
end $$;

-- تُنشأ العمولة لحظة يثبت الناقل التسليم (قبل ذلك لا يوجد شيء يُنشأ منه)
create or replace function private.set_verified_delivery_commission_deadlines() returns trigger language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
begin
  if new.delivery_verified_at is not null and old.delivery_verified_at is null then
    perform private.accrue_store_order_commission(new.request_id, 'carrier_delivery', false, null);
    update public.commissions c set return_deadline_at = new.delivered_at + make_interval(days => c.return_window_days), updated_at = now()
      from public.store_order_request_items i where i.id = c.store_order_request_item_id and i.request_id = new.request_id
       and c.status = 'pending' and c.return_deadline_at is null and c.return_window_days is not null;
  end if;
  return new;
end $$;

-- 4) إصدار المطالبة: مطالبة واحدة للطلب بمجموع عمولات بنوده بعد انتهاء المهلة (كل 15 دقيقة من pg_cron كما كان)
create or replace function private.notify_commission_claim_issued(p_claim_id uuid) returns void language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
declare v_claim public.commission_claims; v_req public.store_order_requests; v_lines jsonb; v_body text; v_payload jsonb; v_user uuid;
begin
  select * into v_claim from public.commission_claims where id = p_claim_id;
  if not found then return; end if;
  select * into v_req from public.store_order_requests where id = v_claim.request_id;
  select coalesce(jsonb_agg(jsonb_build_object('platformOrderNumber', i.platform_order_number,
           'merchantOrderReference', coalesce(i.merchant_order_reference, v_req.store_order_reference), 'productName', i.product_name,
           'quantity', i.quantity, 'rate', c.rate, 'amount', c.amount) order by i.platform_order_number), '[]'::jsonb)
    into v_lines
    from public.commissions c join public.store_order_request_items i on i.id = c.store_order_request_item_id
   where i.request_id = v_req.id and c.status = 'payable';
  v_payload := jsonb_build_object('claimId', v_claim.id, 'trackingNumber', v_req.tracking_number, 'amount', v_claim.amount, 'currency', v_claim.currency,
                                  'dueAt', v_claim.due_at, 'lines', v_lines);
  v_body := 'مطالبة عمولة للطلب ' || v_req.tracking_number || ' — المبلغ المستحق: ' || v_claim.amount || ' جنيه مصري — يُسدَّد قبل '
            || to_char(v_claim.due_at at time zone 'Africa/Cairo', 'YYYY-MM-DD HH24:MI') || ' بتوقيت القاهرة وإلا صار مديونية.';
  insert into public.notifications (user_id, recipient_role, request_id, store_id, tracking_number, type, title, body, payload)
    values (null, 'platform_admin', v_req.id, v_req.store_id, v_req.tracking_number, 'commission_claim', 'مطالبة عمولة مستحقة', v_body, v_payload) on conflict do nothing;
  for v_user in select user_id from public.store_accounts where store_id = v_req.store_id loop
    insert into public.notifications (user_id, recipient_role, request_id, store_id, tracking_number, type, title, body, payload)
      values (v_user, 'store_admin', v_req.id, v_req.store_id, v_req.tracking_number, 'commission_claim', 'مطالبة عمولة مستحقة', v_body, v_payload) on conflict do nothing;
  end loop;
end $$;
create unique index notifications_commission_claim_issued_dedupe_idx on public.notifications
  (type, request_id, store_id, ((payload->>'claimId')), recipient_role, coalesce(user_id, '00000000-0000-0000-0000-000000000000'::uuid))
  where type = 'commission_claim' and request_id is not null and store_id is not null and payload ? 'claimId';

create or replace function private.release_due_commissions() returns integer language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
declare v_req uuid; v_count integer := 0; v_amount numeric; v_store uuid; v_claim uuid; v_now timestamptz := now();
begin
  for v_req in
    select i.request_id from public.commissions c join public.store_order_request_items i on i.id = c.store_order_request_item_id
     where c.status = 'pending' and c.return_deadline_at is not null and c.return_deadline_at <= v_now and c.amount > 0
     group by i.request_id order by min(c.return_deadline_at), i.request_id
  loop
    v_claim := null;
    perform 1 from public.store_order_requests r where r.id = v_req for update skip locked;
    if not found then continue; end if;
    if private.order_blocks_claim(v_req) then continue; end if;
    begin
      -- بنود الطلب تُفرج معًا: المطالبة للطلب لا للبند.
      update public.commissions c set status = 'payable', updated_at = now()
        from public.store_order_request_items i
       where i.id = c.store_order_request_item_id and i.request_id = v_req
         and c.status = 'pending' and c.return_deadline_at is not null and c.return_deadline_at <= v_now and c.amount > 0;
    exception when raise_exception then
      if sqlerrm <> 'Order has an open discrepancy' then raise; end if;
      continue;
    end;
    select sum(c.amount) into v_amount from public.commissions c join public.store_order_request_items i on i.id = c.store_order_request_item_id
     where i.request_id = v_req and c.status = 'payable';
    if coalesce(v_amount, 0) <= 0 then continue; end if;
    select store_id into v_store from public.store_order_requests where id = v_req;
    insert into public.commission_claims (request_id, store_id, amount, due_at) values (v_req, v_store, v_amount, v_now + private.commission_claim_grace())
      on conflict (request_id) do nothing returning id into v_claim;
    if v_claim is not null then perform private.notify_commission_claim_issued(v_claim); v_count := v_count + 1; end if;
  end loop;
  return v_count;
end $$;

drop function if exists private.notify_commission_claim(uuid);

-- 5) تعديلان على دالتين قائمتين (من تعريفهما الحي): حارس «payable» يستثني غياب الإشعار الثاني، وبعد المطالبة لا يتغيّر مبلغ بند (المطالبة ثابتة)
do $patch$
declare v_def text; v_frag text; v_n integer;
begin
  select pg_get_functiondef(p.oid) into v_def from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'private' and p.proname = 'commission_open_discrepancy_guard';
  v_frag := 'private.order_has_open_discrepancy(v_request)';
  v_n := (length(v_def) - length(replace(v_def, v_frag, ''))) / length(v_frag);
  if v_n <> 1 then raise exception 'commission_open_discrepancy_guard: expected one call, found %', v_n; end if;
  execute replace(v_def, v_frag, 'private.order_blocks_claim(v_request)');

  select pg_get_functiondef(p.oid) into v_def from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'private' and p.proname = 'recalculate_request_item_commission';
  v_frag := 'in (''pending'',''payable'')';
  v_n := (length(v_def) - length(replace(v_def, v_frag, ''))) / length(v_frag);
  if v_n <> 2 then raise exception 'recalculate_request_item_commission: expected two places, found %', v_n; end if;
  execute replace(v_def, v_frag, '= ''pending''');
end $patch$;

revoke all on function private.commission_claim_grace(), private.commission_claims_guard(), private.order_blocks_claim(uuid), private.notify_commission_claim_issued(uuid) from public, anon, authenticated;
