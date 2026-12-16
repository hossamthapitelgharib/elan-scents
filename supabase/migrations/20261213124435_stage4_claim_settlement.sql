create table public.commission_payment_evidence (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id),
  storage_path text not null unique,
  original_filename text not null check (char_length(original_filename) between 1 and 255),
  mime_type text not null check (mime_type in ('application/pdf', 'image/jpeg', 'image/png')),
  file_size integer not null check (file_size > 0 and file_size <= 10485760),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  uploaded_by uuid,
  uploaded_at timestamptz not null default now()
);
create index commission_payment_evidence_store_idx on public.commission_payment_evidence (store_id, uploaded_at desc);
comment on table public.commission_payment_evidence is 'The payment documents the admin uploaded for a store (the file is in the commission-payment-evidence bucket under payments/<store id>/). Never changed. Server-only.';
create trigger commission_payment_evidence_append_only before update or delete on public.commission_payment_evidence for each row execute function private.forbid_change();

create table public.commission_payments (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id),
  amount numeric(12,2) not null check (amount > 0),
  currency text not null default 'EGP' check (currency = 'EGP'),
  reference text not null check (char_length(reference) between 4 and 160),
  method text not null check (method in ('bank_transfer', 'instapay', 'wallet', 'cash', 'other')),
  paid_on date not null,
  evidence_id uuid not null unique references public.commission_payment_evidence(id),
  claim_count integer not null check (claim_count > 0),
  accepted_by uuid not null,
  accepted_at timestamptz not null default now()
);
create unique index commission_payments_reference_key on public.commission_payments (lower(btrim(reference)));
create index commission_payments_store_idx on public.commission_payments (store_id, accepted_at desc);
comment on table public.commission_payments is 'A payment the database accepted: the exact sum of one store''s claims, with a reference and a document nobody used before. Never changed. Server-only.';
create trigger commission_payments_append_only before update or delete on public.commission_payments for each row execute function private.forbid_change();

create table public.commission_claim_entries (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id),
  claim_id uuid references public.commission_claims(id),
  kind text not null check (kind in ('issued', 'payment_rejected', 'payment_accepted', 'late_return', 'amount_differs', 'freeze_lifted')),
  actor uuid,
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index commission_claim_entries_claim_idx on public.commission_claim_entries (claim_id, created_at);
create index commission_claim_entries_store_idx on public.commission_claim_entries (store_id, created_at);
comment on table public.commission_claim_entries is 'What happened to a claim beyond its own row: issued, every payment attempt (accepted or refused, with the reason), the freeze lifted, a return that came late, a difference with the reconciled commission. Append-only. Server-only.';
create trigger commission_claim_entries_append_only before update or delete on public.commission_claim_entries for each row execute function private.forbid_change();

alter table public.commission_payment_evidence enable row level security;
alter table public.commission_payments enable row level security;
alter table public.commission_claim_entries enable row level security;
revoke all on public.commission_payment_evidence, public.commission_payments, public.commission_claim_entries from public, anon, authenticated, service_role;
grant select on public.commission_payment_evidence, public.commission_payments, public.commission_claim_entries to service_role;

alter table public.commission_claims
  add column claim_number text,
  add column basis text not null default 'return_window_ended' check (basis in ('return_window_ended', 'platform_data')),
  add column rate numeric(5,2) check (rate is null or (rate >= 0 and rate <= 100)),
  add column basis_detail jsonb not null default '{}'::jsonb;

create or replace function private.claim_fill() returns trigger language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
declare v_track text; v_rate numeric;
begin
  select tracking_number, commission_rate into v_track, v_rate from public.store_order_requests where id = new.request_id;
  new.claim_number := coalesce(new.claim_number, 'CLM-' || coalesce(v_track, new.request_id::text));
  new.rate := coalesce(new.rate, v_rate);
  return new;
end $$;
create trigger commission_claims_fill before insert on public.commission_claims for each row execute function private.claim_fill();

alter table public.commission_claims alter column claim_number set not null;
alter table public.commission_claims add constraint commission_claims_number_len check (char_length(claim_number) between 5 and 160);
create unique index commission_claims_number_key on public.commission_claims (claim_number);
alter table public.commission_claims add constraint commission_claims_payment_fkey foreign key (payment_id) references public.commission_payments(id);
alter table public.commission_claims add constraint commission_claims_paid_has_payment check (status <> 'paid' or payment_id is not null);

