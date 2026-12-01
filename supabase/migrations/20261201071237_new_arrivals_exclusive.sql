-- «وصل حديثًا» is a perfume that is new to the platform (owner, 1 Dec 2026), and the platform remembers WHICH STORE offered WHAT.
--
-- The owner's rule for «وصل حديثًا»: a perfume shows there while the store itself calls it new (its own «Latest Release» / «New Arrivals» section or label, or any way of saying
-- "just arrived") AND no other store offers it now or ever offered it on the platform; it leaves when the store takes it out of its own new section.
-- The 30 Nov rule for «قريبًا» is the same newness test: no store sells it now and the platform never had a sale row for it.
--
-- 30 Nov's memory (private.product_first_offered) was one row per perfume, so it could say "offered before" but not "by whom". This replaces it with one row per
-- (perfume, store): the first time THAT store had a real sale row for the perfume (not "coming soon", with a price). Both rules read it:
--   • «قريبًا»: no row for the perfume at all (nobody ever sold it);
--   • «وصل حديثًا»: no row for the perfume under any OTHER store (the effective is_new_arrival the storefront reads = the store's own flag AND that).
-- Server-only: nothing is granted to any client role. Rows are never deleted by the platform, so a store that drops a perfume later does not make it new again.

create table private.product_store_offered (
  product_id uuid not null references public.products (id) on delete cascade,
  store_id uuid not null references public.stores (id) on delete cascade,
  first_offered_at timestamptz not null default now(),
  source text not null check (source in ('backfill', 'order', 'store_row')),
  primary key (product_id, store_id)
);
comment on table private.product_store_offered is 'The first time each store had a real sale row (price, not coming soon) for a perfume, one row per perfume and store. «قريبًا» needs the perfume to have no row at all; «وصل حديثًا» needs it to have none under another store. Server-only.';
alter table private.product_store_offered enable row level security;
revoke all on table private.product_store_offered from public, anon, authenticated;

insert into private.product_store_offered (product_id, store_id, first_offered_at, source)
select ps.product_id, sp.store_id, min(sp.created_at), 'backfill'
  from public.store_products sp
  join public.product_sizes ps on ps.id = sp.product_size_id
 where sp.is_coming_soon is not true and sp.price is not null and sp.price > 0
 group by ps.product_id, sp.store_id
on conflict (product_id, store_id) do nothing;

insert into private.product_store_offered (product_id, store_id, first_offered_at, source)
select i.product_id, r.store_id, min(i.created_at), 'order'
  from public.store_order_request_items i
  join public.store_order_requests r on r.id = i.request_id
 where i.product_id is not null and r.store_id is not null
 group by i.product_id, r.store_id
on conflict (product_id, store_id) do nothing;

create or replace function private.stamp_product_store_offered()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'pg_catalog', 'public', 'private', 'pg_temp'
as $function$
begin
  /* the row as it is NOW, not as it was when the event happened: the entry point inserts the row and a second statement sets its "coming soon" word */
  insert into private.product_store_offered (product_id, store_id, source)
  select ps.product_id, sp.store_id, 'store_row'
    from public.store_products sp
    join public.product_sizes ps on ps.id = sp.product_size_id
   where sp.id = new.id and sp.is_coming_soon is not true and sp.price is not null and sp.price > 0
  on conflict (product_id, store_id) do nothing;
  return null;
end
$function$;
revoke all on function private.stamp_product_store_offered() from public, anon, authenticated;

drop trigger if exists store_products_stamp_first_offered on public.store_products;
create constraint trigger store_products_stamp_store_offered
  after insert or update of price, is_coming_soon on public.store_products
  deferrable initially deferred
  for each row
  when (new.is_coming_soon is not true and new.price is not null and new.price > 0)
  execute function private.stamp_product_store_offered();

/* «قريبًا»: the same list as 30 Nov, reading the new memory (a perfume nobody ever sold) */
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
     /* a NEW perfume only: no store sells it now, at any size... */
     AND NOT EXISTS (
       SELECT 1 FROM private.fn_catalog_eligible_offers() sale
        WHERE sale.product_id = ps.product_id
     )
     /* ...and no store ever had a sale row for it */
     AND NOT EXISTS (
       SELECT 1 FROM private.product_store_offered h
        WHERE h.product_id = ps.product_id
     )
   ORDER BY ps.id, s.priority_rank ASC, s.id ASC, sp.id ASC;
$function$;

/* «وصل حديثًا»: the flag the storefront reads is the store's own flag AND "no other store ever offered this perfume" */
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
         (offer.is_new_arrival IS TRUE
          AND NOT EXISTS (SELECT 1 FROM private.product_store_offered h
                           WHERE h.product_id = offer.product_id AND h.store_id <> offer.store_id)),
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
         (offer.is_new_arrival IS TRUE
          AND NOT EXISTS (SELECT 1 FROM private.product_store_offered h
                           WHERE h.product_id = offer.product_id AND h.store_id <> offer.store_id)),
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

/* retire 30 Nov's one-row-per-perfume memory: the new table says everything it did (a perfume with any row there was offered before) */
drop function if exists private.stamp_product_first_offered();
drop table if exists private.product_first_offered;
