-- Rollback of the merchant response deadline migration (20261230094440_stage4_return_response_deadline): puts the return-request functions back to what
-- 20261223193854_stage4_return_requests left, takes the three-day freeze reason and its columns out, and restores the one-freeze-per-(store, reason, order) rule.
-- It refuses (raises) while a freeze for an unanswered return request exists (open or lifted, since a freeze row is never deleted), because the rows
-- would be lost; and it keeps nothing of the acceptance-mail bookkeeping (customers already mailed stay mailed).

do $guard$
begin
  if exists (select 1 from public.store_freezes where reason = 'return_unanswered') then
    raise exception 'Cannot roll back: a store was already frozen for an unanswered return request';
  end if;
end $guard$;

drop function if exists public.claim_return_acceptance_mails(integer);
drop function if exists public.note_return_acceptance_mail(uuid, boolean);

-- merchant_return_decision: the three patched statements are taken out exactly once each
do $patch$
declare v_def text := pg_get_functiondef('public.merchant_return_decision(uuid, jsonb)'::regprocedure);
  v_b1 constant text := $a$update public.order_return_requests set status = 'accepted', decided_at = now(), accept_mail_next_at = now() where id = v_ret.id;$a$;
  v_a1 constant text := $a$update public.order_return_requests set status = 'accepted', decided_at = now() where id = v_ret.id;$a$;
  v_b2 constant text := $a$update public.order_return_requests set status = 'completed', decided_at = coalesce(decided_at, now()), completed_at = now(),
        accept_mail_next_at = case when v_ret.status = 'requested' then now() else accept_mail_next_at end where id = v_ret.id;$a$;
  v_a2 constant text := $a$update public.order_return_requests set status = 'completed', decided_at = coalesce(decided_at, now()), completed_at = now() where id = v_ret.id;$a$;
  v_b3 constant text := E'perform private.lift_return_freeze(v_ret.id, \'رد المتجر على طلب الارتجاع \' || v_ret.return_number);\n  insert into public.order_return_events (return_id, store_id, event_id, decision, outcome) values (v_ret.id, p_store_id, v_event, v_decision, v_outcome);';
  v_a3 constant text := $a$insert into public.order_return_events (return_id, store_id, event_id, decision, outcome) values (v_ret.id, p_store_id, v_event, v_decision, v_outcome);$a$;
begin
  if (length(v_def) - length(replace(v_def, v_b1, ''))) <> length(v_b1) then raise exception 'merchant_return_decision: the patched accept statement is not there exactly once'; end if;
  if (length(v_def) - length(replace(v_def, v_b2, ''))) <> length(v_b2) then raise exception 'merchant_return_decision: the patched complete statement is not there exactly once'; end if;
  if (length(v_def) - length(replace(v_def, v_b3, ''))) <> length(v_b3) then raise exception 'merchant_return_decision: the patched event statement is not there exactly once'; end if;
  execute replace(replace(replace(v_def, v_b1, v_a1), v_b2, v_a2), v_b3, v_a3);
end $patch$;

-- The functions as the return-requests migration left them
create or replace function private.return_payload(p_return_id uuid) returns jsonb language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select jsonb_build_object('returnNumber', q.return_number, 'trackingNumber', o.tracking_number, 'merchantOrderNumber', o.merchant_order_number, 'merchantInvoiceNumber', o.merchant_invoice_number,
           'scope', q.scope, 'customerReason', q.customer_reason, 'requestedAt', q.created_at, 'currency', 'EGP',
           'lines', coalesce((select jsonb_agg(jsonb_build_object('platformOrderNumber', l.platform_order_number, 'productName', l.product_name, 'sizeLabel', l.size_label, 'quantity', l.quantity)
                                               order by l.platform_order_number) from public.order_return_request_lines l where l.return_id = q.id), '[]'::jsonb))
    from public.order_return_requests q join public.store_order_requests o on o.id = q.request_id where q.id = p_return_id;
$$;

