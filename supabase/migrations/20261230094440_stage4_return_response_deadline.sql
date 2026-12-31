-- Stage 4: the merchant's three days to answer a return request (owner, 26 Dec 2026, 12:45).
--
--   «مفيش حاجة اسمها صمت التاجر أو عدم رده على طلب الارتجاع... التاجر أمامه مهله ٣ ايام للرد سواء بالقبول أو الرفض مع ذكر سبب الرفض وفى حالة عدم رده يتم تجميده لحين ورود رد منه
--    وفى خلال ال٣ ايام يتم ارسال إعادة إرسال طلب الارتجاع للتاجر مرتين يوميا وفى حالة رده بالقبول يتم إفادة العميل بقبول التاجر الارتجاع»
--
-- What this builds (the readings taken are written in docs/handoff.ar.md):
--   * The clock of the three days starts when the request first REACHES the merchant (delivered_to_merchant_at), not when the customer files it: respond_by_at.
--   * Inside the three days the request is sent to the merchant again twice a day, at 09:00 and 21:00 Cairo time (the slots the commission claims use), until it answers.
--   * When the three days end with no accept or reject, the store is frozen (reason return_unanswered, one freeze for each unanswered request): out of the display, no new
--     orders, current orders go on. The freeze is lifted by the merchant's answer (accept, reject or complete) and by nothing else.
--   * The admin hears of the freeze (return_unanswered). The old "undecided for three days" alert stays only for a request the merchant ACCEPTED and has not completed.
--   * An acceptance reaches the customer by mail as well as in the app (the in-app notice already existed).

-- 0. The three days: one number.
create or replace function private.return_response_window() returns interval language sql immutable set search_path to 'pg_temp' as $$ select interval '3 days' $$;

-- 1. The request's new columns. A request that already reached its merchant keeps its clock running from that moment.
alter table public.order_return_requests
  add column respond_by_at timestamptz,
  add column last_slot_key text,
  add column accept_mailed_at timestamptz,
  add column accept_mail_attempts integer not null default 0,
  add column accept_mail_next_at timestamptz;
update public.order_return_requests set respond_by_at = delivered_to_merchant_at + private.return_response_window(), last_slot_key = private.commission_claim_send_slot()
 where status = 'requested' and delivered_to_merchant_at is not null;
-- A decision made before this migration is not mailed now.
update public.order_return_requests set accept_mailed_at = now() where status in ('accepted', 'completed');
create index order_return_requests_resend_idx on public.order_return_requests (respond_by_at) where status = 'requested' and delivered_to_merchant_at is not null;
comment on column public.order_return_requests.respond_by_at is 'When the merchant''s three days to accept or reject end: three days after the request first reached it. Set once, when the first send is answered.';
comment on column public.order_return_requests.last_slot_key is 'The 09:00 / 21:00 (Cairo) slot of the last send, so that a request is sent again once for each slot.';

-- 2. The freeze registry learns a third reason, and one freeze for each unanswered request (a store can have several).
alter table public.store_freezes add column return_id uuid references public.order_return_requests(id);
alter table public.store_freezes drop constraint store_freezes_reason_check;
alter table public.store_freezes add constraint store_freezes_reason_check check (reason in ('second_notice_missing', 'claim_unpaid', 'return_unanswered'));
alter table public.store_freezes add constraint store_freezes_return_has_id check ((reason = 'return_unanswered') = (return_id is not null));
alter table public.store_freezes drop constraint store_freezes_store_id_reason_request_id_key;
create unique index store_freezes_one_per_cause on public.store_freezes (store_id, reason, request_id, (coalesce(return_id, '00000000-0000-0000-0000-000000000000'::uuid)));

create or replace function private.store_freezes_guard() returns trigger language plpgsql set search_path to 'public', 'private', 'pg_temp' as $$
begin
  if tg_op = 'DELETE' then raise exception 'A store freeze is never deleted'; end if;
  if old.lifted_at is not null then raise exception 'A lifted store freeze never changes'; end if;
  if coalesce(current_setting('elan.freeze_write', true), '') <> 'on' then raise exception 'A store freeze is lifted only by lift_store_freeze'; end if;
  if row(new.store_id, new.reason, new.request_id, new.return_id, new.status_before, new.frozen_at, new.detail)
     is distinct from row(old.store_id, old.reason, old.request_id, old.return_id, old.status_before, old.frozen_at, old.detail) then
    raise exception 'A store freeze keeps what it recorded';
  end if;
  return new;
