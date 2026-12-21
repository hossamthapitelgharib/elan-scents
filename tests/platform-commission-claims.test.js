// api/platform-commission-claims.js: the platform admin's door to the claims every store owes and to entering a store's payment (stage 4, step 10).
// Nothing real is called: a small fake stands in for Supabase (auth, rest, rpc, storage). What matters here is that the door passes exactly what the admin typed,
// refuses bad input before it touches the database or storage, writes the payment under the admin's own name, and treats a refusal from the database as an answer.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const handler = require(path.join(__dirname, '..', 'api', 'platform-commission-claims'));

const ADMIN_ID = '45a6e52c-46c6-42e9-a730-9e5bec3dd201';
const STORE_A = 'a1111111-1111-4111-8111-111111111111';
const STORE_B = 'b2222222-2222-4222-8222-222222222222';
const CLAIM_1 = 'c1111111-1111-4111-8111-111111111111';
const CLAIM_2 = 'c2222222-2222-4222-8222-222222222222';
const EVIDENCE_ID = 'e1111111-1111-4111-8111-111111111111';
const savedFetch = global.fetch;
const savedEnv = Object.fromEntries(['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'].map(key => [key, process.env[key]]));
test.after(() => { global.fetch = savedFetch; for (const [key, value] of Object.entries(savedEnv)) value === undefined ? delete process.env[key] : process.env[key] = value; });

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 7)]);
const file = (overrides = {}) => ({ name: 'slip 1.png', type: 'image/png', data: PNG.toString('base64'), ...overrides });
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
function recorder() { const out = { headers: {} }; return { out, status(v) { out.status = v; return this; }, setHeader(k, v) { out.headers[k] = v; return this; }, json(b) { out.body = b; return this; } }; }

const OPEN_ROWS = [
  { store_id: STORE_A, amount: '10.10', status: 'overdue', stores: { name: 'Store A' } },
  { store_id: STORE_A, amount: '0.20', status: 'issued', stores: { name: 'Store A' } },
  { store_id: STORE_B, amount: '99.99', status: 'issued', stores: { name: 'Store B' } },
  { store_id: STORE_B, amount: '5.01', status: 'overdue', stores: { name: 'Store B' } }
];
const LIST_ROW = {
  id: CLAIM_1, store_id: STORE_A, claim_number: 'CLM-1', amount: '10.10', rate: '12.5', status: 'paid', basis: 'return_window_ended', due_at: '2026-12-17T09:00:00Z',
  issued_at: '2026-12-14T09:00:00Z', send_count: 3, last_send_outcome: 'responded', payment_id: 'p1', stores: { name: 'Store A' },
  store_order_requests: { tracking_number: '12-20261214-ELAN-AFNAN-000001-0001' },
  commission_payments: { method: 'bank_transfer', reference: 'BANK-1', paid_on: '2026-12-15', evidence_id: EVIDENCE_ID }
};

