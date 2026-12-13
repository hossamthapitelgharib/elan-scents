-- Rollback of 20261212185930_catalog_store_bestsellers.sql: gives back the entry point, the placing function, the waiting-room release, the content validation,
-- the platform-columns guard and the rankings function exactly as they were before (their text comes from the migrations that defined them last), then drops the
-- columns the migration added.
-- What a rollback loses: the PLACE a store gave a perfume in its best-sellers section (store_products.catalog_bestseller_rank, catalog_waiting_items' two
-- columns). The mark itself (store_products.is_catalog_bestseller) stays, as it was before; with the old rankings function it feeds no ranking again.

-- 1. the callers first (their old text does not know the new columns)
create or replace function private.catalog_release_waiting(p_brand uuid default null)
returns integer
language plpgsql
security definer
set search_path to 'public', 'private', 'pg_temp'
as $function$
declare
  r record;
  v_brand uuid;
  v_reason text;
  v_size uuid;
  n integer := 0;
begin
  for r in
    select w.*
      from public.catalog_waiting_items w
     where w.released_at is null and w.status = 'waiting'
       and (p_brand is null
            or w.brand_norm in (select private.bundle_norm(b.name) from public.brands b where b.id = p_brand and b.is_active
                                union
                                select a.alias_norm from public.catalog_brand_aliases a join public.brands b on b.id = a.brand_id and b.is_active where a.brand_id = p_brand))
     order by w.received_at, w.id
  loop
    begin
      v_brand := private.catalog_resolve_brand(r.brand_norm);
      if v_brand is null then continue; end if;
      v_reason := private.catalog_place_item(r.store_id, v_brand, r.name, r.gender, r.size_ml, r.price, r.stock_quantity, r.is_available, r.product_url, r.data_source,
                                             r.image_url, r.description, r.note_keys, r.occasion_keys, r.is_new_arrival, r.is_coming_soon);
      if v_reason is null then
        if jsonb_array_length(r.offers) > 0 then
          v_size := private.catalog_size_id(v_brand, r.name, r.size_ml);
          if v_size is not null then
            perform private.catalog_apply_offers(r.store_id, v_size, r.data_source, private.catalog_offer_titles(r.offers));
          end if;
        end if;
        update public.catalog_waiting_items set released_at = now(), last_error = null where id = r.id;
        n := n + 1;
      else
        update public.catalog_waiting_items set status = 'held', reason = v_reason, last_error = null where id = r.id;
      end if;
    exception when others then
      update public.catalog_waiting_items set last_error = left(sqlerrm, 300) where id = r.id;
    end;
  end loop;
  return n;
end
$function$;

