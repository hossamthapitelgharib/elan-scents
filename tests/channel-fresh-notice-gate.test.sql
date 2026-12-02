-- Real-database test for supabase/migrations/<version>_stage2_channel_fresh_notice_gate.sql
-- A payment or carrier channel is switched on only by a test notice that arrived at or after its CURRENT key / secret was set: an old notice proved the old one.
-- Run AFTER the migration (or with the migration text first, in the same transaction), as the project owner. Everything is rolled back.
-- Inside one transaction now() does not move, so the old notices below are dated by hand in the past.
begin;

do $$
declare
  v_store uuid; v_ch uuid; v_pch uuid; v_h1 text := repeat('a', 64); v_h2 text := repeat('b', 64); v_issued timestamptz; v_msg text; v_res jsonb;
begin
  select id into v_store from public.stores order by id limit 1;
  assert v_store is not null, 'the test needs one store to hang its fake channels on';

  -- 0. structure
  assert exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'store_carrier_channels' and column_name = 'secret_issued_at' and is_nullable = 'NO'), 'the carrier clock column';
  assert exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'store_payment_channels' and column_name = 'key_changed_at' and is_nullable = 'NO'), 'the payment clock column';
  assert (select count(*) from pg_trigger where tgname in ('carrier_channel_secret_clock', 'payment_channel_key_clock') and not tgisinternal) = 2, 'both clocks are triggers';
  assert not has_function_privilege('authenticated', 'private.carrier_channel_secret_clock()', 'execute') and not has_function_privilege('anon', 'private.payment_channel_key_clock()', 'execute'), 'the trigger functions are not callable by a browser token';

  -- 1. carrier: no notice, no activation
  v_res := public.platform_issue_carrier_secret(v_store, 'testcarrier', v_h1, null, null);
  v_ch := (v_res->>'id')::uuid;
  begin
    perform public.platform_set_carrier_channel_state(v_ch, 'verify', null);
    raise exception 'FAIL: switched on with no notice';
  exception when others then
    get stacked diagnostics v_msg = message_text;
    assert v_msg = 'No notice from the carrier has arrived on this channel', 'refused for lack of a notice: ' || v_msg;
  end;

  -- 2. a notice on the current secret switches it on
  update public.store_carrier_channels set secret_issued_at = now() - interval '2 hours' where id = v_ch;
  insert into public.carrier_notice_log (channel_id, store_id, carrier, event_key, outcome, received_at) values (v_ch, v_store, 'testcarrier', 'old-1', 'test_received', now() - interval '1 hour');
  v_res := public.platform_set_carrier_channel_state(v_ch, 'verify', null);
  assert v_res->>'status' = 'verified', 'a notice after the secret was set switches the channel on';

  -- 3. rotating with the SAME secret moves nothing
  select secret_issued_at into v_issued from public.store_carrier_channels where id = v_ch;
  perform public.platform_issue_carrier_secret(v_store, 'testcarrier', v_h1, 'a note', null);
  assert (select secret_issued_at from public.store_carrier_channels where id = v_ch) = v_issued, 'the same secret again does not restart the clock';

  -- 4. switched off and given a NEW secret: the old notice no longer counts
  perform public.platform_set_carrier_channel_state(v_ch, 'disable', null);
  perform public.platform_issue_carrier_secret(v_store, 'testcarrier', v_h2, null, null);
  assert (select status from public.store_carrier_channels where id = v_ch) = 'pending_test', 'a switched-off channel comes back waiting for a notice';
  assert (select secret_issued_at from public.store_carrier_channels where id = v_ch) > v_issued, 'a new secret restarts the clock';
  begin
    perform public.platform_set_carrier_channel_state(v_ch, 'verify', null);
    raise exception 'FAIL: switched on by a notice that proved the old secret';
  exception when others then
    get stacked diagnostics v_msg = message_text;
    assert v_msg = 'No notice from the carrier has arrived on this channel', 'the old notice is refused: ' || v_msg;
  end;
  insert into public.carrier_notice_log (channel_id, store_id, carrier, event_key, outcome, received_at) values (v_ch, v_store, 'testcarrier', 'new-1', 'test_received', now());
  assert public.platform_set_carrier_channel_state(v_ch, 'verify', null)->>'status' = 'verified', 'a notice that arrived after the new secret switches it on';

  -- 5. a verified channel whose secret is rotated stays on (a wrong secret fails loudly with 401 instead of swallowing notices)
  perform public.platform_issue_carrier_secret(v_store, 'testcarrier', repeat('c', 64), null, null);
  assert (select status from public.store_carrier_channels where id = v_ch) = 'verified', 'rotating a verified channel keeps it verified';

  -- 6. payment: the same rule for its key
  insert into public.store_payment_channels (store_id, provider, verification_key) values (v_store, 'testpay', 'fake-verification-key-0000') returning id into v_pch;
  update public.store_payment_channels set key_changed_at = now() - interval '2 hours' where id = v_pch;
  begin
    perform public.verify_payment_channel(v_pch);
    raise exception 'FAIL: payment channel switched on with no notice';
  exception when others then
    get stacked diagnostics v_msg = message_text;
    assert v_msg = 'No signed test notice has arrived on this channel', 'payment refused for lack of a notice: ' || v_msg;
  end;
  insert into public.payment_channel_log (channel_id, store_id, provider, event_id, event_type, outcome, received_at) values (v_pch, v_store, 'testpay', 'old-1', 'payment.succeeded', 'test_received', now() - interval '1 hour');
  assert public.verify_payment_channel(v_pch)->>'status' = 'verified', 'a notice after the key was set switches the payment channel on';

  update public.store_payment_channels set status = 'disabled' where id = v_pch;
  select key_changed_at into v_issued from public.store_payment_channels where id = v_pch;
  update public.store_payment_channels set verification_key = 'fake-verification-key-0000', status = 'pending_test' where id = v_pch;
  assert (select key_changed_at from public.store_payment_channels where id = v_pch) = v_issued, 'saving the same key again does not restart the clock';
  assert public.verify_payment_channel(v_pch)->>'status' = 'verified', 'the same key, still proved by the old notice';

  update public.store_payment_channels set status = 'pending_test', verification_key = 'another-fake-key-1111' where id = v_pch;
  assert (select key_changed_at from public.store_payment_channels where id = v_pch) > v_issued, 'a new key restarts the clock';
  begin
    perform public.verify_payment_channel(v_pch);
    raise exception 'FAIL: payment channel switched on by a notice that proved the old key';
  exception when others then
    get stacked diagnostics v_msg = message_text;
    assert v_msg = 'No signed test notice has arrived on this channel', 'the old notice is refused for the new key: ' || v_msg;
  end;
  insert into public.payment_channel_log (channel_id, store_id, provider, event_id, event_type, outcome, received_at) values (v_pch, v_store, 'testpay', 'new-1', 'payment.succeeded', 'test_received', now());
  assert public.verify_payment_channel(v_pch)->>'status' = 'verified', 'a notice after the new key switches it on';

  -- 7. only the server may call them
  assert not has_function_privilege('authenticated', 'public.verify_payment_channel(uuid)', 'execute') and not has_function_privilege('anon', 'public.platform_set_carrier_channel_state(uuid, text, uuid)', 'execute')
     and has_function_privilege('service_role', 'public.verify_payment_channel(uuid)', 'execute') and has_function_privilege('service_role', 'public.platform_set_carrier_channel_state(uuid, text, uuid)', 'execute'), 'service role only';

  raise exception 'ALL CHECKS PASSED';
end $$;

rollback;
