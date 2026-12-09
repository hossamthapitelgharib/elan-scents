-- Supervisor review of stages 1-3 against docs/purchase-flow-final.ar.md, rule 3 and step 10: "arrived" is derived ONLY from the carrier's delivery.
--
-- The merchant's second notice (public.receive_store_order_notification) carries a shipment object, and it used to copy the merchant's own word about it into
-- public.store_shipments: a notice saying "delivered" wrote shipping_status = 'delivered' and delivered_at = now(), and the trigger private.shipment_signals
-- then moved the ORDER to 'delivered' as well. It proved nothing financially (private.apply_delivery_proof accepts a 'carrier:' reference only, so sale_proven_at
-- and the return deadline were never touched), but the customer's page, the store panel and the admin panel all showed an arrival that no carrier had reported.
-- public.record_shipment_event (the merchant's shipment door) has refused these four statuses since 20261130123011; the notice path now agrees with it.
--
-- What changes: of the merchant's shipment statuses only the ones the merchant owns are recorded as they are (preparing, handed_to_carrier, delayed, cancelled).
-- in_transit, out_for_delivery, delivered and returned are the carrier's to report: in a notice they are recorded as "handed to the carrier" (the notice does carry
-- a carrier and a waybill, and nothing else can be inferred from the merchant's word), and delivered_at is never written by a notice. A row the carrier has already
-- moved further is not moved back (private.can_shipping_transition refuses it). The notice still matches or mismatches exactly as before.
--
-- NOT changed here on purpose (it is stage 4, the settlement): the notice still sets the ORDER status to 'completed' and the commission accrual and the
-- "earlier accepted report" comparison still read that status; see docs/handoff.ar.md.
--
-- The function is patched from its LIVE definition (several earlier migrations have edited it), each fragment must be found exactly once, so this fails loudly
-- instead of silently rewriting a different function. Grants, owner and search_path are kept by CREATE OR REPLACE.
do $mig$
declare
  v_def text;
  v_frag text[][] := array[
    -- [old fragment, new fragment]
    array[E'  v_ship_status text;\n',
          E'  v_ship_status text;\n  v_ship_rec text;\n'],
    array[E'    v_ship_status := coalesce(nullif(v_ship->>''status'',''''), ''preparing'');\n',
          E'    v_ship_status := coalesce(nullif(v_ship->>''status'',''''), ''preparing'');\n    -- Only the carrier reports transit, delivery and return: the merchant''s word for them is recorded as "handed to the carrier".\n    v_ship_rec := case when v_ship_status in (''in_transit'',''out_for_delivery'',''delivered'',''returned'') then ''handed_to_carrier'' else v_ship_status end;\n'],
    array[E'left(v_ship_code, 160), v_ship_status,\n',
          E'left(v_ship_code, 160), v_ship_rec,\n'],
    array[E'              case when v_ship_status = ''delivered'' then now() end);\n',
          E'              null);\n'],
    array[E'private.can_shipping_transition(v_current_ship.shipping_status, v_ship_status) then',
          E'private.can_shipping_transition(v_current_ship.shipping_status, v_ship_rec) then'],
    array[E'          shipping_status = v_ship_status,\n',
          E'          shipping_status = v_ship_rec,\n'],
    array[E'          delivered_at = case when v_ship_status = ''delivered'' then coalesce(delivered_at, now()) else delivered_at end,\n',
          E'          delivered_at = delivered_at,\n']
  ];
  i integer;
begin
  select pg_get_functiondef('public.receive_store_order_notification(jsonb)'::regprocedure) into v_def;
  if v_def is null then raise exception 'receive_store_order_notification(jsonb) not found'; end if;
  for i in 1 .. array_length(v_frag, 1) loop
    if (length(v_def) - length(replace(v_def, v_frag[i][1], ''))) / length(v_frag[i][1]) <> 1 then
      raise exception 'fragment % is not found exactly once in the live definition: %', i, v_frag[i][1];
    end if;
    v_def := replace(v_def, v_frag[i][1], v_frag[i][2]);
  end loop;
  execute v_def;
end
$mig$;
