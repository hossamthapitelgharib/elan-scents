-- Rollback of 20261204193542_catalog_store_sync: removes the sync functions and the run log and puts the waiting-item status list back.
-- Waiting items the reconcile marked 'gone' return to 'waiting' (they are re-evaluated by the next send). Offers and bundles the reconcile marked 'stale'
-- are NOT touched here: the next send of the store brings each one back by itself (the door sets sync_status = 'synced').
begin;

drop function if exists public.catalog_sync_finish(uuid, uuid, boolean);
drop function if exists public.catalog_sync_receive(uuid, uuid, jsonb, text);
drop function if exists public.catalog_sync_begin(uuid, text);
drop table if exists public.catalog_sync_runs;

update public.catalog_waiting_items set status = 'waiting' where status = 'gone';
alter table public.catalog_waiting_items drop constraint catalog_waiting_items_status_check;
alter table public.catalog_waiting_items
  add constraint catalog_waiting_items_status_check check (status = any (array['waiting'::text, 'held'::text]));

commit;