create or replace function private.commission_claims_guard() returns trigger language plpgsql set search_path to 'public', 'private', 'pg_temp' as $$
begin
  if tg_op = 'DELETE' then raise exception 'A commission claim is never deleted'; end if;
  if coalesce(current_setting('elan.claim_write', true), '') <> 'on' then raise exception 'A commission claim changes only through its functions'; end if;
  if row(new.request_id, new.store_id, new.amount, new.currency, new.issued_at, new.due_at, new.created_at, new.claim_number, new.basis, new.rate, new.basis_detail)
     is distinct from row(old.request_id, old.store_id, old.amount, old.currency, old.issued_at, old.due_at, old.created_at, old.claim_number, old.basis, old.rate, old.basis_detail) then
    raise exception 'A commission claim keeps what it recorded';
  end if;
  if old.status = 'paid' then raise exception 'A paid commission claim never changes'; end if;
  if old.status = 'overdue' and new.status = 'issued' then raise exception 'An overdue commission claim does not go back'; end if;
  if old.payment_id is not null and new.payment_id is distinct from old.payment_id then raise exception 'A commission claim keeps its payment'; end if;
  return new;
end $$;

create or replace function private.guard_commission_paid_transition() returns trigger language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
begin
  if old.status = 'paid' and new.status <> 'paid' then raise exception 'Paid commission cannot be reopened'; end if;
  if new.status = 'paid' and old.status <> 'paid' then
    if not exists (select 1 from public.commission_settlements s where s.commission_id = new.id and s.status = 'paid')
       and not exists (select 1 from public.commission_claims cc join public.store_order_request_items i on i.request_id = cc.request_id
                        where i.id = new.store_order_request_item_id and cc.status = 'paid') then
      raise exception 'Commission requires a paid settlement';
    end if;
    if new.paid_at is null or nullif(trim(new.payment_reference), '') is null or new.paid_by is null then raise exception 'Paid commission requires payment metadata'; end if;
  end if;
  return new;
end;
$$;

do $patch$
declare
  v_def text := pg_get_functiondef('public.platform_request_commission_settlement(uuid, uuid)'::regprocedure);
  v_a constant text := $a$  if v_comm.status <> 'payable' then raise exception 'Commission is not payable'; end if;
$a$;
  v_add constant text := $a$  if exists (select 1 from public.commission_claims cc join public.store_order_request_items i on i.request_id = cc.request_id where i.id = v_comm.store_order_request_item_id) then raise exception 'Commission belongs to a claim'; end if;
$a$;
begin
  if (length(v_def) - length(replace(v_def, v_a, ''))) <> length(v_a) then raise exception 'platform_request_commission_settlement: the anchor was not found exactly once'; end if;
  execute replace(v_def, v_a, v_a || v_add);
end $patch$;

create or replace function private.attach_claim_commissions(p_claim_id uuid) returns uuid
language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
declare c public.commission_claims; v_sum numeric := 0; v_name text; v_pay public.commission_payments;
begin
  select * into c from public.commission_claims where id = p_claim_id for update;
  if not found then return null; end if;
  select coalesce(sum(cm.amount), 0) into v_sum from public.commissions cm join public.store_order_request_items i on i.id = cm.store_order_request_item_id
   where i.request_id = c.request_id and cm.status = 'payable';
  if v_sum <= 0 then return c.id; end if;
  if v_sum <> c.amount then
    select name into v_name from public.stores where id = c.store_id;
    insert into public.commission_claim_entries (store_id, claim_id, kind, detail) values (c.store_id, c.id, 'amount_differs', jsonb_build_object('claimed', c.amount, 'reconciled', v_sum));
    perform private.notify_platform_admin('claim_amount_differs', 'مبلغ المطالبة يختلف عن التسوية بعد وصول التسليم وانتهاء المهلة',
      'المطالبة ' || c.claim_number || ' (' || coalesce(v_name, '') || ') صدرت بمبلغ ' || c.amount || ' جنيه من بيانات المنصة، وبعد انتهاء مهلة الإرجاع صارت عمولة البنود ' || v_sum || ' جنيه. المطالبة تبقى بمبلغها الصادر.',
      jsonb_build_object('claimId', c.id, 'claimed', c.amount, 'reconciled', v_sum), c.request_id, c.store_id);
  end if;
  if c.status = 'paid' then
    select * into v_pay from public.commission_payments where id = c.payment_id;
    update public.commissions cm set status = 'paid', paid_at = c.paid_at, payment_reference = v_pay.reference, paid_by = v_pay.accepted_by, updated_at = now()
      from public.store_order_request_items i
     where i.id = cm.store_order_request_item_id and i.request_id = c.request_id and cm.status = 'payable';
  end if;
  return c.id;
end $$;

