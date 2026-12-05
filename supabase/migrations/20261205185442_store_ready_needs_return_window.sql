-- A store is ready to take orders only when its return window is set. The owner fixes the window per store when the store is linked (5 December 2026): there is no
-- default, and a store without one must not receive an order at all, because no commission can be worked out without it (accrue_store_order_commission would skip it
-- silently). Everything else in the definition is as it was (the order code of the numbering migration included). No store is ready today (no integration exists), so
-- no live order flow changes.
create or replace function private.store_order_ready(p_store_id uuid)
returns boolean language sql stable security definer set search_path to 'public', 'private', 'pg_temp' as $function$
  select exists (
    select 1 from public.store_integrations i join public.stores s on s.id = i.store_id
    where i.store_id = p_store_id and s.status = 'active' and i.enabled
      and nullif(btrim(s.order_code), '') is not null
      and s.return_window_days is not null
      and i.order_endpoint is not null and char_length(btrim(i.webhook_secret)) >= 16
      and cardinality(i.payment_hosts) > 0);
$function$;
