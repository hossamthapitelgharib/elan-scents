-- Stage 3 (a) of docs/purchase-flow-correction-plan.ar.md (steps 8 and 9 of docs/purchase-flow-final.ar.md): matching opens discrepancies, and the admin
-- closes one only with an entry the DATABASE accepts, because it finds the matching evidence in its own records.
--   * four new kinds: notice_mismatch (the merchant's notice differs from the platform's), merchant_numbers_missing (no order or invoice number),
--     notice_missing (the notice never came; opened by stage 3 (b)), payment_amount_mismatch (the provider confirmed less than the products cost);
--   * order_discrepancy_entries: every closing attempt (accepted or rejected) with who, the reason type, the treatment, the explanation and the reference;
--     append-only. A discrepancy is closed only by close_order_discrepancy(), never by a plain update;
--   * the evidence each kind needs (docs/purchase-flow-correction-plan.ar.md section 4), checked against the database's own records. Kinds whose evidence
--     would be a provider's refund notice have NO rule yet: no Paymob or Kashier refund notice has been verified (the HMAC of Paymob does not cover the refund
--     fields, Kashier documents no refund payload), so such a discrepancy stays open until a verified refund notice exists. It is never closed on someone's word.
--   * no commission becomes payable for an order with an open discrepancy (a claim is never issued on it).
-- Nothing lives in these tables yet (checked on the live database): no discrepancy exists, so no state changes.

-- ---------------------------------------------------------------------------------------------------------------------
-- 1. Kinds
-- ---------------------------------------------------------------------------------------------------------------------
alter table public.order_discrepancies drop constraint if exists order_discrepancies_kind_check;
alter table public.order_discrepancies add constraint order_discrepancies_kind_check check (kind in (
  'payment_after_cancel', 'payment_without_approval', 'payment_after_cod', 'cod_after_payment', 'cod_after_cancel', 'double_payment', 'payment_currency',
  'carrier_after_cancel', 'carrier_unpaid', 'carrier_waybill_conflict', 'cod_amount_missing', 'cod_amount_mismatch', 'delivery_unconfirmed',
  'notice_mismatch', 'merchant_numbers_missing', 'notice_missing', 'payment_amount_mismatch'));

create or replace function private.open_discrepancy(p_request_id uuid, p_kind text, p_source text, p_detail jsonb)
returns uuid language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $function$
declare v_req public.store_order_requests; v_id uuid; v_what text;
begin
  select * into v_req from public.store_order_requests where id = p_request_id;
  if not found then return null; end if;
  insert into public.order_discrepancies (request_id, store_id, kind, source_ref, detail)
  values (v_req.id, v_req.store_id, p_kind, p_source, coalesce(p_detail, '{}'::jsonb))
  on conflict (source_ref) do nothing returning id into v_id;
  if v_id is null then return null; end if;
  v_what := case p_kind
    when 'payment_after_cancel' then 'وصل تأكيد دفع من قناة المتجر بعد أن أُلغي الطلب'
    when 'payment_without_approval' then 'وصل تأكيد دفع لطلب لم يوافق عليه المتجر'
    when 'payment_after_cod' then 'وصل تأكيد دفع إلكتروني لطلب اختار عميله الدفع عند الاستلام'
    when 'cod_after_payment' then 'أبلغ المتجر باختيار الدفع عند الاستلام لطلب مدفوع إلكترونيًا'
    when 'cod_after_cancel' then 'أبلغ المتجر باختيار الدفع عند الاستلام لطلب أُلغي'
    when 'payment_currency' then 'وصل تأكيد دفع بعملة غير الجنيه المصري'
    when 'carrier_after_cancel' then 'وصل إشعار من شركة الشحن لطلب أُلغي'
    when 'carrier_unpaid' then 'وصل إشعار من شركة الشحن لطلب لم يُدفع ولم يُختر دفعه عند الاستلام'
    when 'carrier_waybill_conflict' then 'بوليصة الشحن في إشعار الناقل تخالف البوليصة المسجّلة للطلب'
    when 'cod_amount_missing' then 'سلّمت شركة الشحن طلبًا دفعه عند الاستلام دون ذكر المبلغ المحصَّل'
    when 'cod_amount_mismatch' then 'المبلغ الذي حصّلته شركة الشحن يخالف مبلغ الطلب'
    when 'delivery_unconfirmed' then 'أبلغت شركة الشحن بالتسليم دون تأكيده (لم يثبت البيع بعد)'
    when 'notice_mismatch' then 'إشعار المتجر الثاني لا يطابق إشعار المنصة'
    when 'merchant_numbers_missing' then 'إشعار المتجر ينقصه رقم الطلب أو رقم الفاتورة'
    when 'notice_missing' then 'انتهت مهلة إشعار المتجر الثاني ولم يصل'
    when 'payment_amount_mismatch' then 'المبلغ الذي أكّده مزود الدفع أقل من سعر المنتجات'
    else 'وصل تأكيد دفع ثانٍ لطلب مدفوع' end;
  perform private.notify_platform_admin('order_discrepancy', 'حالة اختلاف جديدة: ' || v_req.tracking_number,
    v_what || case
      when p_kind in ('delivery_unconfirmed', 'cod_amount_missing', 'cod_amount_mismatch')
        then '. سُجّلت حالة الشحن كما أبلغت بها الشركة، والاختلاف مفتوح حتى يُغلق بدليل.'
      when p_kind in ('notice_mismatch', 'merchant_numbers_missing', 'notice_missing', 'payment_amount_mismatch')
        then '. لا تسوية ولا مطالبة لهذا الطلب، والحالة مفتوحة حتى تُغلق بدليل.'
      else '. الطلب لم يتغيّر، والحالة مفتوحة حتى تُغلق بدليل.' end,
    jsonb_build_object('trackingNumber', v_req.tracking_number, 'kind', p_kind, 'discrepancyId', v_id), v_req.id, v_req.store_id);
  return v_id;
