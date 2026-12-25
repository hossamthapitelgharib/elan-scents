-- Return requests (owner, 21–22 December 2026).
--
--   * Nothing is returned once the return window has ended, and no claim is issued before the window ends, so no return after a claim (the owner's correction of 21 Dec).
--   * The customer asks to return the whole order or chosen products, while the window is open. The request is sent to the merchant by itself and the admin is told.
--     It names the original order's tracking number and, for chosen products, the product numbers (<tracking number>-1, -2 ...) with their quantities.
--   * The merchant accepts or rejects by its own policy and tells us with a signed notice: its decision, and a reason when it refuses. A refusal reaches the customer
--     in the app and by e-mail. When the merchant says the return is done, the returned products count as returned and their commission leaves the claim.
--   * The request has its own number, sequenced the way the tracking number is (one counter for the whole platform, one for the store, never reused, reserved in the
--     request's own transaction) but never the same number:
--         <customer number>-<YYYYMMDD Cairo>-RET-<STORE CODE>-<platform seq, 6 digits min>-<store seq, 4 digits min>     e.g. 12-20261222-RET-AFNAN-000007-0003
--     (RET where the tracking number has ELAN: a carrier reference that starts like ours never matches a return number).
--   * While a request is open (asked or accepted, not yet done) no claim is issued for the order, whichever way the claim would be made.

-- 1. Tables: server-only, written by the functions below.
create table public.order_return_requests (
  id uuid primary key default gen_random_uuid(),
  return_number text not null unique,
  platform_return_seq bigint not null unique,
  store_return_seq bigint not null,
  request_id uuid not null references public.store_order_requests(id) on delete cascade,
  store_id uuid not null references public.stores(id),
  user_id uuid not null references auth.users(id),
  scope text not null check (scope in ('whole_order', 'items')),
  status text not null default 'requested' check (status in ('requested', 'accepted', 'rejected', 'completed')),
  customer_reason text check (customer_reason is null or char_length(customer_reason) <= 500),
  decision_reason text check (decision_reason is null or char_length(decision_reason) <= 500),
  idempotency_key text,
  decided_at timestamptz,
  completed_at timestamptz,
  send_count integer not null default 0,
  next_send_at timestamptz not null default now(),
  last_sent_at timestamptz,
  delivered_to_merchant_at timestamptz,
  last_send_outcome text,
  undelivered_alerted_at timestamptz,
  undecided_alerted_at timestamptz,
  customer_mailed_at timestamptz,
  mail_attempts integer not null default 0,
  mail_next_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint order_return_requests_reason_when_rejected check (status <> 'rejected' or decision_reason is not null),
  unique (store_id, store_return_seq),
  unique (user_id, idempotency_key)
);
create index order_return_requests_request_idx on public.order_return_requests (request_id, status);
create index order_return_requests_store_idx on public.order_return_requests (store_id, created_at desc);
create index order_return_requests_send_idx on public.order_return_requests (next_send_at) where status = 'requested' and delivered_to_merchant_at is null;
comment on table public.order_return_requests is 'A customer''s request to return a whole order or some of its products while the return window is open. Numbered like a tracking number (RET), sent to the merchant, decided by it. Server-only.';

create table public.order_return_request_lines (
  id uuid primary key default gen_random_uuid(),
  return_id uuid not null references public.order_return_requests(id) on delete cascade,
  request_item_id uuid not null references public.store_order_request_items(id) on delete cascade,
  platform_order_number text not null,
  product_name text not null,
  size_label text,
  quantity integer not null check (quantity >= 1 and quantity <= 999),
  unique (return_id, request_item_id)
);
create index order_return_request_lines_item_idx on public.order_return_request_lines (request_item_id);
comment on table public.order_return_request_lines is 'The products of a return request, by the product number of the order line (<tracking number>-1, -2 ...) and the quantity asked. Never changed. Server-only.';

create table public.order_return_events (
  id uuid primary key default gen_random_uuid(),
  return_id uuid not null references public.order_return_requests(id) on delete cascade,
  store_id uuid not null references public.stores(id),
  event_id text not null,
  decision text not null,
  outcome text not null,
  created_at timestamptz not null default now(),
  unique (store_id, event_id)
);
comment on table public.order_return_events is 'Every notice a merchant sent about a return request, by the event id of the notice, so that a repeated notice changes nothing. Server-only.';

alter table public.order_return_requests enable row level security;
alter table public.order_return_request_lines enable row level security;
alter table public.order_return_events enable row level security;
revoke all on public.order_return_requests, public.order_return_request_lines, public.order_return_events from public, anon, authenticated, service_role;
grant select on public.order_return_requests, public.order_return_request_lines, public.order_return_events to service_role;

create or replace function private.return_request_guard() returns trigger language plpgsql set search_path to 'pg_temp' as $$
begin
  if new.return_number is distinct from old.return_number or new.platform_return_seq is distinct from old.platform_return_seq or new.store_return_seq is distinct from old.store_return_seq
     or new.request_id is distinct from old.request_id or new.store_id is distinct from old.store_id or new.user_id is distinct from old.user_id
     or new.scope is distinct from old.scope or new.created_at is distinct from old.created_at then
    raise exception 'A return request keeps its number, order and customer' using errcode = 'P0001';
  end if;
  if old.status in ('rejected', 'completed') and new.status is distinct from old.status then
    raise exception 'A decided return request is not reopened' using errcode = 'P0001';
  end if;
  new.updated_at := now();
  return new;
end $$;
create trigger order_return_requests_guard before update on public.order_return_requests for each row execute function private.return_request_guard();
create trigger order_return_request_lines_fixed before update on public.order_return_request_lines for each row execute function private.forbid_change();

-- 2. The number: the same method as the tracking number (its own counters, the customer and the day in Cairo, the store's code), never the same number.
create or replace function private.allocate_return_number(p_store_id uuid, p_user_id uuid, out platform_seq bigint, out store_seq bigint, out return_number text)
language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $function$
declare v_code text; v_customer integer;
begin
  select s.order_code into v_code from public.stores s where s.id = p_store_id;
  if v_code is null then raise exception 'Store has no order code'; end if;
  select p.customer_number into v_customer from public.profiles p where p.id = p_user_id;
  if v_customer is null then raise exception 'Account has no customer number'; end if;
  platform_seq := private.next_sequence('returns');
  store_seq := private.next_sequence('returns:' || p_store_id::text);
  return_number := v_customer::text || '-' || to_char(now() at time zone 'Africa/Cairo', 'YYYYMMDD') || '-RET-' || v_code
                   || '-' || private.pad_number(platform_seq, 6) || '-' || private.pad_number(store_seq, 4);
end $function$;

-- 3. How much of a product can still be asked for: what was ordered, less what is already returned, less what open requests hold.
create or replace function private.return_remaining(p_item uuid) returns integer language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select greatest(i.quantity
           - coalesce((select sum(a.quantity) from public.store_order_item_adjustments a where a.request_item_id = i.id and a.status = 'completed' and a.quantity > 0), 0)
           - coalesce((select sum(l.quantity) from public.order_return_request_lines l join public.order_return_requests q on q.id = l.return_id
                        where l.request_item_id = i.id and q.status in ('requested', 'accepted')), 0), 0)::integer
    from public.store_order_request_items i where i.id = p_item;
$$;

-- 4. May this order be returned now? Only after the carrier confirmed the delivery, inside the store's return window, before any claim, with something left to return.
create or replace function private.return_eligibility(p_request_id uuid, out ok boolean, out reason text, out deadline timestamptz)
language plpgsql stable security definer set search_path to 'public', 'private', 'pg_temp' as $function$
declare v_req public.store_order_requests; v_ship public.store_shipments; v_days integer;
begin
  ok := false;
  select * into v_req from public.store_order_requests where id = p_request_id;
  if not found then reason := 'not_delivered'; return; end if;
  select * into v_ship from public.store_shipments where request_id = p_request_id;
  select s.return_window_days into v_days from public.stores s where s.id = v_req.store_id;
  if not private.payment_executed(v_req.payment_status) or v_ship.id is null or v_ship.delivery_verified_at is null
     or v_ship.delivery_verification_source is distinct from 'carrier_api' or v_ship.delivered_at is null then
    reason := 'not_delivered'; return;
  end if;
  if v_days is null then reason := 'window_ended'; return; end if;
  deadline := v_ship.delivered_at + make_interval(days => v_days);
  if now() >= deadline or exists (select 1 from public.commission_claims k where k.request_id = p_request_id) then reason := 'window_ended'; return; end if;
  if (select count(*) from public.order_return_requests q where q.request_id = p_request_id and q.status in ('requested', 'accepted')) >= 5 then reason := 'too_many'; return; end if;
  if not exists (select 1 from public.store_order_request_items i where i.request_id = p_request_id and private.return_remaining(i.id) > 0) then reason := 'nothing_left'; return; end if;
  ok := true;
end $function$;

-- 5. What the customer sees and what the merchant is sent.
create or replace function private.return_view(p_return_id uuid) returns jsonb language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select jsonb_build_object('ok', true, 'returnId', q.id, 'returnNumber', q.return_number, 'trackingNumber', o.tracking_number, 'scope', q.scope, 'status', q.status, 'createdAt', q.created_at,
           'lines', coalesce((select jsonb_agg(jsonb_build_object('platformOrderNumber', l.platform_order_number, 'productName', l.product_name, 'sizeLabel', l.size_label, 'quantity', l.quantity)
                                               order by l.platform_order_number) from public.order_return_request_lines l where l.return_id = q.id), '[]'::jsonb))
    from public.order_return_requests q join public.store_order_requests o on o.id = q.request_id where q.id = p_return_id;
$$;

create or replace function private.return_payload(p_return_id uuid) returns jsonb language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select jsonb_build_object('returnNumber', q.return_number, 'trackingNumber', o.tracking_number, 'merchantOrderNumber', o.merchant_order_number, 'merchantInvoiceNumber', o.merchant_invoice_number,
           'scope', q.scope, 'customerReason', q.customer_reason, 'requestedAt', q.created_at, 'currency', 'EGP',
           'lines', coalesce((select jsonb_agg(jsonb_build_object('platformOrderNumber', l.platform_order_number, 'productName', l.product_name, 'sizeLabel', l.size_label, 'quantity', l.quantity)
                                               order by l.platform_order_number) from public.order_return_request_lines l where l.return_id = q.id), '[]'::jsonb))
    from public.order_return_requests q join public.store_order_requests o on o.id = q.request_id where q.id = p_return_id;
$$;

-- What the admin reads: the return number, the original order's tracking number, and for chosen products their numbers and quantities.
create or replace function private.return_summary(p_return_id uuid) returns text language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select 'طلب الارتجاع ' || q.return_number || ' للطلب ' || o.tracking_number || ' (' || coalesce(s.name, '') || '): '
         || case when q.scope = 'whole_order' then 'الطلب كله'
                 else 'المنتجات ' || coalesce((select string_agg(l.platform_order_number || ' × ' || l.quantity, '، ' order by l.platform_order_number) from public.order_return_request_lines l where l.return_id = q.id), '') end
    from public.order_return_requests q join public.store_order_requests o on o.id = q.request_id join public.stores s on s.id = q.store_id where q.id = p_return_id;
$$;

create or replace function private.notify_return_customer(p_return_id uuid, p_type text, p_title text, p_body text) returns void language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
begin
  insert into public.notifications (user_id, recipient_role, checkout_session_id, request_id, store_id, tracking_number, type, title, body, payload)
  select q.user_id, 'customer', o.checkout_session_id, q.request_id, q.store_id, o.tracking_number, p_type, p_title, p_body,
         jsonb_build_object('returnNumber', q.return_number, 'trackingNumber', o.tracking_number, 'status', q.status, 'reason', case when q.status = 'rejected' then q.decision_reason end)
    from public.order_return_requests q join public.store_order_requests o on o.id = q.request_id where q.id = p_return_id;
end $$;

-- 6. No claim while a return is open, and none before a delivered order's window has ended.
create or replace function private.order_blocks_claim(p_request uuid) returns boolean language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select exists (select 1 from public.order_discrepancies d where d.request_id = p_request and d.status = 'open' and d.kind <> 'notice_missing')
      or exists (select 1 from public.order_return_requests q where q.request_id = p_request and q.status in ('requested', 'accepted'));
$$;

create or replace function private.claim_deferral(p_request uuid) returns text language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select case
    when exists (select 1 from public.order_return_requests q where q.request_id = p_request and q.status in ('requested', 'accepted')) then 'open_return'
    when exists (select 1 from public.store_shipments sh join public.store_order_requests r on r.id = sh.request_id join public.stores st on st.id = r.store_id
                  where sh.request_id = p_request and sh.delivery_verified_at is not null and sh.delivery_verification_source = 'carrier_api' and sh.delivered_at is not null
                    and st.return_window_days is not null and sh.delivered_at + make_interval(days => st.return_window_days) > now()) then 'return_window_open'
  end;
$$;

do $patch$
declare v_def text;
  v_old1 constant text := 'if v_req.commission_rate is null or v_req.commission_rate <= 0 or not private.payment_executed(v_req.payment_status) then return null; end if;';
  v_new1 constant text := v_old1 || E'\n  if private.claim_deferral(p_request_id) is not null then return null; end if;';
begin
  v_def := pg_get_functiondef('private.issue_platform_data_claim(uuid)'::regprocedure);
  if position(v_old1 in v_def) = 0 then raise exception 'issue_platform_data_claim: the anchor was not found'; end if;
  execute replace(v_def, v_old1, v_new1);
end $patch$;

do $patch$
declare v_def text;
  v_old constant text := 'if not private.claim_bank_account_ready(r.request_id) then continue; end if;';
  v_new constant text := v_old || E'\n'
    || E'      if private.claim_deferral(r.request_id) is not null then\n'
    || E'        -- The platform''s own claim waits for the end of the return window and for any open return; the case is opened now, the claim and the freeze follow.\n'
    || E'        perform private.open_discrepancy(r.request_id, ''notice_missing'', ''chase:'' || r.request_id::text || '':missing'',\n'
    || E'          jsonb_build_object(''firstNoticeAt'', r.first_notice_at, ''deadlineAt'', r.deadline_at, ''remindersSent'', r.reminders_sent, ''claimDeferred'', private.claim_deferral(r.request_id)));\n'
    || E'        continue;\n'
    || E'      end if;';
begin
  v_def := pg_get_functiondef('private.advance_second_notice_chase()'::regprocedure);
  if position(v_old in v_def) = 0 then raise exception 'advance_second_notice_chase: the anchor was not found'; end if;
  execute replace(v_def, v_old, v_new);
end $patch$;

-- 7. The customer's side.
create or replace function public.customer_return_options(p_request_id uuid, p_user_id uuid) returns jsonb
language plpgsql stable security definer set search_path to 'public', 'private', 'pg_temp' as $function$
declare v_req public.store_order_requests; v_elig record;
begin
  select * into v_req from public.store_order_requests where id = p_request_id and user_id = p_user_id;
  if not found then raise exception 'Order not found' using errcode = 'P0001'; end if;
  select * into v_elig from private.return_eligibility(p_request_id);
  return jsonb_build_object('trackingNumber', v_req.tracking_number, 'eligible', v_elig.ok, 'reason', case when v_elig.ok then null else v_elig.reason end, 'deadline', v_elig.deadline,
    'lines', case when v_elig.ok then coalesce((select jsonb_agg(jsonb_build_object('platformOrderNumber', i.platform_order_number, 'productName', i.product_name, 'sizeLabel', i.size_label,
                                                                   'orderedQuantity', i.quantity, 'availableQuantity', private.return_remaining(i.id)) order by i.platform_order_number)
                                          from public.store_order_request_items i where i.request_id = p_request_id and private.return_remaining(i.id) > 0), '[]'::jsonb)
                  else '[]'::jsonb end);
end $function$;

create or replace function public.request_order_return(p_request_id uuid, p_user_id uuid, p_scope text, p_lines jsonb, p_reason text, p_key text) returns jsonb
language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $function$
declare
  v_req public.store_order_requests; v_elig record; v_ret public.order_return_requests; v_num record; v_item public.store_order_request_items;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), ''); v_key text := nullif(btrim(coalesce(p_key, '')), '');
  v_chosen jsonb := '[]'::jsonb; v_e jsonb; v_no text; v_q integer; v_left integer;
begin
  if p_user_id is null then raise exception 'Authentication required' using errcode = 'P0001'; end if;
  select * into v_req from public.store_order_requests where id = p_request_id and user_id = p_user_id for update;
  if not found then raise exception 'Order not found' using errcode = 'P0001'; end if;
  if v_key is not null and v_key !~ '^[A-Za-z0-9._:-]{8,100}$' then raise exception 'Invalid retry key' using errcode = 'P0001'; end if;
  if v_key is not null then
    select * into v_ret from public.order_return_requests where user_id = p_user_id and idempotency_key = v_key;
    if found then return private.return_view(v_ret.id) || jsonb_build_object('duplicate', true); end if;
  end if;
  if p_scope is null or p_scope not in ('whole_order', 'items') then raise exception 'Invalid return scope' using errcode = 'P0001'; end if;
  if v_reason is not null and char_length(v_reason) > 500 then raise exception 'Reason is too long' using errcode = 'P0001'; end if;
  select * into v_elig from private.return_eligibility(p_request_id);
  if not v_elig.ok then
    raise exception '%', case v_elig.reason when 'not_delivered' then 'Order is not delivered yet' when 'window_ended' then 'Return window has ended'
                                            when 'too_many' then 'Too many return requests' else 'Nothing is left to return' end using errcode = 'P0001';
  end if;

  if p_scope = 'whole_order' then
    for v_item in select * from public.store_order_request_items i where i.request_id = p_request_id order by i.platform_order_number loop
      v_left := private.return_remaining(v_item.id);
      if v_left > 0 then
        v_chosen := v_chosen || jsonb_build_array(jsonb_build_object('itemId', v_item.id, 'no', v_item.platform_order_number, 'name', v_item.product_name, 'size', v_item.size_label, 'qty', v_left));
      end if;
    end loop;
  else
    if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 or jsonb_array_length(p_lines) > 100 then raise exception 'Invalid return lines' using errcode = 'P0001'; end if;
    for v_e in select * from jsonb_array_elements(p_lines) loop
      if jsonb_typeof(v_e) <> 'object' then raise exception 'Invalid return lines' using errcode = 'P0001'; end if;
      v_no := nullif(btrim(coalesce(v_e ->> 'platformOrderNumber', '')), '');
      if v_no is null or coalesce(v_e ->> 'quantity', '') !~ '^[0-9]{1,3}$' then raise exception 'Invalid return lines' using errcode = 'P0001'; end if;
      v_q := (v_e ->> 'quantity')::integer;
      if v_q < 1 then raise exception 'Invalid return lines' using errcode = 'P0001'; end if;
      select * into v_item from public.store_order_request_items i where i.request_id = p_request_id and i.platform_order_number = v_no;
      if not found then raise exception 'Invalid return lines' using errcode = 'P0001'; end if;
      if exists (select 1 from jsonb_array_elements(v_chosen) c where c ->> 'itemId' = v_item.id::text) then raise exception 'Invalid return lines' using errcode = 'P0001'; end if;
      if v_q > private.return_remaining(v_item.id) then raise exception 'Return quantity exceeds what is left' using errcode = 'P0001'; end if;
      v_chosen := v_chosen || jsonb_build_array(jsonb_build_object('itemId', v_item.id, 'no', v_item.platform_order_number, 'name', v_item.product_name, 'size', v_item.size_label, 'qty', v_q));
    end loop;
  end if;
  if jsonb_array_length(v_chosen) = 0 then raise exception 'Nothing is left to return' using errcode = 'P0001'; end if;

  select * into v_num from private.allocate_return_number(v_req.store_id, p_user_id);
  insert into public.order_return_requests (return_number, platform_return_seq, store_return_seq, request_id, store_id, user_id, scope, customer_reason, idempotency_key)
  values (v_num.return_number, v_num.platform_seq, v_num.store_seq, v_req.id, v_req.store_id, p_user_id, p_scope, v_reason, v_key) returning * into v_ret;
  insert into public.order_return_request_lines (return_id, request_item_id, platform_order_number, product_name, size_label, quantity)
  select v_ret.id, (c ->> 'itemId')::uuid, c ->> 'no', coalesce(c ->> 'name', ''), c ->> 'size', (c ->> 'qty')::integer from jsonb_array_elements(v_chosen) c;

  perform private.notify_platform_admin('return_requested', 'طلب ارتجاع جديد: ' || v_ret.return_number,
    private.return_summary(v_ret.id) || '. أُرسل إلى المتجر تلقائيًا ليقبله أو يرفضه.',
    jsonb_build_object('returnNumber', v_ret.return_number, 'trackingNumber', v_req.tracking_number, 'scope', p_scope,
                       'lines', (select jsonb_agg(jsonb_build_object('platformOrderNumber', l.platform_order_number, 'quantity', l.quantity) order by l.platform_order_number)
                                   from public.order_return_request_lines l where l.return_id = v_ret.id)),
    v_req.id, v_req.store_id);
  perform private.notify_return_customer(v_ret.id, 'return_requested', 'استلمنا طلب الارتجاع',
    'طلب الارتجاع رقم ' || v_ret.return_number || ' للطلب ' || v_req.tracking_number || ' أُرسل إلى المتجر، وسنخبرك بقراره.');
  return private.return_view(v_ret.id) || jsonb_build_object('duplicate', false);
end $function$;

-- 8. The merchant's notice about a request: accept, reject (with its reason) or complete (the return is done). Repeating a notice changes nothing.
create or replace function public.merchant_return_decision(p_store_id uuid, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $function$
declare
  v_tracking text := nullif(btrim(coalesce(p_payload ->> 'trackingNumber', '')), '');
  v_number text := nullif(btrim(coalesce(p_payload ->> 'returnNumber', '')), '');
  v_event text := nullif(btrim(coalesce(p_payload ->> 'eventId', '')), '');
  v_decision text := lower(btrim(coalesce(p_payload ->> 'decision', '')));
  v_reason text := nullif(btrim(coalesce(p_payload ->> 'reason', '')), '');
  v_ret public.order_return_requests; v_req public.store_order_requests; v_store text; v_outcome text; v_l record; v_left integer; v_q integer;
  v_total numeric := 0; v_claim boolean := false;
begin
  if p_store_id is null or v_tracking is null or v_number is null then raise exception 'Return request not found' using errcode = 'P0001'; end if;
  select q.* into v_ret from public.order_return_requests q join public.store_order_requests o on o.id = q.request_id
   where q.return_number = v_number and q.store_id = p_store_id and o.tracking_number = v_tracking for update of q;
  if not found then raise exception 'Return request not found' using errcode = 'P0001'; end if;
  if v_event is null or char_length(v_event) > 200 then raise exception 'Invalid event id' using errcode = 'P0001'; end if;
  if v_decision not in ('accept', 'reject', 'complete') then raise exception 'Invalid return decision' using errcode = 'P0001'; end if;
  if exists (select 1 from public.order_return_events e where e.store_id = p_store_id and e.event_id = v_event) then
    return jsonb_build_object('returnNumber', v_ret.return_number, 'trackingNumber', v_tracking, 'status', v_ret.status, 'duplicate', true, 'applied', false);
  end if;
  if v_decision = 'reject' then
    if v_reason is null then raise exception 'A reason is required to reject a return' using errcode = 'P0001'; end if;
    if char_length(v_reason) > 500 then raise exception 'Reason is too long' using errcode = 'P0001'; end if;
  end if;
  select * into v_req from public.store_order_requests where id = v_ret.request_id;
  select s.name into v_store from public.stores s where s.id = v_ret.store_id;

  if v_decision = 'accept' then
    if v_ret.status = 'requested' then
      update public.order_return_requests set status = 'accepted', decided_at = now() where id = v_ret.id;
      v_outcome := 'accepted';
      perform private.notify_platform_admin('return_accepted', 'المتجر قبل طلب الارتجاع ' || v_ret.return_number, private.return_summary(v_ret.id) || '. قبله المتجر، وننتظر إبلاغه بإتمام الارتجاع.',
        jsonb_build_object('returnNumber', v_ret.return_number, 'trackingNumber', v_tracking), v_ret.request_id, v_ret.store_id);
      perform private.notify_return_customer(v_ret.id, 'return_accepted', 'وافق المتجر على طلب الارتجاع', 'وافق ' || coalesce(v_store, 'المتجر') || ' على طلب الارتجاع رقم ' || v_ret.return_number || '.');
    elsif v_ret.status = 'accepted' then v_outcome := 'already_accepted';
    else raise exception 'Return request is already decided' using errcode = 'P0001'; end if;

  elsif v_decision = 'reject' then
    if v_ret.status = 'requested' then
      update public.order_return_requests set status = 'rejected', decision_reason = v_reason, decided_at = now() where id = v_ret.id;
      v_outcome := 'rejected';
      perform private.notify_platform_admin('return_rejected', 'المتجر رفض طلب الارتجاع ' || v_ret.return_number, private.return_summary(v_ret.id) || '. السبب: ' || v_reason,
        jsonb_build_object('returnNumber', v_ret.return_number, 'trackingNumber', v_tracking, 'reason', v_reason), v_ret.request_id, v_ret.store_id);
      perform private.notify_return_customer(v_ret.id, 'return_rejected', 'رُفض طلب الارتجاع', 'رفض ' || coalesce(v_store, 'المتجر') || ' طلب الارتجاع رقم ' || v_ret.return_number || ' للطلب ' || v_tracking || '. السبب: ' || v_reason);
    elsif v_ret.status = 'rejected' then v_outcome := 'already_rejected';
    else raise exception 'Return request is already decided' using errcode = 'P0001'; end if;

  else
    if v_ret.status in ('requested', 'accepted') then
      v_claim := exists (select 1 from public.commission_claims k where k.request_id = v_ret.request_id);
      if not v_claim then
        for v_l in select l.request_item_id, l.quantity, i.unit_price, i.quantity as ordered from public.order_return_request_lines l join public.store_order_request_items i on i.id = l.request_item_id where l.return_id = v_ret.id loop
          select v_l.ordered - coalesce(sum(a.quantity), 0) into v_left from public.store_order_item_adjustments a where a.request_item_id = v_l.request_item_id and a.status = 'completed' and a.quantity > 0;
          v_q := least(v_l.quantity, greatest(v_left, 0));
          if v_q > 0 then
            insert into public.store_order_item_adjustments (request_id, request_item_id, adjustment_type, status, quantity, amount, currency, reason, external_reference, processed_at)
            values (v_ret.request_id, v_l.request_item_id, 'return', 'completed', v_q, v_q * v_l.unit_price, 'EGP', 'merchant_return', left(v_ret.return_number, 160), now());
            v_total := v_total + v_q * v_l.unit_price;
          end if;
        end loop;
      end if;
      update public.order_return_requests set status = 'completed', decided_at = coalesce(decided_at, now()), completed_at = now() where id = v_ret.id;
      v_outcome := case when v_claim then 'completed_after_claim' else 'completed' end;
      if v_claim then
        perform private.notify_platform_admin('claim_return_late', 'أبلغ المتجر بإتمام ارتجاع بعد صدور المطالبة', private.return_summary(v_ret.id) || '. صدرت مطالبة هذا الطلب قبل إبلاغ المتجر، فبقيت بمبلغها ولم يُخصم شيء.',
          jsonb_build_object('returnNumber', v_ret.return_number, 'trackingNumber', v_tracking, 'why', 'after_claim'), v_ret.request_id, v_ret.store_id);
      else
        perform private.notify_platform_admin('return_completed', 'أتمّ المتجر الارتجاع ' || v_ret.return_number,
          private.return_summary(v_ret.id) || '. اعتُبرت المنتجات مرتجعة بقيمة ' || v_total || ' جنيه، وخُصمت عمولتها من المطالبة.',
          jsonb_build_object('returnNumber', v_ret.return_number, 'trackingNumber', v_tracking, 'returnedValue', v_total), v_ret.request_id, v_ret.store_id);
      end if;
      perform private.notify_return_customer(v_ret.id, 'return_completed', 'اكتمل الارتجاع', 'أتمّ ' || coalesce(v_store, 'المتجر') || ' ارتجاع الطلب رقم ' || v_tracking || ' (طلب الارتجاع ' || v_ret.return_number || ').');
    elsif v_ret.status = 'completed' then v_outcome := 'already_completed';
    else raise exception 'Return request is already decided' using errcode = 'P0001'; end if;
  end if;

  insert into public.order_return_events (return_id, store_id, event_id, decision, outcome) values (v_ret.id, p_store_id, v_event, v_decision, v_outcome);
  return jsonb_build_object('returnNumber', v_ret.return_number, 'trackingNumber', v_tracking, 'status', (select q.status from public.order_return_requests q where q.id = v_ret.id),
                            'duplicate', false, 'applied', v_outcome in ('accepted', 'rejected', 'completed', 'completed_after_claim'), 'outcome', v_outcome);
end $function$;

-- 9. The Cron's side: requests to send to the merchants (a failed send is tried again), the two things the admin must hear (undelivered for a day, undecided for three days),
--    and the e-mail of a refusal to the customer.
create or replace function public.claim_return_request_sends(p_limit integer default 20) returns jsonb
language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $function$
declare r public.order_return_requests; v_int public.store_integrations; v_out jsonb := '[]'::jsonb; v_no integer; v_tracking text;
begin
  for r in
    select * from public.order_return_requests q where q.status = 'requested' and q.delivered_to_merchant_at is null and q.next_send_at <= now()
     order by q.next_send_at limit greatest(1, least(coalesce(p_limit, 20), 50)) for update skip locked
  loop
    v_no := r.send_count + 1;
    update public.order_return_requests set send_count = v_no, last_sent_at = now(), last_send_outcome = null,
           next_send_at = now() + case when v_no < 8 then interval '15 minutes' else interval '3 hours' end where id = r.id;
    select o.tracking_number into v_tracking from public.store_order_requests o where o.id = r.request_id;
    select * into v_int from public.store_integrations i where i.store_id = r.store_id;
    if not found or v_int.order_endpoint is null or char_length(btrim(v_int.webhook_secret)) < 16 then
      update public.order_return_requests set last_send_outcome = 'not_connected' where id = r.id;
    elsif not v_int.enabled then
      update public.order_return_requests set last_send_outcome = 'integration_disabled' where id = r.id;
    else
      v_out := v_out || jsonb_build_array(jsonb_build_object('returnId', r.id, 'storeId', r.store_id, 'requestId', r.request_id, 'trackingNumber', v_tracking, 'returnNumber', r.return_number,
                                          'sendNo', v_no, 'endpoint', v_int.order_endpoint, 'secret', v_int.webhook_secret, 'payload', private.return_payload(r.id)));
    end if;
  end loop;

  for r in select * from public.order_return_requests q where q.status = 'requested' and q.delivered_to_merchant_at is null and q.created_at < now() - interval '24 hours' and q.undelivered_alerted_at is null for update skip locked loop
    update public.order_return_requests set undelivered_alerted_at = now() where id = r.id;
    perform private.notify_platform_admin('return_delivery_failed', 'تعذّر إيصال طلب الارتجاع ' || r.return_number || ' إلى المتجر',
      private.return_summary(r.id) || '. لم يصل المتجر منذ أكثر من 24 ساعة (آخر محاولة: ' || coalesce(r.last_send_outcome, 'بلا نتيجة') || ')، ونعيد المحاولة.',
      jsonb_build_object('returnNumber', r.return_number, 'outcome', r.last_send_outcome), r.request_id, r.store_id);
  end loop;

  for r in select * from public.order_return_requests q where q.status in ('requested', 'accepted') and q.delivered_to_merchant_at is not null and q.created_at < now() - interval '3 days'
                                                          and (q.undecided_alerted_at is null or q.undecided_alerted_at < now() - interval '1 day') for update skip locked loop
    update public.order_return_requests set undecided_alerted_at = now() where id = r.id;
    perform private.notify_platform_admin('return_undecided', 'طلب ارتجاع بلا رد من المتجر: ' || r.return_number,
      private.return_summary(r.id) || case when r.status = 'accepted' then '. قبله المتجر ولم يُبلغ بإتمامه.' else '. وصل المتجر ولم يرد بقبول أو رفض.' end || ' ولا تصدر مطالبة هذا الطلب حتى يُحسم.',
      jsonb_build_object('returnNumber', r.return_number, 'status', r.status), r.request_id, r.store_id);
  end loop;
  return v_out;
end $function$;

create or replace function public.finish_return_request_send(p_return_id uuid, p_send_no integer, p_result jsonb) returns jsonb
language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $function$
declare r public.order_return_requests; v_ok boolean; v_kind text;
begin
  select * into r from public.order_return_requests where id = p_return_id for update;
  if not found or r.send_count <> p_send_no or r.last_send_outcome is not null then return jsonb_build_object('ignored', true); end if;
  v_ok := coalesce(p_result ->> 'outcome', '') = 'responded';
  v_kind := coalesce(p_result ->> 'failureKind', 'network');
  if v_kind not in ('timeout', 'network', 'merchant_error', 'signature_rejected', 'invalid_response') then v_kind := 'network'; end if;
  update public.order_return_requests set last_send_outcome = case when v_ok then 'responded' else v_kind end,
         delivered_to_merchant_at = case when v_ok then coalesce(delivered_to_merchant_at, now()) else delivered_to_merchant_at end where id = p_return_id;
  return jsonb_build_object('ok', v_ok, 'failureKind', case when v_ok then null else v_kind end);
end $function$;

create or replace function public.claim_return_rejection_mails(p_limit integer default 10) returns jsonb
language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $function$
declare r record; v_out jsonb := '[]'::jsonb;
begin
  for r in
    select q.id, q.return_number, q.decision_reason, o.tracking_number, s.name as store_name,
           coalesce(nullif(btrim(o.customer_email), ''), (select u.email from auth.users u where u.id = q.user_id)) as email
      from public.order_return_requests q join public.store_order_requests o on o.id = q.request_id join public.stores s on s.id = q.store_id
     where q.status = 'rejected' and q.customer_mailed_at is null and q.mail_attempts < 6 and (q.mail_next_at is null or q.mail_next_at <= now())
     order by q.decided_at limit greatest(1, least(coalesce(p_limit, 10), 50)) for update of q skip locked
  loop
    update public.order_return_requests set mail_attempts = mail_attempts + 1, mail_next_at = now() + interval '10 minutes' where id = r.id;
    v_out := v_out || jsonb_build_array(jsonb_build_object('returnId', r.id, 'returnNumber', r.return_number, 'trackingNumber', r.tracking_number, 'storeName', r.store_name,
                                        'reason', r.decision_reason, 'email', r.email, 'lines', private.return_view(r.id) -> 'lines'));
  end loop;
  return v_out;
end $function$;

create or replace function public.note_return_rejection_mail(p_return_id uuid, p_sent boolean) returns void
language plpgsql security definer set search_path to 'public', 'pg_temp' as $function$
begin
  if coalesce(p_sent, false) then update public.order_return_requests set customer_mailed_at = coalesce(customer_mailed_at, now()) where id = p_return_id; end if;
end $function$;

-- 10. Who may call what: the server alone.
revoke all on function private.return_request_guard(), private.allocate_return_number(uuid, uuid), private.return_remaining(uuid), private.return_eligibility(uuid), private.return_view(uuid),
  private.return_payload(uuid), private.return_summary(uuid), private.notify_return_customer(uuid, text, text, text), private.claim_deferral(uuid), private.order_blocks_claim(uuid) from public, anon, authenticated;
revoke all on function public.customer_return_options(uuid, uuid), public.request_order_return(uuid, uuid, text, jsonb, text, text), public.merchant_return_decision(uuid, jsonb),
  public.claim_return_request_sends(integer), public.finish_return_request_send(uuid, integer, jsonb), public.claim_return_rejection_mails(integer), public.note_return_rejection_mail(uuid, boolean) from public, anon, authenticated;
grant execute on function public.customer_return_options(uuid, uuid), public.request_order_return(uuid, uuid, text, jsonb, text, text), public.merchant_return_decision(uuid, jsonb),
  public.claim_return_request_sends(integer), public.finish_return_request_send(uuid, integer, jsonb), public.claim_return_rejection_mails(integer), public.note_return_rejection_mail(uuid, boolean) to service_role;
