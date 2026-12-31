'use strict';

/* The outgoing side of step 3 of docs/purchase-flow-final.ar.md: Élan sends the order to the merchant, signed, and the merchant answers
   by itself (approve with ITS payment window, or reject with a reason) within ten seconds. Nobody at the store is involved.

   The database owns the queue and the rules (supabase/migrations/20261115193039_stage1_send_review_payment_window.sql):
     claim_merchant_deliveries  hands out the due messages (an order, or a cancellation of an unpaid order) with the store's address and secret
     finish_merchant_delivery   takes the outcome of one attempt: a reply (applied through merchant_review_order) or a classified failure
   This module only talks to the merchant: it signs, sends with a ten second limit, classifies what came back and reports. It is driven by
   (1) the request that places the order (first attempt), (2) the order page's polling (the next attempts, about ten seconds apart),
   (3) a Cron Trigger every minute (the safety net for a closed tab, the cancellation messages, and the 24-hour alert for a payment window left open: nothing is cancelled by a clock of ours).

   The same Cron also chases the merchant's SECOND notice (step 8; supabase/migrations/20261206182921_stage3_second_notice_chase.sql): after the platform's first notice
   Élan sends the merchant the data of the purchase, signed like an order, eight times a day for three days ("done, waiting for your notice"). The merchant answers by
   sending its notice to the door it already has (api/store-order-status.js), not by replying to this message: any 2xx means it arrived. A reminder that fails is
   only reported (the platform dashboard is told); it never cancels or changes an order, which is why it is not one of the order deliveries. */

const { digest } = require('./store-webhook-signature');
const { DEFAULT_SITE_ORIGIN } = require('./site-origin');
const { runDiscrepancyAlerts } = require('./discrepancy-alerts');
const { runReturnRejectionMails, runReturnAcceptanceMails } = require('./return-mails');
const { runTracking } = require('./shipment-tracker');

const SEND_TIMEOUT_MS = 10000;
const MAX_REPLY_BYTES = 32768;
const CRON_BATCH = 20;
const REPLY_KEYS = ['decision', 'reason', 'paymentWindowUrl', 'idleSeconds'];

function serviceContext(env) {
  const source = env || process.env;
  const supabaseUrl = source.SUPABASE_URL || source.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = source.SUPABASE_SERVICE_ROLE_KEY || source.SUPABASE_SECRET_KEY;
  return supabaseUrl && serviceRoleKey ? { supabaseUrl, serviceRoleKey } : null;
}

async function rpc(context, name, body, fetchImpl) {
  const response = await fetchImpl(`${context.supabaseUrl}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: { apikey: context.serviceRoleKey, Authorization: `Bearer ${context.serviceRoleKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`rpc ${name} failed (${response.status}) ${text.slice(0, 200)}`);
  }
  return response.json().catch(() => null);
}

/* The address is typed by the store's admin, so it is held to the same standard as any outgoing request: https, the default port, a real
   host name (no IP literal, no localhost, no internal suffix), and no credentials in it. Anything else is treated as a network failure. */
function safeEndpoint(value) {
  let u;
  try { u = new URL(String(value || '')); } catch (_) { return null; }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
  const host = u.hostname.toLowerCase();
  if (!host.includes('.') || host.startsWith('[') || host.includes(':')) return null;
  if (/^\d+(\.\d+){0,3}$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) return null;
  if (host === 'localhost' || /\.(localhost|local|internal|lan|home|corp|invalid)$/.test(host)) return null;
  return u.toString();
}

/* What goes to the merchant. An order is the database's own frozen message (type elan_order); a cancellation says only which order,
   why and when. Neither carries a secret, a signature, a payment detail or anything about the customer beyond the order's own snapshot. */
