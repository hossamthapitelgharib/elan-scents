-- Élan Store: the platform's own store (owner, 31 December 2026: «Élan Store هيكون متجر خاص بالمنصة ... مفيش ربط ... رفع الكتالوج وأي تعديلات من خلال الإدارة
-- وكذلك عملية الدفع هتكون مع المنصة»). This migration only gives such a store an identity and fences it off from what belongs to merchants; the order cycle of the
-- platform store is designed in docs/platform-store.ar.md and is built in later steps. Nothing about any existing store changes: the column defaults to false.
--
--   * stores.is_platform_store marks it, and at most one store can carry the mark.
--   * The platform is the seller, so no commission is ever owed to itself: the mark needs commission_rate = 0 (release_due_commissions only claims amounts above 0).
--   * The platform store is never linked as a merchant: no store_integrations row can be written for it (no endpoint, no secret, no payment hosts).
--   * The mark cannot be switched on or off for a store that already has an integration or an order.
alter table public.stores add column if not exists is_platform_store boolean not null default false;

create unique index if not exists stores_one_platform_store on public.stores ((true)) where is_platform_store;

alter table public.stores drop constraint if exists stores_platform_store_no_commission;
alter table public.stores add constraint stores_platform_store_no_commission check (not is_platform_store or commission_rate = 0);

create or replace function private.guard_platform_store_flag()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'private', 'pg_temp'
as $function$
begin
  if new.is_platform_store is distinct from old.is_platform_store
     and (exists (select 1 from public.store_integrations i where i.store_id = old.id)
          or exists (select 1 from public.store_order_requests r where r.store_id = old.id)) then
    raise exception 'The platform-store mark cannot change once the store has an integration or orders' using errcode = 'P0001';
  end if;
  return new;
end;
$function$;
drop trigger if exists guard_platform_store_flag on public.stores;
create trigger guard_platform_store_flag before update of is_platform_store on public.stores
  for each row execute function private.guard_platform_store_flag();

create or replace function private.guard_platform_store_integration()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'private', 'pg_temp'
as $function$
begin
  if exists (select 1 from public.stores s where s.id = new.store_id and s.is_platform_store) then
    raise exception 'The platform store is run by the platform and is never linked as a merchant' using errcode = 'P0001';
  end if;
  return new;
end;
$function$;
drop trigger if exists guard_platform_store_integration on public.store_integrations;
create trigger guard_platform_store_integration before insert or update of store_id on public.store_integrations
  for each row execute function private.guard_platform_store_integration();

revoke all on function private.guard_platform_store_flag(), private.guard_platform_store_integration() from public, anon, authenticated;
