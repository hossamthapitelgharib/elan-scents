-- Undo of supabase/migrations/<same version>_soon_only_new_perfumes.sql: the announcements function goes back to its definition of
-- 20261110081953_catalog_offer_stock_and_announcement_contract (a coming-soon size with no sale offer for that SIZE), and the memory of what was shown is dropped.
-- Run it in one transaction.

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
        WHERE sale.product_size_id = sp.product_size_id
     )
   ORDER BY ps.id, s.priority_rank ASC, s.id ASC, sp.id ASC;
$function$;

drop trigger if exists store_products_stamp_first_offered on public.store_products;
drop function if exists private.stamp_product_first_offered();
drop table if exists private.product_first_offered;
