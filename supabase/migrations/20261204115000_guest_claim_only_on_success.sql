begin;

-- A claim barrier retires a browser key only when the guest identity and its activity were
-- actually transferred. A missing guest row (for example, when login beats initial resolve)
-- must remain retryable instead of being permanently blocked and silently discarded.
create or replace function public.claim_guest_browser_cart(p_fingerprint_hash text, p_analytics_hash text, p_user_id uuid)
returns jsonb language plpgsql security definer
set search_path = pg_catalog, public, private, pg_temp
as $$
declare v_result jsonb;
begin
  if coalesce(p_fingerprint_hash, '') !~ '^[a-f0-9]{64}$'
     or coalesce(p_analytics_hash, '') !~ '^[a-f0-9]{64}$'
     or not exists (select 1 from public.profiles pr where pr.id = p_user_id and pr.role = 'customer') then
    return public.claim_guest_browser_cart_pre_barrier_20261114(p_fingerprint_hash, p_analytics_hash, p_user_id);
  end if;

  perform private.guest_identity_lock(p_fingerprint_hash, p_analytics_hash);
  if private.guest_identity_is_blocked(p_fingerprint_hash, p_analytics_hash) then
    return jsonb_build_object('claimed', false, 'cart', 0, 'blocked', true);
  end if;

  v_result := public.claim_guest_browser_cart_pre_barrier_20261114(p_fingerprint_hash, p_analytics_hash, p_user_id);
  if coalesce((v_result->>'claimed')::boolean, false) then
    insert into private.guest_identity_blocks(fingerprint_hash, analytics_hash, reason, blocked_at, expires_at)
    values (p_fingerprint_hash, p_analytics_hash, 'claimed', clock_timestamp(), clock_timestamp() + interval '24 hours')
    on conflict (fingerprint_hash) do update
      set analytics_hash = excluded.analytics_hash, reason = 'claimed', blocked_at = excluded.blocked_at, expires_at = excluded.expires_at;
  end if;
  return v_result;
end;
$$;

notify pgrst, 'reload schema';
commit;
