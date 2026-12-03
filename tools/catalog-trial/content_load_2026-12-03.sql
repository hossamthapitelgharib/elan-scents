-- Store-content load of 3 Dec 2026, exactly as it was run on the live database (owner approved the card «حمّل الكل» the same day).
-- WHAT IT DOES: one transaction; pictures, notes and occasions for the perfumes the two trial stores offer (through private.catalog_apply_content),
-- the stores' own "new" / "coming soon" flags, the bundle pictures, and the content of the perfumes waiting for their brand card.
-- GUARDS: it raises (and so rolls everything back) if the matched rows differ from the stage table (P/B/W_MISMATCH) or if a price, stock or count
-- fingerprint changes (PRICES_OR_STOCK_CHANGED). It also writes the baseline table private.zz_content_before that content_load_rollback.sql needs.
-- BEFORE RUNNING IT AGAIN: create private.zz_content_stage(slug text, kind text, key text, pic text, notes int, occ int, flag int) from the payloads of
-- `node tools/catalog-trial/gen_content.js` (rows `key|picture|notesMask|occMask|flag`; kind P = perfumes, B = bundles, W = waiting items),
-- and drop private.zz_content_before first if it still exists. Do a dry run first: add `if v_dry then raise exception 'DRY_RUN_REPORT %', v_report::text; end if;`
-- before `end`, with v_report built from the counts, and set v_dry := true (the exception rolls everything back and prints the numbers).
-- Numbers of the real run: 585 perfume rows (57 Afnan + 528 Emarati), 78 bundles, 341 waiting items.
do $load$
declare
  v_dry boolean := false;
  r record;
  v_note_ord text[] := array['oud','amber','cardamom','citrus','woody'];
  v_occ_ord text[] := array['date','daytime','evening','gift','work'];
  v_before jsonb; v_after jsonb; v_report jsonb;
  v_n int; v_p int := 0; v_b int; v_w int;
begin
  create table private.zz_content_before(t text, a uuid, b uuid);
  insert into private.zz_content_before select 'note', product_id, note_id from public.product_notes;
  insert into private.zz_content_before select 'occ', product_id, occasion_id from public.product_occasions;
  insert into private.zz_content_before select 'img', id, null from public.product_images;
  insert into private.zz_content_before select 'nsrc', id, null from public.products where notes_source is null;

  v_before := jsonb_build_object(
    'sp', (select md5(string_agg(id::text||price::text||stock_quantity::text||is_available::text, ',' order by id)) from public.store_products),
    'sp_n', (select count(*) from public.store_products), 'prod', (select count(*) from public.products), 'sizes', (select count(*) from public.product_sizes),
    'bun', (select md5(string_agg(id::text||price::text||stock_quantity::text, ',' order by id)) from public.store_bundles),
    'wait', (select md5(string_agg(id::text||price::text||stock_quantity::text||name, ',' order by id)) from public.catalog_waiting_items));

  for r in
    select s.slug, s.key, s.pic, s.notes, s.occ, s.flag, st.id store_id, sp.id sp_id, z.product_id
      from private.zz_content_stage s
      join public.stores st on st.slug = s.slug
      join public.store_products sp on sp.store_id = st.id
        and left(md5(s.slug||'/'||regexp_replace(split_part(split_part(sp.product_url,'?',1),'#',1),'^.*/products/','')),8) = s.key
      join public.product_sizes z on z.id = sp.product_size_id
     where s.kind = 'P'
     order by (s.slug <> 'afnan-egypt'), s.key
  loop
    v_p := v_p + 1;
    perform private.catalog_apply_content(r.store_id, r.product_id, 'trial_catalog', r.pic, null,
      case when r.notes = 0 then null else array(select v_note_ord[i+1] from generate_series(0,4) i where (r.notes >> i) & 1 = 1) end,
      case when r.occ = 0 then null else array(select v_occ_ord[i+1] from generate_series(0,4) i where (r.occ >> i) & 1 = 1) end);
    if r.flag = 1 then update public.store_products set is_new_arrival = true where id = r.sp_id; end if;
    if r.flag = 2 then update public.store_products set is_coming_soon = true where id = r.sp_id; end if;
  end loop;
  select count(*) into v_n from private.zz_content_stage where kind = 'P';
  if v_p <> v_n then raise exception 'P_MISMATCH matched % of %', v_p, v_n; end if;

  update public.store_bundles b set image_url = s.pic
    from private.zz_content_stage s join public.stores st on st.slug = s.slug
   where s.kind = 'B' and b.store_id = st.id
     and left(md5(s.slug||'/'||regexp_replace(split_part(split_part(b.product_url,'?',1),'#',1),'^.*/products/','')),8) = s.key;
  get diagnostics v_b = row_count;
  select count(*) into v_n from private.zz_content_stage where kind = 'B';
  if v_b <> v_n then raise exception 'B_MISMATCH updated % of %', v_b, v_n; end if;

  update public.catalog_waiting_items w set
      image_url = s.pic,
      note_keys = case when s.notes = 0 then w.note_keys else array(select v_note_ord[i+1] from generate_series(0,4) i where (s.notes >> i) & 1 = 1) end,
      occasion_keys = case when s.occ = 0 then w.occasion_keys else array(select v_occ_ord[i+1] from generate_series(0,4) i where (s.occ >> i) & 1 = 1) end,
      is_new_arrival = case when s.flag = 1 then true else w.is_new_arrival end,
      is_coming_soon = case when s.flag = 2 then true else w.is_coming_soon end
    from private.zz_content_stage s join public.stores st on st.slug = s.slug
   where s.kind = 'W' and w.store_id = st.id
     and left(md5(s.slug||'/'||regexp_replace(split_part(split_part(w.product_url,'?',1),'#',1),'^.*/products/','')),8) = s.key;
  get diagnostics v_w = row_count;
  select count(*) into v_n from private.zz_content_stage where kind = 'W';
  if v_w <> v_n then raise exception 'W_MISMATCH updated % of %', v_w, v_n; end if;

  v_after := jsonb_build_object(
    'sp', (select md5(string_agg(id::text||price::text||stock_quantity::text||is_available::text, ',' order by id)) from public.store_products),
    'sp_n', (select count(*) from public.store_products), 'prod', (select count(*) from public.products), 'sizes', (select count(*) from public.product_sizes),
    'bun', (select md5(string_agg(id::text||price::text||stock_quantity::text, ',' order by id)) from public.store_bundles),
    'wait', (select md5(string_agg(id::text||price::text||stock_quantity::text||name, ',' order by id)) from public.catalog_waiting_items));
  if v_before <> v_after then raise exception 'PRICES_OR_STOCK_CHANGED'; end if;
end
$load$;
select 'loaded' as result,
  (select count(*) from public.product_images) images,
  (select count(distinct product_id) from public.product_notes) notes_products,
  (select count(distinct product_id) from public.product_occasions) occ_products,
  (select count(*) from public.store_products where is_new_arrival) new_rows,
  (select count(*) from public.catalog_platform_offers where is_new_arrival) effective_new,
  (select count(*) from public.store_bundles where image_url is not null) bundles_img,
  (select count(*) from public.catalog_waiting_items where image_url is not null) w_img;