end; $function$;

-- ---------------------------------------------------------------------------------------------------------------------
-- 2. A mismatched merchant notice opens its discrepancies (the notice function itself is not touched)
-- ---------------------------------------------------------------------------------------------------------------------
create or replace function private.notice_opens_discrepancy()
returns trigger language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
declare v_numbers jsonb; v_other jsonb;
begin
  if new.match_status is distinct from 'mismatched' then return new; end if;
  select coalesce(jsonb_agg(f) filter (where f in ('merchantOrderNumber', 'merchantInvoiceNumber')), '[]'::jsonb),
         coalesce(jsonb_agg(f) filter (where f not in ('merchantOrderNumber', 'merchantInvoiceNumber')), '[]'::jsonb)
    into v_numbers, v_other
    from jsonb_array_elements_text(coalesce(new.mismatch_fields, '[]'::jsonb)) f;
  if jsonb_array_length(v_other) > 0 then
    perform private.open_discrepancy(new.request_id, 'notice_mismatch', 'notice:' || new.id::text || ':content',
      jsonb_build_object('notificationId', new.id, 'eventType', new.event_type, 'fields', v_other));
  end if;
  if jsonb_array_length(v_numbers) > 0 then
    perform private.open_discrepancy(new.request_id, 'merchant_numbers_missing', 'notice:' || new.id::text || ':numbers',
      jsonb_build_object('notificationId', new.id, 'eventType', new.event_type, 'fields', v_numbers));
  end if;
  return new;
end; $$;
drop trigger if exists store_notice_opens_discrepancy on public.store_order_notifications;
create trigger store_notice_opens_discrepancy after insert on public.store_order_notifications
  for each row execute function private.notice_opens_discrepancy();

-- The provider confirmed LESS than the products cost: the platform records what the provider stated and opens the case (more than the products is the
-- merchant's shipping and is compared with the merchant's notice instead).
create or replace function private.payment_amount_check()
returns trigger language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
begin
  if new.payment_status = 'paid' and old.payment_status is distinct from 'paid' and new.payable_amount is not null and new.payable_amount < new.subtotal then
    perform private.open_discrepancy(new.id, 'payment_amount_mismatch', 'payment-amount:' || new.id::text,
      jsonb_build_object('paid', new.payable_amount, 'subtotal', new.subtotal, 'provider', new.payment_provider, 'paymentReference', new.payment_reference));
  end if;
  return new;
end; $$;
drop trigger if exists store_order_payment_amount_check on public.store_order_requests;
create trigger store_order_payment_amount_check after update of payment_status on public.store_order_requests
  for each row when (new.payment_status = 'paid' and old.payment_status is distinct from 'paid') execute function private.payment_amount_check();

