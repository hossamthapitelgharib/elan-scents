-- المرحلة 4 (هـ): حساب المنصة البنكي في كل مطالبة، وتأكيد القاعدة أن مطالبة «من بيانات المنصة» لا إشعار من التاجر وراءها.
-- قرار المالك 19 ديسمبر 2026 على بندين من أسئلة المرحلة 4:
--   (5) «لازم تحط فى المطالبة الحساب البنكي الخاص بالمنصة وسوف امنحك إياه لتسجلة فى قاعدة البيانات»:
--       الحساب سجلٌّ في القاعدة لا في الكود ولا في أي ملف (المستودع عام). لا تُصدَر مطالبة قبل أن يوجد حساب مسجَّل (الجدول يرفض، والمطاردة والإفراج يتأخران ويُنبَّه المدير مرة في اليوم
--       ولا يضيع شيء: تُصدَر المطالبات تلقائيًا بعد تسجيله)، ويدخل الحساب الحالي في رسالة المطالبة للتاجر وفي إشعاره وتذكيراته.
--   (3) «نعم مع تأكيد قاعدة البيانات أن هذه المطالبة ليس لها اشعار من التاجر»: لا يدخل جدول المطالبات صف أساسه `platform_data` إن وُجد للطلب إشعار تاجر ثانٍ (store_completed أو store_rejected)،
--       ويُسجَّل في المطالبة ما تحقّقت منه القاعدة (عدد إشعارات التاجر وحالة المطاردة ووقت الفحص).
-- الحساب سجلّ تاريخي لا يُعدَّل ولا يُحذف؛ الحالي هو الأحدث، وتغييره صف جديد.

-- 1) الجدول (للخادم وحده، ولا يُعدَّل)
create table public.platform_bank_accounts (
  id uuid primary key default gen_random_uuid(),
  bank_name text not null check (char_length(btrim(bank_name)) between 2 and 120),
  account_holder text check (account_holder is null or char_length(btrim(account_holder)) between 2 and 160),
  account_number text check (account_number is null or char_length(btrim(account_number)) between 4 and 64),
  iban text check (iban is null or iban ~ '^[A-Z]{2}[0-9A-Z]{13,32}$'),
  swift_code text check (swift_code is null or swift_code ~ '^[A-Z0-9]{8}([A-Z0-9]{3})?$'),
  branch text check (branch is null or char_length(btrim(branch)) between 1 and 120),
  note text check (note is null or char_length(btrim(note)) between 1 and 300),
  created_by uuid,
  created_at timestamptz not null default clock_timestamp(),
  constraint platform_bank_accounts_has_number check (account_number is not null or iban is not null)
);
create index platform_bank_accounts_latest on public.platform_bank_accounts (created_at desc, id);
comment on table public.platform_bank_accounts is 'The platform bank account the merchants pay a commission claim into. Append-only history; the current account is the newest row. Server-only. Never written in code or files (the repository is public).';
create trigger platform_bank_accounts_append_only before update or delete on public.platform_bank_accounts for each row execute function private.forbid_change();
alter table public.platform_bank_accounts enable row level security;
revoke all on public.platform_bank_accounts from public, anon, authenticated, service_role;
grant select on public.platform_bank_accounts to service_role;

-- 2) قراءته وصياغته
create or replace function private.platform_bank_account() returns jsonb language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select jsonb_strip_nulls(jsonb_build_object('id', a.id, 'bankName', a.bank_name, 'accountHolder', a.account_holder, 'accountNumber', a.account_number, 'iban', a.iban,
                                              'swiftCode', a.swift_code, 'branch', a.branch, 'note', a.note, 'since', a.created_at))
    from public.platform_bank_accounts a order by a.created_at desc, a.id desc limit 1
$$;

create or replace function private.bank_account_line(p_bank jsonb) returns text language sql immutable set search_path to 'pg_temp' as $$
  select 'البنك: ' || (p_bank ->> 'bankName')
         || coalesce(' — باسم: ' || nullif(p_bank ->> 'accountHolder', ''), '')
         || coalesce(' — رقم الحساب: ' || nullif(p_bank ->> 'accountNumber', ''), '')
         || coalesce(' — IBAN: ' || nullif(p_bank ->> 'iban', ''), '')
         || coalesce(' — SWIFT: ' || nullif(p_bank ->> 'swiftCode', ''), '')
         || coalesce(' — الفرع: ' || nullif(p_bank ->> 'branch', ''), '')
$$;

