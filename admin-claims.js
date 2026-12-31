/* «المطالبات والمديونيات»: what the stores owe the platform (stage 4 of the purchase flow, step 10). A claim is one order's commission, issued by the database when the
   return window ends (or from the platform's own data when the store never sent its second notice); it is due after three days and then becomes a debt that freezes the store.
   The debt closes ONLY here and only through the database's own acceptance: the admin enters the payment as it appears on the bank slip (the amount is typed, never filled
   in for him, because the slip is what is being checked), uploads the slip, and the database accepts it only if the amount equals the sum of the chosen claims, the reference
   and the slip were never used, the method and the date make sense. A refusal is shown with its reason and nothing changes. Every text that came from the database goes through
   escP; a tracking number or a reference is shown left-to-right. The platform's own bank account, which every claim tells the merchant to pay into, is read and recorded at the top of the page:
   without one no claim is issued, so a missing account is said loudly. Scripts of the panel share one global scope, so everything here is inside AdminClaims. */
const AdminClaims = (() => {
  const PAGE = 50;
  const STATUS = {
    issued: { label: 'مستحقة (قبل موعد السداد)', tone: 'wait' },
    overdue: { label: 'مديونية', tone: 'bad' },
    paid: { label: 'مسدَّدة', tone: 'ok' }
  };
  const FREEZE = { second_notice_missing: 'لم يصل إشعار المتجر الثاني', claim_unpaid: 'مديونية غير مسددة', return_unanswered: 'لم يرد على طلب ارتجاع خلال 3 أيام' };
  const BASIS = { return_window_ended: 'انتهت مهلة الارتجاع', platform_data: 'من بيانات المنصة (لم يصل إشعار المتجر الثاني)' };
  const SEND = {
    responded: 'وصلت المتجر', not_connected: 'المتجر غير مربوط (الرسالة في لوحتك فقط)', integration_disabled: 'ربط المتجر متوقف',
    timeout: 'لم يردّ المتجر في الوقت', network: 'تعذّر الاتصال بالمتجر', merchant_error: 'رفض المتجر الرسالة', signature_rejected: 'رفض المتجر التوقيع', invalid_response: 'ردّ غير مفهوم'
  };
  const METHOD = { bank_transfer: 'تحويل بنكي', instapay: 'إنستا باي', wallet: 'محفظة إلكترونية', cash: 'نقدًا', other: 'أخرى' };
  const REASONS = {
    claims_invalid: 'المطالبات المختارة غير صالحة لهذا المتجر.',
    already_paid: 'إحدى المطالبات مسدَّدة من قبل، ولم يُسجَّل شيء.',
    amount_mismatch: 'المبلغ لا يساوي مجموع المطالبات المختارة بالضبط، فلم يُقبل السداد. راجع المبلغ على مستند التحويل.',
    reference_invalid: 'مرجع التحويل غير صالح (4 أحرف على الأقل وفيه حروف أو أرقام).',
    reference_reused: 'مرجع التحويل هذا سُجّل لسداد سابق، فلم يُقبل.',
    method_invalid: 'طريقة السداد غير مقبولة.',
    date_invalid: 'تاريخ السداد لا يصح: لا يكون في المستقبل ولا قبل إصدار أقدم مطالبة مختارة.',
    evidence_missing: 'المستند غير مسجَّل لهذا المتجر.',
    evidence_reused: 'هذا المستند استُعمل لسداد سابق، فلم يُقبل.',
    rejected: 'رفضت القاعدة السداد.'
  };
  const ERRORS = {
    invalid_store_id: 'اختر المتجر.', invalid_claim_ids: 'اختر مطالبة واحدة على الأقل (50 على الأكثر).', invalid_amount: 'اكتب المبلغ كما هو على مستند التحويل (أرقام، حتى خانتين عشريتين).',
    payment_reference_required: 'اكتب مرجع التحويل.', invalid_payment_method: 'اختر طريقة السداد.', invalid_paid_on: 'اختر تاريخ السداد.', invalid_evidence_id: 'ارفع مستند التحويل أولًا.',
    unsupported_evidence_type: 'نوع الملف غير مقبول (PDF أو JPG أو PNG).', evidence_link_invalid: 'رابط المستند غير صالح، حاول مرة أخرى.', invalid_evidence_file: 'الملف تالف أو ليس من النوع الذي اختيرته.', evidence_file_required: 'اختر ملف مستند التحويل.',
    evidence_file_too_large: 'الملف أكبر من 10 ميغابايت.', evidence_upload_failed: 'تعذّر حفظ الملف، حاول مرة أخرى.', evidence_record_failed: 'تعذّر تسجيل المستند، حاول مرة أخرى.',
    store_not_found: 'المتجر غير موجود.', actor_required: 'هذا الدخول المؤقت لا يسجّل السداد؛ ادخل بحسابك.', commission_payment_failed: 'تعذّر تسجيل السداد، حاول مرة أخرى ولن يتكرر ما قُبل.',
    invalid_claim_status: 'حالة المطالبات غير معروفة.', invalid_paging: 'ترقيم الصفحات غير صالح.', invalid_claim_action: 'إجراء غير معروف.', commission_claims_failed: 'تعذّر قراءة المطالبات الآن، حاول مرة أخرى.',
    commission_claims_unavailable: 'تعذّر قراءة المطالبات الآن.', evidence_not_found: 'المستند غير موجود.', evidence_sign_failed: 'تعذّر فتح المستند.',
    invalid_bank_account: 'اكتب اسم البنك (حرفان على الأقل) مع رقم الحساب أو IBAN صحيحًا؛ والباقي اختياري.', bank_account_failed: 'تعذّر حفظ حساب المنصة، حاول مرة أخرى.'
  };
  const BANK_ROWS = [['البنك', 'bankName'], ['باسم', 'accountHolder'], ['رقم الحساب', 'accountNumber', true], ['IBAN', 'iban', true], ['SWIFT', 'swiftCode', true], ['الفرع', 'branch'], ['ملاحظة', 'note']];
  const BANK_FIELDS = ['bankName', 'accountHolder', 'accountNumber', 'iban', 'swiftCode', 'branch', 'note'];
  // bank: undefined = the server did not say, null = no account recorded yet, an object = the current account.
  const state = { claims: [], debts: [], debtsTruncated: false, offset: 0, hasMore: false, status: 'open', busy: false, evidence: null, picked: new Set(), bank: undefined };

  const chip = (text, tone) => `<span class="chip chip-${escP(tone)}">${escP(text)}</span>`;
  const ltr = value => (value ? `<bdi dir="ltr">${escP(value)}</bdi>` : '—');
  const label = (map, key) => (key ? map[key] || String(key) : '—');
  function money(value) {
    if (value === null || value === undefined) return '—';
    const number = Number(value);
    return `${number.toLocaleString('ar-EG', { minimumFractionDigits: Number.isInteger(number) ? 0 : 2, maximumFractionDigits: 2 })} ج.م`;
  }
  const cents = value => Math.round(Number(value) * 100);

  function explain(error) {
    const code = error && error.message;
    return Object.prototype.hasOwnProperty.call(ERRORS, code) ? ERRORS[code] : errorTextP(error, 'تعذر تنفيذ الطلب، حاول مرة أخرى.');
  }
  function showError(error) { const box = $('#claimsError'); if (box) { box.textContent = explain(error); box.hidden = false; } }
  function clearError() { const box = $('#claimsError'); if (box) box.hidden = true; }
  function sayBank(text, bad) { const box = $('#claimBankResult'); if (box) { box.textContent = text || ''; box.hidden = !text; box.classList.toggle('is-bad', !!bad); } }
  function say(text, bad) { const box = $('#claimPayResult'); if (box) { box.textContent = text || ''; box.hidden = !text; box.classList.toggle('is-bad', !!bad); } }

  async function request(url, options) {
    const response = await fetch(url, options);
    let data = null;
    try { data = await response.json(); } catch (_) { data = null; }
    if (!response.ok) { const error = new Error((data && data.error) || 'request_failed'); error.status = response.status; throw error; }
    return data || {};
  }
  const getJson = url => request(url, { headers: Portal.auth() });
  const sendJson = body => request('/api/platform-commission-claims', { method: 'POST', headers: { ...Portal.auth(), 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  /* The platform's bank account: what the merchants are told to pay into, or a loud notice that none is recorded (and so no claim can be issued). */
  function bankMarkup(bank) {
    if (bank === undefined) return '';
    if (!bank) return '<p class="platform-error" role="status">لم يُسجَّل حساب المنصة البنكي بعد، ولا تصدر أي مطالبة عمولة قبل تسجيله. سجّله بالنموذج أدناه.</p>';
    const rows = BANK_ROWS.filter(([, key]) => bank[key]).map(([title, key, number]) => `<tr><th scope="row">${escP(title)}</th><td>${number ? ltr(bank[key]) : escP(bank[key])}</td></tr>`).join('');
    const since = bank.since ? `<p class="case-hint">سُجّل في ${escP(dateP(bank.since))}</p>` : '';
    return `<div class="activity-table-wrap"><table class="activity-table"><tbody>${rows}</tbody></table></div>${since}`;
  }

  /* What each store owes: the open claims, the part past its date (a debt), and why the store is frozen if it is. */
  function debtsMarkup(debts, truncated) {
    if (!debts.length) return '<p class="empty-state">لا مطالبات مفتوحة على أي متجر الآن.</p>';
    const rows = debts.map(debt => {
      const frozen = (debt.frozenFor || []).map(reason => chip(label(FREEZE, reason), 'bad')).join(' ') || '—';
      return `<tr><td>${escP(debt.storeName || 'متجر غير معروف')}</td><td>${escP(numberP(debt.claims))}</td><td>${escP(money(debt.amount))}</td>`
        + `<td>${debt.overdueClaims ? chip(`${numberP(debt.overdueClaims)} · ${money(debt.overdueAmount)}`, 'bad') : '—'}</td><td>${frozen}</td></tr>`;
    }).join('');
    const note = truncated ? '<p class="case-hint">المجاميع تحسب أول ألف مطالبة مفتوحة فقط.</p>' : '';
    return `<div class="activity-table-wrap"><table class="activity-table"><thead><tr><th>المتجر</th><th>مطالبات مفتوحة</th><th>مجموعها</th><th>منها مديونية</th><th>حالة المتجر</th></tr></thead><tbody>${rows}</tbody></table></div>${note}`;
  }

  function paymentText(claim) {
    if (!claim.payment) return '—';
    return `${escP(label(METHOD, claim.payment.method))} · ${ltr(claim.payment.reference)}<small> · ${escP(dateP(claim.payment.paidOn).split('،')[0])}</small>`
      + (claim.payment.evidenceId ? ` <button type="button" class="ghost claim-open" data-claim-evidence="${escP(claim.payment.evidenceId)}">المستند</button>` : '');
  }

  function claimsMarkup(claims) {
    if (!claims.length) return '<p class="empty-state">لا مطالبات بهذه الحالة.</p>';
    const rows = claims.map(claim => {
      const status = STATUS[claim.status] || { label: claim.status, tone: 'info' };
      const sent = claim.sendCount ? `${escP(numberP(claim.sendCount))} · ${escP(label(SEND, claim.lastSendOutcome))}` : 'لم تُرسل بعد';
      return `<tr><td>${ltr(claim.claimNumber)}</td><td>${escP(claim.storeName || '—')}</td><td>${ltr(claim.trackingNumber)}</td>`
        + `<td>${escP(money(claim.amount))}${claim.rate !== null && claim.rate !== undefined ? `<small> · ${escP(numberP(claim.rate))}%</small>` : ''}</td>`
        + `<td>${chip(status.label, status.tone)}<small>${claim.basis === 'platform_data' ? ` · ${escP(BASIS.platform_data)}` : ''}</small></td>`
        + `<td>${escP(dateP(claim.dueAt))}</td><td>${sent}</td><td>${paymentText(claim)}</td></tr>`;
    }).join('');
    return `<div class="activity-table-wrap"><table class="activity-table"><thead><tr><th>رقم المطالبة</th><th>المتجر</th><th>الطلب</th><th>المبلغ</th><th>الحالة</th><th>موعد السداد</th><th>الإرسال للمتجر</th><th>السداد</th></tr></thead><tbody>${rows}</tbody></table></div>`;
  }

  /* The open claims of the chosen store, each with a box; the sum of the ticked ones is what the slip must show. */
  function pickerMarkup(claims, picked) {
    if (!claims.length) return '<p class="empty-state">لا مطالبات مفتوحة على هذا المتجر.</p>';
    return claims.map(claim => {
      const status = STATUS[claim.status] || { label: claim.status, tone: 'info' };
      return `<label class="claim-pick"><input type="checkbox" name="claim" value="${escP(claim.id)}"${picked && picked.has(claim.id) ? ' checked' : ''}>`
        + `<span>${ltr(claim.claimNumber)} · ${escP(money(claim.amount))} · ${chip(status.label, status.tone)}<small> موعدها ${escP(dateP(claim.dueAt))}</small></span></label>`;
    }).join('');
  }

  const sumOf = (claims, picked) => claims.filter(claim => picked.has(claim.id)).reduce((sum, claim) => sum + cents(claim.amount), 0) / 100;
  const openOf = storeId => state.claims.filter(claim => claim.storeId === storeId && claim.status !== 'paid');

  function renderBank() {
    const box = $('#claimsBank'); if (box) box.innerHTML = bankMarkup(state.bank);
    AdminAttention.set('claims-bank', { count: state.bank === null ? 1 : 0, text: 'سجّل حساب المنصة البنكي لتصدر مطالبات العمولة', href: '#claims', tone: 'warn', order: 24 });
  }

  function renderDebts() {
    const box = $('#claimsDebts'); if (box) box.innerHTML = debtsMarkup(state.debts, state.debtsTruncated);
    const overdue = state.debts.reduce((sum, debt) => sum + debt.overdueClaims, 0);
    AdminAttention.set('claims', { count: overdue, text: `${numberP(overdue)} من مطالبات العمولة صارت مديونية على المتاجر`, href: '#claims', tone: 'warn', order: 25 });
    const select = $('#claimPayStore');
    if (select) {
      const chosen = select.value;
      select.innerHTML = '<option value="">اختر المتجر</option>' + state.debts.map(debt => `<option value="${escP(debt.storeId)}">${escP(debt.storeName || 'متجر')} — ${escP(money(debt.amount))}</option>`).join('');
      select.value = state.debts.some(debt => debt.storeId === chosen) ? chosen : '';
    }
  }

  function renderPicker() {
    const select = $('#claimPayStore'); const box = $('#claimPayClaims'); const sum = $('#claimPaySum');
    if (!select || !box) return;
    const claims = select.value ? openOf(select.value) : [];
    for (const id of [...state.picked]) if (!claims.some(claim => claim.id === id)) state.picked.delete(id);
    box.innerHTML = select.value ? pickerMarkup(claims, state.picked) : '<p class="case-hint">اختر المتجر لتظهر مطالباته المفتوحة.</p>';
    if (sum) sum.textContent = state.picked.size ? `مجموع المطالبات المختارة: ${money(sumOf(claims, state.picked))} — يجب أن يطابق مبلغ مستند التحويل بالضبط.` : '';
  }

  function renderClaims() {
    const box = $('#claimsList'); if (box) box.innerHTML = claimsMarkup(state.claims);
    const more = $('#claimsMore'); if (more) more.hidden = !state.hasMore;
  }

  async function loadClaims(append) {
    if (state.busy) return;
    state.busy = true;
    try {
      const offset = append ? state.offset : 0;
      const data = await getJson(`/api/platform-commission-claims?status=${encodeURIComponent(state.status)}&limit=${PAGE}&offset=${offset}`);
      const rows = Array.isArray(data.claims) ? data.claims : [];
      state.claims = append ? state.claims.concat(rows) : rows;
      state.offset = state.claims.length;
      state.hasMore = Boolean(data.hasMore);
      if (!append) {
        state.debts = Array.isArray(data.debts) ? data.debts : []; state.debtsTruncated = Boolean(data.debtsTruncated);
        state.bank = Object.prototype.hasOwnProperty.call(data, 'bankAccount') ? data.bankAccount || null : undefined;
      }
      clearError();
      renderBank(); renderDebts(); renderPicker(); renderClaims();
    } finally { state.busy = false; }
  }

  /* The picker needs the store's open claims whatever the list below is filtered to, so choosing a store loads them. */
  async function loadStoreClaims(storeId) {
    if (!storeId) { renderPicker(); return; }
    const data = await getJson(`/api/platform-commission-claims?status=open&storeId=${encodeURIComponent(storeId)}&limit=100&offset=0`);
    const rows = Array.isArray(data.claims) ? data.claims : [];
    state.claims = state.claims.filter(claim => claim.storeId !== storeId || claim.status === 'paid').concat(rows.filter(row => !state.claims.some(claim => claim.id === row.id)));
    renderPicker();
  }

  function readFile(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('invalid_evidence_file'));
      reader.onload = () => { const text = String(reader.result || ''); resolve(text.slice(text.indexOf(',') + 1)); };
      reader.readAsDataURL(file);
    });
  }

  async function submitPayment(form) {
    const submit = form.querySelector('button[type=submit]');
    const storeId = String(form.elements.storeId.value || '');
    const claimIds = [...state.picked];
    const file = form.elements.evidenceFile.files && form.elements.evidenceFile.files[0];
    say('');
    clearError();
    if (!storeId) { showError(new Error('invalid_store_id')); return; }
    if (!claimIds.length) { showError(new Error('invalid_claim_ids')); return; }
    if (!file && !state.evidence) { showError(new Error('evidence_file_required')); return; }
    if (submit) submit.disabled = true;
    try {
      const key = file ? `${storeId}|${file.name}|${file.size}|${file.lastModified}` : null;
      if (file && (!state.evidence || state.evidence.key !== key)) {
        say('جارٍ رفع المستند…');
        const uploaded = await sendJson({ action: 'upload_evidence', storeId, file: { name: file.name, type: file.type, data: await readFile(file) } });
        state.evidence = { key, id: uploaded.evidence.id };
      }
      say('جارٍ تسجيل السداد…');
      const result = await sendJson({
        action: 'accept_payment', storeId, claimIds, amount: String(form.elements.amount.value || '').trim(), reference: String(form.elements.reference.value || ''),
        method: String(form.elements.method.value || ''), paidOn: String(form.elements.paidOn.value || ''), evidenceId: state.evidence.id
      });
      if (!result.accepted) { say(Object.prototype.hasOwnProperty.call(REASONS, result.reason) ? REASONS[result.reason] : REASONS.rejected, true); return; }
      say(`قُبل السداد وسُجّل على ${numberP(result.claims || claimIds.length)} مطالبة${result.freezesLifted ? `، وفُكّ التجميد الناتج عنها (${numberP(result.freezesLifted)})` : ''}.`);
      form.reset();
      state.picked.clear(); state.evidence = null;
      await loadClaims(false);
    } catch (error) {
      say('');
      showError(error);
    } finally { if (submit) submit.disabled = false; }
  }

  async function submitBank(form) {
    const submit = form.querySelector('button[type=submit]');
    const body = { action: 'set_bank_account' };
    for (const name of BANK_FIELDS) body[name] = String(form.elements[name].value || '').trim();
    sayBank('');
    clearError();
    if (!body.bankName || (!body.accountNumber && !body.iban)) { showError(new Error('invalid_bank_account')); return; }
    if (submit) submit.disabled = true;
    try {
      const result = await sendJson(body);
      state.bank = result.bankAccount || null;
      renderBank();
      form.reset();
      sayBank('حُفظ حساب المنصة. كل مطالبة تُصدَر أو تُرسَل من الآن تحمله، والمطالبات التي كانت منتظرة تصدر تلقائيًا.');
    } catch (error) {
      showError(error);
    } finally { if (submit) submit.disabled = false; }
  }

  async function openEvidence(button) {
    button.disabled = true;
    try {
      const data = await sendJson({ action: 'sign_evidence', evidenceId: button.dataset.claimEvidence });
      if (!data || !/^https:\/\//i.test(String(data.url || ''))) throw new Error('evidence_link_invalid');
      window.open(data.url, '_blank', 'noopener,noreferrer');
    } catch (error) { showError(error); } finally { button.disabled = false; }
  }

  function bind() {
    const bankForm = $('#claimBankForm');
    if (bankForm) bankForm.addEventListener('submit', event => { event.preventDefault(); submitBank(bankForm); });
    const form = $('#claimPayForm');
    if (!form) return;
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' });
    if (form.elements.paidOn) form.elements.paidOn.max = today;
    form.addEventListener('submit', event => { event.preventDefault(); submitPayment(form); });
    $('#claimPayStore').addEventListener('change', event => { state.picked.clear(); loadStoreClaims(event.target.value).catch(showError); });
    $('#claimPayClaims').addEventListener('change', event => {
      const box = event.target.closest && event.target.closest('input[name=claim]');
      if (!box) return;
      if (box.checked) state.picked.add(box.value); else state.picked.delete(box.value);
      renderPicker();
    });
    const filter = $('#claimsStatus');
    if (filter) filter.addEventListener('change', () => { state.status = filter.value; loadClaims(false).catch(showError); });
    const more = $('#claimsMore');
    if (more) more.addEventListener('click', () => { loadClaims(true).catch(showError); });
    const list = $('#claimsList');
    if (list) list.addEventListener('click', event => {
      const button = event.target.closest('[data-claim-evidence]');
      if (button) openEvidence(button);
    });
  }

  bind();
  AdminPages.register('claims', { load: () => loadClaims(false), onError: showError });
  return { debtsMarkup, claimsMarkup, pickerMarkup, bankMarkup, sumOf, explain, REASONS, ERRORS, submitPayment, submitBank, loadClaims, state };
})();

