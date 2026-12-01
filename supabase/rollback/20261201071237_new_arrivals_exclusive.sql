-- Rollback of 20261201071237_new_arrivals_exclusive: back to 30 Nov's one-row-per-perfume memory, the size-agnostic «قريبًا» list on it,
-- and the public offer functions that hand the store's own is_new_arrival flag through untouched.
create table if not exists private.product_first_offered (
  product_id uuid primary key references public.products (id) on delete cascade,
  first_offered_at timestamptz not null default now(),
  source text not null check (source in ('backfill', 'order', 'store_row'))
);
comment on table private.product_first_offered is 'The first time the platform had a real sale row for a perfume (not coming soon, with a price). A perfume with a row here is not NEW: it never comes back to the «قريبًا» section. Server-only.';
alter table private.product_first_offered enable row level security;
revoke all on table private.product_first_offered from public, anon, authenticated;

insert into private.product_first_offered (product_id, first_offered_at, source)
select h.product_id, min(h.first_offered_at), (array_agg(h.source order by h.first_offered_at))[1]
  from private.product_store_offered h
 group by h.product_id
on conflict (product_id) do nothing;

create or replace function private.stamp_product_first_offered()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'pg_catalog', 'public', 'private', 'pg_temp'
as $function$
begin
  insert into private.product_first_offered (product_id, source)
  select ps.product_id, 'store_row'
    from public.store_products sp
    join public.product_sizes ps on ps.id = sp.product_size_id
   where sp.id = new.id and sp.is_coming_soon is not true and sp.price is not null and sp.price > 0
  on conflict (product_id) do nothing;
  return null;
end
$function$;
revoke all on function private.stamp_product_first_offered() from public, anon, authenticated;

drop trigger if exists store_products_stamp_store_offered on public.store_products;
create constraint trigger store_products_stamp_first_offered
  after insert or update of price, is_coming_soon on public.store_products
  deferrable initially deferred
  for each row
  when (new.is_coming_soon is not true and new.price is not null and new.price > 0)
  execute function private.stamp_product_first_offered();

create or replace function private.fn_catalog_coming_soon_announcements()
 returns table(product_size_id uuid, product_id uuid, store_id uuid, store_name text, stock_unknown boolean)
 language sql
 stable security definer
 set search_path to 'pg_catalog', 'public', 'private', 'pg_temp'
as $function$
  SELECT DISTINCT ON (ps.id)
         ps.id,
         ps.product_id,
         s.id,
         s.name,
         (sp.stock_quantity IS NULL)
    FROM public.store_products sp
    JOIN public.stores s ON s.id = sp.store_id
    JOIN public.product_sizes ps ON ps.id = sp.product_size_id
    JOIN public.products p ON p.id = ps.product_id
   WHERE s.status = 'active'
     AND p.status = 'published'
     AND p.is_active
     AND sp.is_coming_soon IS TRUE
     AND NOT EXISTS (
       SELECT 1 FROM private.fn_catalog_eligible_offers() sale
        WHERE sale.product_id = ps.product_id
     )
     AND NOT EXISTS (
       SELECT 1 FROM private.product_first_offered f
        WHERE f.product_id = ps.product_id
     )
   ORDER BY ps.id, s.priority_rank ASC, s.id ASC, sp.id ASC;
$function$;

create or replace function private.fn_catalog_public_eligible_offers()
 returns table(store_product_id uuid, product_size_id uuid, product_id uuid, brand_id uuid, store_id uuid, store_name text, price numeric, currency text, stock_quantity integer, price_includes_tax boolean, price_includes_shipping boolean, last_synced_at timestamp with time zone, is_available boolean, sync_status text, store_status text, is_new_arrival boolean, is_coming_soon boolean, is_catalog_bestseller boolean)
 language sql
 stable security definer
 set search_path to 'pg_catalog', 'public', 'private', 'pg_temp'
as $function$
  SELECT offer.store_product_id,
         offer.product_size_id,
         offer.product_id,
         offer.brand_id,
         offer.store_id,
         offer.store_name,
         offer.price,
         offer.currency,
         offer.stock_quantity,
         offer.price_includes_tax,
         offer.price_includes_shipping,
         offer.last_synced_at,
         offer.is_available,
         offer.sync_status,
         offer.store_status,
         offer.is_new_arrival,
         offer.is_coming_soon,
         offer.is_catalog_bestseller
  FROM private.fn_catalog_eligible_offers() AS offer;
$function$;

create or replace function private.fn_catalog_public_platform_offers()
 returns table(store_product_id uuid, product_size_id uuid, product_id uuid, brand_id uuid, store_id uuid, store_name text, price numeric, currency text, stock_quantity integer, price_includes_tax boolean, price_includes_shipping boolean, last_synced_at timestamp with time zone, is_available boolean, sync_status text, store_status text, is_new_arrival boolean, is_coming_soon boolean, is_catalog_bestseller boolean)
 language sql
 stable security definer
 set search_path to 'pg_catalog', 'public', 'private', 'pg_temp'
as $function$
  SELECT DISTINCT ON (offer.product_size_id)
         offer.store_product_id,
         offer.product_size_id,
         offer.product_id,
         offer.brand_id,
         offer.store_id,
         offer.store_name,
         offer.price,
         offer.currency,
         offer.stock_quantity,
         offer.price_includes_tax,
         offer.price_includes_shipping,
         offer.last_synced_at,
         offer.is_available,
         offer.sync_status,
         offer.store_status,
         offer.is_new_arrival,
         offer.is_coming_soon,
         offer.is_catalog_bestseller
  FROM private.fn_catalog_eligible_offers() AS offer
  WHERE offer.store_status = 'active'
  ORDER BY offer.product_size_id,
           offer.price ASC,
           offer.commission_rate DESC,
           offer.priority_rank ASC,
           offer.store_id ASC,
           offer.store_product_id ASC;
$function$;

drop function if exists private.stamp_product_store_offered();
drop table if exists private.product_store_offered;