// role: the caller's profile role. options.rpc: what the accept/attach functions answer. options.listRows: the first claims query.
async function run({ method = 'POST', body = {}, url = '/api/platform-commission-claims', role = 'platform_admin', userId = ADMIN_ID, ...options } = {}) {
  process.env.SUPABASE_URL = 'https://test.supabase.co'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-key';
  const calls = [];
  global.fetch = async (input, init = {}) => {
    const target = new URL(String(input));
    calls.push({ url: target, init });
    const p = target.pathname;
    if (p === '/auth/v1/user') return json({ id: userId });
    if (p === '/rest/v1/profiles') return json([{ id: userId, role }]);
    if (p === '/rest/v1/stores') return options.storeRows !== undefined ? json(options.storeRows) : json([{ id: target.searchParams.get('id').replace('eq.', '') }]);
    if (p === '/rest/v1/commission_claims') {
      if (options.readFails) return json({ message: 'boom' }, 500);
      return target.searchParams.get('status') === 'in.(issued,overdue)' && target.searchParams.get('select').startsWith('store_id,amount')
        ? json(options.openRows || OPEN_ROWS)
        : json(options.listRows || [LIST_ROW]);
    }
    if (p === '/rest/v1/platform_bank_accounts') return options.bankRows !== undefined ? json(options.bankRows) : json([]);
    if (p === '/rest/v1/rpc/platform_set_bank_account') return options.setBank ? options.setBank() : json({ id: 'bank-1', bankName: 'Test Bank', accountHolder: 'Test Holder', accountNumber: '0000-0000-TEST', since: '2026-12-19T19:40:17Z' });
    if (p === '/rest/v1/store_freezes') return json(options.freezes || [{ store_id: STORE_B, reason: 'claim_unpaid' }, { store_id: STORE_B, reason: 'claim_unpaid' }, { store_id: STORE_A, reason: 'second_notice_missing' }]);
    if (p === '/rest/v1/rpc/platform_attach_payment_evidence') return options.attach ? options.attach() : json(EVIDENCE_ID);
    if (p === '/rest/v1/rpc/platform_accept_claim_payment') return options.accept ? options.accept() : json({ accepted: true, paymentId: 'pay-1', claims: 2, freezesLifted: 1, storeStatus: 'active' });
    if (p === '/rest/v1/commission_payment_evidence') return options.evidenceRows !== undefined ? json(options.evidenceRows) : json([{ id: EVIDENCE_ID, storage_path: `payments/${STORE_A}/x.png`, original_filename: 'slip.png' }]);
    if (p.startsWith('/storage/v1/object/sign/')) return options.sign ? options.sign() : json({ signedURL: '/object/sign/commission-payment-evidence/x?token=abc' });
    if (p.startsWith('/storage/v1/object/commission-payment-evidence/')) return init.method === 'DELETE' ? json({}) : (options.upload ? options.upload() : json({ Key: 'stored' }));
    return json({});
  };
  const res = recorder();
  await handler({ method, url, body, headers: { authorization: 'Bearer token' } }, res);
  return { res: res.out, calls };
}
const rpcCalls = calls => calls.filter(c => c.url.pathname.includes('/rpc/'));
const storageCalls = calls => calls.filter(c => c.url.pathname.startsWith('/storage/'));
const accept = (overrides = {}) => ({ action: 'accept_payment', storeId: STORE_A, claimIds: [CLAIM_1, CLAIM_2], amount: '10.30', reference: 'BANK-1', method: 'bank_transfer', paidOn: '2026-12-15', evidenceId: EVIDENCE_ID, ...overrides });

test('only a platform admin gets in: any other role is refused and nothing but the role check is asked of the database', async () => {
  for (const role of ['customer', 'store_admin', 'support']) {
    for (const method of ['GET', 'POST']) {
      const { res, calls } = await run({ method, role, body: accept() });
      assert.equal(res.status, 403, `${role} ${method}`);
      assert.equal(rpcCalls(calls).length + storageCalls(calls).length, 0);
      assert.equal(calls.filter(c => c.url.pathname === '/rest/v1/commission_claims').length, 0);
    }
  }
  assert.equal((await run({ method: 'PUT' })).res.status, 405);
  assert.equal((await run({ method: 'DELETE' })).res.status, 405);
});

test('reading lists the claims with their store, order number and payment, newest first, and never writes', async () => {
  const { res, calls } = await run({ method: 'GET', url: '/api/platform-commission-claims?status=paid' });
  assert.equal(res.status, 200);
  assert.equal(res.headers['Cache-Control'], 'no-store');
  assert.deepEqual(res.body.claims, [{
    id: CLAIM_1, storeId: STORE_A, storeName: 'Store A', claimNumber: 'CLM-1', trackingNumber: '12-20261214-ELAN-AFNAN-000001-0001', amount: '10.10', rate: '12.5',
    status: 'paid', basis: 'return_window_ended', dueAt: '2026-12-17T09:00:00Z', issuedAt: '2026-12-14T09:00:00Z', sendCount: 3, lastSendOutcome: 'responded',
    payment: { method: 'bank_transfer', reference: 'BANK-1', paidOn: '2026-12-15', evidenceId: EVIDENCE_ID }
  }]);
  assert.deepEqual([res.body.limit, res.body.offset, res.body.hasMore], [50, 0, false]);
  const list = calls.find(c => c.url.pathname === '/rest/v1/commission_claims').url;
  assert.equal(list.searchParams.get('status'), 'eq.paid');
  assert.equal(list.searchParams.get('order'), 'issued_at.desc,id.desc');
  assert.ok(calls.every(c => !c.init.method || c.init.method === 'GET'), 'a read is only ever GET');
  assert.equal(calls.filter(c => /rpc|storage/.test(c.url.pathname)).length, 0);
});

