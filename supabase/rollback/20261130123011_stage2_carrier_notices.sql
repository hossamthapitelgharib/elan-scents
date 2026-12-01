-- Rollback of 20261130123011_stage2_carrier_notices: drops the carrier channel tables and functions and puts back what the migration replaced
-- (the merchant's shipment event may again report every status and prove the sale; the shipment log and the discrepancies know only their earlier sources and kinds).
-- It fails on purpose (and changes nothing) if a carrier-sourced shipment event or a carrier discrepancy was recorded: that evidence is not deleted here.
drop function if exists public.platform_issue_carrier_secret(uuid, text, text, text, uuid);
drop function if exists public.platform_set_carrier_channel_state(uuid, text, uuid);
drop function if exists public.record_carrier_event(uuid, jsonb);
drop function if exists public.carrier_channel_by_secret(text, text);
drop table if exists public.carrier_notice_log;
drop table if exists public.store_carrier_channels;

alter table public.store_shipment_events drop constraint if exists store_shipment_events_source_check;
alter table public.store_shipment_events
  add constraint store_shipment_events_source_check check (source in ('merchant_api', 'merchant_notice', 'store_dashboard', 'platform_admin'));
alter table public.order_discrepancies drop constraint if exists order_discrepancies_kind_check;
alter table public.order_discrepancies
  add constraint order_discrepancies_kind_check check (kind in ('payment_after_cancel', 'payment_without_approval', 'payment_after_cod', 'cod_after_payment', 'cod_after_cancel', 'double_payment', 'payment_currency'));

create or replace function private.log_shipment_event()
returns trigger language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
declare v_ctx text := nullif(current_setting('elan.shipment_event', true), ''); v_parts text[]; v_key text; v_source text; v_at timestamptz;
begin
  -- A change made outside the event functions that moves nothing is not an event; a reported event is always logged.
  if tg_op = 'UPDATE' and v_ctx is null and new.shipping_status is not distinct from old.shipping_status
     and new.carrier_name is not distinct from old.carrier_name and new.tracking_code is not distinct from old.tracking_code then
    return new;
  end if;
  if v_ctx is not null then
    v_parts := string_to_array(v_ctx, '|');
    v_key := v_parts[1]; v_source := coalesce(v_parts[2], 'store_dashboard');
    begin v_at := nullif(v_parts[3], '')::timestamptz; exception when others then v_at := null; end;
  end if;
  v_key := coalesce(v_key, 'auto:' || md5(new.request_id::text || '|' || new.shipping_status || '|' || coalesce(new.carrier_name, '') || '|' || coalesce(new.tracking_code, '') || '|' || clock_timestamp()::text));
  insert into public.store_shipment_events (request_id, store_id, event_key, carrier_name, tracking_code, shipping_status, occurred_at, source, note)
  values (new.request_id, new.store_id, v_key, new.carrier_name, new.tracking_code, new.shipping_status, coalesce(v_at, now()),
          case when v_source in ('merchant_api', 'merchant_notice', 'store_dashboard', 'platform_admin') then v_source else 'store_dashboard' end, new.status_note)
  on conflict (event_key) do nothing;
  return new;
end; $$;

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
    else 'وصل تأكيد دفع ثانٍ لطلب مدفوع' end;
  perform private.notify_platform_admin('order_discrepancy', 'حالة اختلاف جديدة: ' || v_req.tracking_number,
    v_what || '. الطلب لم يتغيّر، والحالة مفتوحة حتى تُغلق بدليل.',
    jsonb_build_object('trackingNumber', v_req.tracking_number, 'kind', p_kind, 'discrepancyId', v_id), v_req.id, v_req.store_id);
  return v_id;
end; $$;

create or replace function private.apply_delivery_proof(p_request_id uuid, p_reference text default null)
returns void language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
declare v_req public.store_order_requests; v_ship public.store_shipments;
begin
  select * into v_req from public.store_order_requests where id = p_request_id for update;
  select * into v_ship from public.store_shipments where request_id = p_request_id for update;
  if v_req.id is null or v_ship.id is null or not private.payment_executed(v_req.payment_status) then return; end if;
  if v_ship.shipping_status <> 'delivered' or v_ship.delivered_at is null or nullif(btrim(coalesce(v_ship.tracking_code, '')), '') is null then return; end if;
  if v_ship.delivery_verified_at is null then
    update public.store_shipments set delivery_verified_at = now(), delivery_verification_source = 'carrier_api',
           delivery_verification_reference = left(coalesce(p_reference, 'waybill:' || v_ship.tracking_code), 200) where id = v_ship.id;
  end if;
  if v_req.sale_proven_at is null then
    perform set_config('elan.pay_write', 'on', true);
    update public.store_order_requests set sale_proven_at = v_ship.delivered_at, updated_at = now() where id = v_req.id;
    perform set_config('elan.pay_write', 'off', true);
  end if;
end; $$;

create or replace function public.record_shipment_event(p_store_id uuid, p_payload jsonb)
returns jsonb language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
declare
  v_tracking text := nullif(btrim(coalesce(p_payload->>'trackingNumber', '')), '');
  v_event text := nullif(btrim(coalesce(p_payload->>'eventId', '')), '');
  v_status text := lower(coalesce(p_payload->>'status', ''));
  v_carrier text := nullif(btrim(coalesce(p_payload->>'carrier', '')), '');
  v_code text := nullif(btrim(coalesce(p_payload->>'trackingCode', p_payload->>'waybill', '')), '');
  v_note text := nullif(btrim(coalesce(p_payload->>'note', '')), '');
  v_at timestamptz; v_eta timestamptz; v_key text;
  v_req public.store_order_requests; v_cur public.store_shipments;
begin
  if p_store_id is null or v_tracking is null then raise exception 'Order not found' using errcode = 'P0001'; end if;
  select * into v_req from public.store_order_requests where tracking_number = v_tracking and store_id = p_store_id for update;
  if not found then raise exception 'Order not found' using errcode = 'P0001'; end if;
  if v_event is null or char_length(v_event) > 200 then raise exception 'Invalid event id' using errcode = 'P0001'; end if;
  if v_status not in ('preparing', 'handed_to_carrier', 'in_transit', 'out_for_delivery', 'delivered', 'delayed', 'returned', 'cancelled') then raise exception 'Invalid shipping status' using errcode = 'P0001'; end if;
  if (v_carrier is not null and char_length(v_carrier) > 120) or (v_code is not null and char_length(v_code) > 160) or (v_note is not null and char_length(v_note) > 500) then raise exception 'Shipment data is too long' using errcode = 'P0001'; end if;
  begin v_at := coalesce(nullif(p_payload->>'occurredAt', '')::timestamptz, now()); v_eta := nullif(p_payload->>'estimatedDeliveryAt', '')::timestamptz; exception when others then raise exception 'Invalid time' using errcode = 'P0001'; end;
  v_key := p_store_id::text || ':' || v_event;
  if exists (select 1 from public.store_shipment_events where event_key = v_key) then
    return jsonb_build_object('trackingNumber', v_tracking, 'shippingStatus', (select shipping_status from public.store_shipments where request_id = v_req.id), 'duplicate', true);
  end if;
  if v_req.status in ('awaiting_store_confirmation', 'store_rejected', 'store_cancelled', 'cancelled', 'restored') then raise exception 'Order is not shippable' using errcode = 'P0001'; end if;
  if v_status <> 'preparing' and not private.payment_executed(v_req.payment_status) then raise exception 'Payment is required before shipping' using errcode = 'P0001'; end if;
  select * into v_cur from public.store_shipments where request_id = v_req.id for update;
  -- (FOUND is not used below: set_config through PERFORM would overwrite it.)
  if v_cur.id is not null and not private.can_shipping_transition(v_cur.shipping_status, v_status) then raise exception 'Invalid shipping transition' using errcode = 'P0001'; end if;
  -- Carrier and waybill count once merged with what the shipment already carries.
  if v_status in ('handed_to_carrier', 'in_transit', 'out_for_delivery', 'delivered')
     and (coalesce(v_code, nullif(btrim(coalesce(v_cur.tracking_code, '')), '')) is null
          or coalesce(v_carrier, nullif(btrim(coalesce(v_cur.carrier_name, '')), '')) is null) then
    raise exception 'Carrier and waybill are required' using errcode = 'P0001';
  end if;

  perform set_config('elan.shipment_event', v_key || '|merchant_api|' || v_at::text, true);
  if v_cur.id is null then
    insert into public.store_shipments (request_id, store_id, carrier_name, tracking_code, shipping_status, status_note, estimated_delivery_at, delivered_at)
    values (v_req.id, v_req.store_id, v_carrier, v_code, v_status, v_note, v_eta, case when v_status = 'delivered' then v_at end);
  else
    update public.store_shipments set carrier_name = coalesce(v_carrier, carrier_name), tracking_code = coalesce(v_code, tracking_code),
           shipping_status = v_status, status_note = coalesce(v_note, status_note), estimated_delivery_at = coalesce(v_eta, estimated_delivery_at),
           delivered_at = case when v_status = 'delivered' then coalesce(delivered_at, v_at) else delivered_at end, updated_at = now()
    where id = v_cur.id;
  end if;
  perform set_config('elan.shipment_event', '', true);
  if v_status = 'delivered' then perform private.apply_delivery_proof(v_req.id, 'event:' || v_key); end if;
  return jsonb_build_object('trackingNumber', v_tracking, 'shippingStatus', v_status, 'duplicate', false,
                            'orderStatus', (select status from public.store_order_requests where id = v_req.id),
                            'saleProven', (select sale_proven_at is not null from public.store_order_requests where id = v_req.id));
end; $$;

revoke all on function public.record_shipment_event(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.record_shipment_event(uuid, jsonb) to service_role;
revoke all on function private.apply_delivery_proof(uuid, text), private.open_discrepancy(uuid, text, text, jsonb), private.log_shipment_event() from public, anon, authenticated;
