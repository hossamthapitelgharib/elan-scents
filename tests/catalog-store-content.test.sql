-- Real-database test of the CATALOG STORE CONTENT (migration supabase/migrations/20261128205113_catalog_store_content.sql; owner's request of 26-27 Nov 2026
-- and his answers of 28 Nov: link to the store's own picture, the notes / occasions filters by the store's description, "new" by the store's own label).
-- Run on the live database as the project owner inside this one transaction; every fixture row is synthetic and the final ROLLBACK discards all of it.
--
--   * ONE entry point, public.catalog_receive_items: a perfume item may carry the merchant's picture (image_url), text (description), notes
--     (note_keys), occasions (occasion_keys) and its own words "new" / "coming soon" (new_arrival, coming_soon); a bundle item may carry image_url;
--   * the price and the stock are exactly what the merchant sent: the content never touches them; sending the same content again writes nothing twice;
--   * who may write what: the first store to describe a perfume gives its picture and text, the same store refreshes them, another store only fills what
--     is empty; the owner's own picture, text and notes (no store) are never overwritten; a store's re-sync replaces only ITS OWN notes and occasions;
--     a field that is not sent leaves what is there alone, an empty list removes that store's own rows;
--   * a bad optional field never refuses the item: price and stock are saved, the content is skipped, and the answer says why;
--   * a perfume that waits for its brand card keeps the content and writes it when it is released;
--   * a bundle's picture is shown by the platform's bundle offer; a bad picture only leaves the picture out;
--   * the new functions are server-only; the one public view keeps its grants.
begin;

create function pg_temp.must(ok boolean, msg text) returns void language plpgsql as $f$
begin
  if ok is not true then raise exception 'catalog store content: %', msg; end if;
end $f$;

do $test$
declare
  v_a uuid := gen_random_uuid();
  v_b uuid := gen_random_uuid();
  v_tag text := substr(replace(gen_random_uuid()::text, '-', ''), 1, 8);
  v_brand text := 'Zzcontent ' || v_tag;
  v_nocard text := 'Zznocontentcard ' || v_tag;
  v_brand_id uuid; v_prod uuid; v_prod2 uuid; v_size uuid; v_size2 uuid;
  v_res jsonb; v_n integer; v_denied boolean; v_row record;
  v_oud uuid; v_amber uuid; v_citrus uuid; v_day uuid; v_eve uuid; v_gift uuid; v_bundle uuid; v_other_note uuid;
  v_img_a text := 'https://cdn.store-a.example/files/night-bloom.jpg?v=1';
  v_img_b text := 'https://cdn.store-b.example/files/night-bloom-b.jpg';
  v_snap_products integer := (select count(*) from public.products);
begin
  insert into public.stores (id, name, slug, status, commission_rate, priority_rank) values
    (v_a, 'Content A', 'sc-a-' || v_a::text, 'active', 15, 100),
    (v_b, 'Content B', 'sc-b-' || v_b::text, 'active', 15, 100);
  insert into public.brands (name, slug) values (v_brand, 'zzcontent-' || v_tag) returning id into v_brand_id;
  select id into v_oud from public.aromatic_notes where key = 'oud';
  select id into v_amber from public.aromatic_notes where key = 'amber';
  select id into v_citrus from public.aromatic_notes where key = 'citrus';
  select id into v_other_note from public.aromatic_notes where key not in ('oud', 'amber', 'citrus') order by key limit 1;
  select id into v_day from public.occasions where key = 'daytime';
  select id into v_eve from public.occasions where key = 'evening';
  select id into v_gift from public.occasions where key = 'gift';
  perform pg_temp.must(v_oud is not null and v_amber is not null and v_citrus is not null and v_day is not null and v_eve is not null and v_gift is not null,
    'the dictionaries of notes and occasions have the keys the feeder uses');

  -----------------------------------------------------------------------------------------------------------------------
  -- 1. A perfume with all its content: stored, and the price / stock are exactly what the merchant sent.
  -----------------------------------------------------------------------------------------------------------------------
  v_res := public.catalog_receive_items(v_a, jsonb_build_array(
    jsonb_build_object('brand', v_brand, 'name', 'NIGHT BLOOM', 'size_ml', 100, 'price', 1500.5, 'stock_quantity', 7, 'gender', 'unisex',
                       'product_url', 'https://store-a.example/products/night-bloom',
                       'image_url', v_img_a, 'description', E'  Top: Bergamot\nBase: Oud and Amber. Perfect for the evening.  ',
                       'note_keys', jsonb_build_array('Oud', ' amber ', 'oud', 'zz-not-a-note'), 'occasion_keys', jsonb_build_array('evening'),
                       'new_arrival', true, 'coming_soon', false)), 'trial_catalog');
  perform pg_temp.must((v_res ->> 'placed')::int = 1 and (v_res #>> '{items,0,note}') is null, 'placed without a note: ' || v_res::text);
  select p.id, ps.id into v_prod, v_size from public.products p join public.product_sizes ps on ps.id is not null and ps.product_id = p.id
   where p.brand_id = v_brand_id and p.name = 'Night Bloom' and ps.size_ml = 100;
  perform pg_temp.must(v_prod is not null, 'the perfume exists');
  select * into v_row from public.store_products where store_id = v_a and product_size_id = v_size;
  perform pg_temp.must(v_row.price = 1500.50 and v_row.stock_quantity = 7 and v_row.is_available, 'price and stock are what the merchant sent');
  perform pg_temp.must(v_row.is_new_arrival is true and v_row.is_coming_soon is false, 'the merchant''s words "new" and not "coming soon" are saved');
  perform pg_temp.must((select image_url from public.product_images where product_id = v_prod and store_id = v_a and is_primary and data_source = 'trial_catalog') = v_img_a,
    'the store''s picture is linked as the primary picture, by its own address');
  perform pg_temp.must((select official_description from public.products where id = v_prod) = E'Top: Bergamot\nBase: Oud and Amber. Perfect for the evening.',
    'the store''s text is saved trimmed, line breaks kept');
  perform pg_temp.must((select content_store_id from public.products where id = v_prod) = v_a and (select content_source from public.products where id = v_prod) = 'trial_catalog',
    'the product remembers whose text it shows');
  perform pg_temp.must((select count(*) from public.product_notes where product_id = v_prod) = 2
                       and (select count(*) from public.product_notes where product_id = v_prod and store_id = v_a and note_id in (v_oud, v_amber)) = 2,
    'two notes (the repeated one once, the unknown key dropped), marked as that store''s');
  perform pg_temp.must((select notes_source from public.products where id = v_prod) = 'store_catalog', 'the notes say where they came from');
  perform pg_temp.must((select count(*) from public.product_occasions where product_id = v_prod and store_id = v_a and occasion_id = v_eve) = 1, 'the occasion is saved');

  -- the visitor reads it all through the ordinary views
  set local role anon;
  select count(*) into v_n from public.product_images where product_id = v_prod and image_url = v_img_a;
  perform pg_temp.must(v_n = 1, 'the visitor reads the picture');
  select official_description is not null into v_denied from public.public_products where id = v_prod limit 1;
  reset role;
  perform pg_temp.must(v_denied is true, 'the visitor reads the text through public_products');

  -----------------------------------------------------------------------------------------------------------------------
  -- 2. Sending the same thing again writes nothing twice; fields that are not sent leave everything alone.
  -----------------------------------------------------------------------------------------------------------------------
  v_res := public.catalog_receive_items(v_a, jsonb_build_array(
    jsonb_build_object('brand', v_brand, 'name', 'NIGHT BLOOM', 'size_ml', 100, 'price', 1500.5, 'stock_quantity', 7,
                       'image_url', v_img_a, 'description', E'Top: Bergamot\nBase: Oud and Amber. Perfect for the evening.',
                       'note_keys', jsonb_build_array('oud', 'amber'), 'occasion_keys', jsonb_build_array('evening'), 'new_arrival', true)), 'trial_catalog');
  perform pg_temp.must((select count(*) from public.product_images where product_id = v_prod) = 1, 'one picture row after a re-send');
  perform pg_temp.must((select count(*) from public.product_notes where product_id = v_prod) = 2, 'two note rows after a re-send');
  perform pg_temp.must((select count(*) from public.product_occasions where product_id = v_prod) = 1, 'one occasion row after a re-send');
  v_res := public.catalog_receive_items(v_a, jsonb_build_array(
    jsonb_build_object('brand', v_brand, 'name', 'NIGHT BLOOM', 'size_ml', 100, 'price', 1400, 'stock_quantity', 6)), 'trial_catalog');
  perform pg_temp.must((select count(*) from public.product_images where product_id = v_prod) = 1
                       and (select count(*) from public.product_notes where product_id = v_prod) = 2
                       and (select count(*) from public.product_occasions where product_id = v_prod) = 1
                       and (select official_description from public.products where id = v_prod) like 'Top: Bergamot%',
    'an item without content fields leaves the picture, text, notes and occasions as they are');
  perform pg_temp.must((select is_new_arrival from public.store_products where store_id = v_a and product_size_id = v_size) is true, 'and the "new" flag stays');
  perform pg_temp.must((select price from public.store_products where store_id = v_a and product_size_id = v_size) = 1400, 'the new price was saved (the content never decides the price)');

  -- the store changes its mind: a shorter list replaces ITS OWN rows; the "new" label goes away when the merchant says so
  v_res := public.catalog_receive_items(v_a, jsonb_build_array(
    jsonb_build_object('brand', v_brand, 'name', 'NIGHT BLOOM', 'size_ml', 100, 'price', 1400, 'stock_quantity', 6,
                       'note_keys', jsonb_build_array('citrus'), 'occasion_keys', jsonb_build_array('daytime', 'gift'), 'new_arrival', false,
                       'image_url', v_img_a || '&w=2', 'description', 'A fresher text.')), 'trial_catalog');
  perform pg_temp.must((select count(*) from public.product_notes where product_id = v_prod and note_id = v_citrus and store_id = v_a) = 1
                       and (select count(*) from public.product_notes where product_id = v_prod) = 1, 'the store''s own notes were replaced');
  perform pg_temp.must((select count(*) from public.product_occasions where product_id = v_prod and store_id = v_a) = 2, 'the store''s own occasions were replaced');
  perform pg_temp.must((select is_new_arrival from public.store_products where store_id = v_a and product_size_id = v_size) is false, 'the merchant took the "new" label away');
  perform pg_temp.must((select official_description from public.products where id = v_prod) = 'A fresher text.', 'the same store refreshes its text');
  perform pg_temp.must((select count(*) from public.product_images where product_id = v_prod) = 1
                       and (select image_url from public.product_images where product_id = v_prod) = v_img_a || '&w=2', 'and its picture, in the same row');
  -- an empty list means "none": that store's own rows are removed
  v_res := public.catalog_receive_items(v_a, jsonb_build_array(
    jsonb_build_object('brand', v_brand, 'name', 'NIGHT BLOOM', 'size_ml', 100, 'price', 1400, 'stock_quantity', 6,
                       'note_keys', '[]'::jsonb, 'occasion_keys', '[]'::jsonb)), 'trial_catalog');
  perform pg_temp.must((select count(*) from public.product_notes where product_id = v_prod) = 0 and (select count(*) from public.product_occasions where product_id = v_prod) = 0,
    'an empty list removes the store''s own rows');
  v_res := public.catalog_receive_items(v_a, jsonb_build_array(
    jsonb_build_object('brand', v_brand, 'name', 'NIGHT BLOOM', 'size_ml', 100, 'price', 1400, 'stock_quantity', 6,
                       'note_keys', jsonb_build_array('oud', 'amber'), 'occasion_keys', jsonb_build_array('evening'))), 'trial_catalog');

  -----------------------------------------------------------------------------------------------------------------------
  -- 3. Another store sells the same perfume: it only fills what is empty and never removes the first store's rows.
  -----------------------------------------------------------------------------------------------------------------------
  v_res := public.catalog_receive_items(v_b, jsonb_build_array(
    jsonb_build_object('brand', v_brand, 'name', 'Night Bloom', 'size_ml', 100, 'price', 1300, 'stock_quantity', 3,
                       'image_url', v_img_b, 'description', 'Store B writes it differently.',
                       'note_keys', jsonb_build_array('amber', 'citrus'), 'occasion_keys', '[]'::jsonb, 'new_arrival', true)), 'trial_catalog');
  perform pg_temp.must((v_res ->> 'placed')::int = 1, 'store B places the same perfume: ' || v_res::text);
  perform pg_temp.must((select count(*) from public.products where brand_id = v_brand_id and name = 'Night Bloom') = 1, 'one product, two stores');
  perform pg_temp.must((select official_description from public.products where id = v_prod) = 'A fresher text.' and (select content_store_id from public.products where id = v_prod) = v_a,
    'the first store''s text stays');
  perform pg_temp.must((select count(*) from public.product_images where product_id = v_prod) = 2
                       and (select count(*) from public.product_images where product_id = v_prod and is_primary) = 1
                       and (select store_id from public.product_images where product_id = v_prod and is_primary) = v_a,
    'the second store''s picture is kept as a second picture, not the primary one');
  perform pg_temp.must((select count(*) from public.product_notes where product_id = v_prod and note_id = v_oud and store_id = v_a) = 1
                       and (select count(*) from public.product_notes where product_id = v_prod and note_id = v_amber and store_id = v_a) = 1
                       and (select count(*) from public.product_notes where product_id = v_prod and note_id = v_citrus and store_id = v_b) = 1
                       and (select count(*) from public.product_notes where product_id = v_prod) = 3,
    'the notes are the union; a note both stores name stays the first store''s row');
  perform pg_temp.must((select count(*) from public.product_occasions where product_id = v_prod and store_id = v_a and occasion_id = v_eve) = 1, 'the second store''s empty occasion list removed nothing of the first');
  perform pg_temp.must((select price from public.store_products where store_id = v_a and product_size_id = v_size) = 1400
                       and (select price from public.store_products where store_id = v_b and product_size_id = v_size) = 1300, 'each store keeps its own price');
  -- the second store takes its notes away: only its own rows go
  v_res := public.catalog_receive_items(v_b, jsonb_build_array(
    jsonb_build_object('brand', v_brand, 'name', 'Night Bloom', 'size_ml', 100, 'price', 1300, 'stock_quantity', 3, 'note_keys', '[]'::jsonb)), 'trial_catalog');
  perform pg_temp.must((select count(*) from public.product_notes where product_id = v_prod) = 2 and not exists (select 1 from public.product_notes where product_id = v_prod and store_id = v_b),
    'the second store removed only its own note');

  -----------------------------------------------------------------------------------------------------------------------
  -- 4. The owner's own picture, text and notes (no store) are never overwritten.
  -----------------------------------------------------------------------------------------------------------------------
  v_res := public.catalog_receive_items(v_a, jsonb_build_array(
    jsonb_build_object('brand', v_brand, 'name', 'Owner Made', 'size_ml', 50, 'price', 700, 'stock_quantity', 5)), 'trial_catalog');
  select p.id, ps.id into v_prod2, v_size2 from public.products p join public.product_sizes ps on ps.product_id = p.id where p.brand_id = v_brand_id and p.name = 'Owner Made' and ps.size_ml = 50;
  update public.products set official_description = 'The owner''s own text.', content_source = null, content_store_id = null where id = v_prod2;
  insert into public.product_images (product_id, image_url, alt_text, sort_order, is_primary) values (v_prod2, 'https://owner.example/own.jpg', 'own', 0, true);
  insert into public.product_notes (product_id, note_id) values (v_prod2, v_amber);
  insert into public.product_occasions (product_id, occasion_id) values (v_prod2, v_day);
  v_res := public.catalog_receive_items(v_a, jsonb_build_array(
    jsonb_build_object('brand', v_brand, 'name', 'Owner Made', 'size_ml', 50, 'price', 700, 'stock_quantity', 5,
                       'image_url', v_img_a, 'description', 'The store''s text.', 'note_keys', jsonb_build_array('amber', 'oud'), 'occasion_keys', jsonb_build_array('daytime', 'evening'))), 'trial_catalog');
  perform pg_temp.must((select official_description from public.products where id = v_prod2) = 'The owner''s own text.' and (select content_store_id from public.products where id = v_prod2) is null,
    'the owner''s text is never overwritten');
  perform pg_temp.must((select image_url from public.product_images where product_id = v_prod2 and is_primary) = 'https://owner.example/own.jpg'
                       and (select count(*) from public.product_images where product_id = v_prod2) = 2, 'the owner''s picture stays the primary one; the store''s is added after it');
  perform pg_temp.must((select count(*) from public.product_notes where product_id = v_prod2) = 2
                       and (select store_id from public.product_notes where product_id = v_prod2 and note_id = v_amber) is null, 'the owner''s note row stays the owner''s; the store adds its other note');
  v_res := public.catalog_receive_items(v_a, jsonb_build_array(
    jsonb_build_object('brand', v_brand, 'name', 'Owner Made', 'size_ml', 50, 'price', 700, 'stock_quantity', 5, 'note_keys', '[]'::jsonb, 'occasion_keys', '[]'::jsonb)), 'trial_catalog');
  perform pg_temp.must((select count(*) from public.product_notes where product_id = v_prod2 and store_id is null) = 1
                       and (select count(*) from public.product_occasions where product_id = v_prod2 and store_id is null) = 1, 'an empty list never removes the owner''s rows');

  -----------------------------------------------------------------------------------------------------------------------
  -- 5. A bad optional field never refuses the item: price and stock are saved, the content is skipped and the answer says why.
  -----------------------------------------------------------------------------------------------------------------------
  v_res := public.catalog_receive_items(v_a, jsonb_build_array(
    jsonb_build_object('brand', v_brand, 'name', 'Bad Image', 'size_ml', 100, 'price', 100, 'stock_quantity', 1, 'image_url', 'http://cdn.example/x.jpg', 'description', 'kept?'),
    jsonb_build_object('brand', v_brand, 'name', 'Bad Image Space', 'size_ml', 100, 'price', 100, 'stock_quantity', 1, 'image_url', 'https://cdn.example/a b.jpg'),
    jsonb_build_object('brand', v_brand, 'name', 'Bad Desc', 'size_ml', 100, 'price', 100, 'stock_quantity', 1, 'description', jsonb_build_object('x', 1)),
    jsonb_build_object('brand', v_brand, 'name', 'Bad Long Desc', 'size_ml', 100, 'price', 100, 'stock_quantity', 1, 'description', repeat('x', 20001)),
    jsonb_build_object('brand', v_brand, 'name', 'Bad Keys', 'size_ml', 100, 'price', 100, 'stock_quantity', 1, 'note_keys', 'oud'),
    jsonb_build_object('brand', v_brand, 'name', 'Bad Keys Two', 'size_ml', 100, 'price', 100, 'stock_quantity', 1, 'occasion_keys', jsonb_build_array(1, 2)),
    jsonb_build_object('brand', v_brand, 'name', 'Bad Flag', 'size_ml', 100, 'price', 100, 'stock_quantity', 1, 'new_arrival', 'yes'),
    jsonb_build_object('brand', v_brand, 'name', 'Null Fields', 'size_ml', 100, 'price', 100, 'stock_quantity', 1, 'image_url', null, 'description', null, 'note_keys', null, 'new_arrival', null)), 'trial_catalog');
  perform pg_temp.must((v_res ->> 'placed')::int = 8 and (v_res ->> 'rejected')::int = 0, 'all eight are placed: ' || v_res::text);
  perform pg_temp.must((v_res #>> '{items,0,note}') = 'content_not_saved: image_invalid' and (v_res #>> '{items,1,note}') = 'content_not_saved: image_invalid'
                       and (v_res #>> '{items,2,note}') = 'content_not_saved: description_invalid' and (v_res #>> '{items,3,note}') = 'content_not_saved: description_invalid'
                       and (v_res #>> '{items,4,note}') = 'content_not_saved: keys_invalid' and (v_res #>> '{items,5,note}') = 'content_not_saved: keys_invalid'
                       and (v_res #>> '{items,6,note}') = 'content_not_saved: flag_invalid' and (v_res #>> '{items,7,note}') is null,
    'each bad field is named in the answer; null fields are simply "not said": ' || v_res::text);
  perform pg_temp.must((select count(*) from public.store_products sp join public.product_sizes ps on ps.id = sp.product_size_id join public.products p on p.id = ps.product_id
                         where p.brand_id = v_brand_id and p.name like 'Bad %' and sp.store_id = v_a and sp.price = 100 and sp.stock_quantity = 1) = 7, 'the price and stock of every bad-content item were saved');
  perform pg_temp.must(not exists (select 1 from public.product_images i join public.products p on p.id = i.product_id where p.brand_id = v_brand_id and p.name like 'Bad %')
                       and (select count(*) from public.products where brand_id = v_brand_id and name = 'Bad Image' and official_description is not null) = 0, 'nothing of a bad item''s content was written, not even its good fields');

  -----------------------------------------------------------------------------------------------------------------------
  -- 6. "Coming soon" is the merchant's own word; another data source never overwrites a store's row.
  -----------------------------------------------------------------------------------------------------------------------
  v_res := public.catalog_receive_items(v_a, jsonb_build_array(
    jsonb_build_object('brand', v_brand, 'name', 'Soon One', 'size_ml', 100, 'price', 200, 'stock_quantity', 0, 'coming_soon', true, 'new_arrival', false)), 'trial_catalog');
  perform pg_temp.must((select is_coming_soon from public.store_products sp join public.product_sizes ps on ps.id = sp.product_size_id join public.products p on p.id = ps.product_id
                         where p.brand_id = v_brand_id and p.name = 'Soon One' and sp.store_id = v_a) is true, 'the merchant''s "coming soon" is saved');
  v_res := public.catalog_receive_items(v_a, jsonb_build_array(
    jsonb_build_object('brand', v_brand, 'name', 'Night Bloom', 'size_ml', 100, 'price', 1, 'stock_quantity', 1, 'image_url', v_img_b, 'description', 'From another source', 'note_keys', jsonb_build_array('citrus'),
                       'new_arrival', true)), 'store_catalog');
  perform pg_temp.must((v_res #>> '{items,0,status}') = 'held' and (v_res #>> '{items,0,reason}') = 'source_conflict', 'another data source is refused: ' || v_res::text);
  perform pg_temp.must((select price from public.store_products where store_id = v_a and product_size_id = v_size) = 1400 and (select is_new_arrival from public.store_products where store_id = v_a and product_size_id = v_size) is false
                       and (select official_description from public.products where id = v_prod) = 'A fresher text.', 'and nothing of it was written');

  -----------------------------------------------------------------------------------------------------------------------
  -- 7. A perfume that waits for its brand card keeps the content and writes it when it is released.
  -----------------------------------------------------------------------------------------------------------------------
  v_res := public.catalog_receive_items(v_a, jsonb_build_array(
    jsonb_build_object('brand', v_nocard, 'name', 'Waiting Rose', 'size_ml', 100, 'price', 900, 'stock_quantity', 4, 'image_url', v_img_a, 'description', 'Waiting text.',
                       'note_keys', jsonb_build_array('oud'), 'occasion_keys', jsonb_build_array('gift'), 'new_arrival', true)), 'trial_catalog');
  perform pg_temp.must((v_res ->> 'waiting')::int = 1, 'it waits: ' || v_res::text);
  perform pg_temp.must((select image_url from public.catalog_waiting_items where store_id = v_a and name = 'Waiting Rose') = v_img_a
                       and (select description from public.catalog_waiting_items where store_id = v_a and name = 'Waiting Rose') = 'Waiting text.'
                       and (select note_keys from public.catalog_waiting_items where store_id = v_a and name = 'Waiting Rose') = array['oud']
                       and (select is_new_arrival from public.catalog_waiting_items where store_id = v_a and name = 'Waiting Rose') is true, 'the waiting row holds the content');
  -- sent again without the content: kept; with other content: replaced
  v_res := public.catalog_receive_items(v_a, jsonb_build_array(
    jsonb_build_object('brand', v_nocard, 'name', 'Waiting Rose', 'size_ml', 100, 'price', 950, 'stock_quantity', 4)), 'trial_catalog');
  perform pg_temp.must((select description from public.catalog_waiting_items where store_id = v_a and name = 'Waiting Rose') = 'Waiting text.'
                       and (select price from public.catalog_waiting_items where store_id = v_a and name = 'Waiting Rose') = 950, 'no content fields keep the waiting row''s content (the price is the latest)');
  v_res := public.catalog_receive_items(v_a, jsonb_build_array(
    jsonb_build_object('brand', v_nocard, 'name', 'Waiting Rose', 'size_ml', 100, 'price', 950, 'stock_quantity', 4, 'note_keys', jsonb_build_array('amber'))), 'trial_catalog');
  perform pg_temp.must((select note_keys from public.catalog_waiting_items where store_id = v_a and name = 'Waiting Rose') = array['amber'], 'a new list replaces the waiting row''s notes');
  perform pg_temp.must((select count(*) from public.products where name = 'Waiting Rose') = 0, 'nothing is written while it waits');
  insert into public.brands (name, slug) values (v_nocard, 'zznocontentcard-' || v_tag) returning id into v_brand_id;
  select p.id, ps.id into v_prod2, v_size2 from public.products p join public.product_sizes ps on ps.product_id = p.id where p.brand_id = v_brand_id and p.name = 'Waiting Rose' and ps.size_ml = 100;
  perform pg_temp.must(v_prod2 is not null, 'the brand card released the waiting perfume');
  perform pg_temp.must((select image_url from public.product_images where product_id = v_prod2 and store_id = v_a) = v_img_a
                       and (select official_description from public.products where id = v_prod2) = 'Waiting text.'
                       and (select count(*) from public.product_notes where product_id = v_prod2 and store_id = v_a and note_id = v_amber) = 1
                       and (select count(*) from public.product_notes where product_id = v_prod2) = 1
                       and (select count(*) from public.product_occasions where product_id = v_prod2 and store_id = v_a and occasion_id = v_gift) = 1
                       and (select is_new_arrival from public.store_products where store_id = v_a and product_size_id = v_size2) is true
                       and (select price from public.store_products where store_id = v_a and product_size_id = v_size2) = 950,
    'the content was written when it was released, with the latest price');

  -----------------------------------------------------------------------------------------------------------------------
  -- 8. A bundle carries its picture; the platform's bundle offer shows it; a bad picture only leaves the picture out.
  -----------------------------------------------------------------------------------------------------------------------
  v_res := public.catalog_receive_items(v_a, jsonb_build_array(
    jsonb_build_object('kind', 'bundle', 'source_key', 'sc-bundle-1', 'title', 'Gift Box ' || v_tag, 'description', 'Everything inside.', 'price', 500, 'stock_quantity', 4, 'bundle', 'yes',
                       'image_url', v_img_a),
    jsonb_build_object('kind', 'bundle', 'source_key', 'sc-bundle-2', 'title', 'Bad Pic Box ' || v_tag, 'price', 400, 'stock_quantity', 4, 'bundle', 'yes', 'image_url', 'http://insecure.example/x.jpg')), 'trial_catalog');
  perform pg_temp.must((v_res ->> 'bundles_published')::int = 2, 'both bundles are published: ' || v_res::text);
  select bundle_id into v_bundle from public.store_bundles where store_id = v_a and source_key = 'sc-bundle-1';
  perform pg_temp.must((select image_url from public.store_bundles where store_id = v_a and source_key = 'sc-bundle-1') = v_img_a, 'the bundle''s picture is saved');
  perform pg_temp.must((select image_url from public.store_bundles where store_id = v_a and source_key = 'sc-bundle-2') is null, 'a bad picture is left out and the bundle is saved all the same');
  set local role anon;
  select image_url, price into v_row from public.catalog_platform_bundle_offers where bundle_id = v_bundle;
  reset role;
  perform pg_temp.must(v_row.image_url = v_img_a and v_row.price = 500, 'the visitor reads the bundle''s picture and price through the platform''s bundle offer');
  -- re-sent without a picture: kept; with another: replaced
  v_res := public.catalog_receive_items(v_a, jsonb_build_array(
    jsonb_build_object('kind', 'bundle', 'source_key', 'sc-bundle-1', 'title', 'Gift Box ' || v_tag, 'price', 500, 'stock_quantity', 4, 'bundle', 'yes')), 'trial_catalog');
  perform pg_temp.must((select image_url from public.store_bundles where store_id = v_a and source_key = 'sc-bundle-1') = v_img_a, 'no picture sent keeps the saved one');
  v_res := public.catalog_receive_items(v_a, jsonb_build_array(
    jsonb_build_object('kind', 'bundle', 'source_key', 'sc-bundle-1', 'title', 'Gift Box ' || v_tag, 'price', 500, 'stock_quantity', 4, 'bundle', 'yes', 'image_url', v_img_b)), 'trial_catalog');
  perform pg_temp.must((select image_url from public.store_bundles where store_id = v_a and source_key = 'sc-bundle-1') = v_img_b, 'a new picture replaces it');
  begin update public.store_bundles set image_url = 'ftp://x/y' where store_id = v_a and source_key = 'sc-bundle-1'; v_denied := false; exception when check_violation then v_denied := true; end;
  perform pg_temp.must(v_denied, 'the table itself refuses an address that is not https');

  -----------------------------------------------------------------------------------------------------------------------
  -- 9. Server-only: the helpers cannot be called by a visitor or a customer, the view keeps its grants.
  -----------------------------------------------------------------------------------------------------------------------
  perform pg_temp.must(not has_function_privilege('anon', 'private.catalog_apply_content(uuid, uuid, text, text, text, text[], text[])', 'execute')
                       and not has_function_privilege('authenticated', 'private.catalog_apply_content(uuid, uuid, text, text, text, text[], text[])', 'execute')
                       and not has_function_privilege('anon', 'private.catalog_content_problem(jsonb)', 'execute')
                       and not has_function_privilege('authenticated', 'private.catalog_text_array(jsonb)', 'execute')
                       and not has_function_privilege('anon', 'private.catalog_place_item(uuid, uuid, text, text, integer, numeric, integer, boolean, text, text, text, text, text[], text[], boolean, boolean)', 'execute')
                       and not has_function_privilege('authenticated', 'private.catalog_place_item(uuid, uuid, text, text, integer, numeric, integer, boolean, text, text, text, text, text[], text[], boolean, boolean)', 'execute'),
    'the new private functions are not callable by a visitor or a customer');
  perform pg_temp.must(not has_function_privilege('anon', 'public.catalog_receive_items(uuid, jsonb, text)', 'execute') and not has_function_privilege('authenticated', 'public.catalog_receive_items(uuid, jsonb, text)', 'execute')
                       and has_function_privilege('service_role', 'public.catalog_receive_items(uuid, jsonb, text)', 'execute'), 'the entry point is still the server''s alone');
  perform pg_temp.must(has_table_privilege('anon', 'public.catalog_platform_bundle_offers', 'select') and has_table_privilege('authenticated', 'public.catalog_platform_bundle_offers', 'select')
                       and not has_table_privilege('anon', 'public.catalog_platform_bundle_offers', 'insert') and not has_table_privilege('authenticated', 'public.catalog_platform_bundle_offers', 'update')
                       and (select reloptions::text from pg_class where oid = 'public.catalog_platform_bundle_offers'::regclass) = '{security_invoker=true}', 'the bundle-offer view keeps its grants and security_invoker');
  set local role authenticated;
  v_denied := false; begin perform public.catalog_receive_items(v_a, '[]'::jsonb); exception when insufficient_privilege then v_denied := true; end;
  reset role; perform pg_temp.must(v_denied, 'a customer calling the entry point is refused');
  set local role authenticated;
  v_denied := false; begin insert into public.product_images (product_id, image_url, store_id) values (v_prod, 'https://forged.example/x.jpg', v_a); exception when insufficient_privilege then v_denied := true; end;
  reset role; perform pg_temp.must(v_denied, 'a customer cannot write a picture row');
  set local role anon;
  v_denied := false; begin insert into public.product_notes (product_id, note_id, store_id) values (v_prod, v_other_note, v_a); exception when insufficient_privilege then v_denied := true; end;
  reset role; perform pg_temp.must(v_denied, 'a visitor cannot write a note row');

  perform pg_temp.must((select count(*) from public.products) > v_snap_products, 'fixture rows exist inside this transaction only');
end
$test$;

rollback;