-- جاهزية الإصدار: بلا حساب مسجَّل لا تُصدَر مطالبة. ينبّه المدير مرة في اليوم (لا مرة لكل طلب) ويعيد false فيتأخر الإصدار ولا يضيع.
create or replace function private.claim_bank_account_ready(p_request uuid default null) returns boolean
language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
begin
  if exists (select 1 from public.platform_bank_accounts) then return true; end if;
  if not exists (select 1 from public.notifications n where n.type = 'claim_bank_account_missing' and n.recipient_role = 'platform_admin' and n.created_at > now() - interval '1 day') then
    perform private.notify_platform_admin('claim_bank_account_missing', 'سجّل حساب المنصة البنكي لتصدر المطالبات',
      'هناك عمولة مستحقة تنتظر إصدار مطالبتها ولا تُصدَر المطالبة قبل تسجيل حساب المنصة البنكي (يظهر فيها ليحوّل إليه المتجر). سجّله من صفحة «المطالبات والمديونيات». لا يضيع شيء: تُصدَر المطالبات المنتظرة تلقائيًا بعد تسجيله.',
      '{}'::jsonb, p_request, null);
  end if;
  return false;
end $$;

-- 3) تسجيله وقراءته للخادم (الباب يمرّر هوية المدير المسجَّل دخوله)
create or replace function public.platform_set_bank_account(p_bank_name text, p_account_holder text, p_account_number text, p_iban text, p_swift_code text, p_branch text, p_note text, p_actor uuid default null)
returns jsonb language plpgsql security definer set search_path to 'public', 'private', 'pg_temp' as $$
declare
  v_iban text := nullif(upper(regexp_replace(coalesce(p_iban, ''), '\s', '', 'g')), '');
  v_swift text := nullif(upper(regexp_replace(coalesce(p_swift_code, ''), '\s', '', 'g')), '');
  v_number text := nullif(btrim(coalesce(p_account_number, '')), '');
  v_id uuid;
begin
  begin
    insert into public.platform_bank_accounts (bank_name, account_holder, account_number, iban, swift_code, branch, note, created_by)
    values (btrim(coalesce(p_bank_name, '')), nullif(btrim(coalesce(p_account_holder, '')), ''), v_number, v_iban, v_swift,
            nullif(btrim(coalesce(p_branch, '')), ''), nullif(btrim(coalesce(p_note, '')), ''), p_actor)
    returning id into v_id;
  exception when check_violation or not_null_violation then
    raise exception 'Invalid bank account';
  end;
  insert into public.platform_audit_log (actor_id, action, target_type, target_id, details)
  values (p_actor, 'platform_bank_account_set', 'platform_bank_account', v_id,
          jsonb_build_object('bank_name', btrim(p_bank_name), 'last4', right(coalesce(v_number, v_iban), 4)));
  return private.platform_bank_account();
end $$;

create or replace function public.platform_get_bank_account() returns jsonb language sql stable security definer set search_path to 'public', 'private', 'pg_temp' as $$
  select private.platform_bank_account()
$$;

-- 4) تعديل الدوال الحية بالاستبدال (كل مرساة يجب أن تظهر مرة واحدة بالضبط وإلا يتوقف الترحيل)
create function pg_temp.elan_patch(p_fn regprocedure, p_anchor text, p_replacement text) returns void language plpgsql as $f$
declare v_def text := pg_get_functiondef(p_fn);
begin
  if (length(v_def) - length(replace(v_def, p_anchor, ''))) <> length(p_anchor) then
    raise exception '%: the anchor was not found exactly once: %', p_fn, left(p_anchor, 80);
  end if;
  if position(p_replacement in v_def) > 0 and p_replacement <> p_anchor then raise exception '%: already patched', p_fn; end if;
  execute replace(v_def, p_anchor, p_replacement);
end $f$;

-- (أ) لا مطالبة بلا حساب، ولا مطالبة «من بيانات المنصة» وراءها إشعار تاجر (على مستوى الجدول نفسه، فلا طريق يتجاوزه)
select pg_temp.elan_patch('private.claim_fill()'::regprocedure,
$a$  new.rate := coalesce(new.rate, v_rate);
$a$,
$a$  if not exists (select 1 from public.platform_bank_accounts) then raise exception 'A commission claim needs the platform bank account'; end if;
  if new.basis = 'platform_data' and exists (select 1 from public.store_order_notifications n where n.request_id = new.request_id and n.event_type in ('store_completed', 'store_rejected')) then
    raise exception 'A platform-data claim needs an order with no merchant notice';
  end if;
  new.rate := coalesce(new.rate, v_rate);
$a$);