create or replace function private.issue_platform_data_claim(p_request_id uuid) returns uuid
language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
declare
  v_req public.store_order_requests; v_claim public.commission_claims; v_ship public.store_shipments;
  v_amount numeric(12,2); v_items jsonb; v_gross numeric; v_returned numeric; v_id uuid;
begin
  select * into v_req from public.store_order_requests where id = p_request_id for update;
  if not found then return null; end if;
  select * into v_claim from public.commission_claims where request_id = p_request_id for update;
  if found then return case when v_claim.status = 'paid' then null else v_claim.id end; end if;
  if v_req.commission_rate is null or v_req.commission_rate <= 0 or not private.payment_executed(v_req.payment_status) then return null; end if;
  select * into v_ship from public.store_shipments where request_id = p_request_id;
  if v_ship.id is not null and v_ship.shipping_status in ('returned', 'cancelled') and v_ship.delivery_verified_at is null then return null; end if;

  select coalesce(sum(x.commission), 0),
         coalesce(jsonb_agg(jsonb_build_object('platformOrderNumber', x.platform_order_number, 'productName', x.product_name, 'quantity', x.quantity, 'lineTotal', x.line_total, 'commission', x.commission)
                            order by x.platform_order_number), '[]'::jsonb)
    into v_amount, v_items
    from (select i.platform_order_number, i.product_name, i.quantity, i.line_total,
                 round(greatest(i.line_total - least(i.line_total, coalesce(adj.returned_amount, 0)), 0) * v_req.commission_rate / 100, 2) as commission
            from public.store_order_request_items i
            left join lateral (select sum(case when a.quantity > 0 then least(a.quantity, i.quantity) * i.unit_price else a.amount end) as returned_amount
                                 from public.store_order_item_adjustments a where a.request_item_id = i.id and a.status = 'completed') adj on true
           where i.request_id = p_request_id) x;
  if v_amount is null or v_amount <= 0 then return null; end if;

  select ca.gross, ca.returned into v_gross, v_returned from private.commission_amounts(p_request_id) ca;
  insert into public.commission_claims (request_id, store_id, amount, due_at, basis, basis_detail)
  values (p_request_id, v_req.store_id, v_amount, now() + private.commission_claim_grace(), 'platform_data',
          jsonb_build_object('items', v_items, 'gross', v_gross, 'returned', v_returned, 'trackingNumber', v_req.tracking_number))
  returning id into v_id;
  insert into public.commission_claim_entries (store_id, claim_id, kind, detail) values (v_req.store_id, v_id, 'issued', jsonb_build_object('basis', 'platform_data', 'amount', v_amount));
  perform private.notify_commission_claim_issued(v_id);
  return v_id;
end $$;

create or replace function private.notify_commission_claim_issued(p_claim_id uuid) returns void
language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
declare v_claim public.commission_claims; v_req public.store_order_requests; v_lines jsonb; v_body text; v_payload jsonb; v_user uuid;
begin
  select * into v_claim from public.commission_claims where id = p_claim_id;
  if not found then return; end if;
  select * into v_req from public.store_order_requests where id = v_claim.request_id;
  if v_claim.basis = 'platform_data' then
    v_lines := coalesce(v_claim.basis_detail -> 'items', '[]'::jsonb);
  else
    select coalesce(jsonb_agg(jsonb_build_object('platformOrderNumber', i.platform_order_number,
             'merchantOrderReference', coalesce(i.merchant_order_reference, v_req.store_order_reference), 'productName', i.product_name,
             'quantity', i.quantity, 'rate', c.rate, 'amount', c.amount) order by i.platform_order_number), '[]'::jsonb)
      into v_lines
      from public.commissions c join public.store_order_request_items i on i.id = c.store_order_request_item_id
     where i.request_id = v_req.id and c.status = 'payable';
  end if;
  v_payload := jsonb_build_object('claimId', v_claim.id, 'claimNumber', v_claim.claim_number, 'trackingNumber', v_req.tracking_number, 'amount', v_claim.amount, 'currency', v_claim.currency,
                                  'basis', v_claim.basis, 'dueAt', v_claim.due_at, 'lines', v_lines);
  v_body := 'مطالبة عمولة للطلب ' || v_req.tracking_number || ' — المبلغ المستحق: ' || v_claim.amount || ' جنيه مصري'
            || case v_claim.basis when 'platform_data' then ' (من بيانات المنصة لأن إشعار المتجر الثاني لم يصل)' else '' end
            || ' — يُسدَّد قبل ' || to_char(v_claim.due_at at time zone 'Africa/Cairo', 'YYYY-MM-DD HH24:MI') || ' بتوقيت القاهرة وإلا صار مديونية ويُجمَّد المتجر. تُرسَل مرتين يوميًا حتى السداد.';
  insert into public.notifications (user_id, recipient_role, request_id, store_id, tracking_number, type, title, body, payload)
    values (null, 'platform_admin', v_req.id, v_req.store_id, v_req.tracking_number, 'commission_claim', 'مطالبة عمولة مستحقة', v_body, v_payload) on conflict do nothing;
  for v_user in select user_id from public.store_accounts where store_id = v_req.store_id loop
    insert into public.notifications (user_id, recipient_role, request_id, store_id, tracking_number, type, title, body, payload)
      values (v_user, 'store_admin', v_req.id, v_req.store_id, v_req.tracking_number, 'commission_claim', 'مطالبة عمولة مستحقة', v_body, v_payload) on conflict do nothing;
  end loop;