function buildMessage(job, options = {}) {
  if (job.kind === 'cancel') {
    const cancel = job.cancel || {};
    return {
      event: 'order_cancelled',
      body: JSON.stringify({
        type: 'elan_order_cancelled', version: 1, elanOrderId: job.requestId, trackingNumber: job.trackingNumber,
        reason: cancel.reason || null, cancelledAt: cancel.cancelledAt || null
      })
    };
  }
  if (job.kind === 'notice_reminder') {
    // The order's own data and how it was paid, plus which reminder this is and when the notice is due. No return addresses: the order is already paid.
    return {
      event: 'notice_reminder',
      body: JSON.stringify({ ...(job.payload || {}), type: 'elan_notice_reminder', reminder: { no: job.reminderNo, of: job.remindersTotal, deadlineAt: job.deadlineAt || null } })
    };
  }
  if (job.kind === 'commission_claim') {
    // The claim as the database froze it (number, order, amount, rate, what it was issued on, the lines) and which send this is. Nothing else: no bank details,
    // no payment instruction, no secret, nothing about the customer. The merchant pays outside the platform and the admin enters that payment against its slip.
    return {
      event: 'commission_claim',
      body: JSON.stringify({ ...(job.payload || {}), type: 'elan_commission_claim', version: 1, send: { no: job.sendNo } })
    };
  }
  if (job.kind === 'return_request') {
    // The customer's return request as the database froze it: its own number, the order's tracking number and the merchant's own order and invoice numbers, the whole order or
    // the chosen products (by their product numbers, with the quantities) and the customer's reason. No contact details, no secret. The merchant decides by its own policy and
    // answers on api/merchant-return-decision.js (decision accept | reject with a reason | complete); any 2xx here means only that the request arrived.
    // The merchant has three days (payload.respondBy) to accept or refuse; the request is sent again at 09:00 and 21:00 (Cairo) until it answers (send.resend is true on those).
    return {
      event: 'return_request',
      body: JSON.stringify({ ...(job.payload || {}), type: 'elan_return_request', version: 1, send: { no: job.sendNo, resend: Boolean(job.resend) } })
    };
  }
  return { event: 'order', body: JSON.stringify({ ...(job.payload || {}), returnUrls: returnUrls(job.requestId, options.siteOrigin) }) };
}

/* Where the merchant's payment windows send the customer back to: one address for each way out of a window: "done" (success), "cancelled" (cancel),
   "shut" (closed) and "the payment failed" (failed). They carry only the order and what the customer did; the page they open reports it from the
   customer's own signed-in browser, and nothing there proves a payment (only a neutral confirmation does). */
function returnUrls(orderId, siteOrigin) {
  const origin = String(siteOrigin || process.env.ELAN_STORE_ORIGIN || DEFAULT_SITE_ORIGIN).replace(/\/+$/, '');
  const base = `${origin}/payment-return.html?o=${encodeURIComponent(orderId)}`;
  return { success: `${base}&r=success`, cancel: `${base}&r=cancel`, closed: `${base}&r=closed`, failed: `${base}&r=failed` };
}

function signedHeaders(job, body, event, nowSeconds) {
  const timestamp = String(nowSeconds);
  const eventId = `${job.deliveryId}:${job.attemptNo}`;
  return {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'User-Agent': 'Elan-Scents-Orders/1',
    'X-Store-Id': String(job.storeId),
    'X-Elan-Event': event,
    'X-Elan-Attempt': String(job.attemptNo),
    'X-Webhook-Timestamp': timestamp,
    'X-Webhook-Id': eventId,
    'X-Webhook-Signature': digest(job.secret, timestamp, eventId, body)
  };
}

