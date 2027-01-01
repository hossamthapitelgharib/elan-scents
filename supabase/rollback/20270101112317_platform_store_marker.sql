-- Rollback of 20270101112317_platform_store_marker: removes the platform-store mark, its two guards, the one-store index and the no-commission check.
-- WARNING: if the platform store row exists it stays as an ordinary store (commission 0) after this; inactivate or delete that row first, because an unmarked store with
-- an integration could then be linked as a merchant and would be ready to take orders through the merchant cycle.
drop trigger if exists guard_platform_store_integration on public.store_integrations;
drop trigger if exists guard_platform_store_flag on public.stores;
drop function if exists private.guard_platform_store_integration();
drop function if exists private.guard_platform_store_flag();
alter table public.stores drop constraint if exists stores_platform_store_no_commission;
drop index if exists public.stores_one_platform_store;
alter table public.stores drop column if exists is_platform_store;