end $$;

create or replace function private.release_due_commissions() returns integer
language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
declare v_req uuid; v_count integer := 0; v_amount numeric; v_store uuid; v_claim uuid; v_old uuid; v_now timestamptz := now();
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
    if v_claim is not null then
      insert into public.commission_claim_entries (store_id, claim_id, kind, detail) values (v_store, v_claim, 'issued', jsonb_build_object('basis', 'return_window_ended', 'amount', v_amount));
      perform private.notify_commission_claim_issued(v_claim);
      v_count := v_count + 1;
    else
      select id into v_old from public.commission_claims where request_id = v_req;
      perform private.attach_claim_commissions(v_old);
    end if;
  end loop;
  return v_count;
end $$;

create or replace function private.advance_second_notice_chase() returns jsonb language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
declare r public.second_notice_chase; v_received integer := 0; v_void integer := 0; v_overdue integer := 0; v_claim uuid;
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
      v_claim := private.issue_platform_data_claim(r.request_id);
      if v_claim is not null then
        perform private.freeze_store(r.store_id, 'second_notice_missing', r.request_id,
          jsonb_build_object('trackingNumber', r.tracking_number, 'deadlineAt', r.deadline_at, 'remindersSent', r.reminders_sent, 'claimId', v_claim));
      else
        perform private.notify_platform_admin('notice_missing_no_claim', 'طلب بلا إشعار ثانٍ ولا عمولة مستحقة عليه',
          'الطلب ' || coalesce(r.tracking_number, '') || ' لم يصله إشعار المتجر الثاني خلال المهلة، ولا عمولة مستحقة عليه (نسبتها صفر، أو الناقل يقول إن الشحنة لم تصل العميل)، فلم يُجمَّد المتجر ولم تصدر مطالبة. الحالة مفتوحة في «الاختلافات».',
          jsonb_build_object('trackingNumber', r.tracking_number), r.request_id, r.store_id);
      end if;
      v_overdue := v_overdue + 1;
    end if;
  end loop;
  return jsonb_build_object('received', v_received, 'void', v_void, 'overdue', v_overdue);
end $$;

create or replace function public.claim_commission_claim_sends(p_limit integer default 20)
returns jsonb language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $function$
declare c public.commission_claims; v_int public.store_integrations; v_out jsonb := '[]'::jsonb; v_slot text := private.commission_claim_send_slot();
        v_no integer; v_tracking text; v_ref text; v_merchant_order text; v_merchant_invoice text; v_lines jsonb; v_payload jsonb;
