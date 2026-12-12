-- Brand adoption: the platform no longer waits for the owner to make a brand card before a store's perfumes of that brand appear.
-- Owner, 9 Dec 2026: «فيه براندات متاح ليها عطور كتير جدًا عند إماراتي سينتس لكن غير ظاهرة بالمنصة على الرغم إنها متاحة عند التاجر…
-- عالج أن استقدام الكتالوج يكون كامل بلا انتقاص». The store is the only controller of the catalog (owner, 4 Dec): a brand the store sells IS a brand
-- of the platform. This reverses the 19 Nov rule «a perfume of a brand with no brand card waits» for every brand except the doubtful ones.
--
--   * catalog_receive_items, when the brand is not on the platform, ADOPTS it (private.catalog_adopt_brand): one brand row, named as the store
--     spells it, active; the existing trigger brands_release_waiting then places everything of that brand that was waiting;
--   * it adopts only what is surely a brand: not empty/numeric/a sentence, not the name of a store, not a brand the owner deactivated, not an
--     ambiguous name; and NOT a spelling that is one typo away from another brand known to the platform or waiting (Dkhoni / Dkhooni,
--     Al Majed Oud / Al Majed for Oud): those stay in the waiting room until the owner says whether they are one brand
--     (an alias row releases them, exactly as before) — private.catalog_brand_near decides, private.catalog_edit_distance measures;
--   * the switch is private.catalog_settings('adopt_new_brands'): 'off' brings the old rule back (the waiting-room test runs with it off);
--   * private.catalog_adopt_waiting_brands() applies the same rule to what already waits (one call, by the server).
-- Nothing a visitor reads or writes changes; every object here is server-only.

create table if not exists private.catalog_settings (
  key text primary key,
  value text not null,
  updated_at timestamptz not null default now()
);
alter table private.catalog_settings enable row level security;
revoke all on private.catalog_settings from public, anon, authenticated;
insert into private.catalog_settings (key, value) values ('adopt_new_brands', 'on') on conflict (key) do nothing;

create or replace function private.catalog_edit_distance(a text, b text)
returns integer
language plpgsql
immutable
set search_path to 'pg_catalog'
as $function$
declare
  la integer := length(coalesce(a, ''));
  lb integer := length(coalesce(b, ''));
  prev integer[];
  cur integer[];
  i integer;
  j integer;
  cost integer;
begin
  if la = 0 then return lb; end if;
  if lb = 0 then return la; end if;
  if abs(la - lb) > 6 then return abs(la - lb); end if;   -- far apart already: the exact figure is never needed
  prev := array(select generate_series(0, lb));
  for i in 1..la loop
    cur := array_fill(0, array[lb + 1]);
    cur[1] := i;
    for j in 1..lb loop
      cost := case when substr(a, i, 1) = substr(b, j, 1) then 0 else 1 end;
      cur[j + 1] := least(prev[j + 1] + 1, cur[j] + 1, prev[j] + cost);
    end loop;
    prev := cur;
  end loop;
  return prev[lb + 1];
end
$function$;

-- The normalized name of another brand (a card, an alias, or a brand that waits) that this one may be a spelling of; null when there is none.
create or replace function private.catalog_brand_near(p_norm text)
returns text
language plpgsql
stable
security definer
set search_path to 'public', 'private', 'pg_temp'
as $function$
declare
  r record;
  la integer := length(coalesce(p_norm, ''));
  ml integer;
  d integer;
begin
  if la = 0 then return null; end if;
  for r in
    select s.n
      from (select private.bundle_norm(b.name) as n from public.brands b
            union
            select a.alias_norm from public.catalog_brand_aliases a
            union
            select w.brand_norm from public.catalog_waiting_items w where w.released_at is null and w.status = 'waiting') s
     where s.n <> p_norm and s.n <> ''
  loop
    ml := least(la, length(r.n));
    if ml < 4 then continue; end if;
    d := private.catalog_edit_distance(p_norm, r.n);
    if d <= 1
       or (ml >= 8 and d <= 3 and left(p_norm, 5) = left(r.n, 5))
       or (ml >= 6 and (p_norm like r.n || '%' or r.n like p_norm || '%')) then
      return r.n;
    end if;
  end loop;
  return null;
