-- F7 (docs/handoff.ar.md, stage 4 list): the merchant's second notice must not rewrite the shipping and the total that were pinned.
-- receive_store_order_notification wrote shipping_amount and total_amount from the merchant's payload on EVERY notice, even one that did not match:
-- a notice with a different total replaced the total the customer was asked to pay (fixed at approval) in "طلباتي" and in the store and admin panels.
-- Now the two amounts are written only by a MATCHED notice (the same rule the function already states for the merchant's order and invoice numbers);
-- the payload of a notice that does not match stays in latest_store_payload and in the notification log, which is where the reconciliation reads it.
-- The live definition is changed by a guarded text replacement (each old text must occur exactly once), because several migrations have rewritten this function.
do $m$
declare
  v_def text;
  v_new text;
  v_old_ship constant text := $o$shipping_amount = case when p_payload ? 'shipping' then (p_payload->>'shipping')::numeric else shipping_amount end,$o$;
  v_new_ship constant text := $o$shipping_amount = case when v_match and p_payload ? 'shipping' then (p_payload->>'shipping')::numeric else shipping_amount end,$o$;
  v_old_total constant text := $o$total_amount = case when p_payload ? 'total' then (p_payload->>'total')::numeric else total_amount end,$o$;
  v_new_total constant text := $o$total_amount = case when v_match and p_payload ? 'total' then (p_payload->>'total')::numeric else total_amount end,$o$;
begin
  select pg_get_functiondef('public.receive_store_order_notification(jsonb)'::regprocedure) into v_def;
  if (length(v_def) - length(replace(v_def, v_old_ship, ''))) <> length(v_old_ship) then
    raise exception 'receive_store_order_notification: the shipping_amount line was not found exactly once';
  end if;
  if (length(v_def) - length(replace(v_def, v_old_total, ''))) <> length(v_old_total) then
    raise exception 'receive_store_order_notification: the total_amount line was not found exactly once';
  end if;
  v_new := replace(replace(v_def, v_old_ship, v_new_ship), v_old_total, v_new_total);
  execute v_new;
end
$m$;