create or replace function public.claim_return_request_sends(p_limit integer default 20) returns jsonb
language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $function$
declare r public.order_return_requests; v_int public.store_integrations; v_out jsonb := '[]'::jsonb; v_no integer; v_tracking text;
begin
  for r in
    select * from public.order_return_requests q where q.status = 'requested' and q.delivered_to_merchant_at is null and q.next_send_at <= now()
     order by q.next_send_at limit greatest(1, least(coalesce(p_limit, 20), 50)) for update skip locked
  loop
    v_no := r.send_count + 1;
    update public.order_return_requests set send_count = v_no, last_sent_at = now(), last_send_outcome = null,
           next_send_at = now() + case when v_no < 8 then interval '15 minutes' else interval '3 hours' end where id = r.id;
    select o.tracking_number into v_tracking from public.store_order_requests o where o.id = r.request_id;
    select * into v_int from public.store_integrations i where i.store_id = r.store_id;
    if not found or v_int.order_endpoint is null or char_length(btrim(v_int.webhook_secret)) < 16 then
      update public.order_return_requests set last_send_outcome = 'not_connected' where id = r.id;
    elsif not v_int.enabled then
      update public.order_return_requests set last_send_outcome = 'integration_disabled' where id = r.id;
    else
      v_out := v_out || jsonb_build_array(jsonb_build_object('returnId', r.id, 'storeId', r.store_id, 'requestId', r.request_id, 'trackingNumber', v_tracking, 'returnNumber', r.return_number,
                                          'sendNo', v_no, 'endpoint', v_int.order_endpoint, 'secret', v_int.webhook_secret, 'payload', private.return_payload(r.id)));
    end if;
  end loop;

  for r in select * from public.order_return_requests q where q.status = 'requested' and q.delivered_to_merchant_at is null and q.created_at < now() - interval '24 hours' and q.undelivered_alerted_at is null for update skip locked loop
    update public.order_return_requests set undelivered_alerted_at = now() where id = r.id;
    perform private.notify_platform_admin('return_delivery_failed', 'تعذّر إيصال طلب الارتجاع ' || r.return_number || ' إلى المتجر',
      private.return_summary(r.id) || '. لم يصل المتجر منذ أكثر من 24 ساعة (آخر محاولة: ' || coalesce(r.last_send_outcome, 'بلا نتيجة') || ')، ونعيد المحاولة.',
      jsonb_build_object('returnNumber', r.return_number, 'outcome', r.last_send_outcome), r.request_id, r.store_id);
  end loop;

  for r in select * from public.order_return_requests q where q.status in ('requested', 'accepted') and q.delivered_to_merchant_at is not null and q.created_at < now() - interval '3 days'
                                                          and (q.undecided_alerted_at is null or q.undecided_alerted_at < now() - interval '1 day') for update skip locked loop
    update public.order_return_requests set undecided_alerted_at = now() where id = r.id;
    perform private.notify_platform_admin('return_undecided', 'طلب ارتجاع بلا رد من المتجر: ' || r.return_number,
      private.return_summary(r.id) || case when r.status = 'accepted' then '. قبله المتجر ولم يُبلغ بإتمامه.' else '. وصل المتجر ولم يرد بقبول أو رفض.' end || ' ولا تصدر مطالبة هذا الطلب حتى يُحسم.',
      jsonb_build_object('returnNumber', r.return_number, 'status', r.status), r.request_id, r.store_id);
  end loop;
  return v_out;
end $function$;

create or replace function public.finish_return_request_send(p_return_id uuid, p_send_no integer, p_result jsonb) returns jsonb
language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $function$
declare r public.order_return_requests; v_ok boolean; v_kind text;
begin
  select * into r from public.order_return_requests where id = p_return_id for update;
  if not found or r.send_count <> p_send_no or r.last_send_outcome is not null then return jsonb_build_object('ignored', true); end if;
  v_ok := coalesce(p_result ->> 'outcome', '') = 'responded';
  v_kind := coalesce(p_result ->> 'failureKind', 'network');
  if v_kind not in ('timeout', 'network', 'merchant_error', 'signature_rejected', 'invalid_response') then v_kind := 'network'; end if;
  update public.order_return_requests set last_send_outcome = case when v_ok then 'responded' else v_kind end,
         delivered_to_merchant_at = case when v_ok then coalesce(delivered_to_merchant_at, now()) else delivered_to_merchant_at end where id = p_return_id;
  return jsonb_build_object('ok', v_ok, 'failureKind', case when v_ok then null else v_kind end);
