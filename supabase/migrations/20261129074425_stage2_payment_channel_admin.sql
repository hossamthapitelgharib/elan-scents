-- Stage 2 (neutral confirmation of payment): the platform admin's doors to the merchant's payment channels, and an alert for a test notice.
--
-- A channel is the merchant's own payment provider as it notifies Élan; the admin enters the key the merchant gave (the key that verifies the provider's
-- seal) and later switches the channel on, only after a real signed test notice has arrived on it (verify_payment_channel already insists on that).
-- Nothing here is a contract with a provider: the key never leaves the database (no function and no API returns it).
--
--   * platform_save_payment_channel   creates a channel (status pending_test) or changes its key / notes. Changing the key of a channel that is already
--                                     verified keeps it verified: a wrong new key makes the provider's notices fail loudly (401), whereas dropping the channel
--                                     back to pending_test would swallow real payments silently. A disabled channel saved again returns to pending_test.
--   * platform_set_payment_channel_state   'verify' (needs a logged test notice) or 'disable'.
--   * record_channel_event             the same function as before, plus an admin alert whenever a signed notice lands on a channel that is not verified yet
--                                     (it carries the reference and amount, so a real payment that arrived early is seen and not lost in the log).
-- Every change writes one platform_audit_log row (ids and flags only, never the key).

create or replace function public.platform_save_payment_channel(p_store_id uuid, p_provider text, p_key text, p_notes text, p_actor uuid)
returns jsonb language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
declare
  v_provider text := lower(btrim(coalesce(p_provider, '')));
  v_key text := nullif(btrim(coalesce(p_key, '')), '');
  v_notes text := case when p_notes is null then null else left(btrim(regexp_replace(p_notes, '[[:cntrl:]]', ' ', 'g')), 2000) end;
  v_ch public.store_payment_channels; v_created boolean := false; v_key_changed boolean := false;
begin
  if p_store_id is null or not exists (select 1 from public.stores s where s.id = p_store_id) then raise exception 'Store not found' using errcode = 'P0001'; end if;
  if v_provider !~ '^[a-z][a-z0-9_-]{1,39}$' then raise exception 'Invalid provider' using errcode = 'P0001'; end if;
  if v_key is not null and char_length(v_key) not between 8 and 4096 then raise exception 'Invalid verification key' using errcode = 'P0001'; end if;
  select * into v_ch from public.store_payment_channels where store_id = p_store_id and provider = v_provider for update;
  if not found then
    if v_key is null then raise exception 'A verification key is required for a new channel' using errcode = 'P0001'; end if;
    insert into public.store_payment_channels (store_id, provider, verification_key, status, notes)
    values (p_store_id, v_provider, v_key, 'pending_test', coalesce(v_notes, '')) returning * into v_ch;
    v_created := true; v_key_changed := true;
  else
    v_key_changed := v_key is not null and v_key is distinct from v_ch.verification_key;
    update public.store_payment_channels set
      verification_key = coalesce(v_key, verification_key),
      notes = coalesce(v_notes, notes),
      status = case when status = 'disabled' then 'pending_test' else status end,
      verified_at = case when status = 'disabled' then null else verified_at end,
      updated_at = now()
    where id = v_ch.id returning * into v_ch;
  end if;
  insert into public.platform_audit_log (actor_id, action, target_type, target_id, details)
  values (p_actor, 'payment_channel_saved', 'payment_channel', v_ch.id,
          jsonb_build_object('store_id', v_ch.store_id, 'provider', v_ch.provider, 'created', v_created, 'key_changed', v_key_changed, 'status', v_ch.status));
  return jsonb_build_object('id', v_ch.id, 'storeId', v_ch.store_id, 'provider', v_ch.provider, 'status', v_ch.status, 'created', v_created, 'keyChanged', v_key_changed);
end; $$;

create or replace function public.platform_set_payment_channel_state(p_channel_id uuid, p_state text, p_actor uuid)
returns jsonb language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
declare v_ch public.store_payment_channels; v_res jsonb; v_changed boolean;
begin
  if p_state not in ('verify', 'disable') then raise exception 'Invalid state' using errcode = 'P0001'; end if;
  select * into v_ch from public.store_payment_channels where id = p_channel_id for update;
  if not found then raise exception 'Payment channel not found' using errcode = 'P0001'; end if;
  if p_state = 'verify' then
    v_res := public.verify_payment_channel(p_channel_id);                 -- refuses when no signed test notice is in the log
    v_changed := coalesce((v_res->>'changed')::boolean, false);
  else
    v_changed := v_ch.status <> 'disabled';
    update public.store_payment_channels set status = 'disabled', updated_at = now() where id = v_ch.id;
  end if;
  if v_changed then
    insert into public.platform_audit_log (actor_id, action, target_type, target_id, details)
    values (p_actor, case when p_state = 'verify' then 'payment_channel_verified' else 'payment_channel_disabled' end, 'payment_channel', v_ch.id,
            jsonb_build_object('store_id', v_ch.store_id, 'provider', v_ch.provider));
  end if;
  return jsonb_build_object('id', v_ch.id, 'status', (select c.status from public.store_payment_channels c where c.id = v_ch.id), 'changed', v_changed);
end; $$;