create or replace function public.catalog_receive_items(p_store_id uuid, p_items jsonb, p_data_source text default 'store_catalog'::text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public', 'private', 'pg_temp'
as $function$
declare
  v_item jsonb;
  v_pos integer := 0;
  v_results jsonb := '[]'::jsonb;
  v_problem text;
  v_status text;
  v_reason text;
  v_note text;
  v_brand text;
  v_name text;
  v_size integer;
  v_price numeric;
  v_stock integer;
  v_available boolean;
  v_gender text;
  v_url text;
  v_bn text;
  v_nn text;
  v_brand_id uuid;
  v_kind text;
  v_out jsonb;
  v_has_offers boolean;
  v_offers jsonb;
  v_size_id uuid;
  v_cprob text;
  v_image text;
  v_desc text;
  v_notes text[];
  v_occs text[];
  v_new boolean;
  v_soon boolean;
  n_placed integer := 0;
  n_waiting integer := 0;
  n_held integer := 0;
  n_rejected integer := 0;
  n_bundles_published integer := 0;
  n_bundles_review integer := 0;
  n_bundles_declined integer := 0;
begin
  if p_store_id is null or not exists (select 1 from public.stores s where s.id = p_store_id) then
    raise exception 'unknown store' using errcode = '22023';
  end if;
  if p_data_source is null or p_data_source not in ('store_catalog', 'trial_catalog') then
    raise exception 'unknown data source' using errcode = '22023';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    raise exception 'p_items must be a JSON array of objects' using errcode = '22023';
  end if;
  if jsonb_array_length(p_items) > 1000 then
    raise exception 'at most 1000 items per call' using errcode = '22023';
  end if;

  for v_item in select e.value from jsonb_array_elements(p_items) as e loop
    v_pos := v_pos + 1;
    v_status := null;
    v_reason := null;
    v_note := null;
    v_kind := case when jsonb_typeof(v_item) = 'object' then coalesce(v_item ->> 'kind', 'perfume') else 'perfume' end;

    if v_kind = 'bundle' then
      v_out := private.catalog_receive_bundle(p_store_id, v_item, p_data_source);
      v_status := v_out ->> 'status';
      v_reason := v_out ->> 'reason';
    elsif v_kind <> 'perfume' then
      v_status := 'rejected';
      v_reason := 'kind_invalid';
    else
      v_problem := private.catalog_item_problem(v_item);
      if v_problem is null then
        v_problem := private.catalog_offers_problem(v_item -> 'offers');
      end if;
      if v_problem is not null then
        v_status := 'rejected';
        v_reason := v_problem;
      else
        v_brand := btrim(v_item ->> 'brand');
        v_name := btrim(v_item ->> 'name');
        v_size := (v_item ->> 'size_ml')::numeric::integer;
        v_price := round((v_item ->> 'price')::numeric, 2);
        v_stock := (v_item ->> 'stock_quantity')::numeric::integer;
        v_gender := nullif(v_item ->> 'gender', '');
        v_url := nullif(btrim(coalesce(v_item ->> 'product_url', '')), '');
        v_available := coalesce(case when jsonb_typeof(v_item -> 'available') = 'boolean' then (v_item ->> 'available')::boolean end, v_stock > 0);
        v_has_offers := jsonb_typeof(v_item -> 'offers') = 'array';
        v_offers := case when v_has_offers then to_jsonb(private.catalog_offer_titles(v_item -> 'offers')) else '[]'::jsonb end;
        v_bn := private.bundle_norm(v_brand);
        v_nn := private.bundle_norm(v_name);

        v_cprob := private.catalog_content_problem(v_item);
        v_image := null; v_desc := null; v_notes := null; v_occs := null; v_new := null; v_soon := null;
        if v_cprob is null then
          v_image := nullif(btrim(coalesce(v_item ->> 'image_url', '')), '');
          v_desc := nullif(btrim(coalesce(v_item ->> 'description', '')), '');
          v_notes := private.catalog_text_array(v_item -> 'note_keys');
          v_occs := private.catalog_text_array(v_item -> 'occasion_keys');
          v_new := case when jsonb_typeof(v_item -> 'new_arrival') = 'boolean' then (v_item ->> 'new_arrival')::boolean end;
          v_soon := case when jsonb_typeof(v_item -> 'coming_soon') = 'boolean' then (v_item ->> 'coming_soon')::boolean end;
        else
          v_note := left('content_not_saved: ' || v_cprob, 200);
        end if;

        if v_bn = '' then
          v_status := 'rejected'; v_reason := 'brand_missing';
        elsif v_nn = '' then
          v_status := 'rejected'; v_reason := 'name_missing';
        else
          begin
            v_brand_id := private.catalog_resolve_brand(v_bn);
            if v_brand_id is null then
              v_status := 'waiting';
            else
              v_reason := private.catalog_place_item(p_store_id, v_brand_id, v_name, v_gender, v_size, v_price, v_stock, v_available, v_url, p_data_source,
                                                     v_image, v_desc, v_notes, v_occs, v_new, v_soon);
              v_status := case when v_reason is null then 'placed' else 'held' end;
            end if;
          exception when others then
            v_status := 'held';
            v_reason := left(case when sqlerrm = 'ambiguous_brand' then sqlerrm else 'error: ' || sqlerrm end, 200);
          end;

          -- the merchant's offer sections of a perfume that is now placed (a perfume that waits keeps them with its waiting row)
          if v_status = 'placed' and v_has_offers then
            begin
              v_size_id := private.catalog_size_id(v_brand_id, v_name, v_size);
              if v_size_id is not null then
                perform private.catalog_apply_offers(p_store_id, v_size_id, p_data_source, private.catalog_offer_titles(v_item -> 'offers'));
              end if;
            exception when others then
              v_note := left('offers_not_saved: ' || sqlerrm, 200);
            end;
          end if;

          if v_status in ('waiting', 'held') then
            insert into public.catalog_waiting_items as w
              (store_id, data_source, brand_text, name, size_ml, gender, price, stock_quantity, is_available, product_url, status, reason, offers,
               image_url, description, note_keys, occasion_keys, is_new_arrival, is_coming_soon)
            values (p_store_id, p_data_source, v_brand, v_name, v_size, v_gender, v_price, v_stock, v_available, v_url, v_status, v_reason, v_offers,
                    v_image, v_desc, v_notes, v_occs, v_new, v_soon)
            on conflict (store_id, brand_norm, name_norm, size_ml) do update
              set data_source = excluded.data_source, brand_text = excluded.brand_text, name = excluded.name, gender = excluded.gender,
                  price = excluded.price, stock_quantity = excluded.stock_quantity, is_available = excluded.is_available,
                  product_url = excluded.product_url, status = excluded.status, reason = excluded.reason,
                  offers = case when v_has_offers then excluded.offers else w.offers end,
                  image_url = coalesce(excluded.image_url, w.image_url), description = coalesce(excluded.description, w.description),
                  note_keys = coalesce(excluded.note_keys, w.note_keys), occasion_keys = coalesce(excluded.occasion_keys, w.occasion_keys),
                  is_new_arrival = coalesce(excluded.is_new_arrival, w.is_new_arrival), is_coming_soon = coalesce(excluded.is_coming_soon, w.is_coming_soon),
                  released_at = null, last_error = null;
          else
            update public.catalog_waiting_items w
               set released_at = now(), reason = null, last_error = null
             where w.store_id = p_store_id and w.brand_norm = v_bn and w.name_norm = v_nn and w.size_ml = v_size and w.released_at is null;
          end if;
        end if;
      end if;
    end if;

    if v_status = 'placed' then n_placed := n_placed + 1;
    elsif v_status = 'waiting' then n_waiting := n_waiting + 1;
    elsif v_status = 'held' then n_held := n_held + 1;
    elsif v_status = 'bundle_published' then n_bundles_published := n_bundles_published + 1;
    elsif v_status = 'bundle_review' then n_bundles_review := n_bundles_review + 1;
    elsif v_status = 'bundle_declined' then n_bundles_declined := n_bundles_declined + 1;
    else n_rejected := n_rejected + 1;
    end if;
    v_results := v_results || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('pos', v_pos, 'status', v_status, 'reason', v_reason, 'note', v_note)));
  end loop;

  return jsonb_build_object('store_id', p_store_id, 'data_source', p_data_source, 'received', v_pos,
                            'placed', n_placed, 'waiting', n_waiting, 'held', n_held, 'rejected', n_rejected,
                            'bundles_published', n_bundles_published, 'bundles_review', n_bundles_review, 'bundles_declined', n_bundles_declined,
                            'items', v_results);
