-- Rollback of 20261213124435_stage4_claim_settlement: puts the claim functions back to what the chase migration (20261212141918) and the claims migration
-- (20261211130641) left, removes the payment, evidence and entry tables and the added claim columns.
-- It refuses (raises) when a payment was already accepted or a carrier notice was already applied as a return, because those rows would be lost.

do $guard$
begin
  if exists (select 1 from public.commission_payments) then raise exception 'Cannot roll back: a commission payment was already accepted'; end if;
  if exists (select 1 from public.commission_payment_evidence) then raise exception 'Cannot roll back: payment evidence was already stored'; end if;
  if exists (select 1 from public.carrier_notice_log where outcome in ('return_proven', 'return_not_applied')) then raise exception 'Cannot roll back: carrier returns were already recorded'; end if;
end $guard$;

-- 1) the functions as they were (they must not mention the columns and tables dropped below)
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

create or replace function private.guard_commission_paid_transition()
returns trigger language plpgsql security definer
set search_path to 'public','private','pg_temp' as $function$
begin
  if old.status = 'paid' and new.status <> 'paid' then
    raise exception 'Paid commission cannot be reopened';
  end if;
  if new.status = 'paid' and old.status <> 'paid' then
    if not exists (
      select 1 from public.commission_settlements s
      where s.commission_id = new.id and s.status = 'paid'
    ) then
      raise exception 'Commission requires a paid settlement';
    end if;
    if new.paid_at is null or nullif(trim(new.payment_reference), '') is null or new.paid_by is null then
      raise exception 'Paid commission requires payment metadata';
    end if;
  end if;
  return new;
end;
$function$;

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

