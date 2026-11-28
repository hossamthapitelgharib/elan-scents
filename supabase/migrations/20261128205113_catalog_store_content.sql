-- Catalog store content (owner's request of 26-27 Nov 2026 and his answers of 28 Nov: "load the pictures, the notes / occasions filters by the store's
-- description, and the «new» / «coming soon» sections").
--
-- STATUS: APPLIED to the live database on 2026-11-28 (version 20261128205113) after tests/catalog-store-content.test.sql passed against it inside a
-- transaction that was rolled back. The function bodies below are byte-identical to the live ones (md5 of each function's source was compared).
-- The undo script is supabase/rollback/20261128205113_catalog_store_content.sql.
--
-- WHY. The ONE entry point public.catalog_receive_items took only a perfume's brand, name, size, price, stock, gender and link. So a perfume had no
-- picture, no description, no notes, no occasions, and nothing could ever say "new" or "coming soon": the tables that hold them (product_images,
-- products.official_description, product_notes, product_occasions, store_products.is_new_arrival / is_coming_soon) were never fed. The storefront already
-- reads all of them. This migration lets the entry point carry them, as OPTIONAL fields the merchant's own words decide (lib/catalog-describe.js):
--   * a perfume item may carry  image_url, description, note_keys, occasion_keys, new_arrival, coming_soon;
--   * a bundle item may carry   image_url (shown on its card);
--   * a perfume that waits for its brand card keeps them and writes them when it is released.
-- Nothing a visitor sees changes until a caller sends these fields. A bad optional field never refuses the item: the price, the stock and the rest are
-- saved, the content is skipped and the answer says why (note = 'content_not_saved: ...').
--
-- WHO MAY WRITE WHAT (a perfume is sold by several stores, its picture / text / notes are one set):
--   * the owner's own picture / text / notes (rows with no store) are never overwritten;
--   * the first store to describe a perfume gives its picture and text; the same store refreshes them on every sync; another store only fills what is empty;
--   * a store's notes and occasions are rows marked with that store: its next sync replaces its own rows, never another store's or the owner's.

-- ---------------------------------------------------------------------------------------------------------------------
-- 1. Columns
-- ---------------------------------------------------------------------------------------------------------------------
alter table public.products
  add column if not exists content_store_id uuid references public.stores (id) on delete set null;   -- the store whose text this perfume shows

alter table public.product_images
  add column if not exists store_id uuid references public.stores (id) on delete cascade,
  add column if not exists data_source text;
create unique index if not exists product_images_one_per_store on public.product_images (product_id, store_id) where store_id is not null;

alter table public.product_notes
  add column if not exists store_id uuid references public.stores (id) on delete cascade;
alter table public.product_occasions
  add column if not exists store_id uuid references public.stores (id) on delete cascade;

alter table public.store_bundles
  add column if not exists image_url text;
alter table public.store_bundles
  add constraint store_bundles_image_url_check check (image_url is null or (char_length(image_url) <= 2000 and image_url ~* '^https://[^[:space:]]+$'));

alter table public.catalog_waiting_items
  add column if not exists image_url text,
  add column if not exists description text,
  add column if not exists note_keys text[],
  add column if not exists occasion_keys text[],
  add column if not exists is_new_arrival boolean,
  add column if not exists is_coming_soon boolean;
alter table public.catalog_waiting_items
  add constraint catalog_waiting_items_image_url_check check (image_url is null or (char_length(image_url) <= 2000 and image_url ~* '^https://[^[:space:]]+$')),
  add constraint catalog_waiting_items_description_check check (description is null or char_length(description) <= 20000);

-- ---------------------------------------------------------------------------------------------------------------------
-- 2. Helpers (server-only)
-- ---------------------------------------------------------------------------------------------------------------------
create or replace function private.catalog_text_array(p jsonb)
returns text[]
language sql
immutable
set search_path = pg_catalog
as $function$
  select case when jsonb_typeof(p) = 'array'
              then coalesce((select array_agg(distinct lower(btrim(x.v))) filter (where btrim(x.v) <> '') from jsonb_array_elements_text(p) as x(v)), '{}'::text[])
         end
$function$;

-- the optional content fields of an item: null when all fine, else the reason (the item itself is never refused for it)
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

-- writes a perfume's picture, text, notes and occasions for one store (see "WHO MAY WRITE WHAT" above). A null argument means "the merchant said nothing":
-- nothing is touched; an empty array means "the merchant says it has none": that store's own rows are removed.
create or replace function private.catalog_apply_content(p_store uuid, p_product uuid, p_source text, p_image text, p_description text, p_notes text[], p_occasions text[])
returns void
language plpgsql
security definer
set search_path to 'public', 'private', 'pg_temp'
as $function$
begin
  if p_image is not null then
    insert into public.product_images (product_id, image_url, alt_text, sort_order, is_primary, store_id, data_source)
    values (p_product, p_image, (select pr.name from public.products pr where pr.id = p_product), 0,
            not exists (select 1 from public.product_images i where i.product_id = p_product and i.is_primary and i.store_id is distinct from p_store),
            p_store, p_source)
    on conflict (product_id, store_id) where store_id is not null do update
      set image_url = excluded.image_url, data_source = excluded.data_source;
  end if;

  if p_description is not null then
    update public.products
       set official_description = p_description, content_store_id = p_store, content_source = p_source
     where id = p_product
       and (nullif(btrim(coalesce(official_description, '')), '') is null or content_store_id = p_store);
  end if;

  if p_notes is not null then
    delete from public.product_notes pn
     where pn.product_id = p_product and pn.store_id = p_store
       and pn.note_id not in (select n.id from public.aromatic_notes n where n.key = any (p_notes));
    insert into public.product_notes (product_id, note_id, store_id)
    select p_product, n.id, p_store from public.aromatic_notes n where n.key = any (p_notes)
    on conflict (product_id, note_id) do nothing;
    if cardinality(p_notes) > 0 then
      update public.products set notes_source = 'store_catalog' where id = p_product and notes_source is null;
    end if;
  end if;

  if p_occasions is not null then
    delete from public.product_occasions po
     where po.product_id = p_product and po.store_id = p_store
       and po.occasion_id not in (select o.id from public.occasions o where o.key = any (p_occasions));
    insert into public.product_occasions (product_id, occasion_id, store_id)
    select p_product, o.id, p_store from public.occasions o where o.key = any (p_occasions)
    on conflict (product_id, occasion_id) do nothing;
  end if;
end
$function$;

-- ---------------------------------------------------------------------------------------------------------------------
-- 3. Placing a perfume carries the content
-- ---------------------------------------------------------------------------------------------------------------------
drop function private.catalog_place_item(uuid, uuid, text, text, integer, numeric, integer, boolean, text, text);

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

-- ---------------------------------------------------------------------------------------------------------------------
-- 4. The waiting room keeps the content and writes it on release
-- ---------------------------------------------------------------------------------------------------------------------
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

-- ---------------------------------------------------------------------------------------------------------------------
-- 5. The ONE entry point
-- ---------------------------------------------------------------------------------------------------------------------
create or replace function public.catalog_receive_items(p_store_id uuid, p_items jsonb, p_data_source text default 'store_catalog')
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

-- ---------------------------------------------------------------------------------------------------------------------
-- 6. A bundle carries its picture
-- ---------------------------------------------------------------------------------------------------------------------
create or replace function private.catalog_receive_bundle(p_store uuid, p_item jsonb, p_source text)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'private', 'pg_temp'
as $function$
declare
  v_problem text;
  v_key text; v_title text; v_desc text; v_price numeric; v_stock integer; v_avail boolean; v_url text;
  v_rule text; v_decision text; v_final text;
  v_brand_text text; v_brand_id uuid;
  v_offers text[]; v_note text;
  v_ex record; v_bundle uuid; v_sole boolean;
  v_base text; v_slug text; v_i integer := 1;
  v_piece text; v_ml integer;
  v_image text;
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
  -- an optional picture: a bad one is only left out, the bundle is saved all the same
  v_image := case when jsonb_typeof(p_item -> 'image_url') = 'string' and char_length(p_item ->> 'image_url') <= 2000 and (p_item ->> 'image_url') ~* '^https://[^[:space:]]+$'
                  then btrim(p_item ->> 'image_url') end;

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
           review_note = case when v_final = 'draft' then v_note else null end, offer_titles = v_offers,
           image_url = coalesce(v_image, sb.image_url)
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
                                      last_synced_at, product_url, source_key, review_note, offer_titles, image_url)
    values (p_store, v_bundle, v_title, v_desc, v_price, 'EGP', v_stock, v_avail, p_source, 'synced', now(), v_url, v_key,
            case when v_final = 'draft' then v_note else null end, v_offers, v_image);
  end if;

  return jsonb_build_object('status', case v_final when 'published' then 'bundle_published' when 'draft' then 'bundle_review' else 'bundle_declined' end);
exception when others then
  return jsonb_build_object('status', 'held', 'reason', left('error: ' || sqlerrm, 200));
end
$function$;

-- the storefront reads a bundle's cheapest eligible offer through this view: it now carries the picture of that store's bundle
drop view public.catalog_platform_bundle_offers;
drop function private.fn_catalog_public_platform_bundle_offers();

create function private.fn_catalog_public_platform_bundle_offers()
returns table (store_bundle_id uuid, bundle_id uuid, store_id uuid, store_name text, title text, description text, price numeric, currency text,
               stock_quantity integer, price_includes_tax boolean, price_includes_shipping boolean, last_synced_at timestamptz, image_url text)
language sql
stable
security definer
set search_path to 'pg_catalog', 'public', 'private', 'pg_temp'
as $function$
  SELECT DISTINCT ON (o.bundle_id)
         o.store_bundle_id, o.bundle_id, o.store_id, o.store_name, o.title, o.description, o.price, o.currency, o.stock_quantity,
         o.price_includes_tax, o.price_includes_shipping, o.last_synced_at, sb.image_url
    FROM private.fn_catalog_eligible_bundle_offers() AS o
    JOIN public.store_bundles sb ON sb.id = o.store_bundle_id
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
 SELECT store_bundle_id, bundle_id, store_id, store_name, title, description, price, currency, stock_quantity,
        price_includes_tax, price_includes_shipping, last_synced_at, image_url
   FROM private.fn_catalog_public_platform_bundle_offers() fn_catalog_public_platform_bundle_offers(store_bundle_id, bundle_id, store_id, store_name, title,
        description, price, currency, stock_quantity, price_includes_tax, price_includes_shipping, last_synced_at, image_url);
revoke all on public.catalog_platform_bundle_offers from public, anon, authenticated;
grant select on public.catalog_platform_bundle_offers to anon, authenticated;
grant all on public.catalog_platform_bundle_offers to service_role;

-- ---------------------------------------------------------------------------------------------------------------------
-- 7. Server-only, like every function of the catalog
-- ---------------------------------------------------------------------------------------------------------------------
revoke all on function private.catalog_text_array(jsonb) from public, anon, authenticated;
revoke all on function private.catalog_content_problem(jsonb) from public, anon, authenticated;
revoke all on function private.catalog_apply_content(uuid, uuid, text, text, text, text[], text[]) from public, anon, authenticated;
revoke all on function private.catalog_place_item(uuid, uuid, text, text, integer, numeric, integer, boolean, text, text, text, text, text[], text[], boolean, boolean)
  from public, anon, authenticated;
