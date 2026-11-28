'use strict';
const { runMerchantAction } = require('../lib/merchant-adapter');

/* POST /api/merchant-cod-selection — the merchant's signed report that the customer chose to pay on delivery in the merchant's own window.
   It is a choice, not money: nothing is collected until the carrier delivers and reports the amount it collected. The platform records the
   choice for the order of ITS OWN store when it is waiting for payment; anything else (a card payment already confirmed, a cancelled order)
   is kept as a discrepancy for the platform admin and changes nothing.
   Body: { trackingNumber, total?, currency?: 'EGP', occurredAt? }. The merchant's own total (with the shipping it set) is the only amount it can state. */
module.exports = async function merchantCodSelection(req, res) {
  return runMerchantAction(req, res, { rpc: 'record_cod_selection', fields: ['trackingNumber', 'total', 'currency', 'occurredAt'] });
};
