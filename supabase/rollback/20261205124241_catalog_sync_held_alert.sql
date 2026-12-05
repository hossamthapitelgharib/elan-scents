-- Rollback of 20261205124241_catalog_sync_held_alert: the finish function without the admin alert (as in 20261204193542_catalog_store_sync).
-- Notifications already written stay (they are history).
begin;

create or replace function public.catalog_sync_finish(p_store_id uuid, p_run uuid, p_complete boolean default true)
returns jsonb
language plpgsql
security definer
set search_path = public, private, pg_temp
as $fn$
declare
  v_run record;
  v_live integer;
  v_cp integer; v_cb integer; v_cw integer; v_cand integer;
  v_limit integer;
  v_prev text;
  v_status text := 'ok';
  v_note text;
  v_marked integer := 0;
  v_gone integer := 0;
  v_n integer;
begin
  select * into v_run from public.catalog_sync_runs r where r.id = p_run and r.store_id = p_store_id for update;
  if not found or v_run.status <> 'running' then
    raise exception 'run_not_open' using errcode = '22023';
  end if;

  if not coalesce(p_complete, true) then
    update public.catalog_sync_runs
       set status = 'ok', complete = false, finished_at = clock_timestamp(), note = 'partial update: nothing is hidden'
     where id = p_run;
    return jsonb_build_object('run', p_run, 'status', 'ok', 'complete', false, 'stale_candidates', 0, 'stale_marked', 0, 'gone_waiting', 0);
  end if;

  select count(*) into v_cp from public.store_products sp
   where sp.store_id = p_store_id and sp.data_source = v_run.data_source and sp.sync_status = 'synced'
     and coalesce(sp.last_synced_at, '-infinity'::timestamptz) < v_run.started_at;
  select count(*) into v_cb from public.store_bundles sb
   where sb.store_id = p_store_id and sb.data_source = v_run.data_source and sb.sync_status = 'synced'
     and coalesce(sb.last_synced_at, '-infinity'::timestamptz) < v_run.started_at;
  select count(*) into v_cw from public.catalog_waiting_items w
   where w.store_id = p_store_id and w.data_source = v_run.data_source and w.released_at is null and w.status in ('waiting', 'held')
     and w.updated_at < v_run.started_at;
  v_cand := v_cp + v_cb + v_cw;

  select (select count(*) from public.store_products sp where sp.store_id = p_store_id and sp.data_source = v_run.data_source and sp.sync_status = 'synced')
       + (select count(*) from public.store_bundles sb where sb.store_id = p_store_id and sb.data_source = v_run.data_source and sb.sync_status = 'synced')
       + (select count(*) from public.catalog_waiting_items w where w.store_id = p_store_id and w.data_source = v_run.data_source and w.released_at is null and w.status in ('waiting', 'held'))
    into v_live;

  v_limit := greatest(5, ceil(v_live * 0.15)::integer);
  select r.status into v_prev from public.catalog_sync_runs r
   where r.store_id = p_store_id and r.id <> p_run and r.status in ('ok', 'held')
   order by r.started_at desc limit 1;

  if v_cand > v_limit and coalesce(v_prev, '') <> 'held' then
    v_status := 'held';
    v_note := v_cand || ' of ' || v_live || ' are missing from this snapshot: kept as they are; hidden only if the next complete snapshot lacks them too';
  elsif v_cand > 0 then
    update public.store_products sp set sync_status = 'stale'
     where sp.store_id = p_store_id and sp.data_source = v_run.data_source and sp.sync_status = 'synced'
       and coalesce(sp.last_synced_at, '-infinity'::timestamptz) < v_run.started_at;
    get diagnostics v_n = row_count; v_marked := v_n;
    update public.store_bundles sb set sync_status = 'stale'
     where sb.store_id = p_store_id and sb.data_source = v_run.data_source and sb.sync_status = 'synced'
       and coalesce(sb.last_synced_at, '-infinity'::timestamptz) < v_run.started_at;
    get diagnostics v_n = row_count; v_marked := v_marked + v_n;
    update public.catalog_waiting_items w set status = 'gone'
     where w.store_id = p_store_id and w.data_source = v_run.data_source and w.released_at is null and w.status in ('waiting', 'held')
       and w.updated_at < v_run.started_at;
    get diagnostics v_n = row_count; v_gone := v_n;
  end if;

  update public.catalog_sync_runs
     set status = v_status, complete = true, finished_at = clock_timestamp(), live_before = v_live, stale_candidates = v_cand,
         stale_marked = v_marked, gone_waiting = v_gone, note = v_note
   where id = p_run;
  return jsonb_build_object('run', p_run, 'status', v_status, 'complete', true, 'live_before', v_live, 'stale_candidates', v_cand,
                            'stale_marked', v_marked, 'gone_waiting', v_gone, 'note', v_note);
end
$fn$;

revoke all on function public.catalog_sync_finish(uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function public.catalog_sync_finish(uuid, uuid, boolean) to service_role;

commit;
