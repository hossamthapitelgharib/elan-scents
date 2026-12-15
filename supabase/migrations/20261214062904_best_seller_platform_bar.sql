-- Owner's decision 2026-12-13/14 on the best-sellers rule: «العطور المباعة من خلال المنصة شرط تقدمها على كلام المتاجر أنها تحقق على الأقل عدد 50 زجاجة مبيعات من خلال المنصة»,
-- «مفيش عطور مباعة من خلال المنصة تتقدم على كلام المتاجر الا اللتى تحقق مبيعات أكثر من عدد 50 زجاجة عطر ... كلام المتاجر يسبق كلام المنصة طالما العدد المباع فعليا من خلال المنصة
-- لم يتجاوز عدد 50 زجاجة عطر من عطر محدد»; his answers: MORE than 50 (51 and up), counted PER SIZE, and a perfume under the bar appears only if a store's section names it.
--
--   * public.product_stats.platform_top_size_units: the bottles of the best-selling size of the perfume through the platform (registered customers, completed or delivered
--     orders net of returns, read from public.registered_customer_best_sellers: the one definition of a platform sale); refreshed every 5 minutes with the rest;
--   * private.best_seller_platform_bar(): the bar, one number in one place (50; the rule is "more than");
--   * private.fn_storefront_product_rankings(): the sales rank in three groups (see the comment on the function): perfumes that passed the bar, then the perfumes a store sent
--     a figure for, then the perfumes a store's best-sellers section names; any other perfume has no sales rank. Views, searches and ratings are the same lines as before;
--   * the order of the perfumes that passed the bar is the final sales figure of product_stats as the 9 Nov 2026 rule makes it (this migration does not touch that rule);
--   * the table is refreshed at the end so the new column holds today's figures.
-- Rollback: supabase/rollback/<this version>_best_seller_platform_bar.sql (the column and the bar are dropped, the two functions return to their previous text).

alter table public.product_stats
  add column platform_top_size_units integer not null default 0,
  add constraint product_stats_platform_top_size_nonnegative check (platform_top_size_units >= 0);

comment on column public.product_stats.platform_top_size_units is
  'Bottles sold through the platform of the best-selling SIZE of this perfume (registered customers, completed or delivered orders, net of returns): the figure the best-sellers bar is measured on. Written only by private.refresh_product_stats.';

create or replace function private.best_seller_platform_bar()
 returns integer
 language sql
 stable
as $function$ select 50 $function$;

comment on function private.best_seller_platform_bar() is
  'The bar (owner, 13 Dec 2026): a perfume sold through the platform goes ahead of the perfumes the stores'' best-sellers sections name only when ONE of its sizes sold MORE than this many bottles through the platform.';

revoke all on function private.best_seller_platform_bar() from public, anon, authenticated;

