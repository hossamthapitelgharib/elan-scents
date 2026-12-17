-- Owner's decision 2026-12-16 on the order of the best-sellers filter: «واجعل الترتيب فى فلتر الاكثر مبيعا حسب السعر العطر من الاعلى للاقل» (his answer to the open
-- question of 15 Dec 2026: how to order the perfumes a store's own best-sellers section names).
--
--   * private.fn_storefront_product_rankings(): the third group of the sales rank (the perfumes a store's own best-sellers section names, with no figure behind them) is ordered
--     by the PRICE of the perfume, the dearest first; ties share a rank (the shelf breaks them with its own sort). The price of a perfume is the price the platform shows for it:
--     the cheapest eligible offer of each size (private.fn_catalog_public_platform_offers), and for a perfume with several sizes the dearest of those. The place a store gives
--     a perfume (store_products.catalog_bestseller_rank) is still stored as the store said it; it no longer orders anything.
--   * the first two groups (the perfumes that passed the bar, then the perfumes a store sent a figure for), the bar, views, searches and ratings are the same lines as in
--     supabase/migrations/20261214062904_best_seller_platform_bar.sql: only the third group's order and the way it finds its members change.
-- Rollback: supabase/rollback/<this version>_best_seller_price_order.sql (the function returns to the text of 20261214062904).

create or replace function private.fn_storefront_product_rankings()
 returns table(product_id uuid, sales_rank integer, sales_source text, views_rank integer, views_source text, searches_rank integer, searches_source text, rating_rank integer, rating_source text)
 language sql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
  with offered as (
    -- the price of a perfume is the price the platform shows for it: the cheapest eligible offer of each of its sizes, and the dearest of its sizes
    select o.product_id, max(o.price) as price
      from private.fn_catalog_public_platform_offers() o
      join public.products p on p.id = o.product_id and p.status = 'published' and p.is_active
     group by o.product_id
  ), sect as (
    -- a perfume is in a store's best-sellers section when an ELIGIBLE offer of an active store carries the store's mark (the same eligibility as the offer the
    -- platform shows: available, synced, in stock or no count, priced, EGP)
    select distinct e.product_id
      from private.fn_catalog_eligible_offers() e
     where e.is_catalog_bestseller and e.store_status = 'active'
  ), m as (
    select f.product_id, f.price,
           s.sales_count as sales, s.sales_source as ssrc,
           s.views_count as views, s.views_source as vsrc,
           s.search_count as searches, s.search_source as qsrc,
           s.average_rating as ar, s.reviews_count as rn, s.rating_source as rsrc,
           coalesce(s.average_rating >= 3.00 and s.rating_top_source_count >= 3, false) as rated,
           -- the bar (owner, 13 Dec 2026): ONE size of this perfume sold MORE than the bar's bottles through the platform (public.product_stats.platform_top_size_units)
           (coalesce(s.platform_top_size_units, 0) > private.best_seller_platform_bar()) as passed,
           -- a store's own sales figure (a number a store sent, alone or averaged with the platform's)
           coalesce(s.sales_source in ('store_catalog', 'combined'), false) as sfig,
           (t.product_id is not null) as insec
      from offered f
      left join public.product_stats s on s.product_id = f.product_id
      left join sect t on t.product_id = f.product_id
  ), r as (
    select m.*,
           rank() over (partition by passed order by sales desc nulls last) as pass_r,
           count(*) filter (where passed) over () as n_pass,
           rank() over (partition by (not passed and sfig) order by sales desc nulls last) as fig_r,
           count(*) filter (where not passed and sfig) over () as n_fig,
           rank() over (partition by (not passed and not sfig and insec) order by price desc nulls last) as sect_r,
           rank() over (partition by (vsrc is not null) order by views desc) as views_r,
           rank() over (partition by (qsrc is not null) order by searches desc) as searches_r,
           rank() over (partition by rated order by ar desc nulls last, rn desc nulls last) as rating_r
      from m
  )
  select r.product_id,
         case when r.passed then r.pass_r::integer
              when r.sfig then (r.n_pass + r.fig_r)::integer
              when r.insec then (r.n_pass + r.n_fig + r.sect_r)::integer end,
         case when r.passed or r.sfig then r.ssrc
              when r.insec then 'store_catalog' end,
         case when r.vsrc is not null then r.views_r::integer end, r.vsrc,
         case when r.qsrc is not null then r.searches_r::integer end, r.qsrc,
         case when r.rated then r.rating_r::integer end, case when r.rated then r.rsrc end
    from r
   where r.passed or r.sfig or r.insec or r.vsrc is not null or r.qsrc is not null or r.rated;
$function$;

comment on function private.fn_storefront_product_rankings() is
  'Ranks of the four storefront rankings for the perfumes offered right now. Sales, in three groups: (1) the perfumes the platform itself sold MORE than private.best_seller_platform_bar() bottles of in ONE size (registered customers, completed or delivered orders net of returns: public.product_stats.platform_top_size_units), by their final sales figure; (2) then the perfumes a store sent a sales figure for, by that figure; (3) then the perfumes a store''s own best-sellers section names (store_products.is_catalog_bestseller on an eligible offer of an active store), by their PRICE, the dearest first (the price the platform shows: the cheapest eligible offer of each size, and the dearest of a perfume''s sizes; owner, 16 Dec 2026), ties share a rank. A perfume in none of the three has no sales rank, however many bottles the platform sold of it. Views and searches rank their final figures; the rating rank exists only for perfumes with >= 3 ratings at one participant and final stars >= 3.00, ordered by stars then by ratings count. Ties share a rank.';