end $$;

create or replace function private.freeze_store(p_store_id uuid, p_reason text, p_request_id uuid, p_detail jsonb) returns uuid
language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $function$
declare v_status text; v_before text; v_id uuid; v_name text; v_user uuid; v_tracking text; v_admin_body text; v_store_title text; v_store_body text; v_return text;
begin
  select status, name into v_status, v_name from public.stores where id = p_store_id for update;
  if not found then return null; end if;
  select f.status_before into v_before from public.store_freezes f where f.store_id = p_store_id and f.lifted_at is null order by f.frozen_at limit 1;
  insert into public.store_freezes (store_id, reason, request_id, return_id, status_before, detail)
  values (p_store_id, p_reason, p_request_id, nullif(p_detail ->> 'returnId', '')::uuid, coalesce(v_before, v_status), coalesce(p_detail, '{}'::jsonb))
  on conflict (store_id, reason, request_id, (coalesce(return_id, '00000000-0000-0000-0000-000000000000'::uuid))) do nothing returning id into v_id;
  if v_id is null then return null; end if;
  if v_status <> 'inactive' then update public.stores set status = 'inactive' where id = p_store_id; end if;
  if v_before is null then
    select tracking_number into v_tracking from public.store_order_requests where id = p_request_id;
    v_return := coalesce(p_detail ->> 'returnNumber', '');
    if p_reason = 'claim_unpaid' then
      v_admin_body := 'مطالبة العمولة للطلب ' || coalesce(v_tracking, '') || ' لم تُسدَّد خلال 3 أيام من إصدارها فصارت مديونية، فخرج المتجر من العرض ولا يستقبل طلبات جديدة. طلباته الجارية تكمل، ويُفك التجميد بقبول مستند سداد المطالبة وزوال أسبابه كلها.';
      v_store_title := 'تم تجميد متجركم لمديونية عمولة';
      v_store_body := 'مطالبة العمولة للطلب ' || coalesce(v_tracking, '') || ' لم تُسدَّد خلال 3 أيام من إصدارها، فلا يستقبل المتجر طلبات جديدة وتخرج منتجاته من العرض حتى يُقبل مستند السداد. طلباتكم الجارية تكمل.';
    elsif p_reason = 'return_unanswered' then
      v_admin_body := 'لم يرد المتجر بالقبول ولا بالرفض على طلب الارتجاع ' || v_return || ' للطلب ' || coalesce(v_tracking, '') || ' خلال 3 أيام من وصوله إليه رغم إعادة إرساله مرتين يوميًا، فخرج المتجر من العرض ولا يستقبل طلبات جديدة. طلباته الجارية تكمل، ويُفك التجميد تلقائيًا بمجرد ردّه على الطلب.';
      v_store_title := 'تم تجميد متجركم لعدم الرد على طلب ارتجاع';
      v_store_body := 'لم يصلنا ردكم (بالقبول، أو بالرفض مع ذكر السبب) على طلب الارتجاع ' || v_return || ' للطلب ' || coalesce(v_tracking, '') || ' خلال 3 أيام من وصوله إليكم، فلا يستقبل المتجر طلبات جديدة وتخرج منتجاته من العرض حتى تردوا عليه. طلباتكم الجارية تكمل.';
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

-- The merchant's answer lifts the freeze its silence caused, and only that one (the store stays frozen while any other reason is open).
create or replace function private.lift_return_freeze(p_return_id uuid, p_basis text) returns boolean
language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $function$
declare v_store uuid; v_before text; v_left integer;
begin
  if nullif(btrim(coalesce(p_basis, '')), '') is null then raise exception 'A lifted freeze records its basis'; end if;
  perform set_config('elan.freeze_write', 'on', true);
  update public.store_freezes set lifted_at = now(), lift_basis = left(btrim(p_basis), 300)
   where reason = 'return_unanswered' and return_id = p_return_id and lifted_at is null
  returning store_id, status_before into v_store, v_before;
  if not found then perform set_config('elan.freeze_write', 'off', true); return false; end if;
  select count(*) into v_left from public.store_freezes where store_id = v_store and lifted_at is null;
  if v_left = 0 and v_before = 'active' then update public.stores set status = 'active' where id = v_store and status = 'inactive'; end if;
  perform set_config('elan.freeze_write', 'off', true);
  return v_left = 0;
