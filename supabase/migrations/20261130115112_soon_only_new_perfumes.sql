-- «قريبًا» / «إصدارات مرتقب وصولها» is for a NEW perfume only (owner, 30 Nov 2026):
--   the section shows only while at least one store announces a perfume that (1) no store offers for sale now, at any size, and
--   (2) the platform never showed before. A perfume a store flips back to "coming soon" after it was on sale is not new.
-- The platform had no memory of what it showed, so this adds one: private.product_first_offered, one row per perfume, written the first time a store's row
-- for it is a real sale row (not "coming soon", with a price). It is filled for every perfume that already has such a row (they were all shown), and kept by a
-- trigger that looks at the row as it is when the transaction ends (the catalog entry point inserts a row and sets its "coming soon" word in a second statement).
-- Server-only: nothing is granted to any client role.

create table if not exists private.product_first_offered (
  product_id uuid primary key references public.products (id) on delete cascade,
  first_offered_at timestamptz not null default now(),
  source text not null check (source in ('backfill', 'order', 'store_row'))
);
comment on table private.product_first_offered is 'The first time the platform had a real sale row for a perfume (not coming soon, with a price). A perfume with a row here is not NEW: it never comes back to the «قريبًا» section. Server-only.';
alter table private.product_first_offered enable row level security;
revoke all on table private.product_first_offered from public, anon, authenticated;

insert into private.product_first_offered (product_id, first_offered_at, source)
select ps.product_id, min(sp.created_at), 'backfill'
  from public.store_products sp
  join public.product_sizes ps on ps.id = sp.product_size_id
 where sp.is_coming_soon is not true and sp.price is not null and sp.price > 0
 group by ps.product_id
on conflict (product_id) do nothing;

insert into private.product_first_offered (product_id, first_offered_at, source)
select i.product_id, min(i.created_at), 'order'
  from public.store_order_request_items i
 where i.product_id is not null
 group by i.product_id
on conflict (product_id) do nothing;

create or replace function private.stamp_product_first_offered()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'pg_catalog', 'public', 'private', 'pg_temp'
as $function$
begin
  /* the row as it is NOW, not as it was when the event happened: the entry point inserts the row and a second statement sets its "coming soon" word */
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

drop trigger if exists store_products_stamp_first_offered on public.store_products;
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
     /* a NEW perfume only: no store sells it now, at any size... */
     AND NOT EXISTS (
       SELECT 1 FROM private.fn_catalog_eligible_offers() sale
        WHERE sale.product_id = ps.product_id
     )
     /* ...and the platform never had a sale row for it before */
     AND NOT EXISTS (
       SELECT 1 FROM private.product_first_offered f
        WHERE f.product_id = ps.product_id
     )
   ORDER BY ps.id, s.priority_rank ASC, s.id ASC, sp.id ASC;
$function$;