test('the default list is the open claims, and the debts per store are summed to the piastre with what froze the store', async () => {
  const { res, calls } = await run({ method: 'GET' });
  assert.equal(res.body.claims.length, 1);
  assert.equal(calls.find(c => c.url.pathname === '/rest/v1/commission_claims').url.searchParams.get('status'), 'in.(issued,overdue)');
  assert.equal(res.body.debtsTruncated, false);
  // Store B owes 99.99 + 5.01 = 105.00 of which 5.01 is overdue; Store A owes 10.10 + 0.20 = 10.30 of which 10.10 is overdue. Floating sums would drift; cents do not.
  assert.deepEqual(res.body.debts, [
    { storeId: STORE_A, storeName: 'Store A', claims: 2, amount: '10.30', overdueClaims: 1, overdueAmount: '10.10', frozenFor: ['second_notice_missing'] },
    { storeId: STORE_B, storeName: 'Store B', claims: 2, amount: '105.00', overdueClaims: 1, overdueAmount: '5.01', frozenFor: ['claim_unpaid'] }
  ]);
  const freezes = calls.find(c => c.url.pathname === '/rest/v1/store_freezes').url;
  assert.equal(freezes.searchParams.get('lifted_at'), 'is.null', 'only freezes still in force');
});

test('paging and filters: a later page or one store carries no debts; hasMore comes from the extra row; a debt list longer than the cap says it was cut', async () => {
  const many = Array.from({ length: 3 }, (_, i) => ({ ...LIST_ROW, id: `c000000${i}-1111-4111-8111-111111111111` }));
  const first = await run({ method: 'GET', url: '/api/platform-commission-claims?status=all&limit=2', listRows: many });
  assert.deepEqual([first.res.body.claims.length, first.res.body.hasMore, first.res.body.limit], [2, true, 2]);
  assert.equal(first.calls.find(c => c.url.pathname === '/rest/v1/commission_claims').url.searchParams.get('limit'), '3');
  assert.equal(first.calls.find(c => c.url.pathname === '/rest/v1/commission_claims').url.searchParams.get('status'), null, 'all means no status filter');
  const later = await run({ method: 'GET', url: '/api/platform-commission-claims?offset=50' });
  assert.equal('debts' in later.res.body, false);
  assert.equal(later.calls.filter(c => c.url.pathname === '/rest/v1/store_freezes').length, 0);
  const oneStore = await run({ method: 'GET', url: `/api/platform-commission-claims?storeId=${STORE_A}` });
  assert.equal('debts' in oneStore.res.body, false);
  assert.equal(oneStore.calls.find(c => c.url.pathname === '/rest/v1/commission_claims').url.searchParams.get('store_id'), `eq.${STORE_A}`);
  const capped = await run({ method: 'GET', openRows: Array.from({ length: 1001 }, () => ({ store_id: STORE_A, amount: '1.00', status: 'issued', stores: { name: 'Store A' } })) });
  assert.equal(capped.res.body.debtsTruncated, true);
  assert.equal(capped.res.body.debts[0].claims, 1000);
  assert.equal(capped.res.body.debts[0].amount, '1000.00');
});

test('a bad status, store id or paging is refused before anything is read', async () => {
  for (const [query, error] of [
    ['status=banana', 'invalid_claim_status'], ['status=constructor', 'invalid_claim_status'], ['status=__proto__', 'invalid_claim_status'],
    ['storeId=not-a-uuid', 'invalid_store_id'], ['limit=0', 'invalid_paging'], ['limit=101', 'invalid_paging'], ['limit=1.5', 'invalid_paging'], ['limit=abc', 'invalid_paging'],
    ['offset=-1', 'invalid_paging'], ['offset=100001', 'invalid_paging']
  ]) {
    const { res, calls } = await run({ method: 'GET', url: `/api/platform-commission-claims?${query}` });
    assert.deepEqual([res.status, res.body.error], [400, error], query);
    assert.equal(calls.filter(c => c.url.pathname === '/rest/v1/commission_claims').length, 0, query);
  }
});

