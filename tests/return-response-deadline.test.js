// The merchant's three days to answer a return request (owner, 26 Dec 2026): «مفيش حاجة اسمها صمت التاجر... التاجر أمامه مهلة ٣ ايام للرد سواء بالقبول أو الرفض مع ذكر
// سبب الرفض وفي حالة عدم رده يتم تجميده لحين ورود رد منه، وفي خلال الـ٣ ايام يتم إعادة إرسال طلب الارتجاع للتاجر مرتين يوميا». The behaviour is tested live in
// tests/return-requests.test.sql (section 13); this file guards the numbers and the wording that must not drift, the rollback, and the admin panel's side.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const MIGRATION = 'supabase/migrations/20261230094440_stage4_return_response_deadline.sql';
const ROLLBACK = 'supabase/rollback/20261230094440_stage4_return_response_deadline.sql';

test('the deadline is one number in the database, three days, and it starts when the request first reaches the merchant', () => {
  const sql = read(MIGRATION);
  assert.match(sql, /function private\.return_response_window\(\)[^;]*interval '3 days'/);
  assert.match(sql, /respond_by_at = case when v_first then now\(\) \+ private\.return_response_window\(\) else respond_by_at end/);
  assert.match(sql, /v_first := v_ok and r\.delivered_to_merchant_at is null;/);
  assert.doesNotMatch(sql, /interval '72 hours'|interval '3 days'[^;]*created_at/, 'the clock is not the customer\'s filing time');
});

test('a request is sent again once for each 09:00 / 21:00 (Cairo) slot until the deadline, and a failed resend waits for the next slot', () => {
  const sql = read(MIGRATION);
  const claim = sql.slice(sql.indexOf('create or replace function public.claim_return_request_sends'), sql.indexOf('create or replace function public.finish_return_request_send'));
  assert.match(claim, /v_slot text := private\.commission_claim_send_slot\(\)/, 'the same twice-a-day slots as the commission claims');
  assert.match(claim, /q\.delivered_to_merchant_at is not null and q\.respond_by_at > now\(\) and coalesce\(q\.last_slot_key, ''\) < v_slot/);
  assert.match(claim, /last_slot_key = v_slot/);
  assert.match(claim, /'resend', true/);
  assert.match(claim, /'resend', false/);
});

test('past the deadline the store is frozen once for that return, the platform is told, and nothing is frozen inside the three days', () => {
  const sql = read(MIGRATION);
  const claim = sql.slice(sql.indexOf('create or replace function public.claim_return_request_sends'), sql.indexOf('create or replace function public.finish_return_request_send'));
  assert.match(claim, /q\.status = 'requested' and q\.delivered_to_merchant_at is not null and q\.respond_by_at <= now\(\)/);
  assert.match(claim, /private\.freeze_store\(r\.store_id, 'return_unanswered', r\.request_id/);
  assert.match(claim, /notify_platform_admin\('return_unanswered'/);
  assert.match(sql, /store_freezes_reason_check check \(reason in \('second_notice_missing', 'claim_unpaid', 'return_unanswered'\)\)/);
  assert.match(sql, /store_freezes_return_has_id check \(\(reason = 'return_unanswered'\) = \(return_id is not null\)\)/);
  assert.match(sql, /create unique index store_freezes_one_per_cause/, 'a store can hold one freeze for each unanswered return');
});

test('any answer of the store (accept, refuse or complete) lifts only that return\'s own freeze, and the store comes back only when no other reason is open', () => {
  const sql = read(MIGRATION);
  const lift = sql.slice(sql.indexOf('create or replace function private.lift_return_freeze'), sql.indexOf('create or replace function private.return_payload'));
  assert.match(lift, /reason = 'return_unanswered' and return_id = p_return_id and lifted_at is null/);
  assert.match(lift, /v_left = 0 and v_before = 'active'/);
  assert.match(sql, /perform private\.lift_return_freeze\(v_ret\.id, /);
  assert.match(sql, /grant execute on function[^;]*merchant_return_decision/);
});

test('there is no silence rule any more: the admin alert is only for an accepted return that was not completed', () => {
  const sql = read(MIGRATION);
  const claim = sql.slice(sql.indexOf('create or replace function public.claim_return_request_sends'), sql.indexOf('create or replace function public.finish_return_request_send'));
  assert.match(claim, /q\.status = 'accepted' and q\.decided_at < now\(\) - interval '3 days'/);
  assert.doesNotMatch(claim, /status in \('requested', 'accepted'\) and q\.delivered_to_merchant_at is not null and q\.created_at/);
  assert.match(sql, /'return_undecided', 'ارتجاع قبله المتجر ولم يُبلغ بإتمامه/);
});

test('the message carries the deadline, so the merchant knows by when it must answer', () => {
  assert.match(read(MIGRATION), /'respondBy', coalesce\(q\.respond_by_at, now\(\) \+ private\.return_response_window\(\)\)/);
  assert.match(read('lib/merchant-dispatcher.js'), /send: \{ no: job\.sendNo, resend: Boolean\(job\.resend\) \}/);
});

test('the admin panel names the new freeze reason and knows the new message kind (a frozen store is never a mystery)', () => {
  assert.match(read('admin-claims.js'), /return_unanswered: '[^']+'/);
  assert.match(read('admin-alerts.js'), /return_unanswered: \{ label: '[^']+', sound: true, href: '#claims'/);
});

test('the rollback refuses once a store was frozen for an unanswered return, and takes out exactly what the migration added', () => {
  const down = read(ROLLBACK);
  assert.match(down, /exists \(select 1 from public\.store_freezes where reason = 'return_unanswered'\)/);
  assert.match(down, /raise exception 'Cannot roll back/);
  for (const column of ['respond_by_at', 'last_slot_key', 'accept_mailed_at', 'accept_mail_attempts', 'accept_mail_next_at']) assert.match(down, new RegExp(`drop column if exists ${column}`));
  assert.match(down, /drop column if exists return_id/);
  assert.match(down, /store_freezes_store_id_reason_request_id_key unique \(store_id, reason, request_id\)/);
  assert.match(down, /drop function if exists public\.claim_return_acceptance_mails\(integer\)/);
  assert.match(down, /check \(reason in \('second_notice_missing', 'claim_unpaid'\)\)/);
});

test('the three-day rule is written where the next session reads it (the project rules and the contract with the merchants)', () => {
  const rules = read('CLAUDE.md');
  assert.match(rules, /مهلة ثلاثة أيام للرد على طلب الارتجاع|مهلة الـ3 أيام للرد على طلب الارتجاع/);
  assert.match(read('docs/merchant-linking-requirements.ar.md'), /respondBy/);
});