create or replace function public.claim_commission_claim_sends(p_limit integer default 20)
returns jsonb language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $function$
declare c public.commission_claims; v_int public.store_integrations; v_out jsonb := '[]'::jsonb; v_slot text := private.commission_claim_send_slot();
        v_no integer; v_tracking text; v_ref text; v_lines jsonb; v_payload jsonb;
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
    select r.tracking_number, r.store_order_reference into v_tracking, v_ref from public.store_order_requests r where r.id = c.request_id;
    select coalesce(jsonb_agg(jsonb_build_object('platformOrderNumber', i.platform_order_number, 'merchantOrderReference', coalesce(i.merchant_order_reference, v_ref),
             'productName', i.product_name, 'quantity', i.quantity, 'rate', m.rate, 'amount', m.amount) order by i.platform_order_number), '[]'::jsonb)
      into v_lines
      from public.commissions m join public.store_order_request_items i on i.id = m.store_order_request_item_id
     where i.request_id = c.request_id and m.status = 'payable';
    v_payload := jsonb_build_object('claimId', c.id, 'trackingNumber', v_tracking, 'amount', c.amount, 'currency', c.currency, 'status', c.status,
                                    'issuedAt', c.issued_at, 'dueAt', c.due_at, 'lines', v_lines);
    perform private.notify_commission_claim_round(c.id, v_no);
    select * into v_int from public.store_integrations i where i.store_id = c.store_id;
    if not found or v_int.order_endpoint is null or char_length(btrim(v_int.webhook_secret)) < 16 then
      update public.commission_claims set last_send_outcome = 'not_connected' where id = c.id;
    elsif not v_int.enabled then
      update public.commission_claims set last_send_outcome = 'integration_disabled' where id = c.id;
    else
      v_out := v_out || jsonb_build_array(jsonb_build_object('claimId', c.id, 'storeId', c.store_id, 'trackingNumber', v_tracking, 'sendNo', v_no,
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
  if not found or c.send_count <> p_send_no or c.last_send_outcome is not null then return jsonb_build_object('ignored', true); end if;
  v_ok := coalesce(p_result ->> 'outcome', '') = 'responded';
  v_kind := coalesce(p_result ->> 'failureKind', 'network');
  if v_kind not in ('timeout', 'network', 'merchant_error', 'signature_rejected', 'invalid_response') then v_kind := 'network'; end if;
  perform set_config('elan.claim_write', 'on', true);
  update public.commission_claims set last_send_outcome = case when v_ok then 'responded' else v_kind end where id = p_claim_id;
  perform set_config('elan.claim_write', 'off', true);
  return jsonb_build_object('ok', v_ok, 'failureKind', case when v_ok then null else v_kind end);
end $function$;

-- 2) the two patched functions lose exactly the lines this migration added
do $unpatch$
declare
  v_def text := pg_get_functiondef('public.platform_request_commission_settlement(uuid, uuid)'::regprocedure);
  v_add constant text := $a$  if exists (select 1 from public.commission_claims cc join public.store_order_request_items i on i.request_id = cc.request_id where i.id = v_comm.store_order_request_item_id) then raise exception 'Commission belongs to a claim'; end if;
$a$;
begin
  if (length(v_def) - length(replace(v_def, v_add, ''))) = length(v_add) then execute replace(v_def, v_add, ''); end if;
end $unpatch$;

do $unpatch$
declare
  v_def text := pg_get_functiondef('public.record_carrier_event(uuid, jsonb)'::regprocedure);
  v_branch constant text := $a$  elsif v_status = 'returned' and v_cur.id is not null and v_cur.shipping_status = 'delivered' and v_cur.delivery_verified_at is not null then
    -- The carrier says the parcel it delivered came back (the order's own waybill: a whole parcel, never a part of one). The shipment stays "delivered" (the sale was proven);
    -- every line becomes a completed return and the commissions recalculate, unless the claim already exists or the window is over (then nothing changes and the admin is told).
    v_out := case when private.apply_carrier_return(v_req.id, 'carrier:' || v_ch.id::text || ':' || v_key, v_at) in ('applied', 'already_applied') then 'return_proven' else 'return_not_applied' end;
$a$;
  v_a2 constant text := $a$'applied', v_out in ('applied', 'return_proven')$a$;
begin
  if (length(v_def) - length(replace(v_def, v_branch, ''))) = length(v_branch) then v_def := replace(v_def, v_branch, ''); end if;
  if position(v_a2 in v_def) > 0 then v_def := replace(v_def, v_a2, $a$'applied', v_out = 'applied'$a$); end if;
  execute v_def;
end $unpatch$;

-- 3) the functions that exist only because of this migration
drop function if exists public.platform_accept_claim_payment(uuid, uuid[], numeric, text, text, date, uuid, uuid);
drop function if exists public.platform_attach_payment_evidence(uuid, text, text, text, integer, text, uuid);
drop function if exists private.apply_carrier_return(uuid, text, timestamptz);
drop function if exists private.issue_platform_data_claim(uuid);
drop function if exists private.attach_claim_commissions(uuid);

-- 4) the carrier log accepts its seven original outcomes again
alter table public.carrier_notice_log drop constraint carrier_notice_log_outcome_check;
alter table public.carrier_notice_log add constraint carrier_notice_log_outcome_check
  check (outcome = any (array['test_received', 'unmatched_reference', 'waybill_conflict', 'applied', 'ignored_out_of_order', 'state_rejected', 'logged_only']));

-- 5) the claim row loses what this migration added
drop trigger if exists commission_claims_fill on public.commission_claims;
drop function if exists private.claim_fill();
alter table public.commission_claims drop constraint if exists commission_claims_paid_has_payment;
alter table public.commission_claims drop constraint if exists commission_claims_payment_fkey;
alter table public.commission_claims drop constraint if exists commission_claims_number_len;
drop index if exists public.commission_claims_number_key;
alter table public.commission_claims drop column if exists claim_number, drop column if exists basis, drop column if exists rate, drop column if exists basis_detail;

-- 6) the tables, last (entries and payments point at claims; payments point at evidence)
drop table if exists public.commission_claim_entries;
drop table if exists public.commission_payments;
drop table if exists public.commission_payment_evidence;