test('a failed or unreadable read is a 502, never a half answer', async () => {
  const failed = await run({ method: 'GET', readFails: true });
  assert.deepEqual([failed.res.status, failed.res.body.error], [502, 'commission_claims_unavailable']);
});

test('uploading a slip stores it under the store\'s own folder and asks the database to record it with its sha-256, size and the admin\'s name', async () => {
  const { res, calls } = await run({ body: { action: 'upload_evidence', storeId: STORE_A, file: file() } });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { ok: true, evidence: { id: EVIDENCE_ID, name: 'slip_1.png', type: 'image/png', size: PNG.length } });
  const upload = storageCalls(calls)[0];
  assert.match(upload.url.pathname, new RegExp(`^/storage/v1/object/commission-payment-evidence/payments/${STORE_A}/[0-9a-f-]{36}\\.png$`));
  assert.equal(upload.init.headers['x-upsert'], 'false', 'a slip is never overwritten');
  assert.equal(upload.init.headers['Content-Type'], 'image/png');
  const attach = JSON.parse(rpcCalls(calls)[0].init.body);
  assert.deepEqual(Object.keys(attach).sort(), ['p_actor', 'p_filename', 'p_mime', 'p_sha256', 'p_size', 'p_storage_path', 'p_store_id']);
  assert.equal(attach.p_sha256, crypto.createHash('sha256').update(PNG).digest('hex'));
  assert.deepEqual([attach.p_store_id, attach.p_actor, attach.p_mime, attach.p_size, attach.p_filename], [STORE_A, ADMIN_ID, 'image/png', PNG.length, 'slip_1.png']);
  assert.equal(attach.p_storage_path, upload.url.pathname.replace('/storage/v1/object/commission-payment-evidence/', ''));
});

test('a slip that is the wrong type, lies about its type, is empty, is not base64 or is too big is refused before storage and before the store is even looked up', async () => {
  const big = Buffer.concat([PNG, Buffer.alloc(10 * 1024 * 1024)]).toString('base64');
  for (const [bad, status, error] of [
    [file({ type: 'text/html' }), 400, 'unsupported_evidence_type'],
    [file({ type: 'image/gif' }), 400, 'unsupported_evidence_type'],
    [file({ type: 'application/pdf' }), 400, 'invalid_evidence_file'],
    [file({ data: Buffer.from('<script>alert(1)</script>').toString('base64') }), 400, 'invalid_evidence_file'],
    [file({ data: '***not base64***' }), 400, 'invalid_evidence_file'],
    [file({ data: '' }), 400, 'invalid_evidence_file'],
    [file({ data: big }), 413, 'evidence_file_too_large'],
    [null, 400, 'evidence_file_required'],
    ['slip', 400, 'evidence_file_required']
  ]) {
    const { res, calls } = await run({ body: { action: 'upload_evidence', storeId: STORE_A, file: bad } });
    assert.deepEqual([res.status, res.body.error], [status, error], error);
    assert.equal(storageCalls(calls).length + rpcCalls(calls).length, 0, `${error}: nothing stored or recorded`);
  }
  const pdf = await run({ body: { action: 'upload_evidence', storeId: STORE_A, file: { name: 'a.pdf', type: 'application/pdf', data: Buffer.from('%PDF-1.4 test').toString('base64') } } });
  assert.equal(pdf.res.status, 200);
  const jpeg = await run({ body: { action: 'upload_evidence', storeId: STORE_A, file: { name: 'a.jpg', type: 'image/jpeg', data: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]).toString('base64') } } });
  assert.equal(jpeg.res.status, 200);
  assert.match(storageCalls(jpeg.calls)[0].url.pathname, /\.jpg$/);
});

