'use strict';

/* The two mails a return request sends to the customer (the owner's words: «المنصة تفيد العميل على الايميل والاشعارات» for a refusal, and «يتم إفادة العميل بقبول التاجر
   الارتجاع» for an acceptance). The database writes the in-app notification at the moment the store's answer arrives (merchant_return_decision); this module sends the mail:
   it claims the answers that are not mailed yet (claim_return_rejection_mails with the store's reason, claim_return_acceptance_mails for an acceptance or a completion that came
   without one), sends one mail each from the shop's own mailbox, and tells the database (note_return_rejection_mail / note_return_acceptance_mail) only when the mail really left.
   A mail that fails is tried again ten minutes later, six times at most. There is no mail for the request itself and none for a completion that follows an acceptance
   (the notification in the app says it). Without SMTP settings nothing is claimed and nothing breaks. */

const smtp = require('./smtp');
const templates = require('./mail-templates');

const CLAIM_LIMIT = 10;

function mailConfig(env) {
  const user = String(env.SMTP_USER || '').trim();
  // Google shows an app password in four groups; the spaces are not part of it.
  const pass = String(env.SMTP_PASSWORD || '').replace(/\s+/g, '');
  if (!user || !pass) return null;
  return { user, pass, host: String(env.SMTP_HOST || 'smtp.gmail.com').trim(), port: Number(env.SMTP_PORT) || 465, fromName: String(env.MAIL_FROM_NAME || 'Élan Scents').trim() };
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

/* One round of one kind of mail. Returns { claimed, mailed, mailFailed }. Throws only when the database claim itself fails (the Cron's caller catches that). */
async function runMails(context, options, kind) {
  const summary = { claimed: 0, mailed: 0, mailFailed: 0 };
  if (!context) return summary;
  const fetchImpl = options.fetchImpl || fetch;
  const env = options.env || process.env;
  const config = mailConfig(env);
  if (!config) return summary;
  const jobs = await rpc(context, kind.claim, { p_limit: options.mailLimit || CLAIM_LIMIT }, fetchImpl);
  if (!Array.isArray(jobs) || !jobs.length) return summary;
  summary.claimed = jobs.length;
  for (const job of jobs) {
    if (!smtp.validAddress(String(job.email || '').trim())) { summary.mailFailed += 1; continue; }
    try {
      await (options.sendMail || smtp.sendMail)({
        host: config.host, port: config.port, user: config.user, pass: config.pass,
        from: { name: config.fromName, address: config.user }, to: String(job.email).trim(), ...kind.template(job)
      });
    } catch (error) {
      console.error(kind.label + ' mail failed', error && error.code ? error.code : 'error');
      summary.mailFailed += 1;
      continue;
    }
    summary.mailed += 1;
    try { await rpc(context, kind.note, { p_return_id: job.returnId, p_sent: true }, fetchImpl); }
    catch (error) { console.error(kind.label + ' mail report failed', error && error.message); }
  }
  return summary;
}

const REJECTION = { claim: 'claim_return_rejection_mails', note: 'note_return_rejection_mail', label: 'return rejection', template: (job) => templates.returnRejected(job) };
const ACCEPTANCE = { claim: 'claim_return_acceptance_mails', note: 'note_return_acceptance_mail', label: 'return acceptance', template: (job) => templates.returnAccepted(job) };

const runReturnRejectionMails = (context, options = {}) => runMails(context, options, REJECTION);
const runReturnAcceptanceMails = (context, options = {}) => runMails(context, options, ACCEPTANCE);

module.exports = { CLAIM_LIMIT, mailConfig, runReturnRejectionMails, runReturnAcceptanceMails };
