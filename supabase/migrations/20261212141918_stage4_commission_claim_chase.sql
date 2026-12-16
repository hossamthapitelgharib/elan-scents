-- المرحلة 4 (ب، الثاني): المطالبة تُرسَل للتاجر مرتين يوميًا حتى السداد، وتصير مديونية بعد 3 أيام فيُجمَّد المتجر
-- (docs/stage4-settlement-design.ar.md البندان 3.3 و3.4، وقرار المالك 10 ديسمبر 2026: يُجمَّد المتجر عند بدء المديونية بعد 3 أيام).
-- ما يفعله هذا الترحيل:
--  1) يسمح لسجل التجميد بسبب ثانٍ `claim_unpaid` (مطالبة عمولة صارت مديونية)، ولكل تجميد طلبه.
--  2) أعمدة على المطالبة تحفظ آخر فترة إرسال ونتيجته وآخر تنبيه مديونية (لا يُعدَّل شيء مما سُجِّل عند الإصدار).
--  3) `claim_commission_claim_sends` (service_role): تحوّل المتأخرة إلى `overdue` وتجمّد المتجر، ثم تعيد كل مطالبة لم تُسدَّد وحان وقتها
--     (مرة لكل فترة: من 09:00 ومن 21:00 بتوقيت القاهرة، وأول إرسال فور الإصدار) للـWorker ليوقّعها ويرسلها على `order_endpoint`،
--     وتكتب رسالة اللوحة للمتجر ولإدارة المنصة. `finish_commission_claim_send` تسجّل نتيجة الإرسال وفشله لا يغيّر في المطالبة شيئًا.
-- لا يُلمس سجل المطالبة بعد إصداره: المبلغ والتواريخ ثابتة، والحالة تتقدم `issued` ← `overdue` ← `paid` فقط (الحارس القائم).

-- 1) سبب التجميد الثاني
alter table public.store_freezes drop constraint store_freezes_reason_check;
alter table public.store_freezes add constraint store_freezes_reason_check check (reason in ('second_notice_missing', 'claim_unpaid'));
alter table public.store_freezes drop constraint store_freezes_reason_has_order;
alter table public.store_freezes add constraint store_freezes_reason_has_order check (request_id is not null);

-- 2) ما تحتاجه الدورة على المطالبة
alter table public.commission_claims
  add column last_slot_key text,
  add column last_send_outcome text,
  add column overdue_alerted_at timestamptz;

-- 3) الفترة التي نحن فيها: 09:00 و21:00 بتوقيت القاهرة (مفتاح نصي يُقارَن ترتيبيًا)
create or replace function private.commission_claim_send_slot(p_at timestamptz default now())
returns text language sql stable set search_path to 'pg_temp' as $$
  select case
    when extract(hour from (p_at at time zone 'Africa/Cairo')) >= 21 then to_char(p_at at time zone 'Africa/Cairo', 'YYYY-MM-DD') || 'T21'
    when extract(hour from (p_at at time zone 'Africa/Cairo')) >= 9 then to_char(p_at at time zone 'Africa/Cairo', 'YYYY-MM-DD') || 'T09'
    else to_char((p_at at time zone 'Africa/Cairo') - interval '1 day', 'YYYY-MM-DD') || 'T21'
  end
$$;

-- مدة تكرار تنبيه المديونية لإدارة المنصة: رقم واحد هنا
create or replace function private.commission_claim_overdue_alert_interval() returns interval language sql immutable set search_path to 'pg_temp' as $$ select interval '1 day' $$;

-- 4) رسالة التجميد تحمل سببها (الدالة كما هي حيًّا مع تفريع الرسالة بحسب السبب)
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

-- 5) المطالبة التي انقضت مهلتها تصير مديونية ويُجمَّد متجرها (مرة واحدة لكل مطالبة)
create or replace function private.advance_commission_claims()
returns integer language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $function$
declare c public.commission_claims; v_n integer := 0;
begin
  perform set_config('elan.claim_write', 'on', true);
  for c in select * from public.commission_claims where status = 'issued' and due_at <= now() order by due_at for update skip locked
  loop
    update public.commission_claims set status = 'overdue', overdue_at = now() where id = c.id;
    perform private.freeze_store(c.store_id, 'claim_unpaid', c.request_id, jsonb_build_object('claimId', c.id, 'amount', c.amount, 'dueAt', c.due_at));
    v_n := v_n + 1;
  end loop;
  perform set_config('elan.claim_write', 'off', true);
  return v_n;
end $function$;