begin
  perform private.advance_commission_claims();
  perform set_config('elan.claim_write', 'on', true);
  for c in
    select * from public.commission_claims k
     where k.status in ('issued', 'overdue') and (k.last_slot_key is null or k.last_slot_key < v_slot)
     order by k.issued_at limit greatest(1, least(coalesce(p_limit, 20), 50)) for update skip locked
  loop
    v_no := c.send_count + 1;
    update public.commission_claims set send_count = v_no, last_sent_at = now(), last_slot_key = v_slot, last_send_outcome = null where id = c.id;
    select r.tracking_number, r.store_order_reference, r.merchant_order_number, r.merchant_invoice_number
      into v_tracking, v_ref, v_merchant_order, v_merchant_invoice from public.store_order_requests r where r.id = c.request_id;
    if c.basis = 'platform_data' then
      select coalesce(jsonb_agg(jsonb_build_object('platformOrderNumber', e ->> 'platformOrderNumber', 'merchantOrderReference', v_ref,
               'productName', e ->> 'productName', 'quantity', (e ->> 'quantity')::integer, 'rate', c.rate, 'amount', (e ->> 'commission')::numeric)
               order by e ->> 'platformOrderNumber'), '[]'::jsonb)
        into v_lines from jsonb_array_elements(coalesce(c.basis_detail -> 'items', '[]'::jsonb)) e;
    else
      select coalesce(jsonb_agg(jsonb_build_object('platformOrderNumber', i.platform_order_number, 'merchantOrderReference', coalesce(i.merchant_order_reference, v_ref),
               'productName', i.product_name, 'quantity', i.quantity, 'rate', m.rate, 'amount', m.amount) order by i.platform_order_number), '[]'::jsonb)
        into v_lines
        from public.commissions m join public.store_order_request_items i on i.id = m.store_order_request_item_id
       where i.request_id = c.request_id and m.status in ('payable', 'paid');
    end if;
    v_payload := jsonb_build_object('claimId', c.id, 'claimNumber', c.claim_number, 'trackingNumber', v_tracking,
                                    'merchantOrderNumber', v_merchant_order, 'merchantInvoiceNumber', v_merchant_invoice,
                                    'amount', c.amount, 'currency', c.currency, 'rate', c.rate, 'basis', c.basis, 'status', c.status,
                                    'issuedAt', c.issued_at, 'dueAt', c.due_at, 'lines', v_lines);
    perform private.notify_commission_claim_round(c.id, v_no);
    select * into v_int from public.store_integrations i where i.store_id = c.store_id;
    if not found or v_int.order_endpoint is null or char_length(btrim(v_int.webhook_secret)) < 16 then
      update public.commission_claims set last_send_outcome = 'not_connected' where id = c.id;
    elsif not v_int.enabled then
      update public.commission_claims set last_send_outcome = 'integration_disabled' where id = c.id;
    else
      v_out := v_out || jsonb_build_array(jsonb_build_object('claimId', c.id, 'storeId', c.store_id, 'trackingNumber', v_tracking, 'claimNumber', c.claim_number, 'sendNo', v_no,
                                          'endpoint', v_int.order_endpoint, 'secret', v_int.webhook_secret, 'payload', v_payload));
    end if;
  end loop;
  perform set_config('elan.claim_write', 'off', true);
  return v_out;
end $function$;

create or replace function public.finish_commission_claim_send(p_claim_id uuid, p_send_no integer, p_result jsonb)
returns jsonb language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $function$
declare c public.commission_claims; v_ok boolean; v_kind text;
begin
  select * into c from public.commission_claims where id = p_claim_id for update;
  if not found or c.status = 'paid' or c.send_count <> p_send_no or c.last_send_outcome is not null then return jsonb_build_object('ignored', true); end if;
  v_ok := coalesce(p_result ->> 'outcome', '') = 'responded';
  v_kind := coalesce(p_result ->> 'failureKind', 'network');
  if v_kind not in ('timeout', 'network', 'merchant_error', 'signature_rejected', 'invalid_response') then v_kind := 'network'; end if;
  perform set_config('elan.claim_write', 'on', true);
  update public.commission_claims set last_send_outcome = case when v_ok then 'responded' else v_kind end where id = p_claim_id;
  perform set_config('elan.claim_write', 'off', true);
  return jsonb_build_object('ok', v_ok, 'failureKind', case when v_ok then null else v_kind end);
end $function$;

create or replace function public.platform_attach_payment_evidence(p_store_id uuid, p_storage_path text, p_filename text, p_mime text, p_size integer, p_sha256 text, p_actor uuid)
returns uuid language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
declare v_id uuid;
begin
  if not exists (select 1 from public.stores where id = p_store_id) then raise exception 'Store not found' using errcode = 'P0001'; end if;
  if p_storage_path is null or p_storage_path not like 'payments/' || p_store_id::text || '/%' then raise exception 'Invalid evidence path' using errcode = 'P0001'; end if;
  insert into public.commission_payment_evidence (store_id, storage_path, original_filename, mime_type, file_size, sha256, uploaded_by)
  values (p_store_id, p_storage_path, p_filename, p_mime, p_size, p_sha256, p_actor) returning id into v_id;
  return v_id;
end $$;

create or replace function public.platform_accept_claim_payment(p_store_id uuid, p_claim_ids uuid[], p_amount numeric, p_reference text, p_method text, p_paid_on date, p_evidence_id uuid, p_actor uuid)
returns jsonb language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
declare
  v_ids uuid[]; v_n integer; v_found integer; v_paid integer; v_sum numeric := 0; v_first date; v_ref text := nullif(btrim(coalesce(p_reference, '')), '');
  v_why text; v_ev public.commission_payment_evidence; v_pay public.commission_payments; c public.commission_claims; v_today date := (now() at time zone 'Africa/Cairo')::date;
  v_open boolean; v_lifted integer := 0; v_user uuid; v_status text; v_numbers text; v_reason text;
