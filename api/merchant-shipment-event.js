'use strict';
const { runMerchantAction } = require('../lib/merchant-adapter');

/* POST /api/merchant-shipment-event — the merchant's signed shipment event for an order of ITS OWN store (never before payment).
   Every accepted event is logged with its source and time and shown to the customer in «طلباتي».
   Since 30 Nov 2026 the merchant reports only what is its own: preparing, handed_to_carrier, delayed, cancelled. In transit, out for delivery,
   delivered and returned are the CARRIER's to report (its own notice to /api/carrier-notice-<carrier>, lib/carrier-notice.js), and a merchant that sends
   one gets 422 carrier_reports_this_status. A «delivered» is never proven by the merchant: only the carrier's notice with its proof-of-delivery flag
   proves a sale and starts the return window.
   Body: { trackingNumber, status: 'preparing'|'handed_to_carrier'|'delayed'|'cancelled', carrier?, trackingCode? (the waybill), note?,
   estimatedDeliveryAt?, occurredAt? }. */
module.exports = async function merchantShipmentEvent(req, res) {
  return runMerchantAction(req, res, { rpc: 'record_shipment_event', fields: ['trackingNumber', 'status', 'carrier', 'trackingCode', 'waybill', 'note', 'estimatedDeliveryAt', 'occurredAt'] });
};
