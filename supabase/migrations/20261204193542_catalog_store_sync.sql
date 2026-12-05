-- Linked-store catalog sync (owner, 4 Dec 2026: "the live update of the catalog with the stores - price, size, pictures, descriptions, filters and the
-- waiting shelves - with NO manual step by the admin or by any developer tool; the ONLY controller is the store, by editing its own source catalog").
--
-- The one door public.catalog_receive_items already takes everything a store says about a product (price, size, stock, picture, description, notes,
-- occasions, new / coming soon, offer sections, bundles) and puts it where it belongs, or in the waiting room. What it never did is notice that a product
-- has DISAPPEARED from the store: nothing ever set sync_status = 'stale', so a perfume the store removed stayed on sale. This migration adds:
--   * a sync RUN (begin -> receive parts -> finish): the store sends its whole catalog in one or more parts; a part is applied at once (a store may also
--     send a single changed product outside any run);
--   * the reconcile at finish: an offer, a bundle or a waiting item of THIS store and THIS data source that the complete snapshot did not touch is hidden
--     (offers/bundles sync_status 'stale', waiting items status 'gone'); the door brings it back the moment the store sends it again;
--   * a guard against a store that is merely broken for a moment: a snapshot that lacks more than 15% of what is live (at least 5) hides NOTHING the first
--     time (status 'held' in the run log); it is applied when the very next complete snapshot lacks them too.
-- A partial run never hides anything. The log (catalog_sync_runs) is server-only. Callable by service_role only.
begin;

alter table public.catalog_waiting_items drop constraint catalog_waiting_items_status_check;
alter table public.catalog_waiting_items
  add constraint catalog_waiting_items_status_check check (status = any (array['waiting'::text, 'held'::text, 'gone'::text]));

create table public.catalog_sync_runs (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  data_source text not null check (data_source in ('store_catalog', 'trial_catalog')),
  started_at timestamptz not null default clock_timestamp(),
  finished_at timestamptz,
  status text not null default 'running' check (status in ('running', 'ok', 'held', 'abandoned')),
  complete boolean,
  received integer not null default 0,
  placed integer not null default 0,
  waiting integer not null default 0,
  held integer not null default 0,
  rejected integer not null default 0,
  bundles integer not null default 0,
  live_before integer,
  stale_candidates integer,
  stale_marked integer,
  gone_waiting integer,
  note text
);
create index catalog_sync_runs_store_started on public.catalog_sync_runs (store_id, started_at desc);
alter table public.catalog_sync_runs enable row level security;
revoke all on table public.catalog_sync_runs from public, anon, authenticated;
grant all on table public.catalog_sync_runs to service_role;
comment on table public.catalog_sync_runs is 'Log of the linked stores'' catalog syncs (begin / receive / finish). Server-only.';

create or replace function public.catalog_sync_begin(p_store_id uuid, p_data_source text default 'store_catalog')
returns uuid
language plpgsql
security definer
set search_path = public, private, pg_temp
as $fn$
declare
  v_id uuid;
begin
  if p_store_id is null or not exists (select 1 from public.stores s where s.id = p_store_id) then
    raise exception 'unknown store' using errcode = '22023';
  end if;
  if p_data_source is null or p_data_source not in ('store_catalog', 'trial_catalog') then
    raise exception 'unknown data source' using errcode = '22023';
  end if;
  update public.catalog_sync_runs
     set status = 'abandoned', finished_at = clock_timestamp(), note = 'a newer run began before this one finished'
   where store_id = p_store_id and status = 'running';
  insert into public.catalog_sync_runs (store_id, data_source) values (p_store_id, p_data_source) returning id into v_id;
  return v_id;
end
$fn$;

create or replace function public.catalog_sync_receive(p_store_id uuid, p_run uuid, p_items jsonb, p_data_source text default 'store_catalog')
returns jsonb
language plpgsql
security definer
set search_path = public, private, pg_temp
as $fn$
declare
  v_run record;
  v_src text := p_data_source;
  v_res jsonb;
begin
  if p_run is not null then
    select * into v_run from public.catalog_sync_runs r where r.id = p_run and r.store_id = p_store_id for update;
    if not found or v_run.status <> 'running' then
      raise exception 'run_not_open' using errcode = '22023';
    end if;
    if v_run.started_at < clock_timestamp() - interval '6 hours' then
      raise exception 'run_expired' using errcode = '22023';
    end if;
    v_src := v_run.data_source;
  end if;

  v_res := public.catalog_receive_items(p_store_id, p_items, v_src);

  if p_run is not null then
    update public.catalog_sync_runs
       set received = received + coalesce((v_res ->> 'received')::integer, 0),
           placed = placed + coalesce((v_res ->> 'placed')::integer, 0),
           waiting = waiting + coalesce((v_res ->> 'waiting')::integer, 0),
           held = held + coalesce((v_res ->> 'held')::integer, 0),
           rejected = rejected + coalesce((v_res ->> 'rejected')::integer, 0),
           bundles = bundles + coalesce((v_res ->> 'bundles_published')::integer, 0) + coalesce((v_res ->> 'bundles_review')::integer, 0)
                             + coalesce((v_res ->> 'bundles_declined')::integer, 0)
     where id = p_run;
  end if;
  return v_res;
end
$fn$;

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

revoke all on function public.catalog_sync_begin(uuid, text) from public, anon, authenticated;
revoke all on function public.catalog_sync_receive(uuid, uuid, jsonb, text) from public, anon, authenticated;
revoke all on function public.catalog_sync_finish(uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function public.catalog_sync_begin(uuid, text) to service_role;
grant execute on function public.catalog_sync_receive(uuid, uuid, jsonb, text) to service_role;
grant execute on function public.catalog_sync_finish(uuid, uuid, boolean) to service_role;

commit;
