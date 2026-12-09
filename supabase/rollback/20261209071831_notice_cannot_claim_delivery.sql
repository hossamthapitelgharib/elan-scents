-- Rollback of 20261209071831_notice_cannot_claim_delivery.sql: puts the merchant's notice back to copying its own shipment status and delivered_at into
-- public.store_shipments (the behaviour that let a merchant's word show an arrival). It reverses exactly the fragments the migration patched, in reverse order,
-- on the LIVE definition, and fails loudly if a fragment is not found exactly once (for example when a later migration has already changed the function).
do $rb$
declare
  v_def text;
  v_frag text[][] := array[
    -- [new fragment (what the migration wrote), old fragment (what it replaced)] in the migration's order; they are applied below from the last to the first
    array[E'  v_ship_status text;\n  v_ship_rec text;\n',
          E'  v_ship_status text;\n'],
    array[E'    v_ship_status := coalesce(nullif(v_ship->>''status'',''''), ''preparing'');\n    -- Only the carrier reports transit, delivery and return: the merchant''s word for them is recorded as "handed to the carrier".\n    v_ship_rec := case when v_ship_status in (''in_transit'',''out_for_delivery'',''delivered'',''returned'') then ''handed_to_carrier'' else v_ship_status end;\n',
          E'    v_ship_status := coalesce(nullif(v_ship->>''status'',''''), ''preparing'');\n'],
    array[E'left(v_ship_code, 160), v_ship_rec,\n',
          E'left(v_ship_code, 160), v_ship_status,\n'],
    array[E'              null);\n',
          E'              case when v_ship_status = ''delivered'' then now() end);\n'],
    array[E'private.can_shipping_transition(v_current_ship.shipping_status, v_ship_rec) then',
          E'private.can_shipping_transition(v_current_ship.shipping_status, v_ship_status) then'],
    array[E'          shipping_status = v_ship_rec,\n',
          E'          shipping_status = v_ship_status,\n'],
    array[E'          delivered_at = delivered_at,\n',
          E'          delivered_at = case when v_ship_status = ''delivered'' then coalesce(delivered_at, now()) else delivered_at end,\n']
  ];
  i integer;
begin
  select pg_get_functiondef('public.receive_store_order_notification(jsonb)'::regprocedure) into v_def;
  if v_def is null then raise exception 'receive_store_order_notification(jsonb) not found'; end if;
  for i in reverse array_length(v_frag, 1) .. 1 loop
    if (length(v_def) - length(replace(v_def, v_frag[i][1], ''))) / length(v_frag[i][1]) <> 1 then
      raise exception 'fragment % is not found exactly once in the live definition: %', i, v_frag[i][1];
    end if;
    v_def := replace(v_def, v_frag[i][1], v_frag[i][2]);
  end loop;
  execute v_def;
end
$rb$;