begin
  if p_actor is null then raise exception 'An actor is required' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.stores where id = p_store_id) then raise exception 'Store not found' using errcode = 'P0001'; end if;
  select coalesce(array_agg(distinct x order by x), '{}') into v_ids from unnest(coalesce(p_claim_ids, '{}'::uuid[])) x where x is not null;
  v_n := coalesce(array_length(v_ids, 1), 0);
  perform 1 from public.commission_claims where id = any (v_ids) and store_id = p_store_id order by id for update;
  select count(*), coalesce(sum(amount), 0), count(*) filter (where status = 'paid'), min((issued_at at time zone 'Africa/Cairo')::date)
    into v_found, v_sum, v_paid, v_first from public.commission_claims where id = any (v_ids) and store_id = p_store_id;

  if v_n = 0 or v_n > 50 or v_found <> v_n then v_why := 'claims_invalid';
  elsif v_paid > 0 then
    -- the same payment repeated (a double click, a retry) is accepted once and answered the same way
    if v_paid = v_n and v_ref is not null and exists (
         select 1 from public.commission_payments pp
          where pp.store_id = p_store_id and lower(btrim(pp.reference)) = lower(v_ref) and pp.amount = p_amount and pp.claim_count = v_n
            and not exists (select 1 from public.commission_claims x where x.id = any (v_ids) and x.payment_id is distinct from pp.id)) then
      return jsonb_build_object('accepted', true, 'duplicate', true, 'storeId', p_store_id);
    end if;
    v_why := 'already_paid';
  elsif p_amount is null or p_amount <> v_sum then v_why := 'amount_mismatch';
  elsif v_ref is null or char_length(v_ref) < 4 or char_length(v_ref) > 160 or v_ref !~ '[[:alnum:]]' then v_why := 'reference_invalid';
  elsif exists (select 1 from public.commission_payments pp where lower(btrim(pp.reference)) = lower(v_ref)) then v_why := 'reference_reused';
  elsif p_method is null or p_method not in ('bank_transfer', 'instapay', 'wallet', 'cash', 'other') then v_why := 'method_invalid';
  elsif p_paid_on is null or p_paid_on > v_today or p_paid_on < v_first then v_why := 'date_invalid';
  else
    select * into v_ev from public.commission_payment_evidence e where e.id = p_evidence_id and e.store_id = p_store_id;
    if not found then v_why := 'evidence_missing';
    elsif exists (select 1 from public.commission_payments pp where pp.evidence_id = v_ev.id) then v_why := 'evidence_reused'; end if;
  end if;

  if v_why is not null then
    insert into public.commission_claim_entries (store_id, claim_id, kind, actor, detail)
    select p_store_id, cc.id, 'payment_rejected', p_actor,
           jsonb_build_object('reason', v_why, 'claimAmount', cc.amount, 'claimsTotal', v_sum, 'amount', p_amount, 'reference', left(v_ref, 160), 'method', p_method, 'paidOn', p_paid_on, 'evidenceId', p_evidence_id)
      from public.commission_claims cc where cc.id = any (v_ids) and cc.store_id = p_store_id;
    if not found then
      insert into public.commission_claim_entries (store_id, claim_id, kind, actor, detail)
      values (p_store_id, null, 'payment_rejected', p_actor, jsonb_build_object('reason', v_why, 'amount', p_amount, 'reference', left(v_ref, 160), 'claimIds', to_jsonb(v_ids)));
    end if;
    return jsonb_build_object('accepted', false, 'reason', v_why, 'storeId', p_store_id);
  end if;

  insert into public.commission_payments (store_id, amount, reference, method, paid_on, evidence_id, claim_count, accepted_by)
  values (p_store_id, p_amount, v_ref, p_method, p_paid_on, v_ev.id, v_n, p_actor) returning * into v_pay;
  perform set_config('elan.claim_write', 'on', true);
  update public.commission_claims set status = 'paid', paid_at = v_pay.accepted_at, payment_id = v_pay.id where id = any (v_ids);
  perform set_config('elan.claim_write', 'off', true);
  update public.commissions cm set status = 'paid', paid_at = v_pay.accepted_at, payment_reference = v_pay.reference, paid_by = p_actor, updated_at = now()
    from public.store_order_request_items i join public.commission_claims cc on cc.request_id = i.request_id
   where i.id = cm.store_order_request_item_id and cc.id = any (v_ids) and cm.status = 'payable';

  for c in select * from public.commission_claims where id = any (v_ids) order by id loop
    v_open := false;
    foreach v_reason in array array['second_notice_missing', 'claim_unpaid'] loop
      if exists (select 1 from public.store_freezes f where f.store_id = c.store_id and f.reason = v_reason and f.request_id = c.request_id and f.lifted_at is null) then
        perform private.lift_store_freeze(c.store_id, v_reason, c.request_id, 'سداد المطالبة ' || c.claim_number || ' بمرجع ' || v_ref);
        v_lifted := v_lifted + 1; v_open := true;
        insert into public.commission_claim_entries (store_id, claim_id, kind, actor, detail) values (c.store_id, c.id, 'freeze_lifted', p_actor, jsonb_build_object('reason', v_reason));
      end if;
    end loop;
    insert into public.commission_claim_entries (store_id, claim_id, kind, actor, detail)
    values (c.store_id, c.id, 'payment_accepted', p_actor, jsonb_build_object('paymentId', v_pay.id, 'amount', c.amount, 'paymentTotal', p_amount, 'reference', v_ref, 'method', p_method, 'paidOn', p_paid_on, 'freezeLifted', v_open));
  end loop;
  select string_agg(claim_number, '، ' order by claim_number) into v_numbers from public.commission_claims where id = any (v_ids);
  insert into public.platform_audit_log (actor_id, action, target_type, target_id, details)
  values (p_actor, 'commission_claims_paid', 'commission_payment', v_pay.id,
          jsonb_build_object('store_id', p_store_id, 'claims', v_numbers, 'amount', p_amount, 'payment_reference', v_ref, 'freezes_lifted', v_lifted));
  select status into v_status from public.stores where id = p_store_id;
  for v_user in select sa.user_id from public.store_accounts sa where sa.store_id = p_store_id loop
    insert into public.notifications (user_id, recipient_role, store_id, type, title, body, payload)
    values (v_user, 'store_admin', p_store_id, 'commission_claim_paid', 'تم تسجيل سداد المطالبة',
            'سُجّل سداد ' || case when v_n = 1 then 'المطالبة ' else 'المطالبات ' end || v_numbers || ' بمبلغ ' || p_amount || ' جنيه.' || case when v_lifted > 0 then ' وفُكّ التجميد الناتج عنها إن لم يبقَ سبب آخر له.' else '' end,
            jsonb_build_object('paymentId', v_pay.id, 'claims', v_numbers, 'freezesLifted', v_lifted));
  end loop;
  return jsonb_build_object('accepted', true, 'duplicate', false, 'paymentId', v_pay.id, 'storeId', p_store_id, 'claims', v_n, 'freezesLifted', v_lifted, 'storeStatus', v_status);
