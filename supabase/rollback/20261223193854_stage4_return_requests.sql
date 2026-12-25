-- Rollback of the customer return requests migration (20261223193854_stage4_return_requests): puts the claim machinery back to what it was
-- (the two patched functions get their patched text removed exactly once; order_blocks_claim gets its old body back),
-- then removes the return functions and the three return tables.
-- It refuses (raises) when a return request was already recorded, because those rows would be lost.

do $guard$
begin
  if exists (select 1 from public.order_return_requests) then raise exception 'Cannot roll back: a return request was already recorded'; end if;
end $guard$;

create function pg_temp.elan_unpatch(p_fn regprocedure, p_replacement text, p_anchor text) returns void language plpgsql as $f$
declare v_def text := pg_get_functiondef(p_fn);
begin
  if (length(v_def) - length(replace(v_def, p_replacement, ''))) <> length(p_replacement) then
    raise exception '%: the patched text was not found exactly once: %', p_fn, left(p_replacement, 80);
  end if;
  execute replace(v_def, p_replacement, p_anchor);
end $f$;

select pg_temp.elan_unpatch('private.issue_platform_data_claim(uuid)'::regprocedure,
$a$
  if private.claim_deferral(p_request_id) is not null then return null; end if;$a$,
$a$$a$);

select pg_temp.elan_unpatch('private.advance_second_notice_chase()'::regprocedure,
$a$
      if private.claim_deferral(r.request_id) is not null then
        -- The platform's own claim waits for the end of the return window and for any open return; the case is opened now, the claim and the freeze follow.
        perform private.open_discrepancy(r.request_id, 'notice_missing', 'chase:' || r.request_id::text || ':missing',
          jsonb_build_object('firstNoticeAt', r.first_notice_at, 'deadlineAt', r.deadline_at, 'remindersSent', r.reminders_sent, 'claimDeferred', private.claim_deferral(r.request_id)));
        continue;
      end if;$a$,
$a$$a$);

create or replace function private.order_blocks_claim(p_request uuid) returns boolean language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select exists (select 1 from public.order_discrepancies d where d.request_id = p_request and d.status = 'open' and d.kind <> 'notice_missing');
$$;

drop function public.note_return_rejection_mail(uuid, boolean);
drop function public.claim_return_rejection_mails(integer);
drop function public.finish_return_request_send(uuid, integer, jsonb);
drop function public.claim_return_request_sends(integer);
drop function public.merchant_return_decision(uuid, jsonb);
drop function public.request_order_return(uuid, uuid, text, jsonb, text, text);
drop function public.customer_return_options(uuid, uuid);

drop table public.order_return_events;
drop table public.order_return_request_lines;
drop table public.order_return_requests;

drop function private.claim_deferral(uuid);
drop function private.notify_return_customer(uuid, text, text, text);
drop function private.return_summary(uuid);
drop function private.return_payload(uuid);
drop function private.return_view(uuid);
drop function private.return_eligibility(uuid);
drop function private.return_remaining(uuid);
drop function private.allocate_return_number(uuid, uuid);
drop function private.return_request_guard();

-- The two number counters ('returns' and 'returns:<store>') are left in private.number_sequences: a number is never given out twice.
