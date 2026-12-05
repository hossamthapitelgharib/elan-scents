-- Real-database test of the LINKED-STORE CATALOG SYNC (migration catalog_store_sync, owner's rule of 4 Dec 2026: the store is the only controller of
-- what the platform shows from its catalog; nothing is done by hand). Run on the live database as the project owner inside this one transaction; every
-- fixture row is synthetic and the final ROLLBACK discards all of it.
--
--   * a run is begin -> receive (parts) -> finish; a part is applied at once through the ONE door, and the run counts what the door answered;
--   * the finish of a COMPLETE snapshot hides what the store no longer sends (offers and bundles 'stale', waiting items 'gone') and the visitor stops
--     seeing it; the moment the store sends it again the door brings it back;
--   * a store that is merely broken for a moment cannot empty its catalog: a snapshot lacking more than 15% (and at least 5) of what is live hides nothing
--     the first time ('held'), and is applied when the next complete snapshot lacks the same;
--   * a partial run never hides anything; another store's offers and another data source's rows are never touched;
--   * a held snapshot tells the platform admin once (the one that applies does not alert again);
--   * a run of another store, a finished run and a missing run are refused; only the server (service_role) can call any of it.
begin;

create function pg_temp.must(ok boolean, msg text) returns void language plpgsql as $f$
begin
  if ok is not true then raise exception 'catalog store sync: %', msg; end if;
end $f$;

do $test$
declare
  v_s uuid := gen_random_uuid();       -- the syncing store
  v_t uuid := gen_random_uuid();       -- another store that must never be touched
  v_tag text := substr(replace(gen_random_uuid()::text, '-', ''), 1, 8);
  v_brand text := 'Zzsync ' || v_tag;
  v_brand_id uuid;
  v_run uuid; v_run2 uuid; v_res jsonb; v_fin jsonb;
  v_items jsonb;
  v_visible integer;
  v_denied boolean;
  i integer;