test('uploading needs a real store id, a store that exists, and the admin\'s own account (the access-key entry has none)', async () => {
  const badId = await run({ body: { action: 'upload_evidence', storeId: 'nope', file: file() } });
  assert.deepEqual([badId.res.status, badId.res.body.error], [400, 'invalid_store_id']);
  const missing = await run({ body: { action: 'upload_evidence', storeId: STORE_B, file: file() }, storeRows: [] });
  assert.deepEqual([missing.res.status, missing.res.body.error], [404, 'store_not_found']);
  assert.equal(storageCalls(missing.calls).length + rpcCalls(missing.calls).length, 0, 'no file is stored for a store that does not exist');
  const keyEntry = await run({ body: { action: 'upload_evidence', storeId: STORE_A, file: file() }, userId: 'editor-access-key' });
  assert.deepEqual([keyEntry.res.status, keyEntry.res.body.error], [403, 'actor_required']);
  assert.equal(storageCalls(keyEntry.calls).length, 0);
});

test('when the file cannot be stored it is a 502; when it is stored but not recorded the file is taken out again', async () => {
  const noStorage = await run({ body: { action: 'upload_evidence', storeId: STORE_A, file: file() }, upload: () => json({ message: 'down' }, 500) });
  assert.deepEqual([noStorage.res.status, noStorage.res.body.error], [502, 'evidence_upload_failed']);
  assert.equal(rpcCalls(noStorage.calls).length, 0);
  for (const attach of [() => json({ message: 'Store not found' }, 400), () => json(null), () => { throw new Error('network'); }]) {
    const { res, calls } = await run({ body: { action: 'upload_evidence', storeId: STORE_A, file: file() }, attach });
    assert.deepEqual([res.status, res.body.error], [502, 'evidence_record_failed']);
    const removed = storageCalls(calls).filter(c => c.init.method === 'DELETE');
    assert.equal(removed.length, 1, 'the orphan file is removed');
    assert.equal(removed[0].url.pathname, storageCalls(calls)[0].url.pathname);
  }
});

test('accepting a payment passes exactly what the admin typed to the database, as strings, with the admin as the actor', async () => {
  const { res, calls } = await run({ body: accept({ reference: '  BANK-1  ', method: ' bank_transfer ', amount: ' 10.30 ' }) });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { ok: true, accepted: true, paymentId: 'pay-1', claims: 2, freezesLifted: 1, storeStatus: 'active' });
  const rpcs = rpcCalls(calls);
  assert.equal(rpcs.length, 1);
  assert.match(rpcs[0].url.pathname, /\/rpc\/platform_accept_claim_payment$/);
  assert.deepEqual(JSON.parse(rpcs[0].init.body), {
    p_store_id: STORE_A, p_claim_ids: [CLAIM_1, CLAIM_2], p_amount: '10.30', p_reference: 'BANK-1', p_method: 'bank_transfer', p_paid_on: '2026-12-15', p_evidence_id: EVIDENCE_ID, p_actor: ADMIN_ID
  });
  assert.equal(typeof JSON.parse(rpcs[0].init.body).p_amount, 'string', 'the amount is never a float');
  const whole = await run({ body: accept({ amount: '10' }) });
  assert.equal(JSON.parse(rpcCalls(whole.calls)[0].init.body).p_amount, '10');
});

test('a refusal by the database is a normal answer (200, accepted:false, with its reason), not an error', async () => {
  for (const reason of ['amount_mismatch', 'reference_reused', 'evidence_reused', 'already_paid', 'claims_invalid', 'evidence_missing']) {
    const { res } = await run({ body: accept(), accept: () => json({ accepted: false, reason }) });
    assert.deepEqual([res.status, res.body], [200, { ok: true, accepted: false, reason }], reason);
  }
  const duplicate = await run({ body: accept(), accept: () => json({ accepted: true, duplicate: true, paymentId: 'pay-1' }) });
  assert.deepEqual([duplicate.res.status, duplicate.res.body.duplicate], [200, true]);
});