-- record_channel_event: unchanged except the alert on a test notice (see the header).
create or replace function public.record_channel_event(p_channel_id uuid, p_event jsonb)
returns jsonb language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
declare
  v_ch public.store_payment_channels;
  v_event text := nullif(btrim(coalesce(p_event->>'eventId', '')), '');
  v_type text := lower(coalesce(p_event->>'eventType', ''));
  v_ref text := nullif(btrim(coalesce(p_event->>'trackingNumber', '')), '');
  v_cur text := upper(coalesce(nullif(btrim(coalesce(p_event->>'currency', '')), ''), 'EGP'));
  v_amount numeric; v_outcome text; v_logged uuid; v_res jsonb; v_found boolean := false;
begin
  select * into v_ch from public.store_payment_channels where id = p_channel_id for update;
  if not found or v_ch.status = 'disabled' then raise exception 'Payment channel not found' using errcode = 'P0001'; end if;
  if v_event is null or char_length(v_event) > 300 then raise exception 'Invalid event id' using errcode = 'P0001'; end if;
  if v_type not in ('payment.succeeded', 'payment.failed', 'unsupported') then raise exception 'Invalid event type' using errcode = 'P0001'; end if;
  if v_ref is not null and v_ref !~ '^[A-Za-z0-9._-]{1,64}$' then v_ref := null; end if;
  if p_event->>'amount' ~ '^\d{1,9}(\.\d{1,2})?$' then v_amount := (p_event->>'amount')::numeric; end if;
  update public.store_payment_channels set last_event_at = now(), updated_at = now() where id = v_ch.id;

  if v_ch.status = 'pending_test' then
    v_outcome := 'test_received';                                        -- proof that the channel's seal verifies on real traffic; no money is applied
  elsif v_type = 'unsupported' then
    v_outcome := 'unsupported_kind';
  else
    select true into v_found from public.store_order_requests r where r.tracking_number = v_ref and r.store_id = v_ch.store_id;
    if not coalesce(v_found, false) then v_outcome := 'unmatched_reference'; end if;
  end if;

  if v_outcome is not null then
    insert into public.payment_channel_log (channel_id, store_id, provider, event_id, event_type, tracking_number, amount, currency, outcome)
    values (v_ch.id, v_ch.store_id, v_ch.provider, v_event, v_type, v_ref, v_amount, v_cur, v_outcome)
    on conflict (channel_id, event_id) do nothing returning id into v_logged;
    if v_logged is null then return jsonb_build_object('duplicate', true, 'applied', false, 'outcome', v_outcome); end if;
    if v_outcome = 'test_received' then
      select true into v_found from public.store_order_requests r where r.tracking_number = v_ref and r.store_id = v_ch.store_id;
      perform private.notify_platform_admin('payment_channel_test', 'وصل إشعار موقَّع على قناة دفع لم تُفعَّل بعد',
        'وصل إشعار صحيح التوقيع على قناة الدفع (' || v_ch.provider || ') وهي بانتظار التفعيل، فلم يُطبَّق على أي طلب.'
          || case when coalesce(v_found, false) then ' مرجعه يطابق طلبًا حقيقيًا لهذا المتجر: فعّل القناة ثم راجع الطلب.' else ' إن كان إشعارًا تجريبيًا فيمكنك تفعيل القناة الآن.' end,
        jsonb_build_object('provider', v_ch.provider, 'channelId', v_ch.id, 'reference', v_ref, 'amount', v_amount, 'eventType', v_type, 'orderFound', coalesce(v_found, false)),
        null, v_ch.store_id);
    elsif v_outcome = 'unmatched_reference' then
      perform private.notify_platform_admin('payment_unmatched', 'إشعار دفع بمرجع لا يطابق طلبًا',
        'وصل إشعار موقَّع من قناة الدفع (' || v_ch.provider || ') لكن مرجعه لا يطابق أي طلب لهذا المتجر. حُفظ في سجل القناة ولم يُطبَّق على شيء.',
        jsonb_build_object('provider', v_ch.provider, 'reference', v_ref, 'amount', v_amount, 'eventType', v_type), null, v_ch.store_id);
    elsif v_outcome = 'unsupported_kind' then
      perform private.notify_platform_admin('payment_unsupported', 'إشعار من قناة الدفع من نوع لا يُعالَج',
        'وصل من قناة الدفع (' || v_ch.provider || ') حدث من نوع لا تعالجه المنصة (استرداد أو تفويض أو غيره). حُفظ ولم يُطبَّق.',
        jsonb_build_object('provider', v_ch.provider, 'reference', v_ref, 'amount', v_amount), null, v_ch.store_id);
    end if;
    return jsonb_build_object('duplicate', false, 'applied', false, 'outcome', v_outcome);
  end if;

  v_res := public.record_payment_event(v_ch.store_id, p_event || jsonb_build_object('provider', v_ch.provider));
  if coalesce((v_res->>'duplicate')::boolean, false) then return v_res; end if;
  insert into public.payment_channel_log (channel_id, store_id, provider, event_id, event_type, tracking_number, amount, currency, outcome)
  values (v_ch.id, v_ch.store_id, v_ch.provider, v_event, v_type, v_ref, v_amount, v_cur, coalesce(v_res->>'outcome', 'applied'))
  on conflict (channel_id, event_id) do nothing;
  return v_res;
end; $$;

revoke all on function public.platform_save_payment_channel(uuid, text, text, text, uuid), public.platform_set_payment_channel_state(uuid, text, uuid),
  public.record_channel_event(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.platform_save_payment_channel(uuid, text, text, text, uuid), public.platform_set_payment_channel_state(uuid, text, uuid),
  public.record_channel_event(uuid, jsonb) to service_role;
