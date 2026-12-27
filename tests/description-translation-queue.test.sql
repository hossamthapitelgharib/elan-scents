-- Real-database test for supabase/migrations/<version>_description_translation_queue.sql
-- (owner, 2026-12-27: the store's description of a perfume is translated IN ADVANCE after every catalog intake, not only on the first visit that asks for it).
-- Run AFTER the migration (or with the migration text first, in the same transaction), as the project owner. Everything is rolled back.
-- Synthetic perfumes only (they live and die inside the transaction); the queue's real rows are cleared inside it and come back with the rollback.
-- (Inside one transaction now() does not move, so "was re-queued" is read from the attempts and the claim that the trigger clears, not from a time.)
-- Order of the story: structure and grants; the trigger (what joins the queue, what does not, what resets an entry); the road a store's text really takes
-- (private.catalog_apply_content); the claim (batch, order, a claim that is already out, a stale claim, a perfume that is no longer shown); the finish
-- (done, a text that changed meanwhile, quota, busy, failed up to the limit); the day's cap and the day turning over; the status; and that no customer can touch any of it.
begin;

do $$
declare
  v_brand uuid := (select id from public.brands order by id limit 1);
  v_store uuid := (select id from public.stores order by id limit 1);
  v_a uuid; v_b uuid; v_c uuid; v_d uuid; v_e uuid; v_f uuid;
  v_res jsonb; v_q public.description_translation_queue; v_ctl public.description_translation_control;
  v_cap integer := private.description_translation_daily_cap();
  v_blocked boolean; v_n integer; v_i integer;
begin
  assert v_brand is not null and v_store is not null, 'the live database has a brand and a store to borrow';

  -- 1. structure and grants -------------------------------------------------------------------------------------
  assert (select relrowsecurity from pg_class where oid = 'public.description_translation_queue'::regclass), 'the queue has row level security';
  assert (select relrowsecurity from pg_class where oid = 'public.description_translation_control'::regclass), 'the control row has row level security';
  assert not has_table_privilege('authenticated', 'public.description_translation_queue', 'select'), 'a customer cannot read the queue';
  assert not has_table_privilege('anon', 'public.description_translation_queue', 'select'), 'a visitor cannot read the queue';
  assert not has_table_privilege('authenticated', 'public.description_translation_control', 'select'), 'a customer cannot read the control row';
  assert not has_table_privilege('service_role', 'public.description_translation_queue', 'insert'), 'the Worker writes the queue only through the two functions';
  assert not has_table_privilege('service_role', 'public.description_translation_control', 'update'), 'the Worker changes the control row only through the two functions';
  assert has_table_privilege('service_role', 'public.description_translation_queue', 'select'), 'the Worker may read the queue';
  assert not has_function_privilege('authenticated', 'public.claim_description_translations(integer)', 'execute'), 'a customer cannot claim';
  assert not has_function_privilege('anon', 'public.claim_description_translations(integer)', 'execute'), 'a visitor cannot claim';
  assert not has_function_privilege('authenticated', 'public.finish_description_translation(uuid,text,integer)', 'execute'), 'a customer cannot finish';
  assert not has_function_privilege('anon', 'public.description_translation_status()', 'execute'), 'a visitor cannot read the status';
  assert has_function_privilege('service_role', 'public.claim_description_translations(integer)', 'execute'), 'the Worker can claim';
  assert has_function_privilege('service_role', 'public.finish_description_translation(uuid,text,integer)', 'execute'), 'the Worker can finish';
  assert has_function_privilege('service_role', 'public.description_translation_status()', 'execute'), 'the Worker can read the status';
  assert exists (select 1 from pg_trigger where tgrelid = 'public.products'::regclass and tgname = 'products_queue_description_translation' and not tgisinternal), 'the trigger is on products';
  assert (select count(*) from public.description_translation_control) = 1, 'one control row';
  assert v_cap between 50 and 1000, 'the daily cap is a sensible number (it must leave the model''s free allowance to visitors)';

  -- a clean queue and a fresh day for the story (the real rows are restored by the rollback)
  delete from public.description_translation_queue;
  update public.description_translation_control set day = (now() at time zone 'utc')::date, used = 0, paused_until = null, paused_reason = null, translated_total = 0 where id;

  -- 2. the trigger -----------------------------------------------------------------------------------------------
  insert into public.products (brand_id, name, slug, status, official_description) values (v_brand, 'DTQ test A', 'dtq-a-' || gen_random_uuid(), 'published', 'An English description of a test perfume.') returning id into v_a;
  assert exists (select 1 from public.description_translation_queue where product_id = v_a), 'a shown perfume with a text is queued when it arrives';
  insert into public.products (brand_id, name, slug, status, official_description) values (v_brand, 'DTQ test B', 'dtq-b-' || gen_random_uuid(), 'draft', 'A text of a perfume nobody sees yet.') returning id into v_b;
  assert not exists (select 1 from public.description_translation_queue where product_id = v_b), 'a perfume that is not published is not queued';
  insert into public.products (brand_id, name, slug, status, official_description) values (v_brand, 'DTQ test C', 'dtq-c-' || gen_random_uuid(), 'published', E'  \n ') returning id into v_c;
  assert not exists (select 1 from public.description_translation_queue where product_id = v_c), 'a perfume with no text (only spaces and a line break) is not queued';
  insert into public.products (brand_id, name, slug, status, is_active, official_description) values (v_brand, 'DTQ test D', 'dtq-d-' || gen_random_uuid(), 'published', false, 'A text of a switched-off perfume.') returning id into v_d;
  assert not exists (select 1 from public.description_translation_queue where product_id = v_d), 'a perfume that is switched off is not queued';

  update public.description_translation_queue set attempts = 2, claimed_at = now(), last_outcome = 'failed' where product_id = v_a;
  update public.products set name = 'DTQ test A renamed' where id = v_a;
  select * into v_q from public.description_translation_queue where product_id = v_a;
  assert v_q.attempts = 2 and v_q.claimed_at is not null, 'a change that is not a text leaves the entry alone';
  update public.products set official_description = 'The store changed its words.' where id = v_a;
  select * into v_q from public.description_translation_queue where product_id = v_a;
  assert v_q.attempts = 0 and v_q.claimed_at is null and v_q.last_outcome is null and v_q.retry_at is null and v_q.gave_up_at is null, 'a changed text queues the perfume again, from the start, and clears a claim that was out';
  update public.products set official_description = official_description where id = v_a;
  update public.description_translation_queue set attempts = 1 where product_id = v_a;
  update public.products set official_description = official_description where id = v_a;
  select * into v_q from public.description_translation_queue where product_id = v_a;
  assert v_q.attempts = 1, 'writing the same text again changes nothing';

  update public.products set status = 'published' where id = v_b;
  assert exists (select 1 from public.description_translation_queue where product_id = v_b), 'a perfume that has just become shown joins the queue';
  update public.products set is_active = true where id = v_d;
  assert exists (select 1 from public.description_translation_queue where product_id = v_d), 'a perfume that has just been switched on joins the queue';
  update public.products set composition = 'Bergamot, musk, oud.' where id = v_c;
  assert exists (select 1 from public.description_translation_queue where product_id = v_c), 'a perfume whose first text is the composition joins the queue';

  -- 3. the road a store's text really takes: the intake's content writer ------------------------------------------------
  insert into public.products (brand_id, name, slug, status) values (v_brand, 'DTQ test E', 'dtq-e-' || gen_random_uuid(), 'published') returning id into v_e;
  assert not exists (select 1 from public.description_translation_queue where product_id = v_e), 'a shown perfume with no text waits for one';
  perform private.catalog_apply_content(v_store, v_e, 'test', null, 'A fresh description the store sent with its catalogue.', null, null);
  assert exists (select 1 from public.description_translation_queue where product_id = v_e), 'the text the intake writes puts the perfume in the queue';

  -- 4. the claim -----------------------------------------------------------------------------------------------
  delete from public.description_translation_queue;
  insert into public.description_translation_queue (product_id, queued_at) values (v_a, now() - interval '3 minutes'), (v_b, now() - interval '2 minutes'), (v_e, now() - interval '1 minute');
  v_res := public.claim_description_translations(2);
  assert jsonb_array_length(v_res) = 2, 'a claim of two hands out two';
  assert v_res->0->>'productId' = v_a::text and v_res->1->>'productId' = v_b::text, 'the oldest come first';
  assert v_res->0->>'desc' = 'The store changed its words.' and v_res->0 ? 'sd' and v_res->0 ? 'comp', 'the three texts travel with the perfume';
  assert (select claimed_at from public.description_translation_queue where product_id = v_a) is not null, 'what was handed out is marked as claimed';
  v_res := public.claim_description_translations(2);
  assert jsonb_array_length(v_res) = 1 and v_res->0->>'productId' = v_e::text, 'the next claim gets only what is left';
  v_res := public.claim_description_translations(2);
  assert jsonb_array_length(v_res) = 0, 'a perfume that is out is not handed out twice';
  update public.description_translation_queue set claimed_at = now() - interval '11 minutes' where product_id = v_a;
  v_res := public.claim_description_translations(5);
  assert jsonb_array_length(v_res) = 1 and v_res->0->>'productId' = v_a::text, 'a claim that was never finished comes back after ten minutes';
  update public.description_translation_queue set claimed_at = null where product_id = v_e;
  update public.products set status = 'archived' where id = v_e;
  v_res := public.claim_description_translations(5);
  assert not exists (select 1 from public.description_translation_queue where product_id = v_e), 'a perfume that is no longer shown leaves the queue';
  assert not (v_res @> jsonb_build_array(jsonb_build_object('productId', v_e))), 'and is not handed out';
  assert jsonb_array_length(public.claim_description_translations(0)) in (0, 1), 'a limit below one still hands out at most one';

  -- 5. the finish ----------------------------------------------------------------------------------------------
  delete from public.description_translation_queue;
  insert into public.description_translation_queue (product_id) values (v_a);
  v_res := public.claim_description_translations(3);
  v_res := public.finish_description_translation(v_a, 'done', 2);
  assert not exists (select 1 from public.description_translation_queue where product_id = v_a), 'a finished perfume leaves the queue';
  select * into v_ctl from public.description_translation_control where id;
  assert v_ctl.used = 2 and v_ctl.translated_total = 2, 'the texts that cost a model call are counted';

  insert into public.description_translation_queue (product_id) values (v_a);
  v_res := public.claim_description_translations(3);
  update public.products set official_description = 'The store changed its words again, while the old ones were being translated.' where id = v_a;
  v_res := public.finish_description_translation(v_a, 'done', 1);
  assert exists (select 1 from public.description_translation_queue where product_id = v_a), 'a text that changed during its own translation stays queued';
  select * into v_ctl from public.description_translation_control where id;
  assert v_ctl.used = 3, 'and the model call it cost is still counted';

  -- the model said its allowance is spent
  delete from public.description_translation_queue;
  insert into public.description_translation_queue (product_id) values (v_b), (v_d);
  v_res := public.claim_description_translations(1);
  assert jsonb_array_length(v_res) = 1, 'one perfume is out';
  v_res := public.finish_description_translation((v_res->0->>'productId')::uuid, 'quota', 1);
  select * into v_ctl from public.description_translation_control where id;
  assert v_ctl.paused_reason = 'quota' and v_ctl.paused_until > now() and (v_ctl.paused_until at time zone 'utc')::time = time '00:02:00', 'the allowance spent: the run waits until 00:02 UTC';
  assert v_ctl.paused_until <= now() + interval '1 day 3 minutes', 'and no longer than that';
  assert (select count(*) from public.description_translation_queue where claimed_at is not null) = 0, 'the perfume that met the refusal is released, not lost';
  assert jsonb_array_length(public.claim_description_translations(5)) = 0, 'nothing is handed out while the run waits';
  update public.description_translation_control set paused_until = null, paused_reason = null where id;
  assert jsonb_array_length(public.claim_description_translations(5)) = 2, 'and everything comes back when the wait is over';

  -- the model is busy
  update public.description_translation_queue set claimed_at = null;
  v_res := public.claim_description_translations(1);
  v_res := public.finish_description_translation((v_res->0->>'productId')::uuid, 'busy', 0);
  select * into v_ctl from public.description_translation_control where id;
  assert v_ctl.paused_reason = 'busy' and v_ctl.paused_until > now() and v_ctl.paused_until <= now() + interval '3 minutes', 'busy: a pause of two minutes';
  update public.description_translation_control set paused_until = ((date_trunc('day', now() at time zone 'utc') + interval '1 day 2 minutes') at time zone 'utc'), paused_reason = 'quota' where id;
  v_res := public.finish_description_translation(v_b, 'busy', 0);
  select * into v_ctl from public.description_translation_control where id;
  assert v_ctl.paused_until > now() + interval '1 hour', 'a busy model never shortens a wait for the day''s allowance';
  update public.description_translation_control set paused_until = null, paused_reason = null where id;

  -- one perfume's answer breaks: tried again later, up to the limit
  delete from public.description_translation_queue;
  insert into public.products (brand_id, name, slug, status, official_description) values (v_brand, 'DTQ test F', 'dtq-f-' || gen_random_uuid(), 'published', 'Yet another test text.') returning id into v_f;
  delete from public.description_translation_queue where product_id <> v_f;
  for v_i in 1..private.description_translation_attempts() loop
    v_res := public.claim_description_translations(3);
    assert jsonb_array_length(v_res) = 1, 'the failing perfume is handed out for attempt ' || v_i;
    v_res := public.finish_description_translation(v_f, 'failed', 0);
    select * into v_q from public.description_translation_queue where product_id = v_f;
    assert v_q.attempts = v_i and v_q.claimed_at is null and v_q.last_outcome = 'failed', 'attempt ' || v_i || ' is counted and the claim released';
    if v_i < private.description_translation_attempts() then
      assert v_q.retry_at > now() and v_q.gave_up_at is null, 'a failed perfume waits before the next try';
      assert jsonb_array_length(public.claim_description_translations(3)) = 0, 'it is not handed out during the wait';
      update public.description_translation_queue set retry_at = null where product_id = v_f;
    end if;
  end loop;
  assert v_q.gave_up_at is not null, 'after the last attempt it is given up';
  update public.description_translation_queue set retry_at = null where product_id = v_f;
  assert jsonb_array_length(public.claim_description_translations(3)) = 0, 'a perfume that was given up is never handed out again';
  update public.products set official_description = 'Yet another test text, now corrected by the store.' where id = v_f;
  select * into v_q from public.description_translation_queue where product_id = v_f;
  assert v_q.gave_up_at is null and v_q.attempts = 0, 'until its store changes the text';
  assert jsonb_array_length(public.claim_description_translations(3)) = 1, 'and then it is translated';

  -- 6. the day's cap and the day turning over ------------------------------------------------------------------------
  update public.description_translation_queue set claimed_at = null;
  update public.description_translation_control set used = v_cap where id;
  assert jsonb_array_length(public.claim_description_translations(3)) = 0, 'at the cap nothing is handed out';
  update public.description_translation_control set used = v_cap - 1 where id;
  assert jsonb_array_length(public.claim_description_translations(3)) = 1, 'one text under the cap still runs';
  update public.description_translation_queue set claimed_at = null;
  update public.description_translation_control set day = day - 1, used = 9999, paused_until = null where id;
  assert jsonb_array_length(public.claim_description_translations(3)) = 1, 'a new UTC day starts the count again';
  select * into v_ctl from public.description_translation_control where id;
  assert v_ctl.day = (now() at time zone 'utc')::date and v_ctl.used = 0, 'and the control row says so';

  v_blocked := false;
  begin perform public.finish_description_translation(v_f, 'weird', 0); exception when others then v_blocked := true; end;
  assert v_blocked, 'an unknown outcome is refused';

  -- 7. the status ---------------------------------------------------------------------------------------------
  v_res := public.description_translation_status();
  assert (v_res->>'dailyCap')::integer = v_cap and v_res ? 'waiting' and v_res ? 'gaveUp' and v_res ? 'usedToday' and v_res ? 'pausedUntil' and v_res ? 'translatedTotal', 'the status tells the cap, the count and the queue';

  -- 8. no customer or visitor can touch any of it ----------------------------------------------------------------
  v_blocked := false;
  begin
    execute 'set local role authenticated';
    perform public.claim_description_translations(1);
  exception when insufficient_privilege then v_blocked := true;
  end;
  execute 'reset role';
  assert v_blocked, 'a signed-in customer cannot claim';
  v_blocked := false;
  begin
    execute 'set local role anon';
    select count(*) into v_n from public.description_translation_queue;
  exception when insufficient_privilege then v_blocked := true;
  end;
  execute 'reset role';
  assert v_blocked, 'a visitor cannot read the queue';
  v_blocked := false;
  begin
    execute 'set local role authenticated';
    delete from public.description_translation_queue;
  exception when insufficient_privilege then v_blocked := true;
  end;
  execute 'reset role';
  assert v_blocked, 'a customer cannot empty the queue';

  raise exception 'ALL CHECKS PASSED';
end $$;

rollback;