end $$;

alter table public.carrier_notice_log drop constraint carrier_notice_log_outcome_check;
alter table public.carrier_notice_log add constraint carrier_notice_log_outcome_check
  check (outcome = any (array['test_received', 'unmatched_reference', 'waybill_conflict', 'applied', 'ignored_out_of_order', 'state_rejected', 'logged_only', 'return_proven', 'return_not_applied']));

create or replace function private.apply_carrier_return(p_request_id uuid, p_ref text, p_at timestamptz) returns text
language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
declare
  v_req public.store_order_requests; v_ship public.store_shipments; v_claim public.commission_claims; v_days integer; v_deadline timestamptz;
  v_name text; v_item record; v_left integer; v_n integer := 0; v_total numeric := 0; v_why text;
begin
  select * into v_req from public.store_order_requests where id = p_request_id for update;
  select * into v_ship from public.store_shipments where request_id = p_request_id;
  select name, return_window_days into v_name, v_days from public.stores where id = v_req.store_id;
  select * into v_claim from public.commission_claims where request_id = p_request_id for update;
  v_deadline := case when v_ship.delivered_at is not null and v_days is not null then v_ship.delivered_at + make_interval(days => v_days) end;

  if v_claim.id is not null or (v_deadline is not null and p_at > v_deadline) then
    v_why := case when v_claim.id is not null then 'after_claim' else 'outside_window' end;
    if v_claim.id is not null then
      insert into public.commission_claim_entries (store_id, claim_id, kind, detail) values (v_claim.store_id, v_claim.id, 'late_return', jsonb_build_object('reference', p_ref, 'occurredAt', p_at, 'why', v_why));
    end if;
    perform private.notify_platform_admin('claim_return_late', 'شركة الشحن أبلغت بإرجاع شحنة بعد صدور المطالبة أو انتهاء المهلة',
      'أبلغت شركة الشحن بإرجاع شحنة الطلب ' || coalesce(v_req.tracking_number, '') || ' (' || coalesce(v_name, '') || ') ' ||
      case v_why when 'after_claim' then 'بعد أن صدرت المطالبة، فبقيت بمبلغها ولم يُخصم شيء.' else 'بعد انتهاء مهلة الإرجاع، فلم يُخصم شيء.' end,
      jsonb_build_object('trackingNumber', v_req.tracking_number, 'why', v_why, 'reference', p_ref), p_request_id, v_req.store_id);
    return v_why;
  end if;

  for v_item in select i.id, i.quantity, i.unit_price from public.store_order_request_items i where i.request_id = p_request_id loop
    select v_item.quantity - coalesce(sum(a.quantity), 0) into v_left from public.store_order_item_adjustments a where a.request_item_id = v_item.id and a.status = 'completed' and a.quantity > 0;
    if v_left > 0 then
      insert into public.store_order_item_adjustments (request_id, request_item_id, adjustment_type, status, quantity, amount, currency, reason, external_reference, processed_at)
      values (p_request_id, v_item.id, 'return', 'completed', v_left, v_left * v_item.unit_price, 'EGP', 'carrier_return', left(p_ref, 160), now());
      v_n := v_n + 1; v_total := v_total + v_left * v_item.unit_price;
    end if;
  end loop;
  if v_n = 0 then return 'already_applied'; end if;
  perform private.notify_platform_admin('commission_return_deducted', 'خُصمت عمولة شحنة أبلغ الناقل بإرجاعها',
    'أبلغت شركة الشحن بإرجاع شحنة الطلب ' || coalesce(v_req.tracking_number, '') || ' (' || coalesce(v_name, '') || ') كاملةً، فاعتُبرت منتجاتها مرتجعة بقيمة ' || v_total || ' جنيه وخُصمت عمولتها تلقائيًا.',
    jsonb_build_object('trackingNumber', v_req.tracking_number, 'returnedValue', v_total, 'reference', p_ref), p_request_id, v_req.store_id);
  return 'applied';
