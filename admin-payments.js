/* «قنوات الدفع والشحن»: the page where the platform admin links each store's own payment provider and shipping company and reads what arrived through them.
   A channel is the provider (Paymob, Kashier) a store has contracted with, as it notifies Élan: the store hands over the key that proves a notice really came
   from its provider, the admin enters it here once, and the channel is switched on only after a signed test notice has arrived on it. The key goes in and never
   comes out: nothing on this page can show it, and the server never sends it. Below the channels: the latest notices that reached them, and the cases the
   platform could not match, which the admin closes only with evidence the database itself finds (see casesMarkup). Shipping channels work the same way with one difference: a carrier signs nothing, so the platform MAKES the secret
   the carrier will send in its webhook header and shows it here once (right after «سرّ جديد»), and only its hash is kept. Every text that came from the database goes through escP. The names stay inside this function so the page shares
   the admin panel's global scope without colliding with the other page scripts. */
const AdminPayments = (() => {
  const PAGE = 30;
  const PROVIDER_NAMES = { paymob: 'Paymob', kashier: 'Kashier' };
  const STATUS = {
    pending_test: { label: 'بانتظار إشعار تجريبي', tone: 'wait', hint: 'اطلب من المتجر إجراء عملية دفع تجريبية من لوحة مزوده، وحين يصل الإشعار فعّل القناة. إلى أن تُفعَّل لا يُسجَّل أي دفع.' },
    verified: { label: 'مفعّلة', tone: 'ok', hint: 'ما يصل من المزود بتوقيع صحيح يُسجَّل على الطلب كما أكّده المزود.' },
    disabled: { label: 'متوقفة', tone: 'bad', hint: 'لا تستقبل شيئًا. حفظ مفتاحها من جديد يعيدها بانتظار إشعار تجريبي.' }
  };
  const OUTCOME = {
    test_received: 'إشعار تجريبي (لم يُطبَّق)',
    unmatched_reference: 'مرجعه لا يطابق طلبًا',
    unsupported_kind: 'نوع لا يُعالَج',
    applied: 'سُجّل على الطلب',
    failed_recorded: 'رفض المزود العملية',
    duplicate_payment: 'دفعة مكررة (لم تُطبَّق)',
    state_rejected: 'حالة الطلب لا تقبل الدفع',
    late_after_cancel: 'وصل بعد إلغاء الطلب',
    currency_mismatch: 'بعملة غير الجنيه'
  };
  const EVENT = { 'payment.succeeded': 'دفع ناجح', 'payment.failed': 'دفع مرفوض', unsupported: 'حدث آخر' };
  const CARRIER_NAMES = { bosta: 'Bosta' };
  const CARRIER_STATUS = {
    pending_test: { label: 'بانتظار إشعار من شركة الشحن', tone: 'wait', hint: 'سلّم السرّ للمتجر ليضعه في إعدادات الويب هوك لدى شركة الشحن، واطلب منه شحنة تجريبية. حين يصل أول إشعار فعّل القناة. إلى أن تُفعَّل لا يُطبَّق أي إشعار على أي طلب.' },
    verified: { label: 'مفعّلة', tone: 'ok', hint: 'ما تبلّغ به شركة الشحن عن شحنات إيلان يُسجَّل على الطلب بكلمات الناقل، والتسليم المؤكَّد منها هو الذي يُعتدّ به لاعتماد البيع. وهو بيّنة من حساب المتجر لدى الناقل لا توقيع مستقل منه.' },
    disabled: { label: 'متوقفة', tone: 'bad', hint: 'لا تستقبل شيئًا. إصدار سرّ جديد لها يعيدها بانتظار إشعار.' }
  };
  const CARRIER_OUTCOME = {
    test_received: 'إشعار تجريبي (لم يُطبَّق)',
    unmatched_reference: 'مرجعه يشبه مرجع إيلان ولا يطابق طلبًا',
    waybill_conflict: 'بوليصة مختلفة عن المسجّلة (لم يُطبَّق)',
    applied: 'سُجّل على الشحنة',
    ignored_out_of_order: 'حالة أقدم من الحالية (لم يُطبَّق)',
    state_rejected: 'حالة الطلب لا تقبله (حالة اختلاف)',
    logged_only: 'سُجّل فقط'
  };
  const SHIP = { handed_to_carrier: 'سُلّمت للناقل', in_transit: 'في الطريق', out_for_delivery: 'خرجت للتسليم', delivered: 'تم التسليم', delayed: 'متأخرة', returned: 'مرتجعة', cancelled: 'ملغاة' };
  const KIND = {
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
  /* What closes each kind of case: the type of evidence (the same table as the server's EVIDENCE_TYPES, which mirrors the database). A kind with no type has no rule yet:
     its evidence would be a provider's refund notice and none has been verified, so it stays open and no form is offered. */
  const EVIDENCE = {
    corrected_notice: 'إشعار ثانٍ من المتجر وصل بعد فتح الحالة وطابق إشعار المنصة',
    notice_arrived: 'وصول إشعار المتجر الثاني بعد فتح الحالة',
    numbers_completed: 'تسجيل رقم طلب المتجر ورقم فاتورته على الطلب',
    carrier_confirmed: 'إشعار جديد من شركة الشحن بعد فتح الحالة يؤكّد ما كان ناقصًا أو مخالفًا',
    carrier_returned: 'إشعار من شركة الشحن بإرجاع الشحنة أو إلغائها',
    payment_recorded: 'تسجيل دفع مؤكَّد للطلب'
  };
  const NO_RULE = 'لا تُغلق باليد: تبقى مفتوحة حتى يصل إشعار استرداد موثَّق من مزود الدفع، ولم يُربط هذا بعد.';
  const EVIDENCE_FIELD = {
    notificationId: 'رقم الإشعار', carrierNoticeId: 'رقم إشعار الناقل', waybill: 'البوليصة', deliveryVerifiedAt: 'وقت تأكيد التسليم', source: 'مصدر التأكيد',
    collected: 'المبلغ المحصَّل', paymentStatus: 'حالة الدفع', merchantOrderNumber: 'رقم طلب المتجر', merchantInvoiceNumber: 'رقم الفاتورة'
  };
  const REJECTED = {
    no_evidence_rule: 'لا قاعدة دليل لهذا النوع من الحالات بعد، فلا يُغلق.',
    wrong_evidence_type: 'هذا النوع من الحالات لا يُغلقه إلا الدليل الذي يظهر فوق النموذج.',
    no_evidence_found: 'لم تجد المنصة في سجلاتها دليلًا من هذا النوع لهذا الطلب وصل بعد فتح الحالة. لا يُقبل الإغلاق بالكلام.',
    not_closed: 'لم تُغلق الحالة.'
  };
  const ERRORS = {
    invalid_id: 'رقم الحالة غير صالح.',
    invalid_reason_type: 'نوع الدليل غير صالح.',
    invalid_treatment: 'اكتب ما عولج في الحالة (3 أحرف على الأقل).',
    invalid_note: 'اكتب شرحًا لا يقل عن 10 أحرف.',
    invalid_reference: 'اكتب مرجع الدليل (رقم أو رابط).',
    discrepancy_not_found: 'الحالة غير موجودة.',
    already_closed: 'هذه الحالة أُغلقت من قبل.',
    actor_required: 'تعذّر تحديد حسابك، سجّل الدخول من جديد.',
    discrepancy_close_failed: 'تعذّر تنفيذ الإغلاق، حاول مرة أخرى.',
    unsupported_provider: 'هذا المزود غير مدعوم حاليًا.',
    invalid_provider: 'اسم المزود غير صالح.',
    invalid_verification_key: 'مفتاح التحقق غير صالح (8 أحرف على الأقل).',
    verification_key_required: 'اكتب مفتاح التحقق عند ربط قناة جديدة.',
    invalid_store_id: 'اختر المتجر أولًا.',
    store_not_found: 'المتجر غير موجود.',
    channel_not_found: 'القناة غير موجودة أو متوقفة.',
    no_test_notice: 'لم يصل بعد إشعار تجريبي موقَّع على هذه القناة، فلا يمكن تفعيلها. اطلب من المتجر عملية تجريبية ثم حاول ثانية.',
    unsupported_carrier: 'شركة الشحن هذه غير مدعومة حاليًا.',
    invalid_carrier: 'اسم شركة الشحن غير صالح.',
    no_carrier_notice: 'لم يصل بعد أي إشعار من شركة الشحن على هذه القناة، فلا يمكن تفعيلها. اطلب من المتجر شحنة تجريبية ثم حاول ثانية.'
  };
  const state = { channels: [], log: [], stores: [], providers: Object.keys(PROVIDER_NAMES), noticeUrls: {}, carriers: Object.keys(CARRIER_NAMES), carrierChannels: [], carrierLog: [], carrierNoticeUrls: {}, cases: [], total: 0, hasMore: false, status: 'open', busy: false, storesLoaded: false };

  const label = (map, key) => (key ? map[key] || String(key) : '—');
  const providerName = key => label(PROVIDER_NAMES, key);
  const chip = (text, tone) => `<span class="chip chip-${escP(tone)}">${escP(text)}</span>`;
  const ltr = value => (value ? `<span dir="ltr">${escP(value)}</span>` : '—');
  function money(value, currency) {
    if (value === null || value === undefined) return '—';
    const unit = !currency || currency === 'EGP' ? 'ج.م' : String(currency);
    return `${Number(value).toLocaleString('ar-EG', { minimumFractionDigits: Number.isInteger(Number(value)) ? 0 : 2, maximumFractionDigits: 2 })} ${unit}`;
  }

  function explain(error) {
    const code = error && error.message;
    return Object.prototype.hasOwnProperty.call(ERRORS, code) ? ERRORS[code] : errorTextP(error, 'تعذر تنفيذ الطلب، حاول مرة أخرى.');
  }

  function showError(error) {
    const box = $('#paymentsError');
    if (!box) return;
    box.textContent = explain(error);
    box.hidden = false;
  }
  const clearError = () => { const box = $('#paymentsError'); if (box) box.hidden = true; };
  function say(text) { const box = $('#channelResult'); if (box) { box.textContent = text || ''; box.hidden = !text; } }

  async function request(url, options) {
    const response = await fetch(url, options);
    let data = null;
    try { data = await response.json(); } catch (_) { data = null; }
    if (!response.ok) { const error = new Error((data && data.error) || 'request_failed'); error.status = response.status; throw error; }
    return data || {};
  }
  const getJson = url => request(url, { headers: Portal.auth() });
  const sendJson = (url, method, body) => request(url, { method, headers: { ...Portal.auth(), 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  function noticeUrl(provider) {
    const path = state.noticeUrls[provider];
    return path ? `${location.origin}${path}` : '';
  }

  /* One channel: who, which provider, where it stands and what to do next. The key is not here and cannot be: the server never sends it. */
  function channelMarkup(channel) {
    const status = STATUS[channel.status] || STATUS.disabled;
    const url = noticeUrl(channel.provider);
    const actions = [];
    if (channel.status === 'pending_test') actions.push(`<button type="button" class="ghost" data-channel-action="verify" data-channel-id="${escP(channel.id)}">تفعيل القناة</button>`);
    if (channel.status !== 'disabled') actions.push(`<button type="button" class="ghost" data-channel-action="disable" data-channel-id="${escP(channel.id)}">إيقاف</button>`);
    actions.push(`<button type="button" class="ghost" data-channel-action="edit" data-store-id="${escP(channel.storeId)}" data-provider="${escP(channel.provider)}">تغيير المفتاح</button>`);
    return `<article class="channel-card" data-channel-card="${escP(channel.id)}">`
      + `<header><div><h3>${escP(channel.storeName || 'متجر غير معروف')}</h3><p>${escP(providerName(channel.provider))}</p></div>${chip(status.label, status.tone)}</header>`
      + `<p class="channel-hint">${escP(status.hint)}</p>`
      + `<dl class="channel-facts"><div><dt>فُعّلت</dt><dd>${escP(dateP(channel.verifiedAt))}</dd></div><div><dt>آخر إشعار وصل</dt><dd>${escP(dateP(channel.lastEventAt))}</dd></div>`
      + `<div><dt>العنوان الذي يُضبط عند المزود</dt><dd class="channel-url">${ltr(url)}</dd></div>`
      + `${channel.notes ? `<div><dt>ملاحظات</dt><dd>${escP(channel.notes)}</dd></div>` : ''}</dl>`
      + `<div class="channel-actions">${actions.join('')}</div></article>`;
  }

  function channelsMarkup(channels) {
    if (!channels.length) return '<p class="empty-state">لا توجد قنوات دفع بعد. اربط قناة المتجر الأول من النموذج أعلاه.</p>';
    return `<div class="channel-grid">${channels.map(channelMarkup).join('')}</div>`;
  }

  /* The latest notices that reached the channels, newest first. */
  function logMarkup(rows, channels) {
    if (!rows.length) return '<p class="empty-state">لم يصل أي إشعار من قنوات الدفع بعد.</p>';
    const byId = new Map(channels.map(channel => [channel.id, channel]));
    const body = rows.map(row => {
      const channel = byId.get(row.channelId);
      const store = channel && channel.storeName ? channel.storeName : '—';
      const tone = row.outcome === 'applied' ? 'ok' : (row.outcome === 'test_received' ? 'info' : 'wait');
      return `<tr><td>${escP(dateP(row.receivedAt))}</td><td>${escP(store)}<small> · ${escP(providerName(row.provider))}</small></td><td>${escP(label(EVENT, row.eventType))}</td>`
        + `<td>${ltr(row.trackingNumber)}</td><td>${escP(money(row.amount, row.currency))}</td><td>${chip(label(OUTCOME, row.outcome), tone)}</td></tr>`;
    }).join('');
    return `<div class="activity-table-wrap"><table class="activity-table"><thead><tr><th>الوقت</th><th>المتجر</th><th>الحدث</th><th>رقم التتبع</th><th>المبلغ</th><th>ما حدث له</th></tr></thead><tbody>${body}</tbody></table></div>`;
  }

  /* 'bosta-poll' is the platform's own reading of that carrier by the waybill (lib/shipment-tracker.js): its steps appear in the log below, it has no channel card. */
  const carrierName = key => (/-poll$/.test(String(key || '')) ? `${label(CARRIER_NAMES, String(key).replace(/-poll$/, ''))} (تتبّع الخادم)` : label(CARRIER_NAMES, key));
  function carrierNoticeUrl(carrier) {
    const path = state.carrierNoticeUrls[carrier];
    return path ? `${location.origin}${path}` : '';
  }

  /* One carrier channel. The secret is not here and cannot be: it is shown once, in the box above the list, right after it is made. */
  function carrierMarkup(channel) {
    const status = CARRIER_STATUS[channel.status] || CARRIER_STATUS.disabled;
    const url = carrierNoticeUrl(channel.carrier);
    const actions = [];
    if (channel.status === 'pending_test') actions.push(`<button type="button" class="ghost" data-carrier-action="verify" data-channel-id="${escP(channel.id)}">تفعيل القناة</button>`);
    if (channel.status !== 'disabled') actions.push(`<button type="button" class="ghost" data-carrier-action="disable" data-channel-id="${escP(channel.id)}">إيقاف</button>`);
    actions.push(`<button type="button" class="ghost" data-carrier-action="rotate" data-store-id="${escP(channel.storeId)}" data-carrier="${escP(channel.carrier)}">سرّ جديد</button>`);
    return `<article class="channel-card" data-carrier-card="${escP(channel.id)}">`
      + `<header><div><h3>${escP(channel.storeName || 'متجر غير معروف')}</h3><p>${escP(carrierName(channel.carrier))}</p></div>${chip(status.label, status.tone)}</header>`
      + `<p class="channel-hint">${escP(status.hint)}</p>`
      + `<dl class="channel-facts"><div><dt>فُعّلت</dt><dd>${escP(dateP(channel.verifiedAt))}</dd></div><div><dt>آخر إشعار وصل</dt><dd>${escP(dateP(channel.lastEventAt))}</dd></div>`
      + `<div><dt>العنوان الذي يُضبط عند شركة الشحن</dt><dd class="channel-url">${ltr(url)}</dd></div>`
      + `<div><dt>ما يضعه المتجر عند الناقل</dt><dd>السرّ في مفتاح التفويض (Authorization) للويب هوك، ورقم تتبع إيلان في مرجع الشحنة (businessReference) عند إنشاء كل شحنة.</dd></div>`
      + `${channel.notes ? `<div><dt>ملاحظات</dt><dd>${escP(channel.notes)}</dd></div>` : ''}</dl>`
      + `<div class="channel-actions">${actions.join('')}</div></article>`;
  }

  function carriersMarkup(all) {
    const channels = all.filter(channel => channel.source !== 'poll');
    if (!channels.length) return '<p class="empty-state">لا توجد قنوات شحن بعد. أنشئ قناة المتجر الأول من النموذج أعلاه.</p>';
    return `<div class="channel-grid">${channels.map(carrierMarkup).join('')}</div>`;
  }

  /* The latest notices that reached the carrier channels, newest first. */
  function carrierLogMarkup(rows, channels) {
    if (!rows.length) return '<p class="empty-state">لم يصل أي إشعار من شركات الشحن بعد.</p>';
    const byId = new Map(channels.map(channel => [channel.id, channel]));
    const body = rows.map(row => {
      const channel = byId.get(row.channelId);
      const store = channel && channel.storeName ? channel.storeName : '—';
      const tone = row.outcome === 'applied' ? 'ok' : (row.outcome === 'test_received' ? 'info' : 'wait');
      const code = row.stateCode === null || row.stateCode === undefined ? '' : `<small> · رقم ${escP(row.stateCode)}</small>`;
      const proof = row.deliveryProven ? chip('ثبّت البيع', 'ok') : '—';
      return `<tr><td>${escP(dateP(row.receivedAt))}</td><td>${escP(store)}<small> · ${escP(carrierName(row.carrier))}</small></td><td>${ltr(row.waybill)}</td><td>${ltr(row.reference)}</td>`
        + `<td>${escP(row.status ? label(SHIP, row.status) : 'حالة لا تغيّر الشحنة')}${code}</td><td>${proof}</td><td>${chip(label(CARRIER_OUTCOME, row.outcome), tone)}</td></tr>`;
    }).join('');
    return `<div class="activity-table-wrap"><table class="activity-table"><thead><tr><th>الوقت</th><th>المتجر</th><th>البوليصة</th><th>مرجع إيلان</th><th>حالة الشحنة</th><th>إثبات التسليم</th><th>ما حدث له</th></tr></thead><tbody>${body}</tbody></table></div>`;
  }

  /* The cases the platform could not match. An open case with a rule offers a closing form inside its own row (a <details>, so the table keeps one row per case):
     the admin writes what was done and the reference of the evidence, and the DATABASE decides whether it holds that evidence. Every text goes through escP. */
  function closeFormMarkup(item) {
    const id = escP(item.id);
    return `<details class="case-close"><summary>إغلاق بالدليل</summary>`
      + `<form class="case-close-form" data-case-form="${id}" novalidate>`
      + `<p class="case-hint">الدليل المطلوب: ${escP(EVIDENCE[item.evidenceType])}. لا تُغلق الحالة إلا إذا وجدت المنصة هذا الدليل في سجلاتها، وكل محاولة تُسجَّل باسمك.</p>`
      + `<input type="hidden" name="reasonType" value="${escP(item.evidenceType)}">`
      + `<label>ما الذي عولج؟<input name="treatment" maxlength="200" autocomplete="off"></label>`
      + `<label>الشرح<textarea name="note" rows="3" maxlength="2000"></textarea></label>`
      + `<label>مرجع الدليل<input name="reference" maxlength="160" dir="ltr" autocomplete="off"></label>`
      + `<button type="submit" class="ghost">اطلب الإغلاق</button>`
      + `<p class="case-result" role="status" hidden></p></form></details>`;
  }

  function caseAction(item) {
    if (item.status !== 'open') return '—';
    return item.evidenceType && Object.prototype.hasOwnProperty.call(EVIDENCE, item.evidenceType) ? closeFormMarkup(item) : `<span class="case-hint">${escP(NO_RULE)}</span>`;
  }

  function casesMarkup(cases) {
    if (!cases.length) return '<p class="empty-state">لا توجد حالات اختلاف بهذه الحالة.</p>';
    const body = cases.map(item => {
      const detail = item.detail || {};
      const amount = detail.amount !== undefined ? money(detail.amount, detail.currency) : '—';
      return `<tr><td>${escP(dateP(item.openedAt))}</td><td>${escP(item.storeName || '—')}</td><td>${ltr(item.trackingNumber)}</td>`
        + `<td>${escP(label(KIND, item.kind))}</td><td>${escP(amount)}</td><td>${item.status === 'open' ? chip('مفتوحة', 'bad') : chip('أُغلقت', 'ok')}</td><td class="case-act">${caseAction(item)}</td></tr>`;
    }).join('');
    return `<div class="activity-table-wrap"><table class="activity-table"><thead><tr><th>الوقت</th><th>المتجر</th><th>رقم التتبع</th><th>ما حدث</th><th>المبلغ</th><th>الحالة</th><th>الإغلاق</th></tr></thead><tbody>${body}</tbody></table></div>`;
  }

  /* The evidence the database found, one line of words (every value is shown as text by the caller, never as markup). */
  function evidenceText(evidence) {
    const parts = [];
    for (const [key, name] of Object.entries(EVIDENCE_FIELD)) {
      if (!evidence || evidence[key] === undefined || evidence[key] === null || evidence[key] === '') continue;
      parts.push(`${name}: ${key === 'deliveryVerifiedAt' ? dateP(evidence[key]) : (key === 'collected' ? money(evidence[key], 'EGP') : evidence[key])}`);
    }
    return parts.join('، ');
  }

  function closeOutcomeText(data) {
    if (data && data.accepted) {
      const found = evidenceText(data.evidence);
      return `أُغلقت الحالة. وجدت المنصة الدليل في سجلاتها${found ? ` (${found})` : ''}.`;
    }
    const code = data && Object.prototype.hasOwnProperty.call(REJECTED, data.reason) ? data.reason : 'not_closed';
    const wanted = code === 'wrong_evidence_type' && data.expected && EVIDENCE[data.expected] ? ` الدليل المطلوب: ${EVIDENCE[data.expected]}.` : '';
    return `لم تُغلق الحالة: ${REJECTED[code]}${wanted} سُجّلت محاولتك.`;
  }

  function fillStores(stores) {
    if (state.storesLoaded) return;
    state.storesLoaded = true;
    ['#channelStore', '#carrierStore'].forEach(selector => {
      const select = $(selector);
      if (!select) return;
      stores.filter(store => store && store.id && store.name).forEach(store => {
        const option = document.createElement('option');
        option.value = store.id;
        option.textContent = store.name;
        select.appendChild(option);
      });
    });
  }

  function fillProviders() {
    const select = $('#channelProvider');
    if (!select) return;
    select.innerHTML = state.providers.map(name => `<option value="${escP(name)}">${escP(providerName(name))}</option>`).join('');
  }

  function drawChannels() {
    const list = $('#channelList');
    if (list) list.innerHTML = channelsMarkup(state.channels);
    const log = $('#channelLog');
    if (log) log.innerHTML = logMarkup(state.log, state.channels);
  }

  function fillCarriers() {
    const select = $('#carrierName');
    if (!select) return;
    select.innerHTML = state.carriers.map(name => `<option value="${escP(name)}">${escP(carrierName(name))}</option>`).join('');
  }

  function drawCarriers() {
    const list = $('#carrierList');
    if (list) list.innerHTML = carriersMarkup(state.carrierChannels);
    const log = $('#carrierLog');
    if (log) log.innerHTML = carrierLogMarkup(state.carrierLog, state.carrierChannels);
  }

  function drawCases() {
    const list = $('#discrepancyList');
    if (list) list.innerHTML = casesMarkup(state.cases);
    const more = $('#discrepancyMore');
    if (more) more.hidden = !state.hasMore;
  }

  async function loadChannels() {
    const data = await getJson('/api/platform-payment-channels');
    state.channels = Array.isArray(data.channels) ? data.channels : [];
    state.log = Array.isArray(data.log) ? data.log : [];
    state.noticeUrls = data.noticeUrls && typeof data.noticeUrls === 'object' ? data.noticeUrls : {};
    if (Array.isArray(data.providers) && data.providers.length) state.providers = data.providers;
    fillProviders();
    drawChannels();
  }

  async function loadCarriers() {
    const data = await getJson('/api/platform-carrier-channels');
    state.carrierChannels = Array.isArray(data.channels) ? data.channels : [];
    state.carrierLog = Array.isArray(data.log) ? data.log : [];
    state.carrierNoticeUrls = data.noticeUrls && typeof data.noticeUrls === 'object' ? data.noticeUrls : {};
    if (Array.isArray(data.carriers) && data.carriers.length) state.carriers = data.carriers;
    fillCarriers();
    drawCarriers();
  }

  async function loadCases(append) {
    const params = new URLSearchParams({ status: state.status, limit: String(PAGE), offset: String(append ? state.cases.length : 0) });
    const data = await getJson(`/api/platform-discrepancies?${params}`);
    const rows = Array.isArray(data.discrepancies) ? data.discrepancies : [];
    state.cases = append ? state.cases.concat(rows) : rows;
    state.total = Number(data.total) || state.cases.length;
    state.hasMore = !!data.hasMore;
    drawCases();
  }

  async function load() {
    clearError();
    if (!state.storesLoaded) getJson('/api/platform-stores').then(data => fillStores(Array.isArray(data.stores) ? data.stores : [])).catch(() => {});
    await Promise.all([loadChannels(), loadCarriers(), loadCases(false)]);
  }

  async function act(button) {
    const action = button.dataset.channelAction;
    if (action === 'edit') {
      const form = $('#channelForm');
      if (!form) return;
      form.elements.storeId.value = button.dataset.storeId || '';
      form.elements.provider.value = button.dataset.provider || '';
      form.elements.verificationKey.value = '';
      form.elements.verificationKey.focus();
      say('اكتب المفتاح الجديد ثم احفظ. تغيير مفتاح قناة مفعّلة يسري فورًا، فتأكد من صحته. اترك الخانة فارغة إن أردت تعديل الملاحظات فقط.');
      form.scrollIntoView({ block: 'center' });
      return;
    }
    if (action === 'disable' && typeof window.confirm === 'function' && !window.confirm('إيقاف هذه القناة؟ لن تُسجَّل عليها مدفوعات حتى يُحفظ مفتاحها من جديد ويصل إشعار تجريبي.')) return;
    button.disabled = true;
    clearError();
    try {
      await sendJson('/api/platform-payment-channels', 'POST', { channelId: button.dataset.channelId, action });
      say(action === 'verify' ? 'فُعّلت القناة.' : 'أُوقفت القناة.');
      await loadChannels();
    } catch (error) {
      showError(error);
    } finally {
      button.disabled = false;
    }
  }

  /* The admin asks; the database decides. A refusal is a normal answer: it is shown in the form, the form stays, and the attempt is already recorded on the server. */
  async function closeCase(form) {
    const result = form.querySelector('.case-result');
    const submit = form.querySelector('button[type=submit]');
    const say = text => { if (result) { result.textContent = text || ''; result.hidden = !text; } };
    const body = {
      id: String(form.dataset.caseForm || ''), reasonType: String(form.elements.reasonType.value || ''), treatment: String(form.elements.treatment.value || '').trim(),
      note: String(form.elements.note.value || '').trim(), reference: String(form.elements.reference.value || '').trim()
    };
    if (body.treatment.length < 3) return say(explain(new Error('invalid_treatment')));
    if (body.note.length < 10) return say(explain(new Error('invalid_note')));
    if (!body.reference) return say(explain(new Error('invalid_reference')));
    if (typeof window.confirm === 'function' && !window.confirm('تُسجَّل هذه المحاولة باسمك ولا تُمحى. تُغلق الحالة فقط إن وجدت المنصة الدليل في سجلاتها. المتابعة؟')) return;
    if (submit) submit.disabled = true;
    say('');
    clearError();
    try {
      const data = await sendJson('/api/platform-discrepancies', 'POST', body);
      if (data.accepted) {
        const box = $('#discrepancyResult');
        if (box) { box.textContent = closeOutcomeText(data); box.hidden = false; }
        await loadCases(false);
      } else say(closeOutcomeText(data));
    } catch (error) {
      say(explain(error));
    } finally {
      if (submit) submit.disabled = false;
    }
  }

  async function save(form) {
    const submit = form.querySelector('button[type=submit]');
    if (submit) submit.disabled = true;
    clearError();
    say('');
    const body = { storeId: String(form.elements.storeId.value || ''), provider: String(form.elements.provider.value || '') };
    const key = String(form.elements.verificationKey.value || '').trim();
    const notes = String(form.elements.notes.value || '').trim();
    if (key) body.verificationKey = key;
    if (notes) body.notes = notes;
    try {
      const data = await sendJson('/api/platform-payment-channels', 'PUT', body);
      form.elements.verificationKey.value = '';
      const channel = data.channel || {};
      say(channel.created ? 'حُفظت القناة بانتظار إشعار تجريبي. اضبط العنوان الظاهر في بطاقتها عند مزود المتجر.' : (channel.keyChanged ? 'حُفظ المفتاح الجديد.' : 'حُفظت الملاحظات.'));
      await loadChannels();
    } catch (error) {
      showError(error);
    } finally {
      if (submit) submit.disabled = false;
    }
  }

  /* The carrier secret is shown in one place, as text (never markup), and only until the admin hides it or makes another one. The page keeps no copy of it. */
  function showSecret(secret) {
    const box = $('#carrierSecretBox');
    const code = $('#carrierSecret');
    if (!box || !code) return;
    code.textContent = String(secret || '');
    box.hidden = false;
    if (typeof box.scrollIntoView === 'function') box.scrollIntoView({ block: 'center' });
  }

  function hideSecret() {
    const box = $('#carrierSecretBox');
    const code = $('#carrierSecret');
    if (code) code.textContent = '';
    if (box) box.hidden = true;
  }

  async function copySecret() {
    const code = $('#carrierSecret');
    const secret = code ? code.textContent : '';
    if (!secret) return;
    try {
      await navigator.clipboard.writeText(secret);
      sayCarrier('نُسخ السرّ.');
    } catch (_) {
      sayCarrier('تعذّر النسخ تلقائيًا؛ حدّد السرّ يدويًا وانسخه.');
    }
  }

  function sayCarrier(text) { const box = $('#carrierResult'); if (box) { box.textContent = text || ''; box.hidden = !text; } }

  const hasCarrierChannel = (storeId, carrier) => state.carrierChannels.some(channel => channel.storeId === storeId && channel.carrier === carrier);
  const ROTATE_WARNING = 'إصدار سرّ جديد يُبطل السرّ القديم فورًا، فتفشل إشعارات شركة الشحن حتى يضع المتجر السرّ الجديد في إعدادات الويب هوك. هل تريد المتابعة؟';

  async function issueSecret(body, created) {
    hideSecret();
    clearError();
    sayCarrier('');
    const data = await sendJson('/api/platform-carrier-channels', 'PUT', body);
    showSecret(data.secret);
    sayCarrier(created ? 'أُنشئت القناة بانتظار إشعار من شركة الشحن. هذا هو السرّ، ولن يظهر مرة أخرى: سلّمه للمتجر الآن.' : 'صدر سرّ جديد وأُبطل القديم. هذا السرّ لن يظهر مرة أخرى: سلّمه للمتجر الآن.');
    await loadCarriers();
  }

  async function actCarrier(button) {
    const action = button.dataset.carrierAction;
    if (action === 'rotate') {
      if (typeof window.confirm === 'function' && !window.confirm(ROTATE_WARNING)) return;
      button.disabled = true;
      try {
        await issueSecret({ storeId: button.dataset.storeId || '', carrier: button.dataset.carrier || '' }, false);
      } catch (error) {
        showError(error);
      } finally {
        button.disabled = false;
      }
      return;
    }
    if (action === 'disable' && typeof window.confirm === 'function' && !window.confirm('إيقاف قناة الشحن هذه؟ لن يُسجَّل عليها أي إشعار حتى يصدر لها سرّ جديد ويصل إشعار.')) return;
    button.disabled = true;
    clearError();
    try {
      await sendJson('/api/platform-carrier-channels', 'POST', { channelId: button.dataset.channelId, action });
      sayCarrier(action === 'verify' ? 'فُعّلت القناة.' : 'أُوقفت القناة.');
      await loadCarriers();
    } catch (error) {
      showError(error);
    } finally {
      button.disabled = false;
    }
  }

  async function saveCarrier(form) {
    const submit = form.querySelector('button[type=submit]');
    const body = { storeId: String(form.elements.storeId.value || ''), carrier: String(form.elements.carrier.value || '') };
    const notes = String(form.elements.notes.value || '').trim();
    if (notes) body.notes = notes;
    const exists = hasCarrierChannel(body.storeId, body.carrier);
    if (exists && typeof window.confirm === 'function' && !window.confirm(ROTATE_WARNING)) return;
    if (submit) submit.disabled = true;
    try {
      await issueSecret(body, !exists);
    } catch (error) {
      showError(error);
    } finally {
      if (submit) submit.disabled = false;
    }
  }

  function bind() {
    const carrierForm = $('#carrierForm');
    if (carrierForm) {
      carrierForm.addEventListener('submit', event => { event.preventDefault(); saveCarrier(carrierForm); });
      $('#carrierList').addEventListener('click', event => {
        const button = event.target.closest('[data-carrier-action]');
        if (button) actCarrier(button);
      });
      const copy = $('#carrierSecretCopy');
      if (copy) copy.addEventListener('click', () => { copySecret(); });
      const hide = $('#carrierSecretHide');
      if (hide) hide.addEventListener('click', hideSecret);
    }
    const form = $('#channelForm');
    if (!form) return;
    form.addEventListener('submit', event => { event.preventDefault(); save(form); });
    $('#channelList').addEventListener('click', event => {
      const button = event.target.closest('[data-channel-action]');
      if (button) act(button);
    });
    const filter = $('#discrepancyStatus');
    if (filter) filter.addEventListener('change', () => { state.status = filter.value; loadCases(false).catch(showError); });
    const more = $('#discrepancyMore');
    if (more) more.addEventListener('click', () => { loadCases(true).catch(showError); });
    const cases = $('#discrepancyList');
    if (cases) cases.addEventListener('submit', event => {
      const closing = event.target.closest && event.target.closest('form[data-case-form]');
      if (!closing) return;
      event.preventDefault();
      closeCase(closing);
    });
  }

  bind();
  AdminPages.register('payments', { load, onError: showError });
  return { channelMarkup, channelsMarkup, logMarkup, casesMarkup, closeOutcomeText, carrierMarkup, carriersMarkup, carrierLogMarkup, explain };
})();