end $function$;

-- 3. What the merchant is sent: the day it must answer by (the first send: three days from now, which is when it arrives; the later ones carry the exact moment).
create or replace function private.return_payload(p_return_id uuid) returns jsonb language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select jsonb_build_object('returnNumber', q.return_number, 'trackingNumber', o.tracking_number, 'merchantOrderNumber', o.merchant_order_number, 'merchantInvoiceNumber', o.merchant_invoice_number,
           'scope', q.scope, 'customerReason', q.customer_reason, 'requestedAt', q.created_at, 'currency', 'EGP',
           'respondBy', coalesce(q.respond_by_at, now() + private.return_response_window()),
           'lines', coalesce((select jsonb_agg(jsonb_build_object('platformOrderNumber', l.platform_order_number, 'productName', l.product_name, 'sizeLabel', l.size_label, 'quantity', l.quantity)
                                               order by l.platform_order_number) from public.order_return_request_lines l where l.return_id = q.id), '[]'::jsonb))
    from public.order_return_requests q join public.store_order_requests o on o.id = q.request_id where q.id = p_return_id;
$$;

-- 4. The Cron's side. The original sends (a failed first send is tried again) are unchanged; added: the send twice a day while the three days run, and the freeze when they end.
create or replace function public.claim_return_request_sends(p_limit integer default 20) returns jsonb
language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $function$
declare r public.order_return_requests; v_int public.store_integrations; v_out jsonb := '[]'::jsonb; v_no integer; v_tracking text; v_freeze uuid; v_slot text := private.commission_claim_send_slot();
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
                                          'sendNo', v_no, 'resend', false, 'endpoint', v_int.order_endpoint, 'secret', v_int.webhook_secret, 'payload', private.return_payload(r.id)));
    end if;
  end loop;

  -- The request is with the merchant and its three days run: it goes again once for each slot (09:00 and 21:00 Cairo) until the merchant answers.
  for r in
    select * from public.order_return_requests q where q.status = 'requested' and q.delivered_to_merchant_at is not null and q.respond_by_at > now() and coalesce(q.last_slot_key, '') < v_slot
     order by q.respond_by_at limit greatest(1, least(coalesce(p_limit, 20), 50)) for update skip locked
  loop
    v_no := r.send_count + 1;
    update public.order_return_requests set send_count = v_no, last_sent_at = now(), last_send_outcome = null, last_slot_key = v_slot where id = r.id;
    select o.tracking_number into v_tracking from public.store_order_requests o where o.id = r.request_id;
    select * into v_int from public.store_integrations i where i.store_id = r.store_id;
    if not found or v_int.order_endpoint is null or char_length(btrim(v_int.webhook_secret)) < 16 then
      update public.order_return_requests set last_send_outcome = 'not_connected' where id = r.id;
    elsif not v_int.enabled then
      update public.order_return_requests set last_send_outcome = 'integration_disabled' where id = r.id;
    else
      v_out := v_out || jsonb_build_array(jsonb_build_object('returnId', r.id, 'storeId', r.store_id, 'requestId', r.request_id, 'trackingNumber', v_tracking, 'returnNumber', r.return_number,
                                          'sendNo', v_no, 'resend', true, 'endpoint', v_int.order_endpoint, 'secret', v_int.webhook_secret, 'payload', private.return_payload(r.id)));
    end if;
  end loop;

  for r in select * from public.order_return_requests q where q.status = 'requested' and q.delivered_to_merchant_at is null and q.created_at < now() - interval '24 hours' and q.undelivered_alerted_at is null for update skip locked loop
    update public.order_return_requests set undelivered_alerted_at = now() where id = r.id;
    perform private.notify_platform_admin('return_delivery_failed', 'تعذّر إيصال طلب الارتجاع ' || r.return_number || ' إلى المتجر',
      private.return_summary(r.id) || '. لم يصل المتجر منذ أكثر من 24 ساعة (آخر محاولة: ' || coalesce(r.last_send_outcome, 'بلا نتيجة') || ')، ونعيد المحاولة.',
      jsonb_build_object('returnNumber', r.return_number, 'outcome', r.last_send_outcome), r.request_id, r.store_id);
  end loop;

  -- The three days ended and the merchant neither accepted nor rejected: its store is frozen until it answers (one freeze for each such request), and the admin is told.
  for r in select * from public.order_return_requests q where q.status = 'requested' and q.delivered_to_merchant_at is not null and q.respond_by_at <= now()
                                                          and not exists (select 1 from public.store_freezes f where f.return_id = q.id) for update skip locked loop
    v_freeze := private.freeze_store(r.store_id, 'return_unanswered', r.request_id, jsonb_build_object('returnId', r.id, 'returnNumber', r.return_number, 'respondBy', r.respond_by_at));
    if v_freeze is not null then
      perform private.notify_platform_admin('return_unanswered', 'جُمِّد المتجر لأنه لم يرد على طلب الارتجاع ' || r.return_number,
        private.return_summary(r.id) || '. مرّت 3 أيام على وصوله للمتجر ولم يقبله ولم يرفضه، فجُمِّد المتجر حتى يرد.',
        jsonb_build_object('returnNumber', r.return_number, 'respondBy', r.respond_by_at, 'sends', r.send_count), r.request_id, r.store_id);
    end if;
  end loop;

  -- A request the merchant ACCEPTED and has not completed for three days: the admin is told, daily. (No deadline, no freeze: the owner set the three days for the answer.)
  for r in select * from public.order_return_requests q where q.status = 'accepted' and q.decided_at < now() - interval '3 days'
                                                          and (q.undecided_alerted_at is null or q.undecided_alerted_at < now() - interval '1 day') for update skip locked loop
    update public.order_return_requests set undecided_alerted_at = now() where id = r.id;
    perform private.notify_platform_admin('return_undecided', 'ارتجاع قبله المتجر ولم يُبلغ بإتمامه: ' || r.return_number,
      private.return_summary(r.id) || '. قبله المتجر منذ أكثر من 3 أيام ولم يُبلغ بإتمامه. ولا تصدر مطالبة هذا الطلب حتى يُحسم.',
      jsonb_build_object('returnNumber', r.return_number, 'status', r.status), r.request_id, r.store_id);
  end loop;
  return v_out;