-- (ب) ما تحقّقت منه القاعدة يُسجَّل في المطالبة نفسها
select pg_temp.elan_patch('private.issue_platform_data_claim(uuid)'::regprocedure,
$a$'returned', v_returned, 'trackingNumber', v_req.tracking_number))$a$,
$a$'returned', v_returned, 'trackingNumber', v_req.tracking_number,
          'noticeCheck', jsonb_build_object('merchantNotices', (select count(*) from public.store_order_notifications n where n.request_id = p_request_id and n.event_type in ('store_completed', 'store_rejected')),
                                            'chaseState', (select c.state from public.second_notice_chase c where c.request_id = p_request_id), 'checkedAt', now())))$a$);

-- (ج) الإفراج عند انتهاء مهلة الإرجاع: لا إصدار بلا حساب (يبقى كل شيء كما هو وتُعاد المحاولة تلقائيًا)
select pg_temp.elan_patch('private.release_due_commissions()'::regprocedure,
$a$  for v_req in
    select i.request_id from public.commissions c$a$,
$a$  if exists (select 1 from public.commissions c where c.status = 'pending' and c.return_deadline_at is not null and c.return_deadline_at <= v_now and c.amount > 0)
     and not private.claim_bank_account_ready() then
    return 0;
  end if;
  for v_req in
    select i.request_id from public.commissions c$a$);

-- (د) انتهاء مطاردة الإشعار الثاني: لا ينتقل الطلب إلى «متأخر» ولا يُجمَّد المتجر ولا تُصدَر مطالبة قبل وجود الحساب
select pg_temp.elan_patch('private.advance_second_notice_chase()'::regprocedure,
$a$    elsif now() >= r.deadline_at then
$a$,
$a$    elsif now() >= r.deadline_at then
      if not private.claim_bank_account_ready(r.request_id) then continue; end if;
$a$);

-- (هـ) الحساب في إشعار المتجر والإدارة عند الإصدار
select pg_temp.elan_patch('private.notify_commission_claim_issued(uuid)'::regprocedure,
$a$v_lines jsonb; v_body text; v_payload jsonb; v_user uuid;$a$,
$a$v_lines jsonb; v_body text; v_payload jsonb; v_user uuid; v_bank jsonb;$a$);
select pg_temp.elan_patch('private.notify_commission_claim_issued(uuid)'::regprocedure,
$a$  insert into public.notifications (user_id, recipient_role, request_id, store_id, tracking_number, type, title, body, payload)
    values (null, 'platform_admin', v_req.id, v_req.store_id, v_req.tracking_number, 'commission_claim',$a$,
$a$  v_bank := private.platform_bank_account();
  if v_bank is not null then
    v_body := v_body || ' التحويل إلى حساب المنصة — ' || private.bank_account_line(v_bank) || ' — واكتب رقم المطالبة ' || v_claim.claim_number || ' في بيان التحويل.';
    v_payload := v_payload || jsonb_build_object('bankAccount', v_bank);
  end if;
  insert into public.notifications (user_id, recipient_role, request_id, store_id, tracking_number, type, title, body, payload)
    values (null, 'platform_admin', v_req.id, v_req.store_id, v_req.tracking_number, 'commission_claim',$a$);

-- (و) وفي تذكير كل جولة
select pg_temp.elan_patch('private.notify_commission_claim_round(uuid, integer)'::regprocedure,
$a$  -- المتجر: رسالة لكل جولة
$a$,
$a$  if private.platform_bank_account() is not null then
    v_body := v_body || ' التحويل إلى حساب المنصة — ' || private.bank_account_line(private.platform_bank_account()) || ' — واكتب رقم المطالبة ' || c.claim_number || ' في بيان التحويل.';
    v_payload := v_payload || jsonb_build_object('bankAccount', private.platform_bank_account());
  end if;
  -- المتجر: رسالة لكل جولة
$a$);

-- (ز) وفي رسالة المطالبة الموقّعة للتاجر
select pg_temp.elan_patch('public.claim_commission_claim_sends(integer)'::regprocedure,
$a$'issuedAt', c.issued_at, 'dueAt', c.due_at, 'lines', v_lines);$a$,
$a$'issuedAt', c.issued_at, 'dueAt', c.due_at, 'bankAccount', private.platform_bank_account(), 'lines', v_lines);$a$);

revoke all on function private.platform_bank_account(), private.bank_account_line(jsonb), private.claim_bank_account_ready(uuid) from public, anon, authenticated;
revoke all on function public.platform_set_bank_account(text, text, text, text, text, text, text, uuid), public.platform_get_bank_account() from public, anon, authenticated;
grant execute on function public.platform_set_bank_account(text, text, text, text, text, text, text, uuid), public.platform_get_bank_account() to service_role;
