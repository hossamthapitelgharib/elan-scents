'use strict';

/* Stage 4 (owner decision 26 Dec 2026): the SERVER follows each shipment by its waybill on the carrier's own tracking and records every step itself.
   «احنا مش منتظرين من شركة الشحن تعرفنا خطوات الشحن والتسليم وتعتمد على الخادم فى متابعة رقم البوليصة وتسجيلها فى طلباتى ولوحة الإدارة
    وهي السند الاصلى فى التسليم واحتساب مدة الارتجاع واحتساب بداية مطالبة العمولة».

   The database owns every rule (supabase/migrations/20261227061259_stage4_server_tracking.sql): which shipments are due, when to look again, which
   problems are told to the admin and the one state machine the steps go through (record_carrier_event, the same one the carrier's webhook uses, so
   the shipment, its history in «طلباتي» and the admin panel, the delivery proof, the return window and the commission claim all follow one path).
   This file only talks to the carrier and turns its answer into Élan's own events.

   What Bosta's public tracking gives (checked on 26 Dec 2026 against Bosta's own tracking page and an open-source parser of it):
     GET https://tracking.bosta.co/shipments/track/<waybill>?lang=en with the header `X-Requested-By: Bosta`: no key, no cookie, no token.
     { CurrentStatus:{state,code,timestamp}, TransitEvents:[{state,code,timestamp,hub?,reason?}], TrackingNumber, Type, isDraftOrder, ... }, timestamps in ISO UTC.
     An unknown number answers 404; the address may ask ten lookups in five minutes and then answers 429 and asks for a pause; the service has been seen
     answering a number with ANOTHER shipment, so a reply counts only when its TrackingNumber is the number asked.
   What it does NOT give: the "proof of delivery" flag (isConfirmedDelivery), the amount collected on cash on delivery and our reference. So delivery is
   the carrier's own scan 45 on a forward shipment (SEND / FXF_SEND), the order is matched by the waybill the merchant reported, and the cash-on-delivery
   amount is left to the carrier's own notice (the events carry codUnavailable, which the database reads). A reply that cannot be read is NEVER guessed at:
   it is counted, and after four tries the admin is told once. */

const { bostaStatus, FORWARD_TYPES, sha256Hex } = require('./carriers');

const TRACK_URL = 'https://tracking.bosta.co/shipments/track/';
const WAYBILL_RE = /^[1-9]\d{3,9}$/;
const TIMEOUT_MS = 8000;
const MAX_REPLY_BYTES = 262144;
const PER_RUN = 2;          // the carrier answers ten lookups per address in five minutes; the Cron runs every minute
const MAX_EVENTS = 60;
const DEFAULT_PAUSE_SECONDS = 360;

const text = (value) => (value == null ? '' : String(value).trim());

async function rpc(context, name, body, fetchImpl) {
  const response = await fetchImpl(`${context.supabaseUrl}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: { apikey: context.serviceRoleKey, Authorization: `Bearer ${context.serviceRoleKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new Error(`rpc ${name} failed (${response.status}) ${detail.slice(0, 200)}`);
  }
  return response.json().catch(() => null);
}

/* The reply as text, never more than max bytes: a carrier (or whatever answers in its place) cannot make the Worker hold a huge body. */
async function readCapped(response, max) {
  const declared = Number(response.headers && response.headers.get && response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > max) return null;
  if (!response.body || typeof response.body.getReader !== 'function') {
    const whole = await response.text();
    return whole.length > max ? null : whole;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let out = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) { try { await reader.cancel(); } catch (_) { /* nothing to free */ } return null; }
    out += decoder.decode(value, { stream: true });
  }
  return out + decoder.decode();
}

function stampOf(value) {
  const raw = text(value);
  if (!raw || raw.length > 40) return null;
  const date = new Date(raw);
  return Number.isFinite(date.getTime()) ? { raw, iso: date.toISOString(), ms: date.getTime() } : null;
}

function codeOf(value) {
  const n = typeof value === 'string' && /^\d{1,4}$/.test(value.trim()) ? Number(value.trim()) : value;
  return Number.isInteger(n) && n >= 0 && n <= 9999 ? n : null;
}

/* Bosta's answer for one waybill as { outcome, events } ready for record_carrier_poll. The outcomes are the database's own words:
   ok, not_found, rate_limited, unreadable, other_shipment, draft, error, invalid_waybill. */
