-- التراجع عن 20261211130641_stage4_commission_claims: يعيد الدوال الست إلى تعريفاتها الحية قبل الترحيل ويحذف سجل المطالبات.
-- تنبيه: سطور العمولة التي صارت «payable» بسبب مطالبة تبقى كما هي، وتضيع مطالباتها (الجدول يُحذف).

drop table if exists public.commission_claims;
drop index if exists public.notifications_commission_claim_issued_dedupe_idx;

CREATE OR REPLACE FUNCTION private.commission_open_discrepancy_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
declare v_request uuid;
begin
  if new.status = 'payable' and old.status is distinct from 'payable' and new.store_order_request_item_id is not null then
    select i.request_id into v_request from public.store_order_request_items i where i.id = new.store_order_request_item_id;
    if v_request is not null and private.order_has_open_discrepancy(v_request) then
      raise exception 'Order has an open discrepancy' using errcode = 'P0001';
    end if;
  end if;
  return new;
end; $function$;

CREATE OR REPLACE FUNCTION private.recalculate_request_item_commission(p_request_item_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
declare v_line numeric; v_rate numeric(5,2); v_returned numeric;
begin
  select i.line_total,c.rate into v_line,v_rate from public.store_order_request_items i
    join public.commissions c on c.store_order_request_item_id=i.id
    where i.id=p_request_item_id and c.status in ('pending','payable');
  if not found then return; end if;
  select least(v_line,coalesce(sum(case when a.quantity>0 then least(a.quantity,i.quantity)*i.unit_price else a.amount end),0))
    into v_returned from public.store_order_request_items i
    left join public.store_order_item_adjustments a on a.request_item_id=i.id and a.status='completed'
    where i.id=p_request_item_id;
  update public.commissions set amount=round(greatest(v_line-coalesce(v_returned,0),0)*v_rate/100,2),updated_at=now()
    where store_order_request_item_id=p_request_item_id and status in ('pending','payable');
end;$function$;

CREATE OR REPLACE FUNCTION private.notify_commission_claim(p_commission_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
declare v_comm public.commissions; v_item public.store_order_request_items; v_request public.store_order_requests; v_reference text; v_body text; v_payload jsonb; v_user uuid;
begin
  select * into v_comm from public.commissions where id=p_commission_id;
  if not found or v_comm.store_order_request_item_id is null then return; end if;
  select * into v_item from public.store_order_request_items where id=v_comm.store_order_request_item_id;
  select * into v_request from public.store_order_requests where id=v_item.request_id;
  v_reference:=coalesce(v_item.merchant_order_reference,v_request.store_order_reference,'مرجع التاجر غير متوفر');
  v_payload:=jsonb_build_object('commissionId',v_comm.id,'trackingNumber',v_request.tracking_number,
    'platformOrderNumber',v_item.platform_order_number,'merchantOrderReference',v_reference,'productName',v_item.product_name,
    'quantity',v_item.quantity,'rate',v_comm.rate,'amount',v_comm.amount,'currency',v_item.currency,'returnDeadlineAt',v_comm.return_deadline_at);
  v_body:='مطالبة عمولة مستحقة للطلب '||v_request.tracking_number||' — مرجع التاجر: '||v_reference||' — البند: '||v_item.platform_order_number
    ||' — المنتج: '||v_item.product_name||' — العمولة: '||v_comm.amount||' '||v_item.currency||' ('||v_comm.rate||'%).';
  insert into public.notifications(user_id,recipient_role,request_id,store_id,tracking_number,type,title,body,payload)
    values(null,'platform_admin',v_request.id,v_request.store_id,v_request.tracking_number,'commission_claim','مطالبة عمولة مستحقة',v_body,v_payload) on conflict do nothing;
  for v_user in select user_id from public.store_accounts where store_id=v_request.store_id loop
    insert into public.notifications(user_id,recipient_role,request_id,store_id,tracking_number,type,title,body,payload)
      values(v_user,'store_admin',v_request.id,v_request.store_id,v_request.tracking_number,'commission_claim','مطالبة عمولة مستحقة',v_body,v_payload) on conflict do nothing;
  end loop;
end;$function$;
revoke all on function private.notify_commission_claim(uuid) from public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.release_due_commissions()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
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

CREATE OR REPLACE FUNCTION private.set_verified_delivery_commission_deadlines()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
begin
  if new.delivery_verified_at is not null and old.delivery_verified_at is null then
    update public.commissions c set return_deadline_at=new.delivered_at+make_interval(days=>c.return_window_days),updated_at=now()
    from public.store_order_request_items i where i.id=c.store_order_request_item_id and i.request_id=new.request_id
      and c.status='pending' and c.return_deadline_at is null and c.return_window_days is not null;
  end if;
  return new;
end;$function$;

CREATE OR REPLACE FUNCTION private.accrue_store_order_commission(p_request_id uuid, p_evidence text, p_review boolean, p_reason text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
declare
  v_req public.store_order_requests;
  v_rate numeric(5,2);
  v_return_days integer;
  v_items jsonb;
begin
  select * into v_req from public.store_order_requests where id=p_request_id for update;
  if not found or v_req.reconciliation_status<>'matched' or v_req.status not in ('completed','shipped','delivered')
    or lower(coalesce(v_req.latest_store_payload->>'status','')) not in ('completed','success','succeeded','paid','confirmed') then return; end if;
  v_items:=coalesce(v_req.latest_store_payload->'items','[]'::jsonb);
  if jsonb_typeof(v_items) is distinct from 'array' or jsonb_array_length(v_items)=0
    or jsonb_array_length(v_items)<>(select count(*) from public.store_order_request_items i where i.request_id=v_req.id)
    or exists(select 1 from public.store_order_request_items i where i.request_id=v_req.id and not exists(
      select 1 from jsonb_array_elements(v_items) j where j->>'platformOrderNumber'=i.platform_order_number
      and (j->>'quantity')::integer=i.quantity and (j->>'unitPrice')::numeric=i.unit_price
      and (j->>'total')::numeric=i.line_total and coalesce(j->>'currency','EGP')=i.currency)) then return; end if;
  if nullif(trim(coalesce(v_req.latest_store_payload->>'storeOrderReference','')),'') is null and exists(
      select 1 from jsonb_array_elements(v_items) j where nullif(trim(coalesce(j->>'merchantOrderReference','')),'') is null) then return; end if;
  v_rate := v_req.commission_rate;
  select return_window_days into v_return_days from public.stores where id=v_req.store_id;
  if v_rate is null or v_return_days is null then return; end if;
  update public.store_order_request_items i set merchant_order_reference=nullif(trim(j->>'merchantOrderReference'),'')
    from jsonb_array_elements(v_items) j where i.request_id=v_req.id and j->>'platformOrderNumber'=i.platform_order_number;
  insert into public.commissions(store_id,order_item_id,store_order_request_item_id,rate,amount,status,return_window_days,return_deadline_at)
  select v_req.store_id,null,i.id,v_rate,
    round(greatest(i.line_total-least(i.line_total,coalesce(adj.returned_amount,0)),0)*v_rate/100,2),'pending',v_return_days,
    case when sh.delivery_verified_at is not null and v_return_days is not null then sh.delivered_at+make_interval(days=>v_return_days) else null end
  from public.store_order_request_items i
  left join lateral(select sum(case when a.quantity>0 then least(a.quantity,i.quantity)*i.unit_price else a.amount end) returned_amount
    from public.store_order_item_adjustments a where a.request_item_id=i.id and a.status='completed') adj on true
  left join public.store_shipments sh on sh.request_id=v_req.id
  where i.request_id=v_req.id and round(greatest(i.line_total-least(i.line_total,coalesce(adj.returned_amount,0)),0)*v_rate/100,2)>0
  on conflict(store_order_request_item_id) where store_order_request_item_id is not null do nothing;
end;$function$;

drop function if exists private.notify_commission_claim_issued(uuid);
drop function if exists private.order_blocks_claim(uuid);
drop function if exists private.commission_claims_guard();
drop function if exists private.commission_claim_grace();
