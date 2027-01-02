-- Rollback of the best-seller sale-proof change: the view and the function count a completed or delivered order without the carrier's proof again.
do $m$
declare
  v_def text;
  v_new text;
  v_o0 constant text := $o$AND r.sale_proven_at IS NOT NULL AND (r.status = 'completed'::text AND r.reconciliation_status = 'matched'::text OR r.status = 'delivered'::text AND (r.reconciliation_status = ANY (ARRAY['matched'::text, 'pending'::text])))$o$;
  v_n0 constant text := $o$AND (r.status = 'completed'::text AND r.reconciliation_status = 'matched'::text OR r.status = 'delivered'::text AND (r.reconciliation_status = ANY (ARRAY['matched'::text, 'pending'::text])))$o$;
  v_o1 constant text := $o$COALESCE(r.checkout_session_id, r.id) AS purchase_id, r.store_id, r.status, r.reconciliation_status, r.sale_proven_at, r.user_id,$o$;
  v_n1 constant text := $o$COALESCE(r.checkout_session_id, r.id) AS purchase_id, r.store_id, r.status, r.reconciliation_status, r.user_id,$o$;
  v_o2 constant text := $o$COALESCE(sale_proven_at IS NOT NULL AND ((status = 'completed' AND reconciliation_status = 'matched') OR (status = 'delivered' AND reconciliation_status IN ('matched','pending'))), false) AS status_eligible$o$;
  v_n2 constant text := $o$COALESCE((status = 'completed' AND reconciliation_status = 'matched') OR (status = 'delivered' AND reconciliation_status IN ('matched','pending')), false) AS status_eligible$o$;
begin
  -- the view
  select pg_get_viewdef('public.registered_customer_best_sellers'::regclass, true) into v_def;
  if (length(v_def) - length(replace(v_def, v_o0, ''))) <> length(v_o0) then raise exception 'registered_customer_best_sellers: the status line was not found exactly once'; end if;
  execute 'create or replace view public.registered_customer_best_sellers as ' || replace(v_def, v_o0, v_n0);
  -- the platform function (the audit and the ranking page)
  select pg_get_functiondef('public.platform_registered_customer_best_sellers(text, integer, integer)'::regprocedure) into v_def;
  if (length(v_def) - length(replace(v_def, v_o1, ''))) <> length(v_o1) or (length(v_def) - length(replace(v_def, v_o2, ''))) <> length(v_o2) then raise exception 'platform_registered_customer_best_sellers: a line was not found exactly once'; end if;
  v_new := replace(replace(v_def, v_o1, v_n1), v_o2, v_n2);
  execute v_new;
end
$m$;
