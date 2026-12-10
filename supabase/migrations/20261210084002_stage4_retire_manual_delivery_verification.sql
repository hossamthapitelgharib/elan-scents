-- المرحلة 4 (قرار المالك 10 ديسمبر 2026): التسليم يثبته إشعار شركة الشحن وحده (docs/purchase-flow-final.ar.md القاعدة 1 والخطوة 10).
-- التحقق اليدوي من التسليم في لوحة الإدارة كان يكتب delivery_verified_at بمرجع يدخله موظف، فيبدأ به مهلة الإرجاع وتُحسب منه العمولة؛
-- يُحذف هنا، ويُقفل في القاعدة نفسها: لا مصدر للتحقق في store_shipments إلا carrier_api فلا يستطيع أي كود مستقبلي كتابة غيره.
-- (لا طلبات في القاعدة وقت التطبيق، فلا صفوف تاريخية بمصدر platform_manual؛ إن وُجد صف فالقيد يفشل ويتراجع الترحيل كله.)

drop function if exists public.platform_verify_store_delivery(uuid, timestamp with time zone, text, uuid);

alter table public.store_shipments drop constraint if exists store_shipments_delivery_verification_source_check;
alter table public.store_shipments add constraint store_shipments_delivery_verification_source_check
  check (delivery_verification_source is null or delivery_verification_source = 'carrier_api');
