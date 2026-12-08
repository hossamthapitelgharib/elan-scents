'use strict';

/* Stage 3 (d) of docs/purchase-flow-correction-plan.ar.md (step 9 of docs/purchase-flow-final.ar.md): a discrepancy nobody has closed keeps calling for attention.

   The database owns the rules (supabase/migrations/20261208123427_stage3_discrepancy_alerts.sql): every 30 minutes each OPEN case is alerted again, and
   claim_discrepancy_alerts() — called by the Worker's Cron every minute — records the round, writes the reminder message into the admin panel (the panel chimes
   for it) and hands back the cases that came due. This module only does the mail: ONE mail for the cases of that call (so a morning with five open cases is
   one mail, not five), sent from the shop's own mailbox to PLATFORM_NOTIFY_EMAIL (api/customer-mail.js uses the same settings), and it tells the database
   (note_discrepancy_alert_email) only when the mail really left. A mail that fails is only logged: the next round of each case (30 minutes later) brings it again,
   and the panel message has already been written either way. Without SMTP settings or a platform address nothing is mailed and nothing breaks. */

const smtp = require('./smtp');
const templates = require('./mail-templates');
const { DEFAULT_SITE_ORIGIN } = require('./site-origin');

const CLAIM_LIMIT = 100;

function mailConfig(env) {
  const user = String(env.SMTP_USER || '').trim();
  // Google shows an app password in four groups; the spaces are not part of it.
  const pass = String(env.SMTP_PASSWORD || '').replace(/\s+/g, '');
  const platformEmail = String(env.PLATFORM_NOTIFY_EMAIL || '').trim();
  if (!user || !pass || !smtp.validAddress(platformEmail)) return null;
  return {
    user, pass, platformEmail,
    host: String(env.SMTP_HOST || 'smtp.gmail.com').trim(),
    port: Number(env.SMTP_PORT) || 465,
    fromName: String(env.MAIL_FROM_NAME || 'Élan Scents').trim()
  };
}

async function rpc(context, name, body, fetchImpl) {
  const response = await fetchImpl(`${context.supabaseUrl}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: { apikey: context.serviceRoleKey, Authorization: `Bearer ${context.serviceRoleKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`rpc ${name} failed (${response.status}) ${text.slice(0, 200)}`);
  }
  return response.json().catch(() => null);
}

/* One round. Returns { claimed, mailed, mailFailed } (cases). Throws only when the database claim itself fails (the Cron's caller catches that). */
async function runDiscrepancyAlerts(context, options = {}) {
  const summary = { claimed: 0, mailed: 0, mailFailed: 0 };
  if (!context) return summary;
  const fetchImpl = options.fetchImpl || fetch;
  const env = options.env || process.env;
  const cases = await rpc(context, 'claim_discrepancy_alerts', { p_limit: options.limit || CLAIM_LIMIT }, fetchImpl);
  if (!Array.isArray(cases) || !cases.length) return summary;
  summary.claimed = cases.length;

  const config = mailConfig(env);
  if (!config) return summary;
  const origin = String(options.siteOrigin || env.ELAN_STORE_ORIGIN || DEFAULT_SITE_ORIGIN).replace(/\/+$/, '');
  const mail = templates.discrepancyDigest(cases, { link: `${origin}/platform-dashboard.html#payments` });
  try {
    await (options.sendMail || smtp.sendMail)({
      host: config.host, port: config.port, user: config.user, pass: config.pass,
      from: { name: config.fromName, address: config.user }, to: config.platformEmail, ...mail
    });
  } catch (error) {
    console.error('discrepancy alert mail failed', error && error.code ? error.code : 'error');
    summary.mailFailed = cases.length;
    return summary;
  }
  summary.mailed = cases.length;
  try {
    await rpc(context, 'note_discrepancy_alert_email', { p_ids: cases.map((c) => c.discrepancyId) }, fetchImpl);
  } catch (error) {
    // The mail left; only the record of it is missing. Never send it again for this.
    console.error('discrepancy alert mail report failed', error && error.message);
  }
  return summary;
}

module.exports = { CLAIM_LIMIT, mailConfig, runDiscrepancyAlerts };