test('every field is checked before the database is asked: nothing malformed reaches the payment function', async () => {
  const tooMany = Array.from({ length: 51 }, () => CLAIM_1);
  for (const [overrides, error] of [
    [{ storeId: 'x' }, 'invalid_store_id'], [{ storeId: undefined }, 'invalid_store_id'],
    [{ claimIds: [] }, 'invalid_claim_ids'], [{ claimIds: CLAIM_1 }, 'invalid_claim_ids'], [{ claimIds: ['nope'] }, 'invalid_claim_ids'], [{ claimIds: [CLAIM_1, 7] }, 'invalid_claim_ids'], [{ claimIds: tooMany }, 'invalid_claim_ids'],
    [{ amount: 10.3 }, 'invalid_amount'], [{ amount: '' }, 'invalid_amount'], [{ amount: '0' }, 'invalid_amount'], [{ amount: '0.00' }, 'invalid_amount'], [{ amount: '-5' }, 'invalid_amount'],
    [{ amount: '10.305' }, 'invalid_amount'], [{ amount: '1e3' }, 'invalid_amount'], [{ amount: '10,30' }, 'invalid_amount'], [{ amount: '12345678901' }, 'invalid_amount'],
    [{ reference: '' }, 'payment_reference_required'], [{ reference: '   ' }, 'payment_reference_required'], [{ reference: 'x'.repeat(161) }, 'payment_reference_required'], [{ reference: 5 }, 'payment_reference_required'],
    [{ method: '' }, 'invalid_payment_method'], [{ method: 'x'.repeat(41) }, 'invalid_payment_method'], [{ method: 7 }, 'invalid_payment_method'],
    [{ paidOn: '15/12/2026' }, 'invalid_paid_on'], [{ paidOn: '2026-13-45' }, 'invalid_paid_on'], [{ paidOn: 20261215 }, 'invalid_paid_on'], [{ paidOn: undefined }, 'invalid_paid_on'],
    [{ evidenceId: 'slip' }, 'invalid_evidence_id'], [{ evidenceId: undefined }, 'invalid_evidence_id']
  ]) {
    const { res, calls } = await run({ body: accept(overrides) });
    assert.deepEqual([res.status, res.body.error], [400, error], JSON.stringify(overrides));
    assert.equal(rpcCalls(calls).length, 0, `${JSON.stringify(overrides)} must not reach the database`);
  }
  const exactlyFifty = await run({ body: accept({ claimIds: Array.from({ length: 50 }, () => CLAIM_1) }) });
  assert.equal(exactlyFifty.res.status, 200);
  const reference160 = await run({ body: accept({ reference: 'x'.repeat(160) }) });
  assert.equal(reference160.res.status, 200);
});

test('a payment is written only under an admin account: the access-key entry can read but cannot accept a payment', async () => {
  const keyEntry = await run({ body: accept(), userId: 'editor-access-key' });
  assert.deepEqual([keyEntry.res.status, keyEntry.res.body.error], [403, 'actor_required']);
  assert.equal(rpcCalls(keyEntry.calls).length, 0);
  const read = await run({ method: 'GET', userId: 'editor-access-key' });
  assert.equal(read.res.status, 200);
});

test('when the payment function itself fails the answer says what happened without leaking the database\'s message', async () => {
  const unknownStore = await run({ body: accept(), accept: () => json({ message: 'Store not found' }, 400) });
  assert.deepEqual([unknownStore.res.status, unknownStore.res.body.error], [404, 'store_not_found']);
  const noActor = await run({ body: accept(), accept: () => json({ message: 'Actor is required' }, 400) });
  assert.deepEqual([noActor.res.status, noActor.res.body.error], [403, 'actor_required']);
  const other = await run({ body: accept(), accept: () => json({ message: 'duplicate key value violates unique constraint "commission_payments_reference_key"' }, 409) });
  assert.deepEqual([other.res.status, other.res.body], [502, { ok: false, error: 'commission_payment_failed' }]);
  const garbled = await run({ body: accept(), accept: () => json('nonsense') });
  assert.deepEqual([garbled.res.status, garbled.res.body.error], [502, 'commission_payment_failed']);
  const thrown = await run({ body: accept(), accept: () => { throw new Error('connection reset'); } });
  assert.deepEqual([thrown.res.status, thrown.res.body.error], [502, 'commission_claims_failed']);
});

