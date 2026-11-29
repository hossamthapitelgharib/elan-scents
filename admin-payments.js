/* «قنوات الدفع»: the page where the platform admin links each store's own payment provider and reads what arrived through it.
   A channel is the provider (Paymob, Kashier) a store has contracted with, as it notifies Élan: the store hands over the key that proves a notice really came
   from its provider, the admin enters it here once, and the channel is switched on only after a signed test notice has arrived on it. The key goes in and never
   comes out: nothing on this page can show it, and the server never sends it. Below the channels: the latest notices that reached them, and the cases the
   platform could not match (read only). Every text that came from the database goes through escP. The names stay inside this function so the page shares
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
  const KIND = {
    payment_after_cancel: 'وصل تأكيد دفع بعد أن أُلغي الطلب',
    payment_without_approval: 'وصل تأكيد دفع لطلب لم يوافق عليه المتجر',
    payment_after_cod: 'وصل تأكيد دفع إلكتروني لطلب اختار عميله الدفع عند الاستلام',
    cod_after_payment: 'أبلغ المتجر بالدفع عند الاستلام لطلب مدفوع إلكترونيًا',
    cod_after_cancel: 'أبلغ المتجر بالدفع عند الاستلام لطلب أُلغي',
    double_payment: 'وصل تأكيد دفع ثانٍ لطلب مدفوع',
    payment_currency: 'وصل تأكيد دفع بعملة غير الجنيه',
    other: 'حالة اختلاف'
  };
  const ERRORS = {
    unsupported_provider: 'هذا المزود غير مدعوم حاليًا.',
    invalid_provider: 'اسم المزود غير صالح.',
    invalid_verification_key: 'مفتاح التحقق غير صالح (8 أحرف على الأقل).',
    verification_key_required: 'اكتب مفتاح التحقق عند ربط قناة جديدة.',
    invalid_store_id: 'اختر المتجر أولًا.',
    store_not_found: 'المتجر غير موجود.',
    channel_not_found: 'القناة غير موجودة أو متوقفة.',
    no_test_notice: 'لم يصل بعد إشعار تجريبي موقَّع على هذه القناة، فلا يمكن تفعيلها. اطلب من المتجر عملية تجريبية ثم حاول ثانية.'
  };
  const state = { channels: [], log: [], stores: [], providers: Object.keys(PROVIDER_NAMES), noticeUrls: {}, cases: [], total: 0, hasMore: false, status: 'open', busy: false, storesLoaded: false };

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

  /* The cases the platform could not match. Read only. */
  function casesMarkup(cases) {
    if (!cases.length) return '<p class="empty-state">لا توجد حالات اختلاف بهذه الحالة.</p>';
    const body = cases.map(item => {
      const detail = item.detail || {};
      const amount = detail.amount !== undefined ? money(detail.amount, detail.currency) : '—';
      return `<tr><td>${escP(dateP(item.openedAt))}</td><td>${escP(item.storeName || '—')}</td><td>${ltr(item.trackingNumber)}</td>`
        + `<td>${escP(label(KIND, item.kind))}</td><td>${escP(amount)}</td><td>${item.status === 'open' ? chip('مفتوحة', 'bad') : chip('أُغلقت', 'ok')}</td></tr>`;
    }).join('');
    return `<div class="activity-table-wrap"><table class="activity-table"><thead><tr><th>الوقت</th><th>المتجر</th><th>رقم التتبع</th><th>ما حدث</th><th>المبلغ</th><th>الحالة</th></tr></thead><tbody>${body}</tbody></table></div>`;
  }

  function fillStores(stores) {
    const select = $('#channelStore');
    if (!select || state.storesLoaded) return;
    state.storesLoaded = true;
    stores.filter(store => store && store.id && store.name).forEach(store => {
      const option = document.createElement('option');
      option.value = store.id;
      option.textContent = store.name;
      select.appendChild(option);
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
    await Promise.all([loadChannels(), loadCases(false)]);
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

  function bind() {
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
  }

  bind();
  AdminPages.register('payments', { load, onError: showError });
  return { channelMarkup, channelsMarkup, logMarkup, casesMarkup, explain };
})();
