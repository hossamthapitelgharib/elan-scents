-- اختبار تكاملي حي لترحيلات دفتر العمولات والتسويات.
-- ينشئ بيانات اصطناعية ويعدّل شروط متجر داخل معاملة واحدة تنتهي دائمًا بـROLLBACK.
begin;
do $test$
declare
  v_user uuid := gen_random_uuid();
  v_store uuid;
  v_store_product uuid;
  v_product_size uuid;
  v_request uuid := gen_random_uuid();
  v_tracking text := 'ELN-TEST-' || replace(gen_random_uuid()::text, '-', '');
  v_platform_number text;
  v_commission public.commissions;
  v_result jsonb;
  v_notice jsonb;
  v_settlement_id uuid;
  v_delivered_at timestamptz := now() - interval '1 day';
  v_rate numeric;
  v_days integer;
begin
  assert not has_function_privilege('anon', 'public.platform_set_store_commercial_terms(uuid,integer,uuid)', 'execute'), 'anon cannot set merchant terms';
  assert not has_function_privilege('authenticated', 'public.platform_mark_commission_paid(uuid,text,uuid)', 'execute'), 'authenticated cannot settle commissions directly';
  assert to_regprocedure('public.platform_verify_store_delivery(uuid,timestamp with time zone,text,uuid)') is null, 'no manual delivery verification exists: only the carrier proves a delivery (stage 4)';
  assert not has_function_privilege('authenticated', 'public.platform_request_commission_settlement(uuid,uuid)', 'execute'), 'authenticated cannot request settlement directly';
  assert has_function_privilege('service_role', 'public.platform_mark_commission_settlement_paid(uuid,text,uuid)', 'execute'), 'server may finalize a verified settlement';

  select sp.store_id, sp.id, sp.product_size_id into v_store, v_store_product, v_product_size
  from public.store_products sp order by sp.id limit 1;
  assert v_store is not null and v_store_product is not null and v_product_size is not null, 'an existing catalog row is available for a rolled-back test';
  update public.stores set commission_rate=0, return_window_days=null where id=v_store;

  insert into auth.users (id, aud, role, email, raw_user_meta_data)
  values (v_user, 'authenticated', 'authenticated', 'commission-test-' || replace(v_user::text, '-', '') || '@example.invalid', '{"full_name":"Synthetic Commission Test"}'::jsonb);

  -- تفعيل الشروط قبل إنشاء الطلب حتى يأخذ الطلب لقطة غير قابلة للتغيير بنسبة 15%.
  perform public.platform_set_store_commercial_terms(v_store,14,null);
  insert into public.store_order_requests
    (id, tracking_number, store_id, user_id, customer_name, customer_phone, customer_email, customer_address,
     status, subtotal, shipping_amount, total_amount, currency, reconciliation_status, created_at, updated_at)
  values
    (v_request, v_tracking, v_store, v_user, 'Synthetic Commission Test', '+201000000000',
     'commission-test@example.invalid', 'Synthetic address for rollback test', 'awaiting_store_confirmation',
     200, 80, 280, 'EGP', 'pending', now() - interval '2 days', now() - interval '2 days');
  select commission_rate into v_rate from public.store_order_requests where id=v_request limit 1;
  assert v_rate=15, 'order stores an immutable 15 percent commission snapshot';

  insert into public.store_order_request_items
    (request_id, store_product_id, product_size_id, product_name, brand_name, size_label, quantity, unit_price, line_total, currency)
  values (v_request, v_store_product, v_product_size, 'Synthetic perfume', 'Synthetic brand', '50 ml', 2, 100, 200, 'EGP');
  select platform_order_number into v_platform_number from public.store_order_request_items where request_id=v_request limit 1;
  assert v_platform_number = v_tracking || '-1', 'platform generates the line-level order number';
  assert not exists (select 1 from public.commissions where store_order_request_item_id in (select id from public.store_order_request_items where request_id=v_request limit 1) limit 1), 'no commission accrues before a matched merchant completion notice';

  -- (stage 1/2) The store approves, a trusted payment event says the customer paid, and only then may the order ship and the
  -- merchant's own notice match the platform's first notice.
  update public.store_order_requests set status = 'store_confirmed' where id = v_request;
  -- (stage 2) the payment is confirmed only through a merchant channel the platform has verified; this fixture stands for one.
  insert into public.store_payment_channels (store_id, provider, verification_key, status, verified_at) values (v_store, 'test-provider', 'unit-test-verification-key', 'verified', now()) on conflict (store_id, provider) do nothing;
  perform public.record_payment_event(v_store, jsonb_build_object('trackingNumber', v_tracking, 'eventId', 'commission-pay-evt-1', 'eventType', 'payment.succeeded', 'provider', 'test-provider',
    'providerTransactionId', 'commission-txn-1', 'amount', (select payable_amount from public.store_order_requests where id = v_request), 'currency', 'EGP'));
  assert exists (select 1 from public.platform_order_notices where request_id = v_request), 'the platform first notice exists before the merchant reports';

  insert into public.store_shipments(request_id,store_id,carrier_name,tracking_code,shipping_status)
  values(v_request,v_store,'Synthetic carrier','TEST-SHIP-001','in_transit');

  v_result := public.receive_store_order_notification(jsonb_build_object(
    'trackingNumber',v_tracking,'idempotencyKey','commission-test-' || replace(v_request::text,'-',''),
    'status','completed','merchantOrderNumber','MERCHANT-ORDER-TEST','merchantInvoiceNumber','INVOICE-TEST','paymentReference','commission-txn-1','subtotal',200,'shipping',80,'total',280,'currency','EGP',
    'customer',jsonb_build_object('id',v_user,'name','Synthetic Commission Test','phone','+201000000000','email','commission-test@example.invalid','address','Synthetic address for rollback test'),
    'items',jsonb_build_array(jsonb_build_object('productSizeId',v_product_size,'quantity',2,'unitPrice',100,'total',200,'currency','EGP',
      'platformOrderNumber',v_platform_number,'merchantOrderReference','MERCHANT-LINE-TEST')),
    'shipment',jsonb_build_object('status','in_transit','carrier','Synthetic carrier','trackingCode','TEST-SHIP-001')));
  assert (v_result->>'matched')::boolean, 'merchant completion notice matches the platform order';
  -- (stage 4) the commission is the platform's own figure and appears only once the CARRIER proves the delivery: the merchant's notice accrues nothing.
  assert not exists (select 1 from public.commissions where store_order_request_item_id in (select id from public.store_order_request_items where request_id=v_request limit 1) limit 1), 'a merchant completion notice accrues no commission by itself';
  select merchant_order_reference into v_platform_number from public.store_order_request_items where request_id=v_request limit 1;
  assert v_platform_number='MERCHANT-LINE-TEST', 'merchant line reference is kept for the claim as information';

  update public.store_shipments set shipping_status='delivered', delivered_at=v_delivered_at where request_id=v_request;
  assert not exists (select 1 from public.commissions where store_order_request_item_id in (select id from public.store_order_request_items where request_id=v_request limit 1) limit 1), 'store-reported delivery alone accrues nothing';

  perform private.apply_delivery_proof(v_request,'manual:typed by a staff member');
  assert not exists (select 1 from public.commissions where store_order_request_item_id in (select id from public.store_order_request_items where request_id=v_request limit 1) limit 1), 'a reference a person typed accrues nothing either';

  perform private.apply_delivery_proof(v_request,'carrier:test-event-ledger-1');
  assert (select delivery_verification_source from public.store_shipments where request_id=v_request)='carrier_api', 'only the carrier notice verifies the delivery';
  select * into v_commission from public.commissions where store_order_request_item_id in (select id from public.store_order_request_items where request_id=v_request limit 1) limit 1;
  assert found, 'one commission accrues into the original commissions ledger once the carrier proves the delivery';
  assert v_commission.order_item_id is null, 'new store line does not require a legacy order_items row';
  assert v_commission.rate=15 and v_commission.amount=30, '15 percent applies to 200 product amount and excludes 80 shipping';
  assert v_commission.status='pending' and v_commission.return_deadline_at=v_delivered_at+interval '14 days', 'return window starts from carrier-verified delivery time';
  perform private.apply_delivery_proof(v_request,'carrier:test-event-ledger-1');
  assert (select count(*) from public.store_shipments where request_id=v_request and delivery_verified_at is not null)=1, 'repeating the same carrier proof is idempotent';

  insert into public.store_order_item_adjustments(request_id,request_item_id,adjustment_type,status,quantity,amount,currency,reason)
  select v_request,id,'return','completed',1,0,'EGP','Synthetic partial return' from public.store_order_request_items where request_id=v_request limit 1;
  select * into v_commission from public.commissions where id=v_commission.id limit 1;
  assert v_commission.amount=15, 'completed partial return reduces the commission for that line only';

  update public.commissions set return_deadline_at=now()-interval '1 second' where id=v_commission.id;
  perform private.release_due_commissions();
  select * into v_commission from public.commissions where id=v_commission.id limit 1;
  assert v_commission.status='payable', 'only an expired verified return window releases the claim';
  select payload into v_notice from public.notifications where request_id=v_request and type='commission_claim' and recipient_role='platform_admin' order by created_at desc limit 1;
  assert (v_notice->>'amount')::numeric=15 and jsonb_array_length(v_notice->'lines')=1 and v_notice->'lines'->0->>'merchantOrderReference'='MERCHANT-LINE-TEST', 'the order claim carries the net commission and the merchant reference of its line';
  assert (select count(*) from public.commission_claims where request_id=v_request and amount=15 and status='issued')=1, 'one claim for the order';

  v_result := public.platform_request_commission_settlement(v_commission.id,v_user);
  v_settlement_id := (v_result->>'id')::uuid;
  assert v_result->>'status'='payment_requested' and v_result->>'currency'='EGP', 'payable commission creates a settlement request with the request-line currency';
  v_result := public.platform_submit_commission_settlement(v_settlement_id,'BANK-TEST-REFERENCE','TEST-EVIDENCE-001',v_user);
  assert v_result->>'status'='payment_submitted', 'merchant payment details and evidence are recorded';
  v_result := public.platform_verify_commission_settlement(v_settlement_id,v_user);
  assert v_result->>'status'='payment_verified', 'settlement requires independent verification before payment';
  v_result := public.platform_mark_commission_paid(v_commission.id,'BANK-TEST-REFERENCE',v_user);
  assert v_result->>'status'='paid' and v_result->>'paymentReference'='BANK-TEST-REFERENCE', 'verified settlement finalizes commission payment';
  assert exists (select 1 from public.commission_settlements where id=v_settlement_id and status='paid' limit 1), 'settlement and commission payment states agree';
end;
$test$;
rollback;
