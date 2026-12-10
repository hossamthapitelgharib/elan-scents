-- Rollback of the stage 4 retirement of manual delivery verification: restores the function (as it was live on 2026-12-10) and the wider source check.
alter table public.store_shipments drop constraint if exists store_shipments_delivery_verification_source_check;
alter table public.store_shipments add constraint store_shipments_delivery_verification_source_check
  check (delivery_verification_source is null or delivery_verification_source = any (array['carrier_api'::text, 'platform_manual'::text]));

CREATE OR REPLACE FUNCTION public.platform_verify_store_delivery(p_request_id uuid, p_delivered_at timestamp with time zone, p_evidence_reference text, p_actor uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
declare v_shipment public.store_shipments; v_request public.store_order_requests; v_ref text := nullif(trim(coalesce(p_evidence_reference,'')), '');
begin
  if p_request_id is null or p_delivered_at is null or v_ref is null or char_length(v_ref)<3 or char_length(v_ref)>200 then
    raise exception 'Delivery evidence and delivered time are required';
  end if;
  select * into v_shipment from public.store_shipments where request_id=p_request_id for update;
  if not found then raise exception 'Shipment not found'; end if;
  select * into v_request from public.store_order_requests where id=p_request_id;
  if not found then raise exception 'Order not found'; end if;
  if v_shipment.delivery_verified_at is not null then
    if v_shipment.delivery_verification_reference=v_ref then
      return jsonb_build_object('requestId',p_request_id,'verifiedAt',v_shipment.delivery_verified_at,'deliveredAt',v_shipment.delivered_at,'alreadyVerified',true);
    end if;
    raise exception 'Delivery already verified';
  end if;
  if not private.can_shipping_transition(v_shipment.shipping_status,'delivered') then raise exception 'Shipment cannot be marked delivered'; end if;
  if p_delivered_at>now()+interval '5 minutes' or p_delivered_at<v_request.created_at then raise exception 'Invalid delivered time'; end if;
  update public.store_shipments set shipping_status='delivered', delivered_at=p_delivered_at,
    delivery_verified_at=now(), delivery_verification_source='platform_manual',
    delivery_verification_reference=v_ref, status_note=coalesce(status_note,'تأكد التسليم يدويًا من بوابة شركة الشحن'), updated_at=now()
    where id=v_shipment.id returning * into v_shipment;
  perform private.accrue_store_order_commission(p_request_id,'platform_carrier_portal_verified',false,null);
  update public.commissions c set return_deadline_at=v_shipment.delivered_at+make_interval(days=>c.return_window_days),updated_at=now()
    from public.store_order_request_items i where i.id=c.store_order_request_item_id and i.request_id=p_request_id
      and c.status='pending' and c.return_deadline_at is null and c.return_window_days is not null;
  insert into public.platform_audit_log(actor_id,action,target_type,target_id,details)
    values(p_actor,'store_delivery_verified','store_order_request',p_request_id,
      jsonb_build_object('shipment_id',v_shipment.id,'source','platform_manual','delivered_at',v_shipment.delivered_at,'evidence_reference',v_ref));
  return jsonb_build_object('requestId',p_request_id,'shipmentId',v_shipment.id,'shippingStatus',v_shipment.shipping_status,
    'verifiedAt',v_shipment.delivery_verified_at,'deliveredAt',v_shipment.delivered_at,'alreadyVerified',false);
end;
$function$;

revoke all on function public.platform_verify_store_delivery(uuid, timestamp with time zone, text, uuid) from public, anon, authenticated;
grant execute on function public.platform_verify_store_delivery(uuid, timestamp with time zone, text, uuid) to service_role;
