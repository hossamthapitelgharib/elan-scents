-- Rollback of 20261205185442_store_ready_needs_return_window: a store is ready again without a return window (its order code, endpoint, secret and payment hosts still count).
-- WARNING: a store linked meanwhile without a return window would then take orders whose commission is never worked out (accrue_store_order_commission skips them silently).
create or replace function private.store_order_ready(p_store_id uuid)
returns boolean language sql stable security definer set search_path to 'public', 'private', 'pg_temp' as $function$
  select exists (
    select 1 from public.store_integrations i join public.stores s on s.id = i.store_id
    where i.store_id = p_store_id and s.status = 'active' and i.enabled
      and nullif(btrim(s.order_code), '') is not null
      and i.order_endpoint is not null and char_length(btrim(i.webhook_secret)) >= 16
      and cardinality(i.payment_hosts) > 0);
$function$;
