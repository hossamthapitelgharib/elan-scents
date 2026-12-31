'use strict';
/* The two service e-mails the shop sends from its own mailbox (api/customer-mail.js). Each returns { subject, text, html }.
   The wording is the owner's (2 Nov 2026). Everything that came from a customer (name, address) is escaped in the HTML. */

const BRAND = 'Élan Scents';
const escape = (value) => String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function page(heading, paragraphs, note) {
  const body = paragraphs.map((p) => `<p style="margin:0 0 14px;font-size:15px;">${p}</p>`).join('\n');
  return `<!doctype html>
<html lang="ar" dir="rtl">
<body style="margin:0;padding:0;background:#f6f1e7;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f6f1e7;">
<tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#ffffff;border-top:4px solid #c8962a;border-radius:12px;">
<tr><td dir="rtl" style="padding:28px 24px;font-family:'IBM Plex Sans Arabic',Tahoma,Arial,sans-serif;color:#1a1a1a;text-align:right;line-height:1.8;">
<div style="font-size:13px;letter-spacing:1px;color:#8a6a1b;">${BRAND}</div>
<h1 style="font-size:20px;margin:8px 0 12px;">${heading}</h1>
${body}
<p style="margin:18px 0 0;font-size:12px;color:#555555;">${note}</p>
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}

const AUTOMATIC = 'هذه رسالة تلقائية من حسابك في متجر Élan Scents.';

/* A moment as the shop owner reads it: Cairo time (the clock changes with Egypt's summer time by itself), Arabic words, ordinary digits. */
function cairoTime(value) {
  const date = new Date(value);
  if (!value || Number.isNaN(date.getTime())) return '—';
  try {
    return new Intl.DateTimeFormat('ar-EG-u-nu-latn', { dateStyle: 'full', timeStyle: 'short', timeZone: 'Africa/Cairo' }).format(date) + ' (توقيت القاهرة)';
  } catch (_) {
    return date.toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
  }
}

/* Once, when the customer's account is created (its e-mail confirmed). */
function welcome() {
  const line = 'أهلًا ومرحبًا بك ونتمنى لك رحلة تسويقية ممتعة.';
  return {
    subject: `أهلًا بك في ${BRAND}`,
    text: `${line}\n\n${BRAND}\n${AUTOMATIC}`,
    html: page('أهلًا ومرحبًا بك', [line], AUTOMATIC)
  };
}

/* To the platform's own mailbox when a customer's account is confirmed. createdAt and confirmedAt are the account's own timestamps. */
function registeredNotice({ name, email, createdAt, confirmedAt }) {
  const who = String(name || '').trim().slice(0, 120);
  const address = String(email || '').trim().slice(0, 254);
  const created = cairoTime(createdAt);
  const confirmed = cairoTime(confirmedAt);
  const note = 'إشعار تلقائي من لوحة المنصة.';
  return {
    subject: `عميل جديد: ${(who || address).slice(0, 80)}`,
    text: `تم تسجيل عميل جديد بنجاح.\nالاسم: ${who || '—'}\nالبريد: ${address}\nتاريخ ووقت التسجيل: ${created}\nتاريخ ووقت تأكيد البريد: ${confirmed}\n\n${note}`,
    html: page('تم تسجيل عميل جديد بنجاح', [
      `الاسم: <b>${escape(who || '—')}</b>`,
      `البريد: <b dir="ltr">${escape(address)}</b>`,
      `تاريخ ووقت التسجيل: <b>${escape(created)}</b>`,
      `تاريخ ووقت تأكيد البريد: <b>${escape(confirmed)}</b>`
    ], note)
  };
}

/* What each kind of discrepancy says, in the words the admin panel uses for it (admin-payments.js KIND: tests/discrepancy-alerts.test.js keeps the two lists equal).
   A kind that is not here is called by its general name, so a new kind never breaks a mail. */
const DISCREPANCY_KINDS = {
  payment_after_cancel: 'وصل تأكيد دفع بعد أن أُلغي الطلب',
  payment_without_approval: 'وصل تأكيد دفع لطلب لم يوافق عليه المتجر',
  payment_after_cod: 'وصل تأكيد دفع إلكتروني لطلب اختار عميله الدفع عند الاستلام',
  cod_after_payment: 'أبلغ المتجر بالدفع عند الاستلام لطلب مدفوع إلكترونيًا',
  cod_after_cancel: 'أبلغ المتجر بالدفع عند الاستلام لطلب أُلغي',
  double_payment: 'وصل تأكيد دفع ثانٍ لطلب مدفوع',
  payment_currency: 'وصل تأكيد دفع بعملة غير الجنيه',
  carrier_after_cancel: 'أبلغت شركة الشحن عن شحنة طلب أُلغي أو لم يوافق عليه المتجر',
  carrier_unpaid: 'أبلغت شركة الشحن عن شحنة طلب لم يُدفع ولم يُختر له الدفع عند الاستلام',
  carrier_waybill_conflict: 'بوليصة شركة الشحن تخالف البوليصة المسجّلة لشحنة الطلب',
  cod_amount_missing: 'سُلّم طلب الدفع عند الاستلام ولم ترسل شركة الشحن المبلغ المحصَّل',
  cod_amount_mismatch: 'المبلغ الذي حصّلته شركة الشحن يخالف مبلغ الطلب',
  delivery_unconfirmed: 'قالت شركة الشحن «سُلّم» بلا علامة إثبات التسليم، فلم يُثبَّت بيع',
  notice_mismatch: 'إشعار المتجر الثاني لا يطابق إشعار المنصة (المنتجات أو الكميات أو المبلغ أو بيانات العميل أو الشحنة)',
  merchant_numbers_missing: 'إشعار المتجر الثاني ينقصه رقم الطلب أو رقم الفاتورة، أو يخالف رقمًا سُجّل قبله',
  notice_missing: 'انتهت مهلة إشعار المتجر الثاني ولم يصل',
  payment_amount_mismatch: 'المبلغ الذي أكّده مزود الدفع أقل من سعر المنتجات',
  other: 'حالة اختلاف'
};
const DIGEST_LISTED = 20;

/* To the platform's own mailbox: ONE mail for the discrepancy cases that came due together (supabase/migrations/20261208123427_stage3_discrepancy_alerts.sql;
   lib/discrepancy-alerts.js). Each case is open until the platform finds evidence in its own records, so the mail repeats every 30 minutes for every case that is
   still open. cases: [{ trackingNumber, storeName, kind, openedAt, alertNo, first }]; link: the admin panel's address for the cases. Everything that came from a
   store or an order is escaped in the HTML. */
function discrepancyDigest(cases, { link } = {}) {
  const all = Array.isArray(cases) ? cases : [];
  const listed = all.slice(0, DIGEST_LISTED);
  const more = all.length - listed.length;
  const allNew = all.length > 0 && all.every((c) => c && c.first);
  const sentence = (c) => DISCREPANCY_KINDS[c && c.kind] || DISCREPANCY_KINDS.other;
  const round = (c) => (c && c.first ? 'أول تنبيه' : `التنبيه رقم ${Number(c && c.alertNo) || ''}`.trim());
  const tracking = (c) => String((c && c.trackingNumber) || '—').slice(0, 80);
  const store = (c) => String((c && c.storeName) || '—').slice(0, 120);
  const subject = all.length === 1
    ? `${allNew ? 'حالة اختلاف جديدة' : 'تذكير: حالة اختلاف ما زالت مفتوحة'}: ${tracking(all[0])}`
    : `${allNew ? 'حالات اختلاف جديدة' : 'تذكير: حالات اختلاف ما زالت مفتوحة'}: ${all.length}`;
  const intro = 'حالات اختلاف لم تُغلق بعد. لا تُغلق الحالة إلا بدليل تجده المنصة في سجلاتها (وليس بقول أحد)، وتصلك هذه الرسالة كل 30 دقيقة ما دامت مفتوحة.';
  const where = 'تُفتح الحالات من صفحة «قنوات الدفع والشحن» ← «الاختلافات» في لوحة المنصة.';
  const note = 'إشعار تلقائي من لوحة المنصة.';
  const lines = listed.map((c) => `${tracking(c)} | ${store(c)} | ${sentence(c)} | فُتحت ${cairoTime(c && c.openedAt)} | ${round(c)}`);
  const text = [intro, '', ...lines, ...(more > 0 ? [`و${more} حالة أخرى مفتوحة.`] : []), '', where, ...(link ? [link] : []), '', note].join('\n');
  const rows = listed.map((c) => `<b dir="ltr">${escape(tracking(c))}</b> — ${escape(store(c))}<br>${escape(sentence(c))}<br><span style="font-size:13px;color:#555555;">فُتحت ${escape(cairoTime(c && c.openedAt))} · ${escape(round(c))}</span>`);
  const paragraphs = [escape(intro), ...rows, ...(more > 0 ? [`و${more} حالة أخرى مفتوحة.`] : []), escape(where)];
  if (link) paragraphs.push(`<a href="${escape(link)}" style="color:#8a6a1b;">فتح الاختلافات في لوحة المنصة</a>`);
  return { subject, text, html: page(all.length === 1 ? 'حالة اختلاف مفتوحة' : `${all.length} حالات اختلاف مفتوحة`, paragraphs, note) };
}

/* The customer's mail when the store refused a return request: the return number, the order's tracking number, the store's reason as the store wrote it and,
   for a request on chosen products, their numbers. Nothing else is said and nothing is promised. */
function returnRejected({ returnNumber, trackingNumber, storeName, reason, lines } = {}) {
  const store = String(storeName || 'المتجر').slice(0, 120);
  const why = String(reason || '').slice(0, 500);
  const number = String(returnNumber || '').slice(0, 80);
  const tracking = String(trackingNumber || '').slice(0, 80);
  const listed = (Array.isArray(lines) ? lines : []).slice(0, 30).map((l) => ({
    no: String((l && l.platformOrderNumber) || '').slice(0, 100), name: String((l && l.productName) || '').slice(0, 160),
    size: l && l.sizeLabel ? String(l.sizeLabel).slice(0, 40) : '', quantity: Number(l && l.quantity) || 0
  }));
  const intro = `نأسف لإبلاغك أن ${store} لم يقبل طلب الارتجاع رقم ${number} للطلب رقم ${tracking}.`;
  const reasonLine = `سبب الرفض كما أبلغنا به المتجر: ${why}`;
  const note = 'هذه رسالة تلقائية من حسابك في متجر Élan Scents، وتجد الإشعار نفسه في حسابك.';
  const itemText = (l) => `${l.no} — ${l.name}${l.size ? ` (${l.size})` : ''} × ${l.quantity}`;
  const text = [intro, reasonLine, ...(listed.length ? ['', 'المنتجات في طلب الارتجاع:', ...listed.map(itemText)] : []), '', BRAND, note].join('\n');
  const paragraphs = [
    `نأسف لإبلاغك أن ${escape(store)} لم يقبل طلب الارتجاع رقم <b dir="ltr">${escape(number)}</b> للطلب رقم <b dir="ltr">${escape(tracking)}</b>.`,
    `سبب الرفض كما أبلغنا به المتجر: ${escape(why)}`
  ];
  if (listed.length) paragraphs.push(`المنتجات في طلب الارتجاع:<br>${listed.map((l) => `<span dir="ltr">${escape(l.no)}</span> — ${escape(l.name)}${l.size ? ` (${escape(l.size)})` : ''} × ${l.quantity}`).join('<br>')}`);
  return { subject: `رُفض طلب الارتجاع ${number}`, text, html: page('رُفض طلب الارتجاع', paragraphs, note) };
}

/* The customer's mail when the store ACCEPTED a return request (or completed it at once): the return number, the order's tracking number and, for a request on
   chosen products, their numbers. It says only what happened (the store accepted) and that the platform will tell the customer when the store completes the return;
   it promises no refund, no amount and no date. */
function returnAccepted({ returnNumber, trackingNumber, storeName, lines } = {}) {
  const store = String(storeName || 'المتجر').slice(0, 120);
  const number = String(returnNumber || '').slice(0, 80);
  const tracking = String(trackingNumber || '').slice(0, 80);
  const listed = (Array.isArray(lines) ? lines : []).slice(0, 30).map((l) => ({
    no: String((l && l.platformOrderNumber) || '').slice(0, 100), name: String((l && l.productName) || '').slice(0, 160),
    size: l && l.sizeLabel ? String(l.sizeLabel).slice(0, 40) : '', quantity: Number(l && l.quantity) || 0
  }));
  const intro = `يسعدنا إبلاغك أن ${store} قبل طلب الارتجاع رقم ${number} للطلب رقم ${tracking}.`;
  const next = 'سنبلغك في حسابك فور أن يُتمّ المتجر عملية الارتجاع.';
  const note = 'هذه رسالة تلقائية من حسابك في متجر Élan Scents، وتجد الإشعار نفسه في حسابك.';
  const itemText = (l) => `${l.no} — ${l.name}${l.size ? ` (${l.size})` : ''} × ${l.quantity}`;
  const text = [intro, next, ...(listed.length ? ['', 'المنتجات في طلب الارتجاع:', ...listed.map(itemText)] : []), '', BRAND, note].join('\n');
  const paragraphs = [
    `يسعدنا إبلاغك أن ${escape(store)} قبل طلب الارتجاع رقم <b dir="ltr">${escape(number)}</b> للطلب رقم <b dir="ltr">${escape(tracking)}</b>.`,
    escape(next)
  ];
  if (listed.length) paragraphs.push(`المنتجات في طلب الارتجاع:<br>${listed.map((l) => `<span dir="ltr">${escape(l.no)}</span> — ${escape(l.name)}${l.size ? ` (${escape(l.size)})` : ''} × ${l.quantity}`).join('<br>')}`);
  return { subject: `قُبل طلب الارتجاع ${number}`, text, html: page('قُبل طلب الارتجاع', paragraphs, note) };
}

module.exports = { welcome, registeredNotice, cairoTime, discrepancyDigest, DISCREPANCY_KINDS, returnRejected, returnAccepted };
