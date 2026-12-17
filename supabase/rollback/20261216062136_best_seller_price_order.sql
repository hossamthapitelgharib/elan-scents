-- Rollback of the best-sellers price order (owner, 16 Dec 2026): the third group of the sales rank goes back to the order the stores' sections gave it, by the best place any
-- store gives a perfume (ties share a rank, a mark without a place last): the text of 20261214062904_best_seller_platform_bar.

create or replace function private.fn_storefront_product_rankings()
 returns table(product_id uuid, sales_rank integer, sales_source text, views_rank integer, views_source text, searches_rank integer, searches_source text, rating_rank integer, rating_source text)
 language sql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
  with offered as (
    select distinct o.product_id
      from private.fn_catalog_public_platform_offers() o
      join public.products p on p.id = o.product_id and p.status = 'published' and p.is_active
  ), sect as (
    -- a perfume is in a store's best-sellers section when an ELIGIBLE offer of an active store carries the store's mark (the same eligibility as the offer the
    -- platform shows: available, synced, in stock or no count, priced, EGP); its place is the best (lowest) place any store gives it, null when none gives one
    select e.product_id, min(sp.catalog_bestseller_rank) as pos
      from private.fn_catalog_eligible_offers() e
      join public.store_products sp on sp.id = e.store_product_id
     where e.is_catalog_bestseller and e.store_status = 'active'
     group by e.product_id
  ), m as (
    select f.product_id,
           s.sales_count as sales, s.sales_source as ssrc,
           s.views_count as views, s.views_source as vsrc,
           s.search_count as searches, s.search_source as qsrc,
           s.average_rating as ar, s.reviews_count as rn, s.rating_source as rsrc,
           coalesce(s.average_rating >= 3.00 and s.rating_top_source_count >= 3, false) as rated,
           -- the bar (owner, 13 Dec 2026): ONE size of this perfume sold MORE than the bar's bottles through the platform (public.product_stats.platform_top_size_units)
           (coalesce(s.platform_top_size_units, 0) > private.best_seller_platform_bar()) as passed,
           -- a store's own sales figure (a number a store sent, alone or averaged with the platform's)
           coalesce(s.sales_source in ('store_catalog', 'combined'), false) as sfig,
           (t.product_id is not null) as insec, t.pos
      from offered f
      left join public.product_stats s on s.product_id = f.product_id
      left join sect t on t.product_id = f.product_id
  ), r as (
    select m.*,
           rank() over (partition by passed order by sales desc nulls last) as pass_r,
           count(*) filter (where passed) over () as n_pass,
           rank() over (partition by (not passed and sfig) order by sales desc nulls last) as fig_r,
           count(*) filter (where not passed and sfig) over () as n_fig,
           rank() over (partition by (not passed and not sfig and insec) order by pos asc nulls last) as sect_r,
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
  'Ranks of the four storefront rankings for the perfumes offered right now. Sales, in three groups: (1) the perfumes the platform itself sold MORE than private.best_seller_platform_bar() bottles of in ONE size (registered customers, completed or delivered orders net of returns: public.product_stats.platform_top_size_units), by their final sales figure; (2) then the perfumes a store sent a sales figure for, by that figure; (3) then the perfumes a store''s own best-sellers section names (store_products.is_catalog_bestseller on an eligible offer of an active store), by the best place any store gives them, ties share a rank, a mark without a place comes last. A perfume in none of the three has no sales rank, however many bottles the platform sold of it. Views and searches rank their final figures; the rating rank exists only for perfumes with >= 3 ratings at one participant and final stars >= 3.00, ordered by stars then by ratings count. Ties share a rank.';
