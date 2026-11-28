'use strict';
const { handleProviderNotice } = require('../lib/provider-notice');
const { PROVIDERS } = require('../lib/payment-channels');

/* POST /api/provider-payment-paymob — Paymob's transaction notice for an order of a merchant that uses Paymob and gave Élan its Paymob HMAC secret
   (the merchant sets this address as the notification URL of its Paymob payments and passes Élan's tracking number as the merchant order id).
   Not a merchant call: the proof is Paymob's own seal, verified against the merchant's key. See lib/provider-notice.js. */
module.exports = function providerPaymentPaymob(req, res) {
  return handleProviderNotice(req, res, PROVIDERS.paymob);
};