create or replace function private.refresh_product_stats(p_products uuid[] default null::uuid[])
 returns integer
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  v_changed integer;
begin
  with act as (
    select a.product_id, a.sales_count::bigint as sales, a.views_count::bigint as views, a.search_count::bigint as searches
      from private.fn_product_public_activity() a
  ), top_size as (
    -- the bottles of the best-selling SIZE of each perfume through the platform: the figure of the best-sellers bar (one size, not all of them together);
    -- public.registered_customer_best_sellers already holds, per perfume, the net units of each size (registered customers, completed or delivered, minus returns)
    select b.product_id, max((e.value ->> 'units')::bigint) as units
      from public.registered_customer_best_sellers b
     cross join lateral jsonb_array_elements(b.size_breakdown) e
     group by b.product_id
  ), store_sales as (
    select ps.product_id, sum(t.units_sold)::bigint as v
      from public.store_catalog_best_sellers t
      join public.stores st on st.id = t.store_id and st.status = 'active'
      join public.product_sizes ps on ps.id = t.product_size_id
     group by ps.product_id
  ), store_views as (
    select ps.product_id, sum(t.views_count)::bigint as v
      from public.store_catalog_most_viewed t
      join public.stores st on st.id = t.store_id and st.status = 'active'
      join public.product_sizes ps on ps.id = t.product_size_id
     group by ps.product_id
  ), store_searches as (
    select ps.product_id, sum(t.searches_count)::bigint as v
      from public.store_catalog_most_searched t
      join public.stores st on st.id = t.store_id and st.status = 'active'
      join public.product_sizes ps on ps.id = t.product_size_id
     group by ps.product_id
  ), calc as (
    select p.id as product_id,
           round((coalesce(a.views, 0) + coalesce(sv.v, 0)) / 2.0)::bigint as views,
           case when coalesce(a.views, 0) > 0 and coalesce(sv.v, 0) > 0 then 'combined'
                when coalesce(a.views, 0) > 0 then 'customers'
                when coalesce(sv.v, 0) > 0 then 'store_catalog' end as views_source,
           round((coalesce(a.sales, 0) + coalesce(ss.v, 0)) / 2.0)::bigint as sales,
           case when coalesce(a.sales, 0) > 0 and coalesce(ss.v, 0) > 0 then 'combined'
                when coalesce(a.sales, 0) > 0 then 'customers'
                when coalesce(ss.v, 0) > 0 then 'store_catalog' end as sales_source,
           round((coalesce(a.searches, 0) + coalesce(sq.v, 0)) / 2.0)::bigint as searches,
           case when coalesce(a.searches, 0) > 0 and coalesce(sq.v, 0) > 0 then 'combined'
                when coalesce(a.searches, 0) > 0 then 'customers'
                when coalesce(sq.v, 0) > 0 then 'store_catalog' end as search_source,
           r.average_rating, coalesce(r.ratings_count, 0) as reviews, coalesce(r.top_source_count, 0) as top_count, r.rating_source,
           coalesce(ts.units, 0) as top_size_units
      from public.products p
      left join act a on a.product_id = p.id
      left join top_size ts on ts.product_id = p.id
      left join store_sales ss on ss.product_id = p.id
      left join store_views sv on sv.product_id = p.id
      left join store_searches sq on sq.product_id = p.id
      left join private.fn_product_rating_sources() r on r.product_id = p.id
     where p_products is null or p.id = any (p_products)
  )
  insert into public.product_stats as t
    (product_id, views_count, views_source, sales_count, sales_source, search_count, search_source,
     average_rating, reviews_count, rating_top_source_count, rating_source, platform_top_size_units)
  select c.product_id,
         least(c.views, 2147483647)::integer, c.views_source,
         least(c.sales, 2147483647)::integer, c.sales_source,
         least(c.searches, 2147483647)::integer, c.search_source,
         c.average_rating, c.reviews, c.top_count, c.rating_source, least(c.top_size_units, 2147483647)::integer
    from calc c
  on conflict (product_id) do update
    set views_count = excluded.views_count, views_source = excluded.views_source,
        sales_count = excluded.sales_count, sales_source = excluded.sales_source,
        search_count = excluded.search_count, search_source = excluded.search_source,
        average_rating = excluded.average_rating, reviews_count = excluded.reviews_count,
        rating_top_source_count = excluded.rating_top_source_count, rating_source = excluded.rating_source,
        platform_top_size_units = excluded.platform_top_size_units
    where (t.views_count, t.views_source, t.sales_count, t.sales_source, t.search_count, t.search_source,
           t.average_rating, t.reviews_count, t.rating_top_source_count, t.rating_source, t.platform_top_size_units)
          is distinct from
          (excluded.views_count, excluded.views_source, excluded.sales_count, excluded.sales_source, excluded.search_count, excluded.search_source,
           excluded.average_rating, excluded.reviews_count, excluded.rating_top_source_count, excluded.rating_source, excluded.platform_top_size_units);
  get diagnostics v_changed = row_count;
  return v_changed;
end;
$function$;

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

select private.refresh_product_stats();
