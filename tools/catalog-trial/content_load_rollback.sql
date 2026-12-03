-- Rollback of the store-content load of 3 Dec 2026 (pictures, notes, occasions, "new" flags for the perfumes offered by the two trial stores,
-- the bundle pictures and the content of the perfumes waiting for their brand card). It was applied in ONE transaction after a dry run that was rolled back
-- and a second approval card from the owner (numbers: 585 perfume rows, 78 bundles, 341 waiting items; prices and stock were checked unchanged by md5).
-- Run it in ONE transaction. It touches only what that load wrote; the snapshot of what was there before is private.zz_content_before
-- (t = 'note' | 'occ': a = product_id, b = note_id | occasion_id; 'img': a = product_images.id; 'nsrc': a = products.id whose notes_source was null).
-- Before the load: product_images was EMPTY, store_bundles.image_url and the waiting items' image_url / note_keys / occasion_keys / is_new_arrival /
-- is_coming_soon were all null, and no store_products row was flagged new or soon.
begin;

delete from public.product_images i
 where i.data_source = 'trial_catalog'
   and not exists (select 1 from private.zz_content_before b where b.t = 'img' and b.a = i.id);

delete from public.product_notes n
 where n.store_id is not null
   and not exists (select 1 from private.zz_content_before b where b.t = 'note' and b.a = n.product_id and b.b = n.note_id);

delete from public.product_occasions o
 where o.store_id is not null
   and not exists (select 1 from private.zz_content_before b where b.t = 'occ' and b.a = o.product_id and b.b = o.occasion_id);

update public.products p set notes_source = null
 where p.notes_source = 'store_catalog'
   and exists (select 1 from private.zz_content_before b where b.t = 'nsrc' and b.a = p.id);

update public.store_products set is_new_arrival = false, is_coming_soon = false
 where is_new_arrival is true or is_coming_soon is true;

update public.store_bundles set image_url = null where image_url is not null;

update public.catalog_waiting_items
   set image_url = null, note_keys = null, occasion_keys = null, is_new_arrival = null, is_coming_soon = null
 where image_url is not null;

-- check before committing: the counts below must all be 0 (and the owner's 4 note rows and 4 occasion rows are still there)
select (select count(*) from public.product_images) as images,
       (select count(*) from public.store_products where is_new_arrival) as new_rows,
       (select count(*) from public.store_bundles where image_url is not null) as bundle_images,
       (select count(*) from public.catalog_waiting_items where image_url is not null) as waiting_images,
       (select count(*) from public.product_notes) as note_rows_left,
       (select count(*) from public.product_occasions) as occasion_rows_left;

commit;
