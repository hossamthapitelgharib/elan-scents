-- Rollback of 20261129074425_stage2_payment_channel_admin: drops the two admin functions and puts record_channel_event back as it was (no alert on a test notice).
drop function if exists public.platform_save_payment_channel(uuid, text, text, text, uuid);
drop function if exists public.platform_set_payment_channel_state(uuid, text, uuid);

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
    if v_outcome = 'unmatched_reference' then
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

revoke all on function public.record_channel_event(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.record_channel_event(uuid, jsonb) to service_role;
