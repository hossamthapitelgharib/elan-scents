// Order and customer numbering (owner decision 3 December 2026), the parts that can be checked without a database.
// The database behaviour itself (counters, rollback, reservations, deletion, the order flow) is tests/order-numbering.test.sql, run on the live database
// inside a transaction that is rolled back.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
const NAME = '20261204200940_order_customer_numbering.sql';
const up = read('supabase', 'migrations', NAME);
const down = read('supabase', 'rollback', NAME);
// the second decision (5 December 2026): the number starts with the customer and the date. A migration already applied is never edited, so it is a file of its own.
const NAME2 = fs.readdirSync(path.join(root, 'supabase', 'migrations')).find(f => f.endsWith('_tracking_number_customer_date.sql'));
const up2 = read('supabase', 'migrations', NAME2);
const down2 = read('supabase', 'rollback', NAME2);

test('a tracking number <customer>-<date>-ELAN-<STORE>-<platform>-<store> and its product lines pass every tracking-number check in the server code', () => {
  const { validTracking } = require('../lib/merchant-adapter');
  for (const n of ['12-20261205-ELAN-AFNAN-000123-0045', '1-20261205-ELAN-EMARATI-000001-0001', '123456-20261231-ELAN-AFNAN-1234567-12345',
                   '12-20261205-ELAN-AFNAN-000123-0045-1', '12-20261205-ELAN-AFNAN-000123-0045-12']) {
    assert.ok(validTracking(n), n);
  }
  const shape = /^([0-9]{1,9})-([0-9]{8})-ELAN-([A-Z][A-Z0-9]{1,15})-([0-9]{6,})-([0-9]{4,})$/;
  const m = shape.exec('12-20261205-ELAN-AFNAN-000123-0045');
  assert.deepEqual(m.slice(1), ['12', '20261205', 'AFNAN', '000123', '0045'], 'customer, date, store, platform number, store number, in that order');
  assert.doesNotMatch('12-20261205-ELAN-AFNAN-123-45', shape, 'the platform number has at least 6 digits and the store number at least 4');
  assert.doesNotMatch('ELAN-AFNAN-000123-0045', shape, 'the first draft shape (no customer, no date) is not the number of the platform any more');
  assert.doesNotMatch('12-2026125-ELAN-AFNAN-000123-0045', shape, 'the date is eight digits');
  // a realistic worst case (a six-digit customer, a 16-letter code, a seven-digit platform number) still leaves room for a product-line suffix in 64 characters
  assert.ok('123456-20261231-ELAN-ABCDEFGHIJKLMNOP-1234567-12345-12'.length <= 64, 'the number and its line suffix fit the column');
});

