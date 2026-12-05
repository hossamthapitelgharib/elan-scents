-- Rollback of 20261204194517_stage3_discrepancy_closure: back to «a discrepancy is closed by anyone who updates it, and a commission is released whatever is open».
-- WARNING: dropping order_discrepancy_entries erases the log of closing attempts (it cannot be rebuilt). Closed discrepancies keep status 'closed' and their closure json.
-- Cases of the four new kinds that already exist are NOT deleted (the table has a delete guard): the old kind check comes back as NOT VALID, so they stay as they are and no new one can be added.
drop trigger if exists commissions_open_discrepancy_guard on public.commissions;
drop function if exists private.commission_open_discrepancy_guard();
drop function if exists private.order_has_open_discrepancy(uuid);

create or replace function private.release_due_commissions()
returns integer language plpgsql security definer set search_path to 'public','private','pg_temp' as $function$
declare v_id uuid; v_count integer:=0;
begin
  for v_id in select c.id from public.commissions c where c.status='pending' and c.return_deadline_at is not null
    and c.return_deadline_at<=now() and c.amount>0 order by c.return_deadline_at,c.id for update skip locked loop
    update public.commissions set status='payable',updated_at=now() where id=v_id and status='pending' and return_deadline_at<=now() and amount>0;
    if found then perform private.notify_commission_claim(v_id); v_count:=v_count+1; end if;
  end loop;
  return v_count;
end;$function$;

drop trigger if exists order_discrepancies_guard on public.order_discrepancies;
drop function if exists private.discrepancy_guard();
drop trigger if exists store_notice_opens_discrepancy on public.store_order_notifications;
drop function if exists private.notice_opens_discrepancy();
drop trigger if exists store_order_payment_amount_check on public.store_order_requests;
drop function if exists private.payment_amount_check();
drop function if exists public.close_order_discrepancy(uuid, text, text, text, text, uuid);
drop function if exists private.discrepancy_evidence(public.order_discrepancies);
drop function if exists private.discrepancy_evidence_type(text);
drop table if exists public.order_discrepancy_entries;

create or replace function private.open_discrepancy(p_request_id uuid, p_kind text, p_source text, p_detail jsonb)
returns uuid language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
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
    else 'وصل تأكيد دفع ثانٍ لطلب مدفوع' end;
  perform private.notify_platform_admin('order_discrepancy', 'حالة اختلاف جديدة: ' || v_req.tracking_number,
    v_what || case when p_kind in ('delivery_unconfirmed', 'cod_amount_missing', 'cod_amount_mismatch')
                   then '. سُجّلت حالة الشحن كما أبلغت بها الشركة، والاختلاف مفتوح حتى يُغلق بدليل.'
                   else '. الطلب لم يتغيّر، والحالة مفتوحة حتى تُغلق بدليل.' end,
    jsonb_build_object('trackingNumber', v_req.tracking_number, 'kind', p_kind, 'discrepancyId', v_id), v_req.id, v_req.store_id);
  return v_id;
end; $$;

alter table public.order_discrepancies drop constraint if exists order_discrepancies_kind_check;
alter table public.order_discrepancies add constraint order_discrepancies_kind_check check (kind in (
  'payment_after_cancel', 'payment_without_approval', 'payment_after_cod', 'cod_after_payment', 'cod_after_cancel', 'double_payment', 'payment_currency',
  'carrier_after_cancel', 'carrier_unpaid', 'carrier_waybill_conflict', 'cod_amount_missing', 'cod_amount_mismatch', 'delivery_unconfirmed')) not valid;
-- NOT VALID: rows of the four new kinds that already exist stay as they are and are not re-checked; no new row of those kinds can be added. Review them by hand before validating.