-- ---------------------------------------------------------------------------------------------------------------------
-- 3. The log of every closing attempt (append-only) and the evidence rules
-- ---------------------------------------------------------------------------------------------------------------------
create table if not exists public.order_discrepancy_entries (
  id uuid primary key default gen_random_uuid(),
  discrepancy_id uuid not null references public.order_discrepancies(id),
  request_id uuid not null references public.store_order_requests(id),
  actor uuid not null,
  reason_type text not null check (reason_type in ('corrected_notice', 'notice_arrived', 'numbers_completed', 'carrier_confirmed', 'carrier_returned', 'payment_recorded')),
  treatment text not null check (char_length(treatment) between 3 and 200),
  note text not null check (char_length(note) between 10 and 2000),
  reference text not null check (char_length(reference) between 1 and 160),
  outcome text not null check (outcome in ('accepted', 'rejected')),
  rejection text check (rejection is null or char_length(rejection) <= 300),
  evidence jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists order_discrepancy_entries_case_idx on public.order_discrepancy_entries(discrepancy_id, created_at);
comment on table public.order_discrepancy_entries is 'Every attempt of the admin to close a discrepancy: who, the reason type, the treatment, the explanation, the reference, and whether the database accepted it (it accepts only with the evidence in its own records). Append-only. Server-only.';
create or replace trigger order_discrepancy_entries_append_only before update or delete on public.order_discrepancy_entries
  for each row execute function private.forbid_change();
alter table public.order_discrepancy_entries enable row level security;
revoke all on public.order_discrepancy_entries from anon, authenticated;
grant select, insert on public.order_discrepancy_entries to service_role;
-- The role Supabase grants everything to by default gets no way to rewrite or empty the log (the trigger stops UPDATE and DELETE rows; TRUNCATE needs the grant gone).
revoke update, delete, truncate on public.order_discrepancy_entries from service_role;

-- A discrepancy changes status only through close_order_discrepancy(); once closed it never changes, and what it recorded is never rewritten.
create or replace function private.discrepancy_guard()
returns trigger language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
begin
  if old.status = 'closed' then raise exception 'A closed discrepancy never changes' using errcode = 'P0001'; end if;
  if new.status = 'closed' and coalesce(current_setting('elan.discrepancy_close', true), '') <> 'on' then
    raise exception 'A discrepancy is closed only by close_order_discrepancy' using errcode = 'P0001';
  end if;
  if (new.request_id, new.store_id, new.kind, new.source_ref, new.detail, new.opened_at) is distinct from (old.request_id, old.store_id, old.kind, old.source_ref, old.detail, old.opened_at) then
    raise exception 'A discrepancy keeps what it recorded' using errcode = 'P0001';
  end if;
  return new;
end; $$;
drop trigger if exists order_discrepancies_guard on public.order_discrepancies;
create trigger order_discrepancies_guard before update on public.order_discrepancies for each row execute function private.discrepancy_guard();

-- The type of evidence a kind asks for (null: no rule yet).
create or replace function private.discrepancy_evidence_type(p_kind text)
returns text language sql immutable set search_path to 'pg_temp' as $$
  select case p_kind
    when 'notice_mismatch' then 'corrected_notice'
    when 'merchant_numbers_missing' then 'numbers_completed'
    when 'notice_missing' then 'notice_arrived'
    when 'carrier_waybill_conflict' then 'carrier_confirmed'
    when 'delivery_unconfirmed' then 'carrier_confirmed'
    when 'cod_amount_missing' then 'carrier_confirmed'
    when 'cod_amount_mismatch' then 'carrier_confirmed'
    when 'carrier_after_cancel' then 'carrier_returned'
    when 'carrier_unpaid' then 'payment_recorded'
    else null end;
$$;

-- What the database finds in its OWN records for a discrepancy (null: nothing). Only records that arrived AFTER the discrepancy was opened count, and none of them
-- is the merchant's word alone about money or delivery.
create or replace function private.discrepancy_evidence(d public.order_discrepancies)
returns jsonb language plpgsql stable security definer set search_path to 'public', 'private', 'pg_temp' as $$
declare r public.store_order_requests; s public.store_shipments; v_id uuid;
begin
  select * into r from public.store_order_requests where id = d.request_id;
  select * into s from public.store_shipments where request_id = d.request_id;
  if d.kind = 'notice_mismatch' then
    select n.id into v_id from public.store_order_notifications n
     where n.request_id = d.request_id and n.event_type = 'store_completed' and n.match_status = 'matched' and n.received_at > d.opened_at
     order by n.received_at desc limit 1;
    if v_id is not null then return jsonb_build_object('notificationId', v_id); end if;
  elsif d.kind = 'merchant_numbers_missing' then
    if r.merchant_order_number is not null and r.merchant_invoice_number is not null then
      return jsonb_build_object('merchantOrderNumber', r.merchant_order_number, 'merchantInvoiceNumber', r.merchant_invoice_number);
    end if;
  elsif d.kind = 'notice_missing' then
    select n.id into v_id from public.store_order_notifications n
     where n.request_id = d.request_id and n.event_type = 'store_completed' and n.received_at > d.opened_at order by n.received_at desc limit 1;
    if v_id is not null then return jsonb_build_object('notificationId', v_id); end if;
  elsif d.kind = 'carrier_waybill_conflict' then
    if nullif(btrim(coalesce(s.tracking_code, '')), '') is not null then
      select l.id into v_id from public.carrier_notice_log l
       where l.request_id = d.request_id and l.outcome = 'applied' and l.waybill = s.tracking_code and l.received_at > d.opened_at order by l.received_at desc limit 1;
      if v_id is not null then return jsonb_build_object('carrierNoticeId', v_id, 'waybill', s.tracking_code); end if;
    end if;
  elsif d.kind = 'delivery_unconfirmed' then
    if s.delivery_verified_at is not null then return jsonb_build_object('deliveryVerifiedAt', s.delivery_verified_at, 'source', s.delivery_verification_source); end if;
  elsif d.kind in ('cod_amount_missing', 'cod_amount_mismatch') then
    select l.id into v_id from public.carrier_notice_log l
     where l.request_id = d.request_id and l.status = 'delivered' and l.outcome in ('applied', 'ignored_out_of_order') and l.cod_amount is not null
       and l.cod_amount = r.payable_amount and l.received_at > d.opened_at order by l.received_at desc limit 1;
    if v_id is not null then return jsonb_build_object('carrierNoticeId', v_id, 'collected', r.payable_amount); end if;
  elsif d.kind = 'carrier_after_cancel' then
    select l.id into v_id from public.carrier_notice_log l
     where l.request_id = d.request_id and l.status in ('returned', 'cancelled') and l.received_at > d.opened_at order by l.received_at desc limit 1;
    if v_id is not null then return jsonb_build_object('carrierNoticeId', v_id); end if;
  elsif d.kind = 'carrier_unpaid' then
    if private.payment_executed(r.payment_status) then return jsonb_build_object('paymentStatus', r.payment_status); end if;
  end if;
  return null;
end; $$;

create or replace function public.close_order_discrepancy(p_id uuid, p_reason_type text, p_treatment text, p_note text, p_reference text, p_actor uuid)
returns jsonb language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
declare
  d public.order_discrepancies;
  v_type text := nullif(btrim(coalesce(p_reason_type, '')), '');
  v_treat text := btrim(coalesce(p_treatment, ''));
  v_note text := btrim(coalesce(p_note, ''));
  v_ref text := btrim(coalesce(p_reference, ''));
  v_expected text; v_ev jsonb; v_why text; v_ok boolean; v_entry uuid;
begin
  if p_id is null then raise exception 'Discrepancy not found' using errcode = 'P0001'; end if;
  select * into d from public.order_discrepancies where id = p_id for update;
  if not found then raise exception 'Discrepancy not found' using errcode = 'P0001'; end if;
  if d.status = 'closed' then raise exception 'Discrepancy is already closed' using errcode = 'P0001'; end if;
  if p_actor is null then raise exception 'An actor is required' using errcode = 'P0001'; end if;
  if v_type is null or v_type not in ('corrected_notice', 'notice_arrived', 'numbers_completed', 'carrier_confirmed', 'carrier_returned', 'payment_recorded') then
    raise exception 'Invalid reason type' using errcode = 'P0001'; end if;
  if char_length(v_treat) not between 3 and 200 then raise exception 'Invalid treatment' using errcode = 'P0001'; end if;
  if char_length(v_note) not between 10 and 2000 then raise exception 'Invalid note' using errcode = 'P0001'; end if;
  if char_length(v_ref) not between 1 and 160 then raise exception 'Invalid reference' using errcode = 'P0001'; end if;

  v_expected := private.discrepancy_evidence_type(d.kind);
  if v_expected is null then
    v_why := 'No evidence rule is defined for this kind of discrepancy yet';
  elsif v_type <> v_expected then
    v_why := 'This kind of discrepancy is closed only by evidence of type ' || v_expected;
  else
    v_ev := private.discrepancy_evidence(d);
    if v_ev is null then v_why := 'The database holds no evidence of that type for this order'; end if;
  end if;
  v_ok := v_why is null;

  insert into public.order_discrepancy_entries (discrepancy_id, request_id, actor, reason_type, treatment, note, reference, outcome, rejection, evidence)
  values (d.id, d.request_id, p_actor, v_type, v_treat, v_note, v_ref, case when v_ok then 'accepted' else 'rejected' end, v_why, coalesce(v_ev, '{}'::jsonb))
  returning id into v_entry;
  if v_ok then
    perform set_config('elan.discrepancy_close', 'on', true);
    update public.order_discrepancies set status = 'closed', closed_at = now(),
           closure = jsonb_build_object('entryId', v_entry, 'reasonType', v_type, 'actor', p_actor, 'evidence', v_ev)
     where id = d.id;
    perform set_config('elan.discrepancy_close', 'off', true);
  end if;
  return jsonb_build_object('accepted', v_ok, 'discrepancyId', d.id, 'entryId', v_entry, 'reason', v_why, 'evidence', coalesce(v_ev, '{}'::jsonb));
end; $$;

revoke all on function public.close_order_discrepancy(uuid, text, text, text, text, uuid), private.discrepancy_evidence(public.order_discrepancies),
  private.discrepancy_evidence_type(text), private.notice_opens_discrepancy(), private.payment_amount_check(), private.discrepancy_guard() from public, anon, authenticated;
grant execute on function public.close_order_discrepancy(uuid, text, text, text, text, uuid) to service_role;

-- ---------------------------------------------------------------------------------------------------------------------
-- 4. No claim for an order with an open discrepancy: a commission does not become payable (the daily release skips it; a direct change is refused)
-- ---------------------------------------------------------------------------------------------------------------------
create or replace function private.order_has_open_discrepancy(p_request uuid)
returns boolean language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select exists (select 1 from public.order_discrepancies d where d.request_id = p_request and d.status = 'open');
$$;
revoke all on function private.order_has_open_discrepancy(uuid) from public, anon, authenticated;

create or replace function private.commission_open_discrepancy_guard()
returns trigger language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
declare v_request uuid;
begin
  if new.status = 'payable' and old.status is distinct from 'payable' and new.store_order_request_item_id is not null then
    select i.request_id into v_request from public.store_order_request_items i where i.id = new.store_order_request_item_id;
    if v_request is not null and private.order_has_open_discrepancy(v_request) then
      raise exception 'Order has an open discrepancy' using errcode = 'P0001';
    end if;
  end if;
  return new;
end; $$;
drop trigger if exists commissions_open_discrepancy_guard on public.commissions;
create trigger commissions_open_discrepancy_guard before update of status on public.commissions
  for each row execute function private.commission_open_discrepancy_guard();
revoke all on function private.commission_open_discrepancy_guard() from public, anon, authenticated;

create or replace function private.release_due_commissions()
returns integer language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $function$
declare v_id uuid; v_count integer := 0;
begin
  for v_id in select c.id from public.commissions c where c.status = 'pending' and c.return_deadline_at is not null
    and c.return_deadline_at <= now() and c.amount > 0
    and not exists (select 1 from public.store_order_request_items i join public.order_discrepancies d on d.request_id = i.request_id and d.status = 'open'
                     where i.id = c.store_order_request_item_id)
    order by c.return_deadline_at, c.id for update skip locked loop
    update public.commissions set status = 'payable', updated_at = now() where id = v_id and status = 'pending' and return_deadline_at <= now() and amount > 0;
    if found then perform private.notify_commission_claim(v_id); v_count := v_count + 1; end if;
  end loop;
  return v_count;
end; $function$;
