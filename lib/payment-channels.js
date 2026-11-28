'use strict';

/* The seal checkers and normalisers for the payment providers' own notices (stage 2, docs/merchant-linking-requirements.ar.md).

   Élan has no contract with any provider. A merchant's provider notifies OUR address for the merchant's orders, sealing the notice with a
   key the merchant gives us (store_payment_channels.verification_key). This file knows how each provider seals and what its notice
   says; it never talks to the database and never decides anything about money:

     parse(req)            what the notice refers to BEFORE the seal is checked (only to narrow which merchants' keys to try), or { ignored }
     verify(req, parsed, key)   true only when the provider's seal over the notice verifies with that merchant's key
     normalize(parsed)     the notice as Élan's own event: { eventId, eventType: payment.succeeded | payment.failed | unsupported, trackingNumber,
                           providerTransactionId, amount, currency, paymentMethod, reason } or { ignored } (a payment still pending)

   What each seal covers (checked against the providers' documents on 26 Nov 2026; to be confirmed with real traffic of each merchant before a
   channel is verified, which is what the test-notice gate in the database is for):
     Paymob   HMAC-SHA512 over twenty fixed fields. The merchant's own order reference (order.merchant_order_id, where Élan's tracking number
              travels) is NOT one of them, so the seal alone cannot bind a payment to an order: that binding is checked later against the
              merchant's own second notice (stage 3) and by the uniqueness of the provider transaction id.
     Kashier  HMAC-SHA256 over the fields the notice itself lists in data.signatureKeys. A list chosen by the sender could leave out the fields we
              rely on, so a notice whose list does not cover the reference, amount, currency, status and transaction id is refused. */

const crypto = require('node:crypto');
const { safeEqual } = require('./secure');

const TRACKING = /^[A-Za-z0-9._-]{1,64}$/;

function text(value) {
  return value == null ? '' : String(value).trim();
}

function hmacHex(algorithm, key, message) {
  return crypto.createHmac(algorithm, key).update(message, 'utf8').digest('hex');
}

function sameHex(provided, expected) {
  const a = text(provided).toLowerCase();
  return /^[0-9a-f]{32,}$/.test(a) && safeEqual(a, expected);
}

/* Whole piastres (an integer) to a two-decimal pound amount, without floating point. */
function centsToAmount(value) {
  const digits = text(value);
  if (!/^\d{1,11}$/.test(digits)) return null;
  const n = Number(digits);
  return `${Math.floor(n / 100)}.${String(n % 100).padStart(2, '0')}`;
}

/* A decimal amount (number or string) to a two-decimal string; anything with more than two real decimals, a sign or an exponent is null. */
function decimalAmount(value) {
  const raw = typeof value === 'number' && Number.isFinite(value) ? String(value) : text(value);
  const m = /^(\d{1,9})(?:\.(\d{1,9}))?$/.exec(raw);
  if (!m) return null;
  const fraction = m[2] || '';
  if (/[1-9]/.test(fraction.slice(2))) return null;
  return `${m[1]}.${fraction.slice(0, 2).padEnd(2, '0')}`;
}

function pick(object, path) {
  return path.split('.').reduce((node, key) => (node == null ? undefined : node[key]), object);
}

function reasonText(value) {
  const raw = value && typeof value === 'object' ? (value.en || value.ar || '') : value;
  return text(raw).replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 300);
}

/* ---------------------------------------------------------------- Paymob ---------------------------------------------------------------- */

// The fields of a Paymob transaction callback, in the order the seal concatenates them (lexicographic by name), as Paymob's documents list them.
const PAYMOB_SEAL_FIELDS = ['amount_cents', 'created_at', 'currency', 'error_occured', 'has_parent_transaction', 'id', 'integration_id', 'is_3d_secure', 'is_auth',
  'is_capture', 'is_refunded', 'is_standalone_payment', 'is_voided', 'order.id', 'owner', 'pending', 'source_data.pan', 'source_data.sub_type', 'source_data.type', 'success'];

function paymobSealString(obj) {
  return PAYMOB_SEAL_FIELDS.map((path) => text(pick(obj, path))).join('');
}

function queryValue(req, name) {
  const query = (req && req.query) || {};
  const value = query[name];
  return text(Array.isArray(value) ? value[0] : value);
}