test('the second migration makes the number for the customer who approves, in Cairo time, and leaves the rest of place_store_order alone', () => {
  assert.match(up2, /drop function if exists private\.allocate_order_number\(uuid\);/, 'the one-argument allocator, which made the old shape, is gone');
  const allocate = up2.slice(up2.indexOf('create or replace function private.allocate_order_number'), up2.indexOf('revoke all on function private.allocate_order_number'));
  assert.match(allocate, /p_user_id uuid/);
  assert.match(allocate, /select p\.customer_number into v_customer from public\.profiles p where p\.id = p_user_id;/);
  assert.match(allocate, /Account has no customer number/, 'an account without a number cannot be numbered');
  assert.match(allocate, /to_char\(now\(\) at time zone 'Africa\/Cairo', 'YYYYMMDD'\)/, 'the date is the Cairo date of the approval');
  assert.match(allocate, /tracking_number := v_customer::text \|\| '-' \|\| to_char\([^;]*'-ELAN-' \|\| v_code\s*\|\| '-' \|\| private\.pad_number\(platform_seq, 6\) \|\| '-' \|\| private\.pad_number\(store_seq, 4\);/,
    'customer, date, ELAN, store, platform number, store number');
  assert.ok(allocate.indexOf("next_sequence('orders')") > 0 && allocate.indexOf("next_sequence('orders')") < allocate.indexOf("next_sequence('orders:'"), 'platform counter first, then the store counter (no deadlock)');
  assert.match(up2, /revoke all on function private\.allocate_order_number\(uuid, uuid\) from public, anon, authenticated;/);
  // place_store_order is patched in place: only the allocator call changes, so the order of its checks (the numbers are reserved after all of them) is untouched
  assert.match(up2, /v_old constant text := 'private\.allocate_order_number\(v_store_id\) a'; v_new constant text := 'private\.allocate_order_number\(v_store_id, v_user_id\) a';/);
  assert.match(up2, /if position\(v_old in v_def\) = 0 then raise exception 'place_store_order: the allocator call was not found'; end if;/);
  assert.doesNotMatch(up2, /create or replace function public\.place_store_order/, 'the function itself is not rewritten');
  // the columns for the two sequence numbers are read from the number, and its customer and store must be the order\'s own
  const stamp = up2.slice(up2.indexOf('create or replace function private.stamp_order_numbers'), up2.indexOf('-- 3. place_store_order'));
  assert.match(stamp, /\^\(\[0-9\]\{1,9\}\)-\(\[0-9\]\{8\}\)-ELAN-\(\[A-Z\]\[A-Z0-9\]\{1,15\}\)-\(\[0-9\]\{6,\}\)-\(\[0-9\]\{4,\}\)\$/);
  assert.match(stamp, /does not belong to this store/);
  assert.match(stamp, /does not belong to this customer/);
  assert.match(stamp, /new\.platform_order_seq := m\[4\]::bigint;[\s\S]*new\.store_order_seq := m\[5\]::bigint;/);
  // the carrier channel still recognises the older prefixes and the new shape
  assert.match(up2, /'~\* ''\^\(\(ELAN\|ELN\)-\|\[0-9\]\{1,9\}-\[0-9\]\{8\}-ELAN-\)'''/);
});

test('the migration reserves the numbers when the customer approves, not when the page opens, and in the order\'s own transaction', () => {
  const reserve = up.slice(up.indexOf('create or replace function public.reserve_order_draft'), up.indexOf('create or replace function public.place_store_order'));
  assert.ok(reserve.length > 200);
  assert.doesNotMatch(reserve, /allocate_order_number|next_sequence/, 'opening the order page reserves nothing');
  assert.doesNotMatch(reserve, /trackingNumber|tracking_number/, 'the draft carries no tracking number');
  assert.match(reserve, /'customerNumber', v_number/, 'the page gets the customer number');
  const place = up.slice(up.indexOf('create or replace function public.place_store_order'), up.indexOf('create or replace function private.order_result'));
  const allocate = place.indexOf('private.allocate_order_number(v_store_id)');
  assert.ok(allocate > 0, 'place_store_order reserves the numbers');
  for (const check of ["'Subtotal mismatch'", "'Cart is empty for this store'", "'Order page expired'", "'Account details are incomplete'", "'Product is unavailable or has insufficient stock'", "'sameOpenOrder'"]) {
    assert.ok(place.indexOf(check) > 0 && place.indexOf(check) < allocate, `${check} is checked before any number is reserved`);
  }
  assert.ok(place.indexOf('create_store_order_request(') > allocate, 'the order is created after its numbers are reserved, in the same transaction');
  assert.match(place, /Account has no customer number/, 'an order needs a customer number');
});

test('the counters are gap-free and private: a number moves only inside the transaction that uses it', () => {
  assert.match(up, /insert into private\.number_sequences as ns[\s\S]*on conflict \(name\) do update set last_value = ns\.last_value \+ 1/);
  assert.match(up, /revoke all on table private\.number_sequences from public, anon, authenticated;/);
  assert.match(up, /revoke all on table private\.customer_number_reservations from public, anon, authenticated;/);
  assert.match(up, /revoke all on table private\.deleted_customers from public, anon, authenticated;/);
  assert.doesNotMatch(up, /create sequence/i, 'a database sequence would burn a number on every rolled-back attempt');
  const allocate = up.slice(up.indexOf('create or replace function private.allocate_order_number'), up.indexOf('create or replace function private.stamp_order_numbers'));
  assert.ok(allocate.indexOf("next_sequence('orders')") > 0 && allocate.indexOf("next_sequence('orders')") < allocate.indexOf("next_sequence('orders:'"), 'platform counter first, then the store counter (no deadlock)');
  assert.match(up, /repeat\('0', greatest\(0, p_width - length\(p_n::text\)\)\)/, 'padding never truncates a longer number');
  assert.doesNotMatch(up.slice(up.indexOf('private.pad_number(p_n'), up.indexOf("insert into private.number_sequences (name, last_value) values ('orders'")), /lpad/);
});

test('product lines are the tracking number plus -1, -2, -3 and nothing generates the old random number any more', () => {
  assert.match(up, /new\.platform_order_number := v_tracking \|\| '-' \|\| v_seq::text;/);
  assert.match(up, /drop function if exists private\.new_tracking_number\(\);/);
  assert.match(up, /alter table public\.order_drafts alter column tracking_number drop not null;/);
});

test('the customer number is given when the e-mail is confirmed, never reused, and goes to the merchant instead of the internal id', () => {
  assert.match(up, /create trigger z_assign_customer_number after insert or update of email_confirmed_at on auth\.users[\s\S]*when \(new\.email_confirmed_at is not null\)/);
  assert.match(up, /if not found or v_role is distinct from 'customer' then return null; end if;/, 'an admin account has no number');
  assert.match(up, /if v_confirmed is null then return null; end if;/, 'an unconfirmed account has no number');
  assert.match(up, /create trigger log_deleted_customer before delete on public\.profiles/, 'a deleted account\'s number is kept');
  assert.match(up, /not exists \(select 1 from private\.deleted_customers d where d\.customer_number = r\.customer_number\)/, 'a reserved number is never given again after its account was deleted');
  assert.match(up, /'customerNumber', v_number/, 'the number is frozen into the order\'s customer snapshot');
  const payload = up.slice(up.indexOf('create or replace function private.merchant_order_payload'), up.indexOf('-- A carrier reference is ours'));
  assert.match(payload, /'customerNumber', r\.customer_snapshot->'customerNumber'/);
  assert.match(payload, /'platformOrderSeq', r\.platform_order_seq, 'storeOrderSeq', r\.store_order_seq/);
  assert.doesNotMatch(payload, /'userId'|r\.user_id/, 'the internal user id does not go to the merchant');
});

test('the migration carries no real e-mail address, password or key (the repository is public)', () => {
  for (const text of [up, down, up2, down2, read('tests', 'order-numbering.test.sql'), read('tests', 'order-numbering.test.js')]) {
    assert.doesNotMatch(text, /@(gmail|hotmail|outlook|yahoo|icloud)\./i, 'no real mailbox');
    assert.doesNotMatch(text, /customer_number_reservations[^;]*values[^;]*@(?!example\.invalid)/i, 'a reservation is written to the database only, never to a file');
  }
});

test('the second rollback restores the shape without the customer and the date', () => {
  assert.match(down2, /private\.allocate_order_number\(v_store_id\) a/, 'place_store_order asks for the one-argument allocator again');
  assert.match(down2, /drop function if exists private\.allocate_order_number\(uuid, uuid\);/);
  assert.match(down2, /create or replace function private\.allocate_order_number\(p_store_id uuid, out platform_seq bigint, out store_seq bigint, out tracking_number text\)/);
  assert.match(down2, /tracking_number := 'ELAN-' \|\| v_code \|\| '-' \|\| private\.pad_number\(platform_seq, 6\) \|\| '-' \|\| private\.pad_number\(store_seq, 4\);/);
  assert.match(down2, /\^ELAN-\(\[A-Z\]\[A-Z0-9\]\{1,15\}\)-\(\[0-9\]\{6,\}\)-\(\[0-9\]\{4,\}\)\$/);
});

test('a tracking number written inside an Arabic sentence is kept left-to-right as one piece', () => {
  // a number that starts with digits would otherwise be laid out in the wrong order inside right-to-left text
  const portal = read('portal.js');
  const literal = /Portal\.TRACKING_IN_TEXT = \/(.+)\/g;/.exec(portal);
  assert.ok(literal, 'portal.js defines the pattern');
  const pattern = new RegExp(literal[1], 'g');
  const sentence = 'وصل إشعار بمرجع 12-20261205-ELAN-AFNAN-000123-0045-2 لا يطابق طلبًا';
  assert.equal(sentence.replace(pattern, '<bdi dir="ltr">$&</bdi>'), 'وصل إشعار بمرجع <bdi dir="ltr">12-20261205-ELAN-AFNAN-000123-0045-2</bdi> لا يطابق طلبًا');
  assert.match(portal, /Portal\.escapeText = value => Portal\.escape\(value\)\.replace\(Portal\.TRACKING_IN_TEXT, '<bdi dir="ltr">\$&<\/bdi>'\);/, 'the text is escaped first, then the number is isolated');
  assert.match(portal, /<b>\$\{Portal\.escapeText\(notification\.title\)\}<\/b><small>\$\{Portal\.escapeText\(notification\.body\)\}<\/small>/, 'the notification list uses it');
  const common = read('admin-common.js');
  assert.ok(common.includes('function escT(value)') && common.includes(literal[1]), 'the admin pages use the same pattern');
  assert.ok(read('admin-alerts.js').includes('escT(item.body)') && read('admin-messages.js').includes('escT(message.body)'), 'the admin alerts and messages use it');
});

test('the rollback restores the previous numbering and removes what the migration added', () => {
  for (const t of ['z_assign_customer_number', 'log_deleted_customer', 'stamp_order_numbers', 'protect_order_seq', 'guard_store_order_code']) assert.match(down, new RegExp(`drop trigger if exists ${t} on `));
  for (const f of ['private.new_tracking_number()', 'private.assign_platform_order_number()', 'private.bump_customer_cart_revision()', 'private.store_order_ready(', 'private.build_customer_snapshot(',
    'private.order_result(', 'private.merchant_order_payload(', 'public.reserve_order_draft(', 'public.place_store_order(']) {
    assert.ok(down.includes(`create or replace function ${f}`), `${f} is put back`);
  }
  assert.match(down, /lpad\(v_seq::text,2,'0'\)/, 'the old -01 line suffix is back');
  for (const o of ['private.number_sequences', 'private.customer_number_reservations', 'private.deleted_customers']) assert.match(down, new RegExp(`drop table if exists ${o.replace('.', '\\.')};`));
  assert.match(down, /drop column if exists customer_number;/);
  assert.match(down, /drop column if exists order_code;/);
});

test('an unconfirmed account is told to confirm, not shown a generic failure', () => {
  const { errorKey } = require('../lib/customer-rpc');
  assert.equal(errorKey({ message: 'Account has no customer number' }), 'no_customer_number');
  const core = read('app-core.js');
  assert.match(core, /\['Account has no customer number','eNoNum'\]/);
  assert.equal((core.match(/eNoNum:'/g) || []).length, 2, 'a text in Arabic and one in English');
});

test('a store cannot take orders without its code, and the code can only be set by the server', () => {
  const ready = up.slice(up.indexOf('create or replace function private.store_order_ready'), up.indexOf('create or replace function public.platform_set_store_order_code'));
  assert.match(ready, /nullif\(btrim\(s\.order_code\), ''\) is not null/);
  assert.match(up, /check \(order_code is null or order_code ~ '\^\[A-Z\]\[A-Z0-9\]\{1,15\}\$'\)/);
  assert.match(up, /create unique index if not exists stores_order_code_uq/);
  assert.match(up, /The store order code cannot change once the store has orders/);
  assert.match(up, /update public\.stores set order_code = 'AFNAN' where slug = 'afnan-egypt'/);
  assert.match(up, /update public\.stores set order_code = 'EMARATI' where slug = 'emarati-scents'/);
});