end $function$;

-- The first send that the merchant answers starts its three days and fixes the slot the next send waits for.
create or replace function public.finish_return_request_send(p_return_id uuid, p_send_no integer, p_result jsonb) returns jsonb
language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $function$
declare r public.order_return_requests; v_ok boolean; v_kind text; v_first boolean;
begin
  select * into r from public.order_return_requests where id = p_return_id for update;
  if not found or r.send_count <> p_send_no or r.last_send_outcome is not null then return jsonb_build_object('ignored', true); end if;
  v_ok := coalesce(p_result ->> 'outcome', '') = 'responded';
  v_kind := coalesce(p_result ->> 'failureKind', 'network');
  if v_kind not in ('timeout', 'network', 'merchant_error', 'signature_rejected', 'invalid_response') then v_kind := 'network'; end if;
  v_first := v_ok and r.delivered_to_merchant_at is null;
  update public.order_return_requests set last_send_outcome = case when v_ok then 'responded' else v_kind end,
         delivered_to_merchant_at = case when v_ok then coalesce(delivered_to_merchant_at, now()) else delivered_to_merchant_at end,
         respond_by_at = case when v_first then now() + private.return_response_window() else respond_by_at end,
         last_slot_key = case when v_first then private.commission_claim_send_slot() else last_slot_key end
   where id = p_return_id;
  return jsonb_build_object('ok', v_ok, 'failureKind', case when v_ok then null else v_kind end);
end $function$;

