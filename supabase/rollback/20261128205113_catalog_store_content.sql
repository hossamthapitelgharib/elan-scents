-- Undo of supabase/migrations/<same version>_catalog_store_content.sql: the entry point, the waiting-room release and the bundle receiver go back to their
-- definitions of 20261125122045_catalog_rule_link (the bodies below are those definitions, exactly), the bundle-offers view loses image_url, and the
-- new columns, helper functions and index are dropped.
--
-- WHAT IT ALSO DELETES: whatever the feature wrote, because the columns that say whose it is are dropped with it: the pictures, notes and occasions
-- that a STORE gave (rows with a store_id) and the descriptions a store gave (products.content_store_id is not null). The owner's own pictures, notes
-- and text (no store) are never touched. The "new" / "coming soon" flags a store set stay as they are (they are ordinary columns that always existed).
--
-- Run it in one transaction.

-- 1. what the feature wrote
delete from public.product_images where store_id is not null;
delete from public.product_notes where store_id is not null;
delete from public.product_occasions where store_id is not null;
update public.products set official_description = null, content_source = null where content_store_id is not null;

-- 2. the bundle-offers view and its function, as they were
drop view public.catalog_platform_bundle_offers;
drop function private.fn_catalog_public_platform_bundle_offers();

create function private.fn_catalog_public_platform_bundle_offers()
 RETURNS TABLE(store_bundle_id uuid, bundle_id uuid, store_id uuid, store_name text, title text, description text, price numeric, currency text, stock_quantity integer, price_includes_tax boolean, price_includes_shipping boolean, last_synced_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'private', 'pg_temp'
AS $function$
  SELECT DISTINCT ON (o.bundle_id)
         o.store_bundle_id, o.bundle_id, o.store_id, o.store_name, o.title, o.description, o.price, o.currency, o.stock_quantity,
         o.price_includes_tax, o.price_includes_shipping, o.last_synced_at
    FROM private.fn_catalog_eligible_bundle_offers() AS o
   ORDER BY o.bundle_id,
            o.price ASC,
            o.commission_rate DESC,
            o.priority_rank ASC,
            o.store_id ASC,
            o.store_bundle_id ASC;
$function$;
revoke all on function private.fn_catalog_public_platform_bundle_offers() from public;
grant execute on function private.fn_catalog_public_platform_bundle_offers() to anon, authenticated, service_role;

create view public.catalog_platform_bundle_offers with (security_invoker = true) as
 SELECT store_bundle_id,
    bundle_id,
    store_id,
    store_name,
    title,
    description,
    price,
    currency,
    stock_quantity,
    price_includes_tax,
    price_includes_shipping,
    last_synced_at
   FROM private.fn_catalog_public_platform_bundle_offers() fn_catalog_public_platform_bundle_offers(store_bundle_id, bundle_id, store_id, store_name, title, description, price, currency, stock_quantity, price_includes_tax, price_includes_shipping, last_synced_at);
revoke all on public.catalog_platform_bundle_offers from public, anon, authenticated;
grant select on public.catalog_platform_bundle_offers to anon, authenticated;
grant all on public.catalog_platform_bundle_offers to service_role;

-- 3. the bundle receiver, the entry point and the waiting-room release as they were (they call the 10-argument place function, so it comes back first)
drop function private.catalog_place_item(uuid, uuid, text, text, integer, numeric, integer, boolean, text, text, text, text, text[], text[], boolean, boolean);

CREATE OR REPLACE FUNCTION private.catalog_place_item(p_store uuid, p_brand uuid, p_name text, p_gender text, p_size integer, p_price numeric, p_stock integer, p_available boolean, p_url text, p_source text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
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
  return null;
end
$function$;
revoke all on function private.catalog_place_item(uuid, uuid, text, text, integer, numeric, integer, boolean, text, text) from public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.catalog_release_waiting(p_brand uuid DEFAULT NULL::uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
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
      v_reason := private.catalog_place_item(r.store_id, v_brand, r.name, r.gender, r.size_ml, r.price, r.stock_quantity, r.is_available, r.product_url, r.data_source);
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

CREATE OR REPLACE FUNCTION public.catalog_receive_items(p_store_id uuid, p_items jsonb, p_data_source text DEFAULT 'store_catalog'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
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
              v_reason := private.catalog_place_item(p_store_id, v_brand_id, v_name, v_gender, v_size, v_price, v_stock, v_available, v_url, p_data_source);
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
              (store_id, data_source, brand_text, name, size_ml, gender, price, stock_quantity, is_available, product_url, status, reason, offers)
            values (p_store_id, p_data_source, v_brand, v_name, v_size, v_gender, v_price, v_stock, v_available, v_url, v_status, v_reason, v_offers)
            on conflict (store_id, brand_norm, name_norm, size_ml) do update
              set data_source = excluded.data_source, brand_text = excluded.brand_text, name = excluded.name, gender = excluded.gender,
                  price = excluded.price, stock_quantity = excluded.stock_quantity, is_available = excluded.is_available,
                  product_url = excluded.product_url, status = excluded.status, reason = excluded.reason,
                  offers = case when v_has_offers then excluded.offers else w.offers end,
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

CREATE OR REPLACE FUNCTION private.catalog_receive_bundle(p_store uuid, p_item jsonb, p_source text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
declare
  v_problem text;
  v_key text; v_title text; v_desc text; v_price numeric; v_stock integer; v_avail boolean; v_url text;
  v_rule text; v_decision text; v_final text;
  v_brand_text text; v_brand_id uuid;
  v_offers text[]; v_note text;
  v_ex record; v_bundle uuid; v_sole boolean;
  v_base text; v_slug text; v_i integer := 1;
  v_piece text; v_ml integer;
begin
  v_problem := private.catalog_bundle_problem(p_item);
  if v_problem is not null then return jsonb_build_object('status', 'rejected', 'reason', v_problem); end if;

  v_key := private.catalog_source_key(p_item ->> 'source_key');
  v_title := btrim(p_item ->> 'title');
  v_desc := nullif(btrim(coalesce(p_item ->> 'description', '')), '');
  v_price := round((p_item ->> 'price')::numeric, 2);
  v_stock := (p_item ->> 'stock_quantity')::numeric::integer;
  v_avail := coalesce(case when jsonb_typeof(p_item -> 'available') = 'boolean' then (p_item ->> 'available')::boolean end, v_stock > 0);
  v_url := nullif(btrim(coalesce(p_item ->> 'product_url', '')), '');
  v_rule := p_item ->> 'bundle';
  v_offers := private.catalog_offer_titles(p_item -> 'offers');
  v_note := nullif(left(coalesce((select string_agg(x.v, ' | ' order by x.o)
                                    from jsonb_array_elements_text(case when jsonb_typeof(p_item -> 'reasons') = 'array' then p_item -> 'reasons' else '[]'::jsonb end)
                                         with ordinality as x(v, o)), ''), 1000), '');
  v_brand_text := nullif(btrim(coalesce(p_item ->> 'brand', '')), '');

  select d.decision into v_decision from public.catalog_owner_decisions d where d.store_id = p_store and d.source_key = v_key;
  v_final := case v_decision
               when 'bundle' then 'published'
               when 'not_bundle' then 'declined'
               else case when v_rule = 'yes' then 'published' else 'draft' end
             end;

  select sb.id, sb.bundle_id, sb.data_source into v_ex
    from public.store_bundles sb
   where sb.store_id = p_store
     and (sb.source_key = v_key or (sb.source_key is null and v_url is not null and sb.product_url = v_url))
   order by (sb.source_key is not null) desc
   limit 1;

  if v_ex.id is not null then
    if v_ex.data_source <> p_source then return jsonb_build_object('status', 'held', 'reason', 'source_conflict'); end if;
    v_bundle := v_ex.bundle_id;
    v_sole := (select count(*) from public.store_bundles where bundle_id = v_bundle) = 1;
    update public.store_bundles sb
       set source_key = v_key, title = v_title, description = v_desc, price = v_price, stock_quantity = v_stock,
           is_available = v_avail and (v_sole or v_final = 'published'),
           sync_status = 'synced', last_synced_at = now(), product_url = coalesce(v_url, sb.product_url),
           review_note = case when v_final = 'draft' then v_note else null end, offer_titles = v_offers
     where sb.id = v_ex.id;
    if v_sole then
      update public.bundles set status = case when v_final = 'published' then 'published' else 'draft' end, is_active = (v_final <> 'declined')
       where id = v_bundle;
    end if;
  elsif v_final <> 'declined' then
    begin
      v_brand_id := case when v_brand_text is null then null else private.catalog_resolve_brand(private.bundle_norm(v_brand_text)) end;
    exception when others then
      v_brand_id := null;        -- an ambiguous brand is never guessed
    end;
    v_base := trim(both '-' from regexp_replace(
                translate(lower(v_title), 'àáâãäåèéêëìíîïòóôõöùúûüçñ', 'aaaaaaeeeeiiiiooooouuuucn'), '[^a-z0-9]+', '-', 'g'));
    if v_base = '' then v_base := 'bundle-' || substr(md5(v_key), 1, 10); end if;
    v_slug := v_base;
    while exists (select 1 from public.bundles where slug = v_slug) loop
      v_i := v_i + 1;
      if v_i > 50 then return jsonb_build_object('status', 'held', 'reason', 'slug_exhausted'); end if;
      v_slug := v_base || '-' || v_i;
    end loop;
    insert into public.bundles (brand_id, name, slug, has_extra_items, status, is_active)
    values (v_brand_id, left(v_title, 200), v_slug, true, case when v_final = 'published' then 'published' else 'draft' end, true)
    returning id into v_bundle;
    -- the merchant's contents lines, as the merchant wrote them (a size is read from the line when it has one)
    for v_piece in select btrim(x.v) from jsonb_array_elements_text(case when jsonb_typeof(p_item -> 'pieces') = 'array' then p_item -> 'pieces' else '[]'::jsonb end) as x(v) loop
      continue when v_piece = '';
      v_ml := (regexp_match(v_piece, '(\d{1,4})\s*ml', 'i'))[1]::integer;
      if v_ml is not null and v_ml not between 1 and 5000 then v_ml := null; end if;
      insert into public.bundle_items (bundle_id, item_brand, item_name, size_ml, quantity) values (v_bundle, null, left(v_piece, 200), v_ml, 1)
      on conflict do nothing;
    end loop;
    insert into public.store_bundles (store_id, bundle_id, title, description, price, currency, stock_quantity, is_available, data_source, sync_status,
                                      last_synced_at, product_url, source_key, review_note, offer_titles)
    values (p_store, v_bundle, v_title, v_desc, v_price, 'EGP', v_stock, v_avail, p_source, 'synced', now(), v_url, v_key,
            case when v_final = 'draft' then v_note else null end, v_offers);
  end if;

  return jsonb_build_object('status', case v_final when 'published' then 'bundle_published' when 'draft' then 'bundle_review' else 'bundle_declined' end);
exception when others then
  return jsonb_build_object('status', 'held', 'reason', left('error: ' || sqlerrm, 200));
end
$function$;

-- 4. the helpers, the columns and the index of the feature
drop function private.catalog_apply_content(uuid, uuid, text, text, text, text[], text[]);
drop function private.catalog_content_problem(jsonb);
drop function private.catalog_text_array(jsonb);

alter table public.catalog_waiting_items
  drop constraint if exists catalog_waiting_items_image_url_check,
  drop constraint if exists catalog_waiting_items_description_check,
  drop column if exists image_url,
  drop column if exists description,
  drop column if exists note_keys,
  drop column if exists occasion_keys,
  drop column if exists is_new_arrival,
  drop column if exists is_coming_soon;
alter table public.store_bundles drop constraint if exists store_bundles_image_url_check, drop column if exists image_url;
alter table public.product_occasions drop column if exists store_id;
alter table public.product_notes drop column if exists store_id;
drop index if exists public.product_images_one_per_store;
alter table public.product_images drop column if exists data_source, drop column if exists store_id;
alter table public.products drop column if exists content_store_id;