async function readCapped(response, limit) {
  if (!response.body || typeof response.body.getReader !== 'function') {
    const text = await response.text();
    return text.length > limit ? null : text;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) { try { await reader.cancel(); } catch (_) { /* nothing left to read */ } return null; }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

/* Only the decision's own fields are passed on, whatever else the merchant sent; the database validates every value. */
function cleanReply(parsed) {
  const out = {};
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return out;
  for (const key of REPLY_KEYS) {
    const value = parsed[key];
    if (typeof value === 'string') out[key] = key === 'reason' ? value.slice(0, 500) : value.slice(0, 2100);
    else if (typeof value === 'number' && Number.isFinite(value)) out[key] = value;
  }
  return out;
}

/* One answer from the merchant (or the lack of one) as the database's result object: { outcome, httpStatus, failureKind, detail, reply }. */
async function classify(response, kind) {
  const httpStatus = response.status;
  if (httpStatus === 401 || httpStatus === 403) return { outcome: 'failed', failureKind: 'signature_rejected', httpStatus, detail: `HTTP ${httpStatus}` };
  if (httpStatus < 200 || httpStatus >= 300) {
    const redirect = httpStatus >= 300 && httpStatus < 400;
    return { outcome: 'failed', failureKind: 'merchant_error', httpStatus, detail: redirect ? `HTTP ${httpStatus} redirect refused` : `HTTP ${httpStatus}` };
  }
  if (kind === 'cancel' || kind === 'notice_reminder' || kind === 'commission_claim' || kind === 'return_request') {
    try { await response.arrayBuffer(); } catch (_) { /* a cancellation, a reminder, a claim or a return request is delivered once the merchant has answered 2xx */ }
    return { outcome: 'responded', httpStatus };
  }
  let text;
  try { text = await readCapped(response, MAX_REPLY_BYTES); } catch (_) { return { outcome: 'failed', failureKind: 'network', httpStatus, detail: 'reply interrupted' }; }
  if (text == null) return { outcome: 'failed', failureKind: 'invalid_response', httpStatus, detail: 'reply too large' };
  let parsed;
  try { parsed = JSON.parse(text); } catch (_) { return { outcome: 'failed', failureKind: 'invalid_response', httpStatus, detail: 'reply is not JSON' }; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { outcome: 'failed', failureKind: 'invalid_response', httpStatus, detail: 'reply is not an object' };
  return { outcome: 'responded', httpStatus, reply: cleanReply(parsed) };
}

async function sendJob(job, options = {}) {
  const fetchImpl = options.fetchImpl || fetch;
  const timeoutMs = options.timeoutMs || SEND_TIMEOUT_MS;
  const endpoint = safeEndpoint(job.endpoint);
  if (!endpoint) return { outcome: 'failed', failureKind: 'network', detail: 'unsafe order address' };
  const { event, body } = buildMessage(job, options);
  const headers = signedHeaders(job, body, event, options.nowSeconds || Math.floor(Date.now() / 1000));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(endpoint, { method: 'POST', headers, body, redirect: 'manual', signal: controller.signal });
    return await classify(response, job.kind);
  } catch (error) {
    if (controller.signal.aborted || (error && error.name === 'AbortError')) return { outcome: 'failed', failureKind: 'timeout', detail: 'no reply in time' };
    return { outcome: 'failed', failureKind: 'network', detail: 'connection failed' };
  } finally {
    clearTimeout(timer);
  }
}

/* Claims what is due (for one order, or for anyone when requestId is omitted), sends every message at once and reports each outcome. */
async function runDeliveries(context, options = {}) {
  const fetchImpl = options.fetchImpl || fetch;
  if (!context) return [];
  const jobs = await rpc(context, 'claim_merchant_deliveries', { p_request_id: options.requestId || null, p_limit: options.limit || 5 }, fetchImpl);
  if (!Array.isArray(jobs) || !jobs.length) return [];
  return Promise.all(jobs.map(async (job) => {
    let result;
    try { result = await sendJob(job, options); } catch (_) { result = { outcome: 'failed', failureKind: 'network', detail: 'send failed' }; }
    let finished = null;
    try { finished = await rpc(context, 'finish_merchant_delivery', { p_delivery_id: job.deliveryId, p_attempt_no: job.attemptNo, p_result: result }, fetchImpl); }
    catch (error) { console.error('merchant delivery report failed', job.deliveryId, error && error.message); }
    return { deliveryId: job.deliveryId, requestId: job.requestId, kind: job.kind, attemptNo: job.attemptNo, outcome: result.outcome, failureKind: result.failureKind || null, finished };
  }));
}

/* The reminders of the second notice that are due: claimed (the database also settles the chases that ended, the cancelled orders and the overdue ones, which opens
   the discrepancy and freezes the store), sent at once, and each outcome reported. The send is numbered by the database; a lost report is recovered by the next
   claim (the next reminder simply carries the next number). */
async function runReminders(context, options = {}) {
  const fetchImpl = options.fetchImpl || fetch;
  if (!context) return [];
  const jobs = await rpc(context, 'claim_notice_reminders', { p_limit: options.limit || CRON_BATCH }, fetchImpl);
  if (!Array.isArray(jobs) || !jobs.length) return [];
  return Promise.all(jobs.map(async (reminder) => {
    const job = {
      ...reminder, kind: 'notice_reminder', deliveryId: `reminder-${reminder.requestId}`, attemptNo: reminder.reminderNo
    };
    let result;
    try { result = await sendJob(job, options); } catch (_) { result = { outcome: 'failed', failureKind: 'network', detail: 'send failed' }; }
    try { await rpc(context, 'finish_notice_reminder', { p_request_id: reminder.requestId, p_reminder_no: reminder.reminderNo, p_result: result }, fetchImpl); }
    catch (error) { console.error('notice reminder report failed', reminder.requestId, error && error.message); }
    return { requestId: reminder.requestId, reminderNo: reminder.reminderNo, outcome: result.outcome, failureKind: result.failureKind || null };
  }));
}

/* The commission claims that are due to be sent: claimed (the database first turns the claims whose date passed into debts and freezes their stores, then returns every unpaid
   claim not yet sent in the current slot: 09:00 or 21:00 Cairo time, the first send at once), sent at once on the store's own order address, and each outcome reported.
   A failed send changes nothing about the claim: the next slot sends again. */
async function runClaimSends(context, options = {}) {
  const fetchImpl = options.fetchImpl || fetch;
  if (!context) return [];
  const jobs = await rpc(context, 'claim_commission_claim_sends', { p_limit: options.limit || CRON_BATCH }, fetchImpl);
  if (!Array.isArray(jobs) || !jobs.length) return [];
  return Promise.all(jobs.map(async (claim) => {
    const job = { ...claim, kind: 'commission_claim', deliveryId: `claim-${claim.claimId}`, attemptNo: claim.sendNo };
    let result;
    try { result = await sendJob(job, options); } catch (_) { result = { outcome: 'failed', failureKind: 'network', detail: 'send failed' }; }
    try { await rpc(context, 'finish_commission_claim_send', { p_claim_id: claim.claimId, p_send_no: claim.sendNo, p_result: result }, fetchImpl); }
    catch (error) { console.error('commission claim report failed', claim.claimId, error && error.message); }
    return { claimId: claim.claimId, sendNo: claim.sendNo, outcome: result.outcome, failureKind: result.failureKind || null };
  }));
}

/* The customers' return requests that are not yet with their store: claimed (a request is tried every 15 minutes for the first eight tries, then every three hours; the database also
   tells the platform admin once if a request has not reached the store in 24 hours, and again each day for a request the store has not answered in three days), sent at once on the
   store's own order address and each outcome reported. A failed send changes nothing about the request: the next slot sends again. */
async function runReturnSends(context, options = {}) {
  const fetchImpl = options.fetchImpl || fetch;
  if (!context) return [];
  const jobs = await rpc(context, 'claim_return_request_sends', { p_limit: options.limit || CRON_BATCH }, fetchImpl);
  if (!Array.isArray(jobs) || !jobs.length) return [];
  return Promise.all(jobs.map(async (request) => {
    const job = { ...request, kind: 'return_request', deliveryId: `return-${request.returnId}`, attemptNo: request.sendNo };
    let result;
    try { result = await sendJob(job, options); } catch (_) { result = { outcome: 'failed', failureKind: 'network', detail: 'send failed' }; }
    try { await rpc(context, 'finish_return_request_send', { p_return_id: request.returnId, p_send_no: request.sendNo, p_result: result }, fetchImpl); }
    catch (error) { console.error('return request report failed', request.returnId, error && error.message); }
    return { returnId: request.returnId, sendNo: request.sendNo, outcome: result.outcome, failureKind: result.failureKind || null };
  }));
}

/* The Cron Trigger: due messages of any order, then the payment windows whose customer stopped moving for the idle time (cancelled), then the one
   alert that remains, then the reminders of the second notice, then the commission claims, then the repeating alert of every discrepancy still open. Never throws. */
async function runScheduled(context, options = {}) {
  const summary = { sent: 0, failed: 0, closed: 0, alerted: 0, reminded: 0, reminderFailed: 0, claimsSent: 0, claimsFailed: 0, returnsSent: 0, returnsFailed: 0, returnMails: 0, returnMailsFailed: 0, tracked: 0, trackedSteps: 0, trackingProblems: 0, discrepancyAlerts: 0, discrepancyMailed: 0, discrepancyMailFailed: 0, error: null };
  if (!context) { summary.error = 'supabase_service_configuration_missing'; return summary; }
  const fetchImpl = options.fetchImpl || fetch;
  try {
    const done = await runDeliveries(context, { ...options, limit: CRON_BATCH });
    summary.sent = done.filter((d) => d.outcome === 'responded').length;
    summary.failed = done.length - summary.sent;
  } catch (error) { summary.error = String(error && error.message || error).slice(0, 200); }
  try {
    // A window whose customer made no move for the whole idle time (30 minutes, or the merchant's own) is closed: the purchase is cancelled, the cart is kept,
    // and the customer, the platform dashboard and the store are told. A window the customer took to the provider has no clock and is never touched here.
    const closed = await rpc(context, 'close_idle_payment_windows', {}, fetchImpl);
    summary.closed = Number.isInteger(closed) ? closed : 0;
  } catch (error) { summary.error = summary.error || String(error && error.message || error).slice(0, 200); }
  try {
    // A customer who went on to the provider and heard nothing for more than 24 hours tells the platform dashboard once. Nothing is cancelled here:
    // a payment may be in progress.
    const alerted = await rpc(context, 'alert_stale_payment_windows', {}, fetchImpl);
    summary.alerted = Number.isInteger(alerted) ? alerted : 0;
  } catch (error) { summary.error = summary.error || String(error && error.message || error).slice(0, 200); }
  try {
    // The second notice is mandatory: the merchant is reminded every three hours for three days; after that the database opens the case and freezes the store.
    const reminders = await runReminders(context, { ...options, limit: CRON_BATCH });
    summary.reminded = reminders.filter((d) => d.outcome === 'responded').length;
    summary.reminderFailed = reminders.length - summary.reminded;
  } catch (error) { summary.error = summary.error || String(error && error.message || error).slice(0, 200); }
  try {
    // Commission claims: sent twice a day (09:00 and 21:00 Cairo) until paid; a claim past its date has already become a debt and frozen its store inside the claim call.
    const claims = await runClaimSends(context, { ...options, limit: CRON_BATCH });
    summary.claimsSent = claims.filter((d) => d.outcome === 'responded').length;
    summary.claimsFailed = claims.length - summary.claimsSent;
  } catch (error) { summary.error = summary.error || String(error && error.message || error).slice(0, 200); }
  try {
    // Return requests: each one reaches its store by itself (tried again until it arrives). Whether the store accepts or refuses is its own decision, told to us at api/merchant-return-decision.js.
    const returns = await runReturnSends(context, { ...options, limit: CRON_BATCH });
    summary.returnsSent = returns.filter((d) => d.outcome === 'responded').length;
    summary.returnsFailed = returns.length - summary.returnsSent;
  } catch (error) { summary.error = summary.error || String(error && error.message || error).slice(0, 200); }
  try {
    // A request the store refused: the customer is told by mail with the store's reason (the app notification is written by the database at the moment of the decision).
    const mails = await runReturnRejectionMails(context, options);
    summary.returnMails = mails.mailed;
    summary.returnMailsFailed = mails.mailFailed;
  } catch (error) { summary.error = summary.error || String(error && error.message || error).slice(0, 200); }
  try {
    // A request the store accepted (or completed at once): the customer is told by mail too. Counted with the refusals in returnMails / returnMailsFailed.
    const accepted = await runReturnAcceptanceMails(context, options);
    summary.returnMails += accepted.mailed;
    summary.returnMailsFailed += accepted.mailFailed;
  } catch (error) { summary.error = summary.error || String(error && error.message || error).slice(0, 200); }
  try {
    // The server follows each shipment by its waybill on the carrier's own tracking (lib/shipment-tracker.js): a couple of due shipments per run, because the carrier's public
    // tracking answers ten lookups per address in five minutes. What it reads goes through the same state machine as the carrier's notices (delivery proof, return window, claim).
    const tracking = await runTracking(context, options);
    summary.tracked = tracking.polled;
    summary.trackedSteps = tracking.applied;
    summary.trackingProblems = tracking.problems;
  } catch (error) { summary.error = summary.error || String(error && error.message || error).slice(0, 200); }
  try {
    // A discrepancy nobody has closed is alerted again every 30 minutes: the database writes the panel message of each round, and one mail goes out for the cases
    // that came due (lib/discrepancy-alerts.js). A mail that fails is logged there and counted here; it never stops the run.
    const alerts = await runDiscrepancyAlerts(context, options);
    summary.discrepancyAlerts = alerts.claimed;
    summary.discrepancyMailed = alerts.mailed;
    summary.discrepancyMailFailed = alerts.mailFailed;
  } catch (error) { summary.error = summary.error || String(error && error.message || error).slice(0, 200); }
  return summary;
}

module.exports = {
  SEND_TIMEOUT_MS, MAX_REPLY_BYTES, CRON_BATCH, serviceContext, safeEndpoint, buildMessage, returnUrls, signedHeaders, cleanReply, classify, sendJob, runDeliveries, runReminders, runClaimSends, runReturnSends, runScheduled
};
