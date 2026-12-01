'use strict';

/* What each shipping company's own notice says (stage 2, docs/merchant-linking-requirements.ar.md).

   Élan has no contract with any carrier. The merchant contracts the carrier, points the carrier's webhook at OUR address and chooses a secret header
   value, which Élan generated for that merchant's channel (store_carrier_channels keeps only its SHA-256). This file knows how a carrier presents
   itself and what its notice means; it never talks to the database and never decides anything about money or about a sale:

     secretOf(req)    the secret the notice carries, or ''
     normalize(body)  the notice as Élan's own event, or { ignored } for something that is not a shipment notice at all:
                      { eventKey, reference, waybill, stateCode, status, delivered, alert, note, carrierName, codAmount, occurredAt, payloadHash }

   How strong a carrier notice is (checked against the carrier's documents on 1 Dec 2026):
     Bosta    POSTs the delivery object on every state change. It has NO signature: the only protection is a header name and value the merchant
              chooses in Bosta's dashboard (or per delivery in webhookCustomHeaders). So a notice proves that someone who knows the merchant's
              secret, normally Bosta, sent it. It is evidence, not independent proof: the merchant's own Bosta account can say anything, and a
              leaked secret can too. Nothing here can make that stronger, so what rides on it (a sale proven, a commission) is stage 4's concern,
              which compares it with the rest of the evidence.
     The proof of a delivery needs the carrier's own "proof of delivery" flag (isConfirmedDelivery) on a delivered state of a forward shipment;
     a delivered state without it is recorded as delivered-but-unconfirmed and becomes a case for the admin, never a proven sale.

   Bosta's notice carries no stated unit for its time stamp (the one example in the documents has 13 digits) and says nothing about retries or order,
   so: the time is read as milliseconds only when it is 13 digits and as seconds only when it is 10, anything else is not used (the database then uses
   the time the notice arrived); a repeat of the same state change has the same key and is answered as a duplicate; a state that arrives after a later
   one is recorded and changes nothing (the database's transition rule). */

const crypto = require('node:crypto');

const text = (value) => (value == null ? '' : String(value).trim());
const sha256Hex = (value) => crypto.createHash('sha256').update(value, 'utf8').digest('hex');

/* The secret may travel in `Authorization` (a bare value or `Bearer <value>`) or in `X-Elan-Carrier-Secret`: Bosta lets the merchant choose the
   header's name, and these are the two the platform tells the merchant to use. It is never read from the address or the body. */
function headerSecret(req) {
  const headers = (req && req.headers) || {};
  const own = text(headers['x-elan-carrier-secret']);
  if (own) return own;
  const auth = text(headers.authorization);
  const bearer = /^bearer\s+(.+)$/i.exec(auth);
  return bearer ? bearer[1].trim() : auth;
}

/* ------------------------------------------------------------------ Bosta */

/* State codes of Bosta's webhook table, with only the meanings the table itself gives.
   The table (docs.bosta.co, "Get Shipment Status via Webhook") lists 10 Pickup requested, 11 Waiting for route, 20 Route assigned, 21 Picked up from
   business, 22 Picking up from consignee, 23 Picked up from consignee, 24 Received at warehouse, 25 Fulfilled, 30 In transit between hubs, 40 Picking up,
   41 Picked up (heading to the customer for a SEND), 45 Delivered, 46 Returned to business, 47 Exception, 48 Terminated, 49 Canceled, 60 Returned to
   stock, 100 Lost, 101 Damaged, 102 Investigation, 103 Awaiting your action, 104 Archived, 105 On hold.
   Only the states below change a shipment; the rest are kept in the log as they are (no status), because the table does not say what they mean for an
   Élan order and guessing would write a wrong word into a customer's tracking. */
const FORWARD_TYPES = new Set(['SEND', 'FXF_SEND']);

function bostaStatus(state, type) {
  const forward = FORWARD_TYPES.has(type);
  if (state === 21 && forward) return { status: 'handed_to_carrier' };      // picked up from the business
  if (state === 30 && forward) return { status: 'in_transit' };            // in transit between hubs
  if (state === 41 && forward) return { status: 'out_for_delivery' };      // heading to the customer
  if (state === 45 && forward) return { status: 'delivered', delivered: true };
  if (state === 46 && type === 'RTO') return { status: 'returned' };       // the return leg arrived back at the business
  if (state === 47) return { status: 'delayed', exception: true };         // an exception (the carrier's non-delivery report)
  if (state === 49) return { status: 'cancelled' };                        // the carrier says the delivery is canceled
  if (state === 100) return { alert: 'lost' };
  if (state === 101) return { alert: 'damaged' };
  return {};
}

function bostaTime(value) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) return null;
  const digits = String(value).length;
  const ms = digits === 13 ? value : digits === 10 ? value * 1000 : null;
  if (ms === null) return null;
  const date = new Date(ms);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

/* The collected amount, as a two-decimal string, or null when it is not a plain pounds-and-piastres number (the database would refuse anything
   else; a missing amount is a case for the admin on a cash-on-delivery order, which is the right outcome for an amount we cannot read). */
function bostaCollected(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value >= 1e9) return null;
  if (Math.abs(value * 100 - Math.round(value * 100)) > 1e-6) return null;
  return value.toFixed(2);
}

function normalizeBosta(body) {
  const waybill = text(body.trackingNumber);
  const state = body.state;
  if (!waybill || typeof state !== 'number' || !Number.isInteger(state)) return { ignored: 'not_a_shipment_notice' };
  const type = text(body.type).toUpperCase();
  const meaning = bostaStatus(state, type);
  const stamp = typeof body.timeStamp === 'number' && Number.isFinite(body.timeStamp) ? String(body.timeStamp) : '';
  const attempts = Number.isInteger(body.numberOfAttempts) ? `a${body.numberOfAttempts}` : 'a-';
  const event = {
    eventKey: `${waybill}:${type || '-'}:${state}:${stamp || attempts}`.slice(0, 300),
    reference: text(body.businessReference).slice(0, 160),
    waybill: waybill.slice(0, 160),
    stateCode: state,
    status: meaning.status || null,
    delivered: Boolean(meaning.delivered && body.isConfirmedDelivery === true),
    carrierName: 'Bosta',
    occurredAt: bostaTime(body.timeStamp),
    payloadHash: sha256Hex(JSON.stringify(body))
  };
  if (meaning.alert) event.alert = meaning.alert;
  if (meaning.exception) {
    const reason = text(body.exceptionReason);
    const code = Number.isInteger(body.exceptionCode) ? ` (${body.exceptionCode})` : '';
    event.note = `${reason || 'استثناء من شركة الشحن'}${code}`.slice(0, 300);
  }
  if (event.status === 'delivered' && body.cod !== undefined && body.cod !== null) {
    const collected = bostaCollected(body.cod);
    if (collected !== null) event.codAmount = collected;
  }
  return event;
}

const CARRIERS = {
  bosta: { name: 'bosta', label: 'Bosta', secretOf: headerSecret, normalize: normalizeBosta }
};

module.exports = { CARRIERS, sha256Hex, headerSecret, bostaStatus, bostaTime, bostaCollected, normalizeBosta, FORWARD_TYPES };
