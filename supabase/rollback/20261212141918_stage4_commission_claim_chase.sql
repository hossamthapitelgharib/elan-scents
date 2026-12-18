-- Rollback of 20261212141918_stage4_commission_claim_chase: removes the twice-a-day claim send cycle and the second freeze reason.
-- It refuses (raises) when a store was frozen for an unpaid claim, because that freeze would lose its reason.

do $guard$
begin
  if exists (select 1 from public.store_freezes where reason = 'claim_unpaid') then raise exception 'Cannot roll back: a store was frozen for an unpaid commission claim'; end if;
end $guard$;

drop function if exists public.claim_commission_claim_sends(integer);
drop function if exists public.finish_commission_claim_send(uuid, integer, jsonb);
drop function if exists private.notify_commission_claim_round(uuid, integer);
drop function if exists private.advance_commission_claims();
drop function if exists private.commission_claim_overdue_alert_interval();
drop function if exists private.commission_claim_send_slot(timestamptz);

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

alter table public.commission_claims drop column if exists last_slot_key, drop column if exists last_send_outcome, drop column if exists overdue_alerted_at;

alter table public.store_freezes drop constraint store_freezes_reason_check;
alter table public.store_freezes add constraint store_freezes_reason_check check (reason in ('second_notice_missing'));
alter table public.store_freezes drop constraint store_freezes_reason_has_order;
alter table public.store_freezes add constraint store_freezes_reason_has_order check (reason <> 'second_notice_missing' or request_id is not null);
