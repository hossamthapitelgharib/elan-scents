'use strict';
const { handleCarrierNotice } = require('../lib/carrier-notice');
const { CARRIERS } = require('../lib/carriers');

/* POST /api/carrier-notice-bosta — Bosta's delivery notice for a shipment of a merchant that uses Bosta and set this address as its webhook
   (the merchant puts Élan's tracking number in the delivery's businessReference and the secret Élan generated for its channel in the webhook's
   Authorization key). Not a merchant call: Bosta signs nothing, so the proof of the sender is that secret. See lib/carrier-notice.js and lib/carriers.js. */
module.exports = function carrierNoticeBosta(req, res) {
  return handleCarrierNotice(req, res, CARRIERS.bosta);
};