end $$;

do $patch$
declare
  v_def text := pg_get_functiondef('public.record_carrier_event(uuid, jsonb)'::regprocedure);
  v_a1 constant text := $a$  elsif v_cur.id is not null and not private.can_shipping_transition(v_cur.shipping_status, v_status)
$a$;
  v_a2 constant text := $a$'applied', v_out = 'applied'$a$;
  v_branch constant text := $a$  elsif v_status = 'returned' and v_cur.id is not null and v_cur.shipping_status = 'delivered' and v_cur.delivery_verified_at is not null then
    -- The carrier says the parcel it delivered came back (the order's own waybill: a whole parcel, never a part of one). The shipment stays "delivered" (the sale was proven);
    -- every line becomes a completed return and the commissions recalculate, unless the claim already exists or the window is over (then nothing changes and the admin is told).
    v_out := case when private.apply_carrier_return(v_req.id, 'carrier:' || v_ch.id::text || ':' || v_key, v_at) in ('applied', 'already_applied') then 'return_proven' else 'return_not_applied' end;
$a$;
begin
  if (length(v_def) - length(replace(v_def, v_a1, ''))) <> length(v_a1) then raise exception 'record_carrier_event: the transition branch was not found exactly once'; end if;
  if (length(v_def) - length(replace(v_def, v_a2, ''))) <> length(v_a2) then raise exception 'record_carrier_event: the result line was not found exactly once'; end if;
  if position($a$v_status = 'returned' and v_cur.id is not null$a$ in v_def) > 0 then raise exception 'record_carrier_event: already patched'; end if;
  v_def := replace(v_def, v_a1, v_branch || v_a1);
  v_def := replace(v_def, v_a2, $a$'applied', v_out in ('applied', 'return_proven')$a$);
  execute v_def;
end $patch$;

revoke all on function private.claim_fill(), private.attach_claim_commissions(uuid), private.issue_platform_data_claim(uuid), private.apply_carrier_return(uuid, text, timestamptz) from public, anon, authenticated;
revoke all on function public.claim_commission_claim_sends(integer), public.finish_commission_claim_send(uuid, integer, jsonb),
  public.platform_attach_payment_evidence(uuid, text, text, text, integer, text, uuid),
  public.platform_accept_claim_payment(uuid, uuid[], numeric, text, text, date, uuid, uuid) from public, anon, authenticated;
grant execute on function public.claim_commission_claim_sends(integer), public.finish_commission_claim_send(uuid, integer, jsonb),
  public.platform_attach_payment_evidence(uuid, text, text, text, integer, text, uuid),
  public.platform_accept_claim_payment(uuid, uuid[], numeric, text, text, date, uuid, uuid) to service_role;