end
$function$;

-- The brand's id: the card that is already there, or a new card made from the store's spelling; null when the brand must wait.
create or replace function private.catalog_adopt_brand(p_text text)
returns uuid
language plpgsql
security definer
set search_path to 'public', 'private', 'pg_temp'
as $function$
declare
  v_name text := regexp_replace(btrim(coalesce(p_text, '')), '\s+', ' ', 'g');
  v_norm text;
  v_id uuid;
  v_base text;
  v_slug text;
  n integer := 1;
begin
  v_norm := private.bundle_norm(v_name);
  if length(v_norm) < 2 or length(v_name) > 60 or v_norm ~ '^[0-9]+$' or cardinality(string_to_array(v_name, ' ')) > 6 then return null; end if;
  if coalesce((select s.value from private.catalog_settings s where s.key = 'adopt_new_brands'), 'on') <> 'on' then return null; end if;
  v_id := private.catalog_resolve_brand(v_norm);
  if v_id is not null then return v_id; end if;
  -- a card the owner deactivated, or an alias he wrote, is his decision about this spelling: never overridden
  if exists (select 1 from public.brands b where private.bundle_norm(b.name) = v_norm)
     or exists (select 1 from public.catalog_brand_aliases a where a.alias_norm = v_norm) then return null; end if;
  -- the name of a store is not a brand
  if exists (select 1 from public.stores s where private.bundle_norm(s.name) = v_norm) then return null; end if;
  if private.catalog_brand_near(v_norm) is not null then return null; end if;
  v_base := nullif(trim(both '-' from regexp_replace(lower(v_name), '[^a-z0-9]+', '-', 'g')), '');
  v_base := coalesce(v_base, 'brand-' || substr(md5(v_norm), 1, 8));
  v_slug := v_base;
  while exists (select 1 from public.brands b where b.slug = v_slug) loop
    n := n + 1;
    v_slug := v_base || '-' || n;
  end loop;
  insert into public.brands (name, slug, is_active) values (v_name, v_slug, true) returning id into v_id;
  return v_id;
end
$function$;

-- Applies the same rule to what already waits: one card per brand spelled as most of its perfumes spell it. Returns what happened.
create or replace function private.catalog_adopt_waiting_brands()
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'private', 'pg_temp'
as $function$
declare
  r record;
  v_before integer;
  v_id uuid;
  v_adopted integer := 0;
  v_kept integer := 0;
  v_placed integer := 0;
begin
  for r in
    select w.brand_norm, mode() within group (order by w.brand_text) as spelling, count(*) as n
      from public.catalog_waiting_items w
     where w.released_at is null and w.status = 'waiting'
     group by w.brand_norm
     order by count(*) desc, w.brand_norm
  loop
    select count(*) into v_before from public.catalog_waiting_items w where w.brand_norm = r.brand_norm and w.released_at is null and w.status = 'waiting';
    begin
      v_id := private.catalog_adopt_brand(r.spelling);
    exception when others then
      v_id := null;
    end;
    if v_id is null then
      v_kept := v_kept + 1;
    else
      v_adopted := v_adopted + 1;
      v_placed := v_placed + v_before - (select count(*) from public.catalog_waiting_items w where w.brand_norm = r.brand_norm and w.released_at is null and w.status = 'waiting');
    end if;
  end loop;
  return jsonb_build_object('brands_adopted', v_adopted, 'brands_kept_waiting', v_kept, 'perfumes_placed', v_placed);
end
$function$;

revoke all on function private.catalog_edit_distance(text, text) from public, anon, authenticated;
revoke all on function private.catalog_brand_near(text) from public, anon, authenticated;
revoke all on function private.catalog_adopt_brand(text) from public, anon, authenticated;
revoke all on function private.catalog_adopt_waiting_brands() from public, anon, authenticated;


-- The one door: the only change is the adoption step before a perfume waits.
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
              -- the store sells this brand, so the platform has it: one brand card is made from the store's spelling, unless the name is doubtful
              -- (one typo from another brand, a store's own name, a card the owner deactivated...): then the perfume waits for the owner as before
              begin
                v_brand_id := private.catalog_adopt_brand(v_brand);
              exception when others then
                v_brand_id := null;
              end;
            end if;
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
