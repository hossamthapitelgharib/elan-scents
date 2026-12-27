-- The store's description of a perfume in the language of the page, translated IN ADVANCE after every catalog intake (owner, 2026-12-27).
--   * A description that arrives or changes is put in a QUEUE by the database itself (a trigger on public.products, so every road a text can take into the catalogue is covered),
--     and the Worker's Cron (lib/translation-queue.js) translates the queue a few perfumes a minute with the same model and the same cache as the visitor path.
--   * It costs nothing and cannot raise a bill: the model's free allowance is 10,000 Neurons a day, so the queue spends at most a CAP of texts a day (one number below),
--     and stops for the day the moment the model says the allowance is spent.
--   * The translation itself is not stored here (it lives in the Workers KV cache under the hash of the original text); this migration holds only the queue and the day's count.
-- Both tables are server-only (the Worker uses the service key); the functions are service_role only.

-- 1. The policy, in one place
-- Texts the background run may translate in one UTC day (the model's allowance and the cache's writes both restart at 00:00 UTC). About 20 Neurons a text, so this is about
-- half the day's 10,000; the other half and 3/4 of the cache's 1,000 daily writes stay for visitors.
create or replace function private.description_translation_daily_cap() returns integer language sql immutable set search_path to 'pg_temp' as $$ select 250 $$;
-- A perfume whose translation failed this many times is left alone until its text changes (then the trigger queues it again).
create or replace function private.description_translation_attempts() returns integer language sql immutable set search_path to 'pg_temp' as $$ select 4 $$;

-- A text counts only when something other than spaces, tabs and line breaks is in it (btrim alone strips spaces only, so a lone line break would count).
create or replace function private.description_has_text(p_text text) returns boolean language sql immutable set search_path to 'pg_temp' as $$ select btrim(coalesce(p_text, ''), E' \t\r\n') <> '' $$;

-- 2. The queue and the day's count
create table public.description_translation_queue (
  product_id uuid primary key references public.products(id) on delete cascade,
  queued_at timestamptz not null default now(),
  claimed_at timestamptz,
  attempts integer not null default 0,
  retry_at timestamptz,
  gave_up_at timestamptz,
  last_outcome text
);
create index description_translation_queue_due on public.description_translation_queue (queued_at) where gave_up_at is null;

create table public.description_translation_control (
  id boolean primary key default true check (id),
  day date not null default ((now() at time zone 'utc')::date),
  used integer not null default 0,
  paused_until timestamptz,
  paused_reason text,
  translated_total bigint not null default 0,
  updated_at timestamptz not null default now()
);
insert into public.description_translation_control (id) values (true);

alter table public.description_translation_queue enable row level security;
alter table public.description_translation_control enable row level security;
revoke all on table public.description_translation_queue, public.description_translation_control from public, anon, authenticated, service_role;
grant select on table public.description_translation_queue, public.description_translation_control to service_role;

-- 3. The trigger: a perfume that is shown and whose text arrived or changed (or that has just become shown) joins the queue
create or replace function private.description_translation_enqueue() returns trigger
language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
begin
  if new.status is distinct from 'published' or not coalesce(new.is_active, false) then return new; end if;
  if not (private.description_has_text(new.short_description) or private.description_has_text(new.official_description) or private.description_has_text(new.composition)) then return new; end if;
  if tg_op = 'UPDATE' and old.status = 'published' and coalesce(old.is_active, false)
     and old.short_description is not distinct from new.short_description
     and old.official_description is not distinct from new.official_description
     and old.composition is not distinct from new.composition then return new; end if;
  -- A text that changed while its old version was being translated is queued again: the claim is cleared, so finishing the old run does not remove this entry.
  insert into public.description_translation_queue (product_id) values (new.id)
  on conflict (product_id) do update
    set queued_at = now(), claimed_at = null, attempts = 0, retry_at = null, gave_up_at = null, last_outcome = null;
  return new;
end $$;
create trigger products_queue_description_translation
  after insert or update of short_description, official_description, composition, status, is_active on public.products
  for each row execute function private.description_translation_enqueue();

