-- Owner's decision 2026-12-18/19 on the order of «الأكثر بحثًا»: «الأكثر بحثا ترتيبة الاحدث بحثا» — the most recently searched perfume first, not the one with the biggest
-- search figure.
--
--   * private.fn_storefront_product_rankings(): ONLY the searches rank changes. Membership is the same (a perfume with a search figure, offered right now); the order is the
--     latest moment anything says the perfume was searched for (the new lastq: a visitor's or a registered customer's search on the platform, or the moment an active store
--     reported its search figure for one of its sizes), the newest first; the same moment is ordered by the search figure, the biggest first, and what stays equal shares a
--     rank (the shelf breaks it with its own sort, the dearest first). Everything else (sales, views, ratings, the bar, the groups) is the text of
--     supabase/migrations/20261216062136_best_seller_price_order.sql, unchanged.
--   * honest limit: a store gives a report date for its search figure, not the day of each search; the archived totals date nothing (they carry the day they were archived).
-- Rollback: supabase/rollback/20261219141705_searches_newest_first.sql (the function returns to the text of 20261216062136).

create or replace function private.fn_storefront_product_rankings()
 RETURNS TABLE(product_id uuid, sales_rank integer, sales_source text, views_rank integer, views_source text, searches_rank integer, searches_source text, rating_rank integer, rating_source text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
  ), lastq as (
    -- the latest moment anything says the perfume was searched for (owner, 19 Dec 2026: «الأكثر بحثًا» is the most recently searched first): a visitor's or a registered
    -- customer's search on the platform, or the moment an active store reported its search figure for one of the perfume's sizes (a store gives a report date, not the
    -- day of each search). The archived totals (private.product_activity_archive) carry the day they were archived, not the day of the searches, so they date nothing.
    select x.product_id, max(x.at) as at
      from (
        select a.product_id, a.last_seen_at as at
          from public.guest_product_analytics a
         where a.event_type = 'search'
        union all
        select e.product_id, e.occurred_at
          from public.customer_product_events e
         where e.user_id is not null and e.event_type = 'search'
        union all
        select ps.product_id, t.reported_at
          from public.store_catalog_most_searched t
          join public.stores st on st.id = t.store_id and st.status = 'active'
          join public.product_sizes ps on ps.id = t.product_size_id
      ) x
     where x.product_id is not null
     group by x.product_id
  ), m as (
    select f.product_id, f.price,
           s.sales_count as sales, s.sales_source as ssrc,
           s.views_count as views, s.views_source as vsrc,
           s.search_count as searches, s.search_source as qsrc, q.at as lastq,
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
      left join lastq q on q.product_id = f.product_id
  ), r as (
    select m.*,
           rank() over (partition by passed order by sales desc nulls last) as pass_r,
           count(*) filter (where passed) over () as n_pass,
           rank() over (partition by (not passed and sfig) order by sales desc nulls last) as fig_r,
           count(*) filter (where not passed and sfig) over () as n_fig,
           rank() over (partition by (not passed and not sfig and insec) order by price desc nulls last) as sect_r,
           rank() over (partition by (vsrc is not null) order by views desc) as views_r,
           -- the most recently searched first; the same moment shares the figure's order (the most searched first), then a rank
           rank() over (partition by (qsrc is not null) order by lastq desc nulls last, searches desc) as searches_r,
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
