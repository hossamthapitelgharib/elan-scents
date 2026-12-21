-- Rollback of the stage 4 claim bank account migration (20261219193725_stage4_claim_bank_account): puts the six functions back to what they were
-- (each replacement text is turned back into its anchor, exactly once), then removes the bank account functions and table.
-- It refuses (raises) when a platform bank account was already recorded, because that row would be lost.

do $guard$
begin
  if exists (select 1 from public.platform_bank_accounts) then raise exception 'Cannot roll back: a platform bank account was already recorded'; end if;
end $guard$;

create function pg_temp.elan_unpatch(p_fn regprocedure, p_replacement text, p_anchor text) returns void language plpgsql as $f$
declare v_def text := pg_get_functiondef(p_fn);
begin
  if (length(v_def) - length(replace(v_def, p_replacement, ''))) <> length(p_replacement) then
    raise exception '%: the patched text was not found exactly once: %', p_fn, left(p_replacement, 80);
  end if;
  execute replace(v_def, p_replacement, p_anchor);
end $f$;

select pg_temp.elan_unpatch('public.claim_commission_claim_sends(integer)'::regprocedure,
$a$'issuedAt', c.issued_at, 'dueAt', c.due_at, 'bankAccount', private.platform_bank_account(), 'lines', v_lines);$a$,
$a$'issuedAt', c.issued_at, 'dueAt', c.due_at, 'lines', v_lines);$a$);

select pg_temp.elan_unpatch('private.notify_commission_claim_round(uuid, integer)'::regprocedure,
$a$  if private.platform_bank_account() is not null then
    v_body := v_body || ' التحويل إلى حساب المنصة — ' || private.bank_account_line(private.platform_bank_account()) || ' — واكتب رقم المطالبة ' || c.claim_number || ' في بيان التحويل.';
    v_payload := v_payload || jsonb_build_object('bankAccount', private.platform_bank_account());
  end if;
  -- المتجر: رسالة لكل جولة
$a$,
$a$  -- المتجر: رسالة لكل جولة
$a$);

select pg_temp.elan_unpatch('private.notify_commission_claim_issued(uuid)'::regprocedure,
$a$  v_bank := private.platform_bank_account();
  if v_bank is not null then
    v_body := v_body || ' التحويل إلى حساب المنصة — ' || private.bank_account_line(v_bank) || ' — واكتب رقم المطالبة ' || v_claim.claim_number || ' في بيان التحويل.';
    v_payload := v_payload || jsonb_build_object('bankAccount', v_bank);
  end if;
  insert into public.notifications (user_id, recipient_role, request_id, store_id, tracking_number, type, title, body, payload)
    values (null, 'platform_admin', v_req.id, v_req.store_id, v_req.tracking_number, 'commission_claim',$a$,
$a$  insert into public.notifications (user_id, recipient_role, request_id, store_id, tracking_number, type, title, body, payload)
    values (null, 'platform_admin', v_req.id, v_req.store_id, v_req.tracking_number, 'commission_claim',$a$);

select pg_temp.elan_unpatch('private.notify_commission_claim_issued(uuid)'::regprocedure,
$a$v_lines jsonb; v_body text; v_payload jsonb; v_user uuid; v_bank jsonb;$a$,
$a$v_lines jsonb; v_body text; v_payload jsonb; v_user uuid;$a$);

select pg_temp.elan_unpatch('private.advance_second_notice_chase()'::regprocedure,
$a$    elsif now() >= r.deadline_at then
      if not private.claim_bank_account_ready(r.request_id) then continue; end if;
$a$,
$a$    elsif now() >= r.deadline_at then
$a$);

select pg_temp.elan_unpatch('private.release_due_commissions()'::regprocedure,
$a$  if exists (select 1 from public.commissions c where c.status = 'pending' and c.return_deadline_at is not null and c.return_deadline_at <= v_now and c.amount > 0)
     and not private.claim_bank_account_ready() then
    return 0;
  end if;
  for v_req in
    select i.request_id from public.commissions c$a$,
$a$  for v_req in
    select i.request_id from public.commissions c$a$);

select pg_temp.elan_unpatch('private.issue_platform_data_claim(uuid)'::regprocedure,
$a$'returned', v_returned, 'trackingNumber', v_req.tracking_number,
          'noticeCheck', jsonb_build_object('merchantNotices', (select count(*) from public.store_order_notifications n where n.request_id = p_request_id and n.event_type in ('store_completed', 'store_rejected')),
                                            'chaseState', (select c.state from public.second_notice_chase c where c.request_id = p_request_id), 'checkedAt', now())))$a$,
$a$'returned', v_returned, 'trackingNumber', v_req.tracking_number))$a$);

select pg_temp.elan_unpatch('private.claim_fill()'::regprocedure,
$a$  if not exists (select 1 from public.platform_bank_accounts) then raise exception 'A commission claim needs the platform bank account'; end if;
  if new.basis = 'platform_data' and exists (select 1 from public.store_order_notifications n where n.request_id = new.request_id and n.event_type in ('store_completed', 'store_rejected')) then
    raise exception 'A platform-data claim needs an order with no merchant notice';
  end if;
  new.rate := coalesce(new.rate, v_rate);
$a$,
$a$  new.rate := coalesce(new.rate, v_rate);
$a$);

drop function if exists public.platform_get_bank_account();
drop function if exists public.platform_set_bank_account(text, text, text, text, text, text, text, uuid);
drop function if exists private.claim_bank_account_ready(uuid);
drop function if exists private.bank_account_line(jsonb);
drop function if exists private.platform_bank_account();
drop table if exists public.platform_bank_accounts;