test('looking at a slip again gives a ten minute link and the file name, and only for a slip that exists', async () => {
  const { res, calls } = await run({ body: { action: 'sign_evidence', evidenceId: EVIDENCE_ID } });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { ok: true, url: 'https://test.supabase.co/storage/v1/object/sign/commission-payment-evidence/x?token=abc', expiresIn: 600, evidence: { id: EVIDENCE_ID, name: 'slip.png' } });
  const sign = storageCalls(calls)[0];
  assert.deepEqual(JSON.parse(sign.init.body), { expiresIn: 600 });
  assert.ok(sign.url.pathname.includes(encodeURIComponent(`payments/${STORE_A}/x.png`)) || sign.url.pathname.includes(`payments/${STORE_A}/x.png`));
  const missing = await run({ body: { action: 'sign_evidence', evidenceId: EVIDENCE_ID }, evidenceRows: [] });
  assert.deepEqual([missing.res.status, missing.res.body.error], [404, 'evidence_not_found']);
  assert.equal(storageCalls(missing.calls).length, 0);
  const bad = await run({ body: { action: 'sign_evidence', evidenceId: 'x' } });
  assert.deepEqual([bad.res.status, bad.res.body.error], [400, 'invalid_evidence_id']);
  const unsigned = await run({ body: { action: 'sign_evidence', evidenceId: EVIDENCE_ID }, sign: () => json({ message: 'no' }, 500) });
  assert.deepEqual([unsigned.res.status, unsigned.res.body.error], [502, 'evidence_sign_failed']);
});

test('an unknown action, or none, is refused and writes nothing', async () => {
  for (const body of [{ action: 'delete_claim' }, { action: '' }, {}, { action: ['accept_payment'] }, null, [], 'accept_payment']) {
    const { res, calls } = await run({ body });
    assert.deepEqual([res.status, res.body.error], [400, 'invalid_claim_action'], JSON.stringify(body));
    assert.equal(rpcCalls(calls).length + storageCalls(calls).length, 0);
  }
});

test('the door is registered with the Worker and takes the large body only for slips', () => {
  const fs = require('node:fs');
  const registry = fs.readFileSync(path.join(__dirname, '..', 'cloudflare', 'api-registry.js'), 'utf8');
  assert.match(registry, /'platform-commission-claims'/);
  for (const file of ['railway/server.js', 'cloudflare/worker-core.js']) {
    const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    assert.match(source, /EVIDENCE_PATHS[^\n]*\/api\/platform-commission-claims/, `${file} gives the claims door the slip-sized body`);
  }
});

// The platform bank account: every claim tells the merchant to pay into it, so the page reads it and the admin records it here. It lives only in the database.
const BANK_ROW = { id: 'bank-1', bank_name: 'Test Bank', account_holder: 'Test Holder', account_number: '0000-0000-TEST', iban: null, swift_code: null, branch: null, note: null, created_at: '2026-12-19T19:40:17Z' };

test('the first page carries the current platform bank account (newest row), or null when none is recorded; later pages and one store do not', async () => {
  const none = await run({ method: 'GET' });
  assert.equal(none.res.body.bankAccount, null, 'no account recorded yet');
  const read = none.calls.find(c => c.url.pathname === '/rest/v1/platform_bank_accounts').url;
  assert.equal(read.searchParams.get('order'), 'created_at.desc,id.desc');
  assert.equal(read.searchParams.get('limit'), '1', 'the newest row only');
  const some = await run({ method: 'GET', bankRows: [BANK_ROW] });
  assert.deepEqual(some.res.body.bankAccount, { id: 'bank-1', bankName: 'Test Bank', accountHolder: 'Test Holder', accountNumber: '0000-0000-TEST', iban: null, swiftCode: null, branch: null, note: null, since: '2026-12-19T19:40:17Z' });
  assert.ok(some.calls.every(c => !c.init.method || c.init.method === 'GET'), 'reading it never writes');
  const later = await run({ method: 'GET', url: '/api/platform-commission-claims?offset=50', bankRows: [BANK_ROW] });
  assert.equal('bankAccount' in later.res.body, false);
  assert.equal(later.calls.filter(c => c.url.pathname === '/rest/v1/platform_bank_accounts').length, 0);
  const oneStore = await run({ method: 'GET', url: `/api/platform-commission-claims?storeId=${STORE_A}`, bankRows: [BANK_ROW] });
  assert.equal('bankAccount' in oneStore.res.body, false);
  const down = await run({ method: 'GET', bankRows: { message: 'boom' } });
  assert.deepEqual([down.res.status, down.res.body.error], [502, 'commission_claims_unavailable'], 'a bank read that fails is never shown as "no account recorded"');
});