-- 4. The Worker's two calls
-- Hands out the next few perfumes with their three texts. Nothing is handed out while the run is paused (the model said its allowance is spent, or it is busy)
-- or while today's cap is reached. A perfume handed out and never finished (the Worker was cut off) comes back after 10 minutes.
create or replace function public.claim_description_translations(p_limit integer default 3) returns jsonb
language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
declare c public.description_translation_control; r record; v_out jsonb := '[]'::jsonb; v_today date := (now() at time zone 'utc')::date;
begin
  select * into c from public.description_translation_control where id for update;
  if c.day <> v_today then
    update public.description_translation_control set day = v_today, used = 0, updated_at = now() where id returning * into c;
  end if;
  -- A perfume that is no longer shown has nothing to translate; it joins again by the trigger when it is shown.
  delete from public.description_translation_queue q using public.products p
   where p.id = q.product_id and (p.status is distinct from 'published' or not coalesce(p.is_active, false));
  if c.paused_until is not null and c.paused_until > now() then return v_out; end if;
  if c.used >= private.description_translation_daily_cap() then return v_out; end if;
  for r in
    select q.product_id, p.short_description, p.official_description, p.composition
      from public.description_translation_queue q join public.products p on p.id = q.product_id
     where q.gave_up_at is null
       and (q.retry_at is null or q.retry_at <= now())
       and (q.claimed_at is null or q.claimed_at < now() - interval '10 minutes')
     order by q.queued_at
     limit greatest(1, least(coalesce(p_limit, 3), 10))
       for update of q skip locked
  loop
    update public.description_translation_queue set claimed_at = now() where product_id = r.product_id;
    v_out := v_out || jsonb_build_array(jsonb_build_object('productId', r.product_id, 'sd', r.short_description, 'desc', r.official_description, 'comp', r.composition));
  end loop;
  return v_out;
end $$;

-- Takes the outcome of one perfume: done (its texts are translated or needed nothing), quota (the model's allowance is spent: nothing more until 00:00 UTC),
-- busy (the model is out of capacity: a pause of two minutes), failed (this perfume's answer was refused or broke: tried again later, up to four times).
-- p_translated is the number of texts that cost a model call; it counts towards today's cap.
create or replace function public.finish_description_translation(p_product_id uuid, p_outcome text, p_translated integer default 0) returns jsonb
language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
declare v_n integer := greatest(0, least(coalesce(p_translated, 0), 30)); v_today date := (now() at time zone 'utc')::date;
begin
  if p_outcome is null or p_outcome not in ('done', 'quota', 'busy', 'failed') then raise exception 'Unknown translation outcome'; end if;
  update public.description_translation_control
     set used = case when day <> v_today then v_n else used + v_n end,
         day = v_today,
         translated_total = translated_total + v_n,
         paused_until = case p_outcome
                          when 'quota' then ((date_trunc('day', now() at time zone 'utc') + interval '1 day 2 minutes') at time zone 'utc')
                          when 'busy' then greatest(coalesce(paused_until, now()), now() + interval '2 minutes')
                          else paused_until end,
         paused_reason = case when p_outcome in ('quota', 'busy') then p_outcome else paused_reason end,
         updated_at = now()
   where id;
  if p_outcome = 'done' then
    delete from public.description_translation_queue where product_id = p_product_id and claimed_at is not null;
  elsif p_outcome = 'failed' then
    update public.description_translation_queue
       set claimed_at = null, attempts = attempts + 1, last_outcome = 'failed',
           retry_at = now() + (attempts + 1) * interval '30 minutes',
           gave_up_at = case when attempts + 1 >= private.description_translation_attempts() then now() end
     where product_id = p_product_id and claimed_at is not null;
  else
    update public.description_translation_queue set claimed_at = null, last_outcome = p_outcome where product_id = p_product_id and claimed_at is not null;
  end if;
  return jsonb_build_object('ok', true);
end $$;

-- For the platform's own look at the queue (and for the tests): how many are waiting, how many gave up, and today's count against the cap.
create or replace function public.description_translation_status() returns jsonb
language sql security definer set search_path to 'public', 'private', 'pg_temp' as $$
  select jsonb_build_object(
    'waiting', (select count(*) from public.description_translation_queue where gave_up_at is null),
    'gaveUp', (select count(*) from public.description_translation_queue where gave_up_at is not null),
    'usedToday', (select case when day = (now() at time zone 'utc')::date then used else 0 end from public.description_translation_control where id),
    'dailyCap', private.description_translation_daily_cap(),
    'pausedUntil', (select paused_until from public.description_translation_control where id),
    'pausedReason', (select paused_reason from public.description_translation_control where id),
    'translatedTotal', (select translated_total from public.description_translation_control where id)
  ) $$;

revoke all on function public.claim_description_translations(integer), public.finish_description_translation(uuid, text, integer), public.description_translation_status() from public, anon, authenticated;
grant execute on function public.claim_description_translations(integer), public.finish_description_translation(uuid, text, integer), public.description_translation_status() to service_role;
revoke all on function private.description_translation_enqueue(), private.description_translation_daily_cap(), private.description_translation_attempts(), private.description_has_text(text) from public, anon, authenticated;

-- 5. The first fill: every perfume that is shown and has a text is queued once
insert into public.description_translation_queue (product_id)
select p.id from public.products p
 where p.status = 'published' and p.is_active
   and (private.description_has_text(p.short_description) or private.description_has_text(p.official_description) or private.description_has_text(p.composition))
on conflict (product_id) do nothing;