begin
  insert into public.stores (id, name, slug, status, commission_rate, priority_rank) values
    (v_s, 'Sync S', 'sync-s-' || v_s::text, 'active', 15, 100),
    (v_t, 'Sync T', 'sync-t-' || v_t::text, 'active', 15, 100);
  insert into public.brands (name, slug) values (v_brand, 'zzsync-' || v_tag) returning id into v_brand_id;
  -- every run is dated a little after the previous one (real runs are minutes apart; inside one transaction now() does not move)
  -- the trigger that stamps updated_at would hide the age of a waiting row from this test (everything happens in one transaction)
  alter table public.catalog_waiting_items disable trigger set_updated_at;

  -----------------------------------------------------------------------------------------------------------------------
  -- 1. First complete snapshot of a new store: three perfumes, one bundle, one perfume that waits for its brand card. Nothing is hidden.
  -----------------------------------------------------------------------------------------------------------------------
  v_run := public.catalog_sync_begin(v_s, 'store_catalog');
  update public.catalog_sync_runs set started_at = now() - interval '60 seconds' + interval '1 seconds' where id = v_run;
  v_res := public.catalog_sync_receive(v_s, v_run, jsonb_build_array(
    jsonb_build_object('brand', v_brand, 'name', 'Aurora', 'size_ml', 100, 'price', 1000, 'stock_quantity', 5, 'product_url', 'https://s.example/aurora'),
    jsonb_build_object('brand', v_brand, 'name', 'Borealis', 'size_ml', 100, 'price', 1100, 'stock_quantity', 5, 'product_url', 'https://s.example/borealis'),
    jsonb_build_object('brand', v_brand, 'name', 'Cirrus', 'size_ml', 100, 'price', 1200, 'stock_quantity', 5, 'product_url', 'https://s.example/cirrus'),
    jsonb_build_object('brand', 'Zzmissing ' || v_tag, 'name', 'Dawn', 'size_ml', 100, 'price', 900, 'stock_quantity', 5),
    jsonb_build_object('kind', 'bundle', 'source_key', 'duo-' || v_tag, 'title', 'The Duo', 'price', 2000, 'stock_quantity', 3, 'available', true,
                       'bundle', 'yes', 'pieces', jsonb_build_array('Aurora 100 ml', 'Borealis 100 ml'), 'product_url', 'https://s.example/duo')), 'store_catalog');
  perform pg_temp.must((v_res ->> 'received')::int = 5 and (v_res ->> 'placed')::int = 3 and (v_res ->> 'waiting')::int = 1 and (v_res ->> 'bundles_published')::int = 1,
                       'the door placed 3, one waits, one bundle: ' || v_res::text);
  v_fin := public.catalog_sync_finish(v_s, v_run, true);
  perform pg_temp.must(v_fin ->> 'status' = 'ok' and (v_fin ->> 'stale_marked')::int = 0 and (v_fin ->> 'gone_waiting')::int = 0, 'the first snapshot hides nothing: ' || v_fin::text);
  perform pg_temp.must((select received = 5 and placed = 3 and waiting = 1 and bundles = 1 and status = 'ok' and complete from public.catalog_sync_runs where id = v_run), 'the run log counts what the door answered');
  set local role anon;
  select count(*) into v_visible from public.public_products pp where pp.brand_id = v_brand_id;
  reset role;
  perform pg_temp.must(v_visible = 3, 'the visitor sees the three perfumes (saw ' || v_visible || ')');

  -- another store's offer on the same perfume, and a row of the SAME store from another data source: neither may ever be touched by S's runs
  perform public.catalog_receive_items(v_t, jsonb_build_array(
    jsonb_build_object('brand', v_brand, 'name', 'Cirrus', 'size_ml', 100, 'price', 1300, 'stock_quantity', 5, 'product_url', 'https://t.example/cirrus')), 'store_catalog');
  perform public.catalog_receive_items(v_s, jsonb_build_array(
    jsonb_build_object('brand', v_brand, 'name', 'Trial Only', 'size_ml', 100, 'price', 800, 'stock_quantity', 5, 'product_url', 'https://s.example/trial')), 'trial_catalog');

  -----------------------------------------------------------------------------------------------------------------------
  -- 2. A day later the store no longer sends Cirrus, the duo bundle and the waiting perfume: all three are hidden, the others stay.
  -----------------------------------------------------------------------------------------------------------------------
  update public.store_products set last_synced_at = now() - interval '1 hour' where store_id in (v_s, v_t);
  update public.store_bundles set last_synced_at = now() - interval '1 hour' where store_id = v_s;
  update public.catalog_waiting_items set updated_at = now() - interval '1 hour' where store_id = v_s;
  v_run := public.catalog_sync_begin(v_s, 'store_catalog');
  update public.catalog_sync_runs set started_at = now() - interval '60 seconds' + interval '2 seconds' where id = v_run;
  perform public.catalog_sync_receive(v_s, v_run, jsonb_build_array(
    jsonb_build_object('brand', v_brand, 'name', 'Aurora', 'size_ml', 100, 'price', 1010, 'stock_quantity', 5, 'product_url', 'https://s.example/aurora'),
    jsonb_build_object('brand', v_brand, 'name', 'Borealis', 'size_ml', 100, 'price', 1100, 'stock_quantity', 5, 'product_url', 'https://s.example/borealis')), 'store_catalog');
  v_fin := public.catalog_sync_finish(v_s, v_run, true);
  perform pg_temp.must(v_fin ->> 'status' = 'ok' and (v_fin ->> 'stale_candidates')::int = 3 and (v_fin ->> 'stale_marked')::int = 2 and (v_fin ->> 'gone_waiting')::int = 1,
                       'Cirrus + the bundle are hidden, the waiting perfume is gone: ' || v_fin::text);
  perform pg_temp.must((select sync_status from public.store_products sp join public.product_sizes ps on ps.id = sp.product_size_id join public.products p on p.id = ps.product_id
                         where sp.store_id = v_s and p.brand_id = v_brand_id and p.name = 'Cirrus') = 'stale', 'S''s Cirrus offer is stale');
  perform pg_temp.must((select price from public.store_products sp join public.product_sizes ps on ps.id = sp.product_size_id join public.products p on p.id = ps.product_id
                         where sp.store_id = v_s and p.brand_id = v_brand_id and p.name = 'Aurora') = 1010, 'a sent perfume carries its new price');
  perform pg_temp.must((select sync_status from public.store_bundles where store_id = v_s) = 'stale', 'the bundle the store stopped sending is stale');
  perform pg_temp.must((select status from public.catalog_waiting_items where store_id = v_s) = 'gone', 'the waiting perfume the store stopped sending is gone');
  perform pg_temp.must((select sync_status from public.store_products sp join public.product_sizes ps on ps.id = sp.product_size_id join public.products p on p.id = ps.product_id
                         where sp.store_id = v_t and p.name = 'Cirrus') = 'synced', 'another store''s offer on the same perfume is untouched');
  perform pg_temp.must((select sync_status from public.store_products where store_id = v_s and data_source = 'trial_catalog') = 'synced', 'a row of another data source is untouched');
  set local role anon;
  select count(*) into v_visible from public.public_products pp where pp.brand_id = v_brand_id;
  reset role;
  -- Aurora and Borealis (S) and Cirrus (only T's offer now) and Trial Only (the other data source) are still shown
  perform pg_temp.must(v_visible = 4, 'the visitor no longer sees S''s Cirrus offer (T still sells the perfume): ' || v_visible);

  -- a waiting perfume that is gone is not placed when its brand card appears
  insert into public.brands (name, slug) values ('Zzmissing ' || v_tag, 'zzmissing-' || v_tag);
  perform pg_temp.must(not exists (select 1 from public.products where name = 'Dawn' and brand_id = (select id from public.brands where slug = 'zzmissing-' || v_tag)),
                       'a gone waiting perfume is not placed when its brand card is created');

  -----------------------------------------------------------------------------------------------------------------------
  -- 3. The store sends them again: the door brings every one back by itself.
  -----------------------------------------------------------------------------------------------------------------------
  update public.store_products set last_synced_at = now() - interval '1 hour' where store_id in (v_s, v_t);
  v_run := public.catalog_sync_begin(v_s, 'store_catalog');
  update public.catalog_sync_runs set started_at = now() - interval '60 seconds' + interval '3 seconds' where id = v_run;
  perform public.catalog_sync_receive(v_s, v_run, jsonb_build_array(
    jsonb_build_object('brand', v_brand, 'name', 'Aurora', 'size_ml', 100, 'price', 1010, 'stock_quantity', 5, 'product_url', 'https://s.example/aurora'),
    jsonb_build_object('brand', v_brand, 'name', 'Borealis', 'size_ml', 100, 'price', 1100, 'stock_quantity', 5, 'product_url', 'https://s.example/borealis'),
    jsonb_build_object('brand', v_brand, 'name', 'Cirrus', 'size_ml', 100, 'price', 1200, 'stock_quantity', 5, 'product_url', 'https://s.example/cirrus'),
    jsonb_build_object('kind', 'bundle', 'source_key', 'duo-' || v_tag, 'title', 'The Duo', 'price', 2000, 'stock_quantity', 3, 'available', true,
                       'bundle', 'yes', 'pieces', jsonb_build_array('Aurora 100 ml', 'Borealis 100 ml'), 'product_url', 'https://s.example/duo')), 'store_catalog');
  v_fin := public.catalog_sync_finish(v_s, v_run, true);
  perform pg_temp.must(v_fin ->> 'status' = 'ok', 'the run finishes: ' || v_fin::text);
  perform pg_temp.must((select count(*) from public.store_products where store_id = v_s and data_source = 'store_catalog' and sync_status = 'synced') = 3, 'S''s three perfumes are back');
  perform pg_temp.must((select sync_status from public.store_bundles where store_id = v_s) = 'synced', 'the bundle is back');

  -----------------------------------------------------------------------------------------------------------------------
  -- 4. The guard: a store that suddenly sends almost nothing is believed only when it says the same twice running.
  -----------------------------------------------------------------------------------------------------------------------
  v_items := (select jsonb_agg(jsonb_build_object('brand', v_brand, 'name', 'Bulk ' || g, 'size_ml', 100, 'price', 500 + g, 'stock_quantity', 5, 'product_url', 'https://s.example/bulk-' || g))
                from generate_series(1, 40) g);
  perform public.catalog_receive_items(v_s, v_items, 'store_catalog');
  update public.store_products set last_synced_at = now() - interval '1 hour' where store_id in (v_s, v_t);
  update public.store_bundles set last_synced_at = now() - interval '1 hour' where store_id = v_s;
  update public.catalog_waiting_items set updated_at = now() - interval '1 hour' where store_id = v_s;
  v_run := public.catalog_sync_begin(v_s, 'store_catalog');
  update public.catalog_sync_runs set started_at = now() - interval '60 seconds' + interval '4 seconds' where id = v_run;
  perform public.catalog_sync_receive(v_s, v_run, jsonb_build_array(
    jsonb_build_object('brand', v_brand, 'name', 'Aurora', 'size_ml', 100, 'price', 1010, 'stock_quantity', 5, 'product_url', 'https://s.example/aurora')), 'store_catalog');
  v_fin := public.catalog_sync_finish(v_s, v_run, true);
  perform pg_temp.must(v_fin ->> 'status' = 'held' and (v_fin ->> 'stale_marked')::int = 0 and (v_fin ->> 'stale_candidates')::int = 43, 'a snapshot that lacks almost everything hides nothing the first time: ' || v_fin::text);
  perform pg_temp.must((select count(*) from public.store_products where store_id = v_s and data_source = 'store_catalog' and sync_status = 'synced') = 43, 'all 43 offers are still synced');
  perform pg_temp.must((select count(*) from public.notifications where type = 'catalog_sync_held' and store_id = v_s and recipient_role = 'platform_admin') = 1,
                       'the held snapshot tells the platform admin once');
  -- the same thing again: now it is believed
  update public.store_products set last_synced_at = now() - interval '1 hour' where store_id in (v_s, v_t);
  v_run2 := public.catalog_sync_begin(v_s, 'store_catalog');
  update public.catalog_sync_runs set started_at = now() - interval '60 seconds' + interval '5 seconds' where id = v_run2;
  perform public.catalog_sync_receive(v_s, v_run2, jsonb_build_array(
    jsonb_build_object('brand', v_brand, 'name', 'Aurora', 'size_ml', 100, 'price', 1010, 'stock_quantity', 5, 'product_url', 'https://s.example/aurora')), 'store_catalog');
  v_fin := public.catalog_sync_finish(v_s, v_run2, true);
  perform pg_temp.must(v_fin ->> 'status' = 'ok' and (v_fin ->> 'stale_marked')::int = 43, 'the second identical snapshot is applied: ' || v_fin::text);
  perform pg_temp.must((select count(*) from public.notifications where type = 'catalog_sync_held' and store_id = v_s) = 1, 'the snapshot that applies does not alert again');
  perform pg_temp.must((select count(*) from public.store_products where store_id = v_s and data_source = 'store_catalog' and sync_status = 'synced') = 1, 'only Aurora is left synced');
  -- what the store stopped sending is invisible everywhere a shopper or an order reads the catalog (the eligible-offer layer requires 'synced'):
  -- the 40 bulk perfumes were the store's only offers of those perfumes; Aurora, T's Cirrus and the other data source's row are what is left
  set local role anon;
  select count(*) into v_visible from public.public_products pp where pp.brand_id = v_brand_id;
  reset role;
  perform pg_temp.must(v_visible = 3, 'the visitor sees only what is still sent (or sold by another store): ' || v_visible);
  perform pg_temp.must(not exists (select 1 from public.catalog_platform_offers o where o.store_id = v_s and o.price between 501 and 540), 'a hidden offer is not in the offers an order is built from');

  -----------------------------------------------------------------------------------------------------------------------
  -- 5. A partial run never hides anything.
  -----------------------------------------------------------------------------------------------------------------------
  update public.store_products set last_synced_at = now() - interval '1 hour' where store_id = v_s;
  v_run := public.catalog_sync_begin(v_s, 'store_catalog');
  update public.catalog_sync_runs set started_at = now() - interval '60 seconds' + interval '6 seconds' where id = v_run;
  v_fin := public.catalog_sync_finish(v_s, v_run, false);
  perform pg_temp.must(v_fin ->> 'status' = 'ok' and (v_fin ->> 'stale_marked')::int = 0 and not (v_fin ->> 'complete')::boolean, 'a partial run hides nothing: ' || v_fin::text);
  perform pg_temp.must((select count(*) from public.store_products where store_id = v_s and data_source = 'store_catalog' and sync_status = 'synced') = 1, 'still only Aurora synced, nothing changed');

  -----------------------------------------------------------------------------------------------------------------------
  -- 6. Runs belong to one store and are used once; a new run abandons an unfinished one.
  -----------------------------------------------------------------------------------------------------------------------
  v_run := public.catalog_sync_begin(v_s, 'store_catalog');
  v_denied := false;
  begin
    perform public.catalog_sync_receive(v_t, v_run, '[]'::jsonb, 'store_catalog');
  exception when others then v_denied := sqlerrm = 'run_not_open';
  end;
  perform pg_temp.must(v_denied, 'another store cannot use a run that is not its own');
  v_denied := false;
  begin
    perform public.catalog_sync_finish(v_t, v_run, true);
  exception when others then v_denied := sqlerrm = 'run_not_open';
  end;
  perform pg_temp.must(v_denied, 'another store cannot finish a run that is not its own');
  v_run2 := public.catalog_sync_begin(v_s, 'store_catalog');
  perform pg_temp.must((select status from public.catalog_sync_runs where id = v_run) = 'abandoned', 'a newer run abandons the unfinished one');
  v_denied := false;
  begin
    perform public.catalog_sync_receive(v_s, v_run, '[]'::jsonb, 'store_catalog');
  exception when others then v_denied := sqlerrm = 'run_not_open';
  end;
  perform pg_temp.must(v_denied, 'an abandoned run takes nothing more');
  perform public.catalog_sync_finish(v_s, v_run2, false);
  v_denied := false;
  begin
    perform public.catalog_sync_finish(v_s, v_run2, false);
  exception when others then v_denied := sqlerrm = 'run_not_open';
  end;
  perform pg_temp.must(v_denied, 'a finished run cannot be finished again');
  v_denied := false;
  begin
    perform public.catalog_sync_begin(gen_random_uuid(), 'store_catalog');
  exception when others then v_denied := sqlerrm = 'unknown store';
  end;
  perform pg_temp.must(v_denied, 'a run for an unknown store is refused');

  -----------------------------------------------------------------------------------------------------------------------
  -- 7. Only the server can reach any of it.
  -----------------------------------------------------------------------------------------------------------------------
  perform pg_temp.must(not has_function_privilege('anon', 'public.catalog_sync_begin(uuid, text)', 'execute')
                       and not has_function_privilege('authenticated', 'public.catalog_sync_begin(uuid, text)', 'execute')
                       and not has_function_privilege('anon', 'public.catalog_sync_receive(uuid, uuid, jsonb, text)', 'execute')
                       and not has_function_privilege('authenticated', 'public.catalog_sync_receive(uuid, uuid, jsonb, text)', 'execute')
                       and not has_function_privilege('anon', 'public.catalog_sync_finish(uuid, uuid, boolean)', 'execute')
                       and not has_function_privilege('authenticated', 'public.catalog_sync_finish(uuid, uuid, boolean)', 'execute'), 'visitors and customers cannot call the sync functions');
  perform pg_temp.must(has_function_privilege('service_role', 'public.catalog_sync_begin(uuid, text)', 'execute')
                       and has_function_privilege('service_role', 'public.catalog_sync_receive(uuid, uuid, jsonb, text)', 'execute')
                       and has_function_privilege('service_role', 'public.catalog_sync_finish(uuid, uuid, boolean)', 'execute'), 'the server can');
  perform pg_temp.must(not has_table_privilege('anon', 'public.catalog_sync_runs', 'select') and not has_table_privilege('authenticated', 'public.catalog_sync_runs', 'select')
                       and not has_table_privilege('authenticated', 'public.catalog_sync_runs', 'insert'), 'the run log is server-only');
end
$test$;

select 'catalog store sync: all checks passed' as result;
rollback;