const paymob = {
  name: 'paymob',
  parse(req) {
    const body = req.body;
    if (!body || body.type !== 'TRANSACTION' || !body.obj || typeof body.obj !== 'object' || Array.isArray(body.obj)) return { ignored: 'not_a_transaction' };
    const reference = text(pick(body.obj, 'order.merchant_order_id'));
    return { obj: body.obj, reference: TRACKING.test(reference) ? reference : '' };
  },
  verify(req, parsed, key) {
    if (typeof key !== 'string' || !key) return false;
    return sameHex(queryValue(req, 'hmac'), hmacHex('sha512', key, paymobSealString(parsed.obj)));
  },
  normalize(parsed) {
    const obj = parsed.obj;
    const txn = text(obj.id);
    if (!txn || txn.length > 160) return { ignored: 'no_transaction_id' };
    if (obj.pending === true) return { ignored: 'pending' };
    let eventType = 'unsupported';
    let reason = '';
    if (obj.is_refunded === true || obj.is_voided === true || (obj.is_auth === true && obj.is_capture !== true)) eventType = 'unsupported';
    else if (obj.success === true) eventType = 'payment.succeeded';
    else if (obj.success === false) { eventType = 'payment.failed'; reason = reasonText(pick(obj, 'data.message')); }
    const kind = eventType === 'payment.succeeded' ? 'succeeded' : eventType === 'payment.failed' ? 'failed' : 'unsupported';
    return {
      eventId: `paymob:${txn}:${kind}`,
      eventType,
      trackingNumber: parsed.reference,
      providerTransactionId: txn,
      amount: centsToAmount(obj.amount_cents),
      currency: text(obj.currency).toUpperCase() || 'EGP',
      paymentMethod: text(pick(obj, 'source_data.type')).toLowerCase() === 'card' ? 'card' : 'other',
      reason
    };
  }
};

/* ---------------------------------------------------------------- Kashier ---------------------------------------------------------------- */

const KASHIER_REQUIRED_KEYS = ['merchantOrderId', 'amount', 'currency', 'status', 'transactionId'];
const KASHIER_KEY_NAME = /^[A-Za-z0-9_.]{1,80}$/;

function kashierSealString(data, signatureKeys) {
  const parts = [];
  for (const key of [...signatureKeys].sort()) {
    const value = data[key];
    if (value !== null && typeof value === 'object') return null;
    parts.push(`${key}=${encodeURIComponent(text(value))}`);
  }
  return parts.join('&');
}

const kashier = {
  name: 'kashier',
  parse(req) {
    const body = req.body;
    if (!body || !body.data || typeof body.data !== 'object' || Array.isArray(body.data)) return { ignored: 'not_a_notice' };
    const reference = text(body.data.merchantOrderId);
    return { event: text(body.event).toLowerCase(), data: body.data, reference: TRACKING.test(reference) ? reference : '' };
  },
  verify(req, parsed, key) {
    if (typeof key !== 'string' || !key) return false;
    const keys = parsed.data.signatureKeys;
    if (!Array.isArray(keys) || keys.length === 0 || keys.length > 60 || !keys.every((k) => typeof k === 'string' && KASHIER_KEY_NAME.test(k))) return false;
    if (!KASHIER_REQUIRED_KEYS.every((k) => keys.includes(k))) return false;
    const sealed = kashierSealString(parsed.data, keys);
    if (sealed == null) return false;
    const header = req.headers && req.headers['x-kashier-signature'];
    return sameHex(Array.isArray(header) ? header[0] : header, hmacHex('sha256', key, sealed));
  },
  normalize(parsed) {
    const data = parsed.data;
    const txn = text(data.transactionId);
    if (!txn || txn.length > 160) return { ignored: 'no_transaction_id' };
    const status = text(data.status).toUpperCase();
    if (status === 'PENDING') return { ignored: 'pending' };
    let eventType = 'unsupported';
    let reason = '';
    if (parsed.event === 'pay' && status === 'SUCCESS') eventType = 'payment.succeeded';
    else if (parsed.event === 'pay' && (status === 'FAILURE' || status === 'FAILED')) { eventType = 'payment.failed'; reason = reasonText(data.transactionResponseMessage); }
    const kind = eventType === 'payment.succeeded' ? 'succeeded' : eventType === 'payment.failed' ? 'failed' : 'unsupported';
    return {
      eventId: `kashier:${txn}:${kind}`,
      eventType,
      trackingNumber: parsed.reference,
      providerTransactionId: txn,
      amount: decimalAmount(data.amount),
      currency: text(data.currency).toUpperCase() || 'EGP',
      paymentMethod: text(data.method).toLowerCase() === 'card' ? 'card' : 'other',
      reason
    };
  }
};

const PROVIDERS = { paymob, kashier };

module.exports = { PROVIDERS, paymob, kashier, centsToAmount, decimalAmount, paymobSealString, kashierSealString, hmacHex, PAYMOB_SEAL_FIELDS, KASHIER_REQUIRED_KEYS };