-- 6) رسائل اللوحة لجولة إرسال: للمتجر كل جولة (السابقة غير المقروءة تُقرأ فيبقى غير مقروء واحد)، ولإدارة المنصة تذكير كل جولة
--    ما دامت المطالبة غير متأخرة، وتنبيه مديونية مرة كل يوم بعد التأخر
create or replace function private.notify_commission_claim_round(p_claim_id uuid, p_no integer)
returns void language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $function$
declare c public.commission_claims; v_tracking text; v_name text; v_user uuid; v_body text; v_payload jsonb; v_due text;
begin
  select * into c from public.commission_claims where id = p_claim_id;
  if not found or c.status = 'paid' then return; end if;
  select tracking_number into v_tracking from public.store_order_requests where id = c.request_id;
  select name into v_name from public.stores where id = c.store_id;
  v_due := to_char(c.due_at at time zone 'Africa/Cairo', 'YYYY-MM-DD HH24:MI');
  v_payload := jsonb_build_object('claimId', c.id, 'sendNo', p_no, 'status', c.status, 'amount', c.amount, 'currency', c.currency, 'dueAt', c.due_at);
  v_body := case when c.status = 'overdue'
    then 'مطالبة العمولة للطلب ' || v_tracking || ' (' || c.amount || ' جنيه مصري) صارت مديونية منذ ' || v_due || ' بتوقيت القاهرة ولم تُسدَّد، ويظل المتجر مجمَّدًا حتى يُقبل مستند السداد.'
    else 'مطالبة العمولة للطلب ' || v_tracking || ' (' || c.amount || ' جنيه مصري) لم تُسدَّد بعد، ومهلة سدادها حتى ' || v_due || ' بتوقيت القاهرة وإلا صارت مديونية ويُجمَّد المتجر.' end;
  -- المتجر: رسالة لكل جولة
  update public.notifications set is_read = true, read_at = now()
   where recipient_role = 'store_admin' and is_read = false and type = 'commission_claim_reminder' and store_id = c.store_id and payload ->> 'claimId' = c.id::text;
  for v_user in select sa.user_id from public.store_accounts sa where sa.store_id = c.store_id loop
    insert into public.notifications (user_id, recipient_role, request_id, store_id, tracking_number, type, title, body, payload)
    values (v_user, 'store_admin', c.request_id, c.store_id, v_tracking, 'commission_claim_reminder',
            case when c.status = 'overdue' then 'مديونية عمولة غير مسددة' else 'تذكير: مطالبة عمولة غير مسددة' end, v_body, v_payload);
  end loop;
  -- إدارة المنصة: تذكير في كل جولة قبل التأخر، وتنبيه مديونية مرة كل يوم بعده
  if c.status = 'issued' then
    update public.notifications set is_read = true, read_at = now()
     where recipient_role = 'platform_admin' and is_read = false and type = 'commission_claim_reminder' and payload ->> 'claimId' = c.id::text;
    insert into public.notifications (user_id, recipient_role, request_id, store_id, tracking_number, type, title, body, payload)
    values (null, 'platform_admin', c.request_id, c.store_id, v_tracking, 'commission_claim_reminder', 'تذكير: مطالبة عمولة غير مسددة', coalesce(v_name, '') || ' — ' || v_body, v_payload);
  elsif c.overdue_alerted_at is null or c.overdue_alerted_at <= now() - private.commission_claim_overdue_alert_interval() then
    update public.notifications set is_read = true, read_at = now()
     where recipient_role = 'platform_admin' and is_read = false and type in ('commission_claim_reminder', 'commission_claim_overdue') and payload ->> 'claimId' = c.id::text;
    insert into public.notifications (user_id, recipient_role, request_id, store_id, tracking_number, type, title, body, payload)
    values (null, 'platform_admin', c.request_id, c.store_id, v_tracking, 'commission_claim_overdue', 'مديونية عمولة على متجر', coalesce(v_name, '') || ' — ' || v_body, v_payload);
    update public.commission_claims set overdue_alerted_at = now() where id = c.id;
  end if;
end $function$;

-- 7) ما يحين إرساله الآن: يُعاد للـWorker ليوقّعه ويرسله على عنوان طلبات التاجر (ولا تفاصيل عملاء فيه)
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

-- 8) الصلاحيات: للخادم وحده
revoke all on function private.commission_claim_send_slot(timestamptz), private.commission_claim_overdue_alert_interval(), private.advance_commission_claims(),
  private.notify_commission_claim_round(uuid, integer) from public, anon, authenticated;
revoke all on function public.claim_commission_claim_sends(integer), public.finish_commission_claim_send(uuid, integer, jsonb) from public, anon, authenticated;
grant execute on function public.claim_commission_claim_sends(integer), public.finish_commission_claim_send(uuid, integer, jsonb) to service_role;
