-- Rollback of the F7 change: the two amounts are written from every notice again (the old, wrong behaviour).
do $m$
declare
  v_def text;
  v_new text;
  v_old_ship constant text := $o$shipping_amount = case when v_match and p_payload ? 'shipping' then (p_payload->>'shipping')::numeric else shipping_amount end,$o$;
  v_new_ship constant text := $o$shipping_amount = case when p_payload ? 'shipping' then (p_payload->>'shipping')::numeric else shipping_amount end,$o$;
  v_old_total constant text := $o$total_amount = case when v_match and p_payload ? 'total' then (p_payload->>'total')::numeric else total_amount end,$o$;
  v_new_total constant text := $o$total_amount = case when p_payload ? 'total' then (p_payload->>'total')::numeric else total_amount end,$o$;
begin
  select pg_get_functiondef('public.receive_store_order_notification(jsonb)'::regprocedure) into v_def;
  if (length(v_def) - length(replace(v_def, v_old_ship, ''))) <> length(v_old_ship)
     or (length(v_def) - length(replace(v_def, v_old_total, ''))) <> length(v_old_total) then
    raise exception 'receive_store_order_notification: the F7 lines were not found exactly once';
  end if;
  execute replace(replace(v_def, v_old_ship, v_new_ship), v_old_total, v_new_total);
end
$m$;