-- 5. The merchant's answer: it lifts the freeze its silence caused, and an acceptance is queued for the customer's mail.
do $patch$
declare v_def text;
  v_a1 constant text := $a$update public.order_return_requests set status = 'accepted', decided_at = now() where id = v_ret.id;$a$;
  v_b1 constant text := $a$update public.order_return_requests set status = 'accepted', decided_at = now(), accept_mail_next_at = now() where id = v_ret.id;$a$;
  v_a2 constant text := $a$update public.order_return_requests set status = 'completed', decided_at = coalesce(decided_at, now()), completed_at = now() where id = v_ret.id;$a$;
  v_b2 constant text := $a$update public.order_return_requests set status = 'completed', decided_at = coalesce(decided_at, now()), completed_at = now(),
        accept_mail_next_at = case when v_ret.status = 'requested' then now() else accept_mail_next_at end where id = v_ret.id;$a$;
  v_a3 constant text := $a$insert into public.order_return_events (return_id, store_id, event_id, decision, outcome) values (v_ret.id, p_store_id, v_event, v_decision, v_outcome);$a$;
  v_b3 constant text := E'perform private.lift_return_freeze(v_ret.id, ''رد المتجر على طلب الارتجاع '' || v_ret.return_number);\n  ' || v_a3;
begin
  v_def := pg_get_functiondef('public.merchant_return_decision(uuid, jsonb)'::regprocedure);
  if (length(v_def) - length(replace(v_def, v_a1, ''))) <> length(v_a1) then raise exception 'merchant_return_decision: the accept anchor is not there exactly once'; end if;
  if (length(v_def) - length(replace(v_def, v_a2, ''))) <> length(v_a2) then raise exception 'merchant_return_decision: the complete anchor is not there exactly once'; end if;
  if (length(v_def) - length(replace(v_def, v_a3, ''))) <> length(v_a3) then raise exception 'merchant_return_decision: the event anchor is not there exactly once'; end if;
  execute replace(replace(replace(v_def, v_a1, v_b1), v_a2, v_b2), v_a3, v_b3);
end $patch$;

-- 6. The mail of an acceptance: the same shape as the mail of a refusal (claimed, sent from the shop's mailbox, reported only when it really left, ten minutes between tries, six at most).
create or replace function public.claim_return_acceptance_mails(p_limit integer default 10) returns jsonb
language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $function$
declare r record; v_out jsonb := '[]'::jsonb;
begin
  for r in
    select q.id, q.return_number, o.tracking_number, s.name as store_name,
           coalesce(nullif(btrim(o.customer_email), ''), (select u.email from auth.users u where u.id = q.user_id)) as email
      from public.order_return_requests q join public.store_order_requests o on o.id = q.request_id join public.stores s on s.id = q.store_id
     where q.status in ('accepted', 'completed') and q.accept_mail_next_at is not null and q.accept_mailed_at is null and q.accept_mail_attempts < 6 and q.accept_mail_next_at <= now()
     order by q.decided_at limit greatest(1, least(coalesce(p_limit, 10), 50)) for update of q skip locked
  loop
    update public.order_return_requests set accept_mail_attempts = accept_mail_attempts + 1, accept_mail_next_at = now() + interval '10 minutes' where id = r.id;
    v_out := v_out || jsonb_build_array(jsonb_build_object('returnId', r.id, 'returnNumber', r.return_number, 'trackingNumber', r.tracking_number, 'storeName', r.store_name,
                                        'email', r.email, 'lines', private.return_view(r.id) -> 'lines'));
  end loop;
  return v_out;
end $function$;

create or replace function public.note_return_acceptance_mail(p_return_id uuid, p_sent boolean) returns void
language plpgsql security definer set search_path to 'public', 'pg_temp' as $function$
begin
  if coalesce(p_sent, false) then update public.order_return_requests set accept_mailed_at = coalesce(accept_mailed_at, now()) where id = p_return_id; end if;
end $function$;

-- 7. Who may call what: the server alone.
revoke all on function private.return_response_window(), private.lift_return_freeze(uuid, text), private.freeze_store(uuid, text, uuid, jsonb), private.return_payload(uuid) from public, anon, authenticated;
revoke all on function public.claim_return_request_sends(integer), public.finish_return_request_send(uuid, integer, jsonb), public.merchant_return_decision(uuid, jsonb),
  public.claim_return_acceptance_mails(integer), public.note_return_acceptance_mail(uuid, boolean) from public, anon, authenticated;
grant execute on function public.claim_return_request_sends(integer), public.finish_return_request_send(uuid, integer, jsonb), public.merchant_return_decision(uuid, jsonb),
  public.claim_return_acceptance_mails(integer), public.note_return_acceptance_mail(uuid, boolean) to service_role;
