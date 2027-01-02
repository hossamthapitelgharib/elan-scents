-- Stage 4 (the `completed` status, docs/handoff.ar.md item 8): a sale counts for the best sellers only when the CARRIER has proven the delivery.
-- registered_customer_best_sellers and platform_registered_customer_best_sellers counted an order once its status was `completed` and matched, and that status is written by the
-- merchant's own second notice: a sale the merchant merely reported (it may never be delivered, or be refused at the door) counted for the ranking and for the platform's 50-bottle bar.
-- The platform's rule is that no financial or logistic fact is proven by the merchant's word alone (docs/purchase-flow-final.ar.md rule 3, step 10) and that the sale is proven by the
-- carrier's delivery (store_order_requests.sale_proven_at, written only by private.apply_delivery_proof from a carrier notice). So an order now also needs sale_proven_at.
-- The status rules themselves (completed and matched, or delivered and matched or pending), the returns, and the audit buckets are unchanged: an order that is completed or delivered
-- but not yet proven falls in the existing "review or mismatch" bucket, so the audit still adds up to the registered units.
-- The live definitions are changed by guarded text replacements (each old text must occur exactly once), because several migrations have rewritten them.
do $m$
declare
  v_def text;
  v_new text;
  v_o0 constant text := $o$AND (r.status = 'completed'::text AND r.reconciliation_status = 'matched'::text OR r.status = 'delivered'::text AND (r.reconciliation_status = ANY (ARRAY['matched'::text, 'pending'::text])))$o$;
  v_n0 constant text := $o$AND r.sale_proven_at IS NOT NULL AND (r.status = 'completed'::text AND r.reconciliation_status = 'matched'::text OR r.status = 'delivered'::text AND (r.reconciliation_status = ANY (ARRAY['matched'::text, 'pending'::text])))$o$;
  v_o1 constant text := $o$COALESCE(r.checkout_session_id, r.id) AS purchase_id, r.store_id, r.status, r.reconciliation_status, r.user_id,$o$;
  v_n1 constant text := $o$COALESCE(r.checkout_session_id, r.id) AS purchase_id, r.store_id, r.status, r.reconciliation_status, r.sale_proven_at, r.user_id,$o$;
  v_o2 constant text := $o$COALESCE((status = 'completed' AND reconciliation_status = 'matched') OR (status = 'delivered' AND reconciliation_status IN ('matched','pending')), false) AS status_eligible$o$;
  v_n2 constant text := $o$COALESCE(sale_proven_at IS NOT NULL AND ((status = 'completed' AND reconciliation_status = 'matched') OR (status = 'delivered' AND reconciliation_status IN ('matched','pending'))), false) AS status_eligible$o$;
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
