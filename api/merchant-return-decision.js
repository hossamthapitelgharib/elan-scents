'use strict';
const { runMerchantAction } = require('../lib/merchant-adapter');

/* POST /api/merchant-return-decision — the merchant's signed notice about a customer's return request (the request itself reaches it as the
   signed event `return_request` on its order endpoint). The merchant decides by its own return policy and tells us:
     decision: 'accept'    it accepts the request (the commission is not touched yet)
               'reject'    it refuses; a reason is required and is told to the customer, by mail and in the app
               'complete'  the return is done; the returned products' commission is deducted from the claim (a request that finishes after
                           the claim was issued changes nothing and the platform admin is told)
   Repeating a notice (same event id, or the same decision again) changes nothing. Body: { trackingNumber, returnNumber, decision, reason? }. */
module.exports = async function merchantReturnDecision(req, res) {
  return runMerchantAction(req, res, { rpc: 'merchant_return_decision', fields: ['trackingNumber', 'returnNumber', 'decision', 'reason'] });
};