function parseBostaTracking(body, waybill) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { outcome: 'unreadable' };
  if (body.isDraftOrder === true) return { outcome: 'draft' };
  const answered = text(body.TrackingNumber);
  if (!answered) return { outcome: 'unreadable' };
  if (answered !== waybill) return { outcome: 'other_shipment' };
  const type = text(body.Type).toUpperCase();
  if (!type) return { outcome: 'unreadable' };      // without the shipment's direction a delivery cannot be told from a return leg
  const current = body.CurrentStatus;
  if (!current || typeof current !== 'object' || codeOf(current.code) === null || !stampOf(current.timestamp)) return { outcome: 'unreadable' };

  const scans = [];
  const seen = new Set();
  const add = (scan) => {
    if (!scan || typeof scan !== 'object') return;
    const code = codeOf(scan.code);
    const at = stampOf(scan.timestamp);
    if (code === null || !at) return;
    const key = `${code}:${at.raw}`;
    if (seen.has(key)) return;
    seen.add(key);
    scans.push({ scan, code, at, order: scans.length });
  };
  if (Array.isArray(body.TransitEvents)) body.TransitEvents.slice(0, 400).forEach(add);
  add(current);
  scans.sort((a, b) => (a.at.ms - b.at.ms) || (a.order - b.order));

  const events = scans.slice(-MAX_EVENTS).map(({ scan, code, at }) => {
    const meaning = bostaStatus(code, type);
    const event = {
      eventKey: `poll:${waybill}:${type}:${code}:${at.raw}`.slice(0, 300),
      waybill,
      stateCode: code,
      status: meaning.status || null,
      delivered: Boolean(meaning.delivered && FORWARD_TYPES.has(type)),
      carrierName: 'Bosta',
      occurredAt: at.iso,
      payloadHash: sha256Hex(JSON.stringify({ code, timestamp: at.raw, type }))
    };
    if (meaning.alert) event.alert = meaning.alert;
    if (meaning.exception) event.note = (text(scan.reason) || 'استثناء من شركة الشحن').slice(0, 300);
    return event;
  });
  return { outcome: 'ok', events };
}

/* One look at Bosta's public tracking. Never throws; every failure is an outcome. */
async function fetchBostaTracking(waybill, options = {}) {
  const asked = text(waybill);
  if (!WAYBILL_RE.test(asked)) return { outcome: 'invalid_waybill', waybill: asked };
  const fetchImpl = options.fetchImpl || fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs || TIMEOUT_MS);
  try {
    const response = await fetchImpl(`${TRACK_URL}${asked}?lang=en`, {
      method: 'GET',
      headers: { 'X-Requested-By': 'Bosta', Accept: 'application/json' },
      redirect: 'manual',
      signal: controller.signal
    });
    if (response.status === 429) {
      const wait = Number(response.headers && response.headers.get && response.headers.get('retry-after'));
      return { outcome: 'rate_limited', waybill: asked, retryAfterSeconds: Number.isFinite(wait) && wait > 0 ? Math.ceil(wait) : DEFAULT_PAUSE_SECONDS };
    }
    if (response.status === 404) { try { await response.body?.cancel?.(); } catch (_) { /* nothing to free */ } return { outcome: 'not_found', waybill: asked }; }
    if (!response.ok) { try { await response.body?.cancel?.(); } catch (_) { /* nothing to free */ } return { outcome: 'error', waybill: asked }; }
    const raw = await readCapped(response, MAX_REPLY_BYTES);
    if (raw === null) return { outcome: 'unreadable', waybill: asked };
    let body;
    try { body = JSON.parse(raw); } catch (_) { return { outcome: 'unreadable', waybill: asked }; }
    return { waybill: asked, ...parseBostaTracking(body, asked) };
  } catch (_) {
    return { outcome: 'error', waybill: asked };
  } finally {
    clearTimeout(timer);
  }
}

/* The Cron's part: at most PER_RUN due shipments are handed out by the database (none while the carrier asked for a pause), each is read once
   and what was read is handed back. Returns { polled, applied, delivered, problems, paused } and throws only when the database call itself fails
   (the caller of the Cron catches that). */
async function runTracking(context, options = {}) {
  const summary = { polled: 0, applied: 0, delivered: 0, problems: 0, paused: 0 };
  if (!context) return summary;
  const fetchImpl = options.fetchImpl || fetch;
  const carrierFetch = options.trackFetch || fetchImpl;
  const jobs = await rpc(context, 'claim_shipment_tracking', { p_limit: options.limit || PER_RUN }, fetchImpl);
  if (!Array.isArray(jobs) || !jobs.length) return summary;
  for (const job of jobs) {
    if (!job || job.carrier !== 'bosta') continue;
    const read = await fetchBostaTracking(job.waybill, { fetchImpl: carrierFetch, timeoutMs: options.timeoutMs });
    summary.polled += 1;
    let result;
    try {
      result = await rpc(context, 'record_carrier_poll', { p_request_id: job.requestId, p_result: { ...read, waybill: text(job.waybill) } }, fetchImpl);
    } catch (error) {
      console.error('shipment tracking report failed', job.requestId, error && error.message);
      continue;
    }
    if (result && Number.isInteger(result.applied)) summary.applied += result.applied;
    if (result && result.saleProven === true && Number.isInteger(result.applied) && result.applied > 0) summary.delivered += 1;
    if (read.outcome !== 'ok' && read.outcome !== 'error') summary.problems += 1;
    if (read.outcome === 'rate_limited') { summary.paused += 1; break; }   // the carrier asked for a pause: nobody else is asked in this run
  }
  return summary;
}

module.exports = { TRACK_URL, WAYBILL_RE, PER_RUN, parseBostaTracking, fetchBostaTracking, runTracking };
