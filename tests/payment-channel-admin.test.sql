-- Real-database test for supabase/migrations/<version>_stage2_payment_channel_admin.sql.
-- The admin's doors to the merchant's payment channels: save a key, switch the channel on only after a signed test notice, disable it; the alert on a test
-- notice; the audit rows; the key never in the audit. Everything is rolled back; no real key is used.
begin;

do $$
declare
  v_store uuid;
  v_actor constant uuid := 'b0000000-0000-4000-8000-0000000000e9';
  v_res jsonb; v_ch uuid; v_row public.store_payment_channels; v_n integer; v_notice public.notifications;
begin
  select id into v_store from public.stores order by id limit 1;
  assert v_store is not null, 'a store exists to test with';
  insert into auth.users (id, aud, role, email, raw_user_meta_data) values (v_actor, 'authenticated', 'authenticated', 'channel-admin@example.invalid', '{"full_name":"Channel Admin"}'::jsonb);

  -- 1. Who may call what: the server only.
  assert has_function_privilege('service_role', 'public.platform_save_payment_channel(uuid, text, text, text, uuid)', 'execute'), 'the server saves a channel';
  assert has_function_privilege('service_role', 'public.platform_set_payment_channel_state(uuid, text, uuid)', 'execute'), 'the server switches a channel';
  assert not has_function_privilege('authenticated', 'public.platform_save_payment_channel(uuid, text, text, text, uuid)', 'execute')
     and not has_function_privilege('anon', 'public.platform_save_payment_channel(uuid, text, text, text, uuid)', 'execute'), 'no browser role saves a channel';
  assert not has_function_privilege('authenticated', 'public.platform_set_payment_channel_state(uuid, text, uuid)', 'execute')
     and not has_function_privilege('anon', 'public.platform_set_payment_channel_state(uuid, text, uuid)', 'execute'), 'no browser role switches a channel';
  assert not has_function_privilege('authenticated', 'public.record_channel_event(uuid, jsonb)', 'execute'), 'no browser role feeds a channel';

  -- 2. Saving: input is checked; a new channel starts untested.
  begin perform public.platform_save_payment_channel(gen_random_uuid(), 'paymob', 'a-long-enough-key', '', v_actor); raise exception 'FAIL: unknown store';
  exception when raise_exception then assert sqlerrm = 'Store not found', 'unknown store: ' || sqlerrm; end;
  begin perform public.platform_save_payment_channel(v_store, 'Bad Provider!', 'a-long-enough-key', '', v_actor); raise exception 'FAIL: bad provider';
  exception when raise_exception then assert sqlerrm = 'Invalid provider', 'bad provider: ' || sqlerrm; end;
  begin perform public.platform_save_payment_channel(v_store, 'paymob', 'short', '', v_actor); raise exception 'FAIL: short key';
  exception when raise_exception then assert sqlerrm = 'Invalid verification key', 'short key: ' || sqlerrm; end;
  begin perform public.platform_save_payment_channel(v_store, 'paymob', '  ', '', v_actor); raise exception 'FAIL: no key for a new channel';
  exception when raise_exception then assert sqlerrm = 'A verification key is required for a new channel', 'no key: ' || sqlerrm; end;
  v_res := public.platform_save_payment_channel(v_store, 'PayMob', 'secret-key-number-one', 'first note', v_actor);
  v_ch := (v_res->>'id')::uuid;
  assert v_res->>'status' = 'pending_test' and (v_res->>'created')::boolean and (v_res->>'keyChanged')::boolean and v_res->>'provider' = 'paymob', 'a new channel starts pending_test with a lower-case provider';
  assert not (v_res::text like '%secret-key-number-one%'), 'the key is not returned';

  -- 3. Nothing is switched on without a signed test notice.
  begin perform public.platform_set_payment_channel_state(v_ch, 'verify', v_actor); raise exception 'FAIL: verified with no test notice';
  exception when raise_exception then assert sqlerrm = 'No signed test notice has arrived on this channel', 'needs a test notice: ' || sqlerrm; end;
  begin perform public.platform_set_payment_channel_state(v_ch, 'bogus', v_actor); raise exception 'FAIL: bogus state';
  exception when raise_exception then assert sqlerrm = 'Invalid state', 'bogus state: ' || sqlerrm; end;
  begin perform public.platform_set_payment_channel_state(gen_random_uuid(), 'verify', v_actor); raise exception 'FAIL: unknown channel';
  exception when raise_exception then assert sqlerrm = 'Payment channel not found', 'unknown channel: ' || sqlerrm; end;

  -- 4. A signed notice on the untested channel is logged, applies nothing, and tells the admin.
  v_res := public.record_channel_event(v_ch, jsonb_build_object('eventId', 'test-evt-1', 'eventType', 'payment.succeeded', 'trackingNumber', 'NO-SUCH-ORDER', 'amount', 10, 'currency', 'EGP', 'providerTransactionId', 'T1'));
  assert v_res->>'outcome' = 'test_received' and (v_res->>'applied')::boolean is false, 'a test notice is received and applies nothing';
  select * into v_notice from public.notifications where type = 'payment_channel_test' and store_id = v_store and recipient_role = 'platform_admin' order by created_at desc limit 1;
  assert v_notice.id is not null and v_notice.payload->>'provider' = 'paymob' and (v_notice.payload->>'orderFound')::boolean is false, 'the admin is told, with the reference and whether it is a real order';
  assert not (v_notice::text like '%secret-key-number-one%'), 'the alert never carries the key';
  v_res := public.record_channel_event(v_ch, jsonb_build_object('eventId', 'test-evt-1', 'eventType', 'payment.succeeded', 'trackingNumber', 'NO-SUCH-ORDER', 'amount', 10));
  assert (v_res->>'duplicate')::boolean, 'the same notice again is a duplicate';
  select count(*) into v_n from public.notifications where type = 'payment_channel_test' and store_id = v_store; assert v_n = 1, 'and tells the admin once: ' || v_n;

  -- 5. Switch on, and the switch is idempotent.
  v_res := public.platform_set_payment_channel_state(v_ch, 'verify', v_actor);
  assert v_res->>'status' = 'verified' and (v_res->>'changed')::boolean, 'verified after a signed test notice';
  assert not (public.platform_set_payment_channel_state(v_ch, 'verify', v_actor)->>'changed')::boolean, 'switching on twice changes nothing';

  -- 6. A new key on a verified channel keeps it verified (a wrong key then fails loudly at the provider's side, never silently here); a note alone changes no key.
  v_res := public.platform_save_payment_channel(v_store, 'paymob', 'secret-key-number-two', null, v_actor);
  assert v_res->>'status' = 'verified' and (v_res->>'keyChanged')::boolean and not (v_res->>'created')::boolean, 'a changed key keeps the channel verified';
  select * into v_row from public.store_payment_channels where id = v_ch;
  assert v_row.verification_key = 'secret-key-number-two' and v_row.notes = 'first note', 'the key changed and the note stayed';
  v_res := public.platform_save_payment_channel(v_store, 'paymob', '', 'second note', v_actor);
  assert not (v_res->>'keyChanged')::boolean, 'an empty key keeps the key';
  select * into v_row from public.store_payment_channels where id = v_ch;
  assert v_row.verification_key = 'secret-key-number-two' and v_row.notes = 'second note', 'only the note changed';
  v_res := public.platform_save_payment_channel(v_store, 'paymob', 'secret-key-number-two', null, v_actor);
  assert not (v_res->>'keyChanged')::boolean, 'the same key is not a change';

  -- 7. Disable: a disabled channel receives nothing; saving it again brings it back untested.
  v_res := public.platform_set_payment_channel_state(v_ch, 'disable', v_actor);
  assert v_res->>'status' = 'disabled' and (v_res->>'changed')::boolean, 'disabled';
  begin perform public.record_channel_event(v_ch, jsonb_build_object('eventId', 'late-1', 'eventType', 'payment.succeeded', 'amount', 5)); raise exception 'FAIL: a disabled channel took an event';
  exception when raise_exception then assert sqlerrm = 'Payment channel not found', 'a disabled channel takes nothing: ' || sqlerrm; end;
  assert not exists (select 1 from public.payment_channel_candidates('paymob', 'x') c where c.channel_id = v_ch), 'and is not a candidate for a notice';
  v_res := public.platform_save_payment_channel(v_store, 'paymob', 'secret-key-number-three', null, v_actor);
  select * into v_row from public.store_payment_channels where id = v_ch;
  assert v_row.status = 'pending_test' and v_row.verified_at is null, 'saved again after disabling: untested';

  -- 8. The audit says what happened and never holds a key.
  select count(*) into v_n from public.platform_audit_log where target_id = v_ch and action in ('payment_channel_saved', 'payment_channel_verified', 'payment_channel_disabled');
  assert v_n >= 6, 'every change is in the audit: ' || v_n;
  assert not exists (select 1 from public.platform_audit_log where target_id = v_ch and details::text ~ 'secret-key-number'), 'no key in the audit';
  assert exists (select 1 from public.platform_audit_log where target_id = v_ch and action = 'payment_channel_verified' and actor_id = v_actor), 'the audit names the actor';

  raise exception 'ALL CHECKS PASSED';
end $$;

rollback;