end
$function$;

create or replace function private.catalog_content_problem(p jsonb)
returns text
language plpgsql
immutable
set search_path = pg_catalog
as $function$
declare
  k text;
  e jsonb;
begin
  if jsonb_typeof(p) is distinct from 'object' then return null; end if;

  if jsonb_typeof(p -> 'image_url') is not null and jsonb_typeof(p -> 'image_url') <> 'null' then
    if jsonb_typeof(p -> 'image_url') <> 'string' then return 'image_invalid'; end if;
    if btrim(p ->> 'image_url') <> '' and (char_length(p ->> 'image_url') > 2000 or (p ->> 'image_url') !~* '^https://[^[:space:]]+$') then return 'image_invalid'; end if;
  end if;

  if jsonb_typeof(p -> 'description') is not null and jsonb_typeof(p -> 'description') <> 'null' then
    if jsonb_typeof(p -> 'description') <> 'string' then return 'description_invalid'; end if;
    if char_length(p ->> 'description') > 20000 then return 'description_invalid'; end if;
  end if;

  foreach k in array array['note_keys', 'occasion_keys'] loop
    if jsonb_typeof(p -> k) is not null and jsonb_typeof(p -> k) <> 'null' then
      if jsonb_typeof(p -> k) <> 'array' or jsonb_array_length(p -> k) > 30 then return 'keys_invalid'; end if;
      for e in select x.value from jsonb_array_elements(p -> k) as x loop
        if jsonb_typeof(e) <> 'string' or char_length(e #>> '{}') > 40 then return 'keys_invalid'; end if;
      end loop;
    end if;
  end loop;

  foreach k in array array['new_arrival', 'coming_soon'] loop
    if jsonb_typeof(p -> k) is not null and jsonb_typeof(p -> k) not in ('boolean', 'null') then return 'flag_invalid'; end if;
  end loop;
  return null;
end
$function$;

create or replace function private.guard_store_product_platform_columns()
returns trigger
language plpgsql
set search_path to 'public', 'private', 'pg_temp'
as $function$
begin
  if (select auth.uid()) is not null and not private.is_platform_admin() then
    if (tg_op = 'INSERT' and new.is_catalog_bestseller)
       or (tg_op = 'UPDATE' and new.is_catalog_bestseller is distinct from old.is_catalog_bestseller) then
      raise exception 'Only the platform can set the bestseller flag' using errcode = '42501';
    end if;
  end if;
  return new;
end $function$;

create or replace function private.fn_storefront_product_rankings()
returns table (product_id uuid, sales_rank integer, sales_source text, views_rank integer, views_source text,
               searches_rank integer, searches_source text, rating_rank integer, rating_source text)
language sql
stable
security definer
set search_path to 'public', 'pg_temp'
as $function$
  with offered as (
    select distinct o.product_id
      from private.fn_catalog_public_platform_offers() o
      join public.products p on p.id = o.product_id and p.status = 'published' and p.is_active
  ), m as (
    select f.product_id,
           s.sales_count as sales, s.sales_source as ssrc,
           s.views_count as views, s.views_source as vsrc,
           s.search_count as searches, s.search_source as qsrc,
           s.average_rating as ar, s.reviews_count as rn, s.rating_source as rsrc,
           coalesce(s.average_rating >= 3.00 and s.rating_top_source_count >= 3, false) as rated
      from offered f
      join public.product_stats s on s.product_id = f.product_id
  ), r as (
    select m.*,
           rank() over (partition by (ssrc is not null) order by sales desc) as sales_r,
           rank() over (partition by (vsrc is not null) order by views desc) as views_r,
           rank() over (partition by (qsrc is not null) order by searches desc) as searches_r,
           rank() over (partition by rated order by ar desc nulls last, rn desc nulls last) as rating_r
      from m
  )
  select r.product_id,
         case when r.ssrc is not null then r.sales_r::integer end, r.ssrc,
         case when r.vsrc is not null then r.views_r::integer end, r.vsrc,
         case when r.qsrc is not null then r.searches_r::integer end, r.qsrc,
         case when r.rated then r.rating_r::integer end, case when r.rated then r.rsrc end
    from r
   where r.ssrc is not null or r.vsrc is not null or r.qsrc is not null or r.rated;
$function$;

comment on function private.fn_storefront_product_rankings() is
  'Ranks of the four storefront rankings for the perfumes offered right now, read from public.product_stats. Sales, views and searches rank the final figures; the rating rank exists only for perfumes with >= 3 ratings at one participant and final stars >= 3.00, ordered by stars then by ratings count. Ties share a rank.';

-- 2. the placing function: back to the sixteen-argument signature
drop function private.catalog_place_item(uuid, uuid, text, text, integer, numeric, integer, boolean, text, text, text, text, text[], text[], boolean, boolean, boolean, integer);

create function private.catalog_place_item(
  p_store uuid, p_brand uuid, p_name text, p_gender text, p_size integer, p_price numeric, p_stock integer, p_available boolean, p_url text, p_source text,
  p_image text default null, p_description text default null, p_notes text[] default null, p_occasions text[] default null,
  p_new boolean default null, p_soon boolean default null)
returns text
language plpgsql
security definer
set search_path to 'public', 'private', 'pg_temp'
as $function$
declare
  v_norm text := private.bundle_norm(p_name);
  v_prods uuid[];
  v_prod uuid;
  v_size uuid;
  v_base text;
  v_slug text;
  v_i integer := 1;
  v_rows integer;
begin
  select array_agg(p.id order by p.created_at, p.id) into v_prods
    from public.products p where p.brand_id = p_brand and private.bundle_norm(p.name) = v_norm;
  if cardinality(v_prods) > 1 then return 'ambiguous_product'; end if;

  if cardinality(v_prods) = 1 then
    v_prod := v_prods[1];
    if p_gender is not null then
      update public.products set gender = p_gender where id = v_prod and gender is null;
    end if;
  else
    v_base := trim(both '-' from regexp_replace(
                translate(lower(p_name), 'àáâãäåèéêëìíîïòóôõöùúûüçñ', 'aaaaaaeeeeiiiiooooouuuucn'), '[^a-z0-9]+', '-', 'g'));
    if v_base = '' then v_base := 'p-' || substr(md5(v_norm), 1, 10); end if;
    v_base := (select b.slug from public.brands b where b.id = p_brand) || '-' || v_base;
    v_slug := v_base;
    while exists (select 1 from public.products where slug = v_slug) loop
      v_i := v_i + 1;
      if v_i > 50 then return 'slug_exhausted'; end if;
      v_slug := v_base || '-' || v_i;
    end loop;
    insert into public.products (brand_id, name, slug, gender, status, is_active)
    values (p_brand, private.catalog_display_name(p_name), v_slug, p_gender, 'published', true)
    returning id into v_prod;
  end if;

  insert into public.product_sizes (product_id, size_ml, size_label)
  values (v_prod, p_size, p_size || 'ml')
  on conflict (product_id, size_label) do update set size_ml = excluded.size_ml
  returning id into v_size;

  insert into public.store_products as sp (store_id, product_size_id, price, stock_quantity, is_available, currency, data_source, sync_status, last_synced_at, product_url)
  values (p_store, v_size, round(p_price, 2), p_stock, p_available, 'EGP', p_source, 'synced', now(), nullif(btrim(coalesce(p_url, '')), ''))
  on conflict (store_id, product_size_id) do update
    set price = excluded.price,
        stock_quantity = excluded.stock_quantity,
        is_available = excluded.is_available,
        sync_status = 'synced',
        last_synced_at = now(),
        product_url = coalesce(excluded.product_url, sp.product_url)
    where sp.data_source = excluded.data_source;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then return 'source_conflict'; end if;

  if p_new is not null or p_soon is not null then
    update public.store_products sp
       set is_new_arrival = coalesce(p_new, sp.is_new_arrival), is_coming_soon = coalesce(p_soon, sp.is_coming_soon)
     where sp.store_id = p_store and sp.product_size_id = v_size and sp.data_source = p_source;
  end if;

  perform private.catalog_apply_content(p_store, v_prod, p_source, p_image, p_description, p_notes, p_occasions);
  return null;
end
$function$;

revoke all on function private.catalog_place_item(uuid, uuid, text, text, integer, numeric, integer, boolean, text, text, text, text, text[], text[], boolean, boolean) from public, anon, authenticated, service_role;

-- 3. the columns (the CHECK constraints go with them)
alter table public.catalog_waiting_items drop column catalog_bestseller_rank, drop column is_catalog_bestseller;
alter table public.store_products drop column catalog_bestseller_rank;
