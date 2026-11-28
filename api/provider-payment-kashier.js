'use strict';
const { handleProviderNotice } = require('../lib/provider-notice');
const { PROVIDERS } = require('../lib/payment-channels');

/* POST /api/provider-payment-kashier — Kashier's payment notice for an order of a merchant that uses Kashier and gave Élan its Kashier Payment API key
   (the merchant adds this address as a webhook of its Kashier account and passes Élan's tracking number as the merchant order id).
   Not a merchant call: the proof is Kashier's own seal, verified against the merchant's key. See lib/provider-notice.js. */
module.exports = function providerPaymentKashier(req, res) {
  return handleProviderNotice(req, res, PROVIDERS.kashier);
};
