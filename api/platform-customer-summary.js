const { getContext, requireRoles } = require('./_auth');

function reply(res, status, body) {
  res.setHeader('Cache-Control', 'no-store');
  res.status(status).setHeader('Content-Type', 'application/json').json(body);
}
function totalFrom(response) {
  const value = response.headers.get('content-range') || '';
  const match = value.match(/\/(\d+)$/);
  return match ? Number(match[1]) : null;
}

module.exports = async function platformCustomerSummary(req, res) {
  if (req.method !== 'GET') return reply(res, 405, { ok: false, error: 'method_not_allowed' });
  try {
    const context = requireRoles(await getContext(req), ['platform_admin']);
    if (context.error) return reply(res, context.status, { ok: false, error: context.error });
    const headers = { apikey: context.serviceRoleKey, Authorization: `Bearer ${context.serviceRoleKey}`, Prefer: 'count=exact', Range: '0-0' };
    const base = `${context.supabaseUrl}/rest/v1/`;
    const profiles = new URLSearchParams({ select: 'id', role: 'eq.customer', limit: '1' });
    const visitors = new URLSearchParams({ select: 'id', status: 'eq.guest', identity_version: 'eq.2', limit: '1' });
    /* The deleted-accounts counter lives in the database (a customer number is never reused; the panel shows how many were given up). It is a nice-to-have:
       if the read fails the other two numbers still show and the card shows a dash. */
    const rpcHeaders = { apikey: context.serviceRoleKey, Authorization: `Bearer ${context.serviceRoleKey}`, 'Content-Type': 'application/json' };
    const [profileResponse, visitorResponse, numbersResponse] = await Promise.all([
      fetch(`${base}profiles?${profiles}`, { headers }),
      fetch(`${base}guest_visitors?${visitors}`, { headers }),
      fetch(`${base}rpc/platform_customer_numbers`, { method: 'POST', headers: rpcHeaders, body: '{}' }).catch(() => null)
    ]);
    if (!profileResponse.ok || !visitorResponse.ok) return reply(res, 502, { ok: false, error: 'customer_summary_unavailable' });
    const registered = totalFrom(profileResponse), visitorsCount = totalFrom(visitorResponse);
    if (registered === null || visitorsCount === null) return reply(res, 502, { ok: false, error: 'customer_summary_unavailable' });
    let deletedAccounts = null;
    if (numbersResponse && numbersResponse.ok) {
      const numbers = await numbersResponse.json().catch(() => null);
      const deleted = numbers && Number(numbers.deleted);
      if (Number.isInteger(deleted) && deleted >= 0) deletedAccounts = deleted;
    }
    return reply(res, 200, { ok: true, counts: { registered, visitors: visitorsCount, deletedAccounts } });
  } catch (_) {
    return reply(res, 502, { ok: false, error: 'customer_summary_unavailable' });
  }
};