end $function$;

drop function if exists private.lift_return_freeze(uuid, text);

-- freeze_store back to its text before the return_unanswered branch, and the guard without return_id
create or replace function private.freeze_store(p_store_id uuid, p_reason text, p_request_id uuid, p_detail jsonb)
returns uuid language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $function$
declare v_status text; v_before text; v_id uuid; v_name text; v_user uuid; v_tracking text; v_admin_body text; v_store_title text; v_store_body text;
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
    select tracking_number into v_tracking from public.store_order_requests where id = p_request_id;
    if p_reason = 'claim_unpaid' then
      v_admin_body := 'مطالبة العمولة للطلب ' || coalesce(v_tracking, '') || ' لم تُسدَّد خلال 3 أيام من إصدارها فصارت مديونية، فخرج المتجر من العرض ولا يستقبل طلبات جديدة. طلباته الجارية تكمل، ويُفك التجميد بقبول مستند سداد المطالبة وزوال أسبابه كلها.';
      v_store_title := 'تم تجميد متجركم لمديونية عمولة';
      v_store_body := 'مطالبة العمولة للطلب ' || coalesce(v_tracking, '') || ' لم تُسدَّد خلال 3 أيام من إصدارها، فلا يستقبل المتجر طلبات جديدة وتخرج منتجاته من العرض حتى يُقبل مستند السداد. طلباتكم الجارية تكمل.';
    else
      v_admin_body := 'لم يصل إشعار المتجر الثاني خلال 3 أيام بعد ' || private.second_notice_total() || ' إرسالًا، فخرج المتجر من العرض ولا يستقبل طلبات جديدة. طلباته الجارية تكمل، ولا يُفك التجميد إلا بزوال أسبابه كلها.';
      v_store_title := 'تم تجميد متجركم';
      v_store_body := 'لم يصل إشعار المتجر الثاني للطلب خلال 3 أيام رغم الإرسال المتكرر، فلا يستقبل المتجر طلبات جديدة وتخرج منتجاته من العرض حتى تُسوّى الأسباب. طلباتكم الجارية تكمل.';
    end if;
    perform private.notify_platform_admin('store_frozen', 'جُمِّد متجر: ' || v_name, v_admin_body, jsonb_build_object('reason', p_reason, 'freezeId', v_id), p_request_id, p_store_id);
    for v_user in select sa.user_id from public.store_accounts sa where sa.store_id = p_store_id loop
      insert into public.notifications (user_id, recipient_role, request_id, store_id, type, title, body, payload)
      values (v_user, 'store_admin', p_request_id, p_store_id, 'store_frozen', v_store_title, v_store_body, jsonb_build_object('reason', p_reason, 'freezeId', v_id));
    end loop;
  end if;
  return v_id;
end $function$;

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

drop index if exists public.store_freezes_one_per_cause;
alter table public.store_freezes add constraint store_freezes_store_id_reason_request_id_key unique (store_id, reason, request_id);
alter table public.store_freezes drop constraint if exists store_freezes_return_has_id;
alter table public.store_freezes drop constraint store_freezes_reason_check;
alter table public.store_freezes add constraint store_freezes_reason_check check (reason in ('second_notice_missing', 'claim_unpaid'));
alter table public.store_freezes drop column if exists return_id;

drop index if exists public.order_return_requests_resend_idx;
alter table public.order_return_requests
  drop column if exists respond_by_at,
  drop column if exists last_slot_key,
  drop column if exists accept_mailed_at,
  drop column if exists accept_mail_attempts,
  drop column if exists accept_mail_next_at;

drop function if exists private.return_response_window();

revoke all on function private.freeze_store(uuid, text, uuid, jsonb), private.return_payload(uuid) from public, anon, authenticated;
revoke all on function public.claim_return_request_sends(integer), public.finish_return_request_send(uuid, integer, jsonb), public.merchant_return_decision(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.claim_return_request_sends(integer), public.finish_return_request_send(uuid, integer, jsonb), public.merchant_return_decision(uuid, jsonb) to service_role;