test('recording the platform bank account: written under the admin\'s name, trimmed, empty fields sent as null, and nothing without a name and a number', async () => {
  const typed = { action: 'set_bank_account', bankName: '  Test Bank ', accountHolder: ' Test Holder ', accountNumber: ' 0000-0000-TEST ', iban: '', swiftCode: null, branch: '  ', note: 'Write the claim number in the transfer' };
  const { res, calls } = await run({ body: typed });
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.bankAccount.bankName, 'Test Bank');
  const rpcs = rpcCalls(calls);
  assert.equal(rpcs.length, 1);
  assert.equal(rpcs[0].url.pathname, '/rest/v1/rpc/platform_set_bank_account');
  assert.deepEqual(JSON.parse(rpcs[0].init.body), {
    p_actor: ADMIN_ID, p_bank_name: 'Test Bank', p_account_holder: 'Test Holder', p_account_number: '0000-0000-TEST', p_iban: null, p_swift_code: null, p_branch: null,
    p_note: 'Write the claim number in the transfer'
  });
  for (const body of [
    { action: 'set_bank_account' }, { action: 'set_bank_account', bankName: 'Test Bank' }, { action: 'set_bank_account', accountNumber: '1234-5678' },
    { action: 'set_bank_account', bankName: 'Test Bank', accountNumber: 12345678 }, { action: 'set_bank_account', bankName: ['Test Bank'], accountNumber: '1234-5678' },
    { action: 'set_bank_account', bankName: 'x'.repeat(121), accountNumber: '1234-5678' }, { action: 'set_bank_account', bankName: 'Test Bank', accountNumber: '1'.repeat(65) },
    { action: 'set_bank_account', bankName: 'Test Bank', iban: { x: 1 } }
  ]) {
    const refused = await run({ body });
    assert.deepEqual([refused.res.status, refused.res.body.error], [400, 'invalid_bank_account'], JSON.stringify(body));
    assert.equal(rpcCalls(refused.calls).length, 0, 'nothing reaches the database');
  }
  const onlyIban = await run({ body: { action: 'set_bank_account', bankName: 'Test Bank', iban: 'EG380019000500000000263180002' } });
  assert.equal(onlyIban.res.status, 200, 'an IBAN is enough without an account number');
});

test('the database\'s verdict on the bank account is passed on: a refusal is a 400, anything else a 502, and the temporary key entry cannot record it', async () => {
  const typed = { action: 'set_bank_account', bankName: 'Test Bank', accountNumber: '0000-0000-TEST' };
  const invalid = await run({ body: typed, setBank: () => json({ message: 'Invalid bank account' }, 400) });
  assert.deepEqual([invalid.res.status, invalid.res.body.error], [400, 'invalid_bank_account']);
  const broken = await run({ body: typed, setBank: () => json({ message: 'boom' }, 500) });
  assert.deepEqual([broken.res.status, broken.res.body.error], [502, 'bank_account_failed']);
  const odd = await run({ body: typed, setBank: () => json('ok') });
  assert.deepEqual([odd.res.status, odd.res.body.error], [502, 'bank_account_failed']);
  const keyEntry = await run({ body: typed, userId: 'editor-access-key' });
  assert.deepEqual([keyEntry.res.status, keyEntry.res.body.error], [403, 'actor_required']);
  assert.equal(rpcCalls(keyEntry.calls).length, 0);
  const merchant = await run({ body: typed, role: 'store_admin' });
  assert.equal(merchant.res.status, 403);
  assert.equal(rpcCalls(merchant.calls).length, 0);
});
