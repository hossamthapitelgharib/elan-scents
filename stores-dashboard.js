const escStore = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' }[char]));
const nStore = value => Math.max(0, Number(value) || 0).toLocaleString('ar-EG');
const dateStore = value => { try { return value ? new Date(value).toLocaleString('ar-EG') : '—'; } catch (_) { return '—'; } };
const labelsStore = {
  active: 'نشط', inactive: 'غير نشط', available: 'متاح', unavailable: 'غير متاح',
  awaiting_store_confirmation: 'بانتظار المتجر', store_confirmed: 'تم التأكيد', processing: 'قيد التجهيز',
  shipped: 'تم الشحن', delivered: 'تم التسليم', store_rejected: 'مرفوض', store_cancelled: 'ملغى',
  needs_review: 'يحتاج مراجعة', completed: 'مكتمل', cancelled: 'ملغى', preparing: 'قيد التجهيز',
  handed_to_carrier: 'سُلّم لشركة الشحن', in_transit: 'في الطريق', out_for_delivery: 'خرج للتسليم',
  delayed: 'متأخر', returned: 'مرتجع', pending: 'قيد الانتظار', payable: 'مستحق', paid: 'مدفوع',
  matched: 'مطابق', mismatched: 'غير مطابق', unmatched: 'غير مربوط', percentage: 'نسبة مئوية', accrued: 'مُسجّلة', voided: 'ملغاة',
  store_completed: 'إتمام شراء المتجر', store_report_mismatch: 'تقرير يحتاج مراجعة', status_shipped: 'حالة الشحن: أُرسل', status_delivered: 'حالة الشحن: سُلّم', shipment: 'إشارة شحن',
  fixed: 'مبلغ ثابت', package: 'باقة', success: 'ناجح', failed: 'فشل', running: 'جارٍ', skipped: 'تم التخطي'
};
const sectionLabels = {
  overview: 'الملخص والحسابات', catalog: 'الكتالوج والمخزون', offers: 'العروض', orders: 'الطلبات',
  shipments: 'الشحن', commissions: 'العمولات والتسويات', sync: 'المزامنة', reconciliation: 'المطابقة والتدقيق'
};
const stateStore = { stores: [], selected: null, section: 'overview', offset: 0, limit: 50, hasMore: false, busy: false, unlinked: { notifications: { offset: 0, hasMore: false, busy: false }, events: { offset: 0, hasMore: false, busy: false } } };
function labelValue(value) { return escStore(labelsStore[value] || value || '—'); }
function safeLink(value, label) {
  try {
    const url = new URL(String(value || ''));
    if (!['https:', 'http:'].includes(url.protocol)) return escStore(label || value);
    return `<a href="${escStore(url.href)}" target="_blank" rel="noopener noreferrer">${escStore(label || url.hostname)}</a>`;
  } catch (_) { return escStore(label || value || '—'); }
}
function moneyStore(amount, currency) {
  const n = Number(amount);
  return `${Number.isFinite(n) ? n.toLocaleString('ar-EG', { maximumFractionDigits: 2 }) : '—'} ${escStore(currency || '')}`.trim();
}
function summaryValue(store, key) { return Number(store.summary && store.summary[key]) || 0; }
function renderStoreStats(stores) {
  const sum = key => stores.reduce((total, store) => total + summaryValue(store, key), 0);
  const cards = [
    ['إجمالي المتاجر', stores.length], ['متاجر نشطة', stores.filter(store => store.status === 'active').length],
    ['منتجات متاحة', sum('available_product_count')], ['عروض نشطة', sum('active_offer_count')],
    ['طلبات مفتوحة', sum('open_order_count')], ['طلبات تحتاج مراجعة', sum('review_order_count')]
  ];
  document.querySelector('#storeStats').innerHTML = cards.map((item, index) => `<div class="stat ${index === 0 ? 'gold' : ''}"><small>${item[0]}</small><b>${nStore(item[1])}</b></div>`).join('');
}
function storeRow(store) {
  const summary = store.summary || {};
  const status = labelValue(store.status);
  const website = store.website_url ? `<small>${safeLink(store.website_url, 'الموقع الرسمي')}</small>` : '';
  const commission = store.commission_rate == null ? '—' : `${nStore(store.commission_rate)}%`;
  return `<tr><td><strong>${escStore(store.name || 'متجر')}</strong><small>${escStore(store.slug || '')}</small>${website}<small>${escStore(store.short_description || '')}</small></td><td data-label="الحالة">${status}</td><td data-label="الحسابات المرتبطة">${nStore(summary.linked_accounts)}</td><td data-label="المنتجات المتاحة/الكل">${nStore(summary.available_product_count)} / ${nStore(summary.product_count)}</td><td data-label="العروض النشطة">${nStore(summary.active_offer_count)}</td><td data-label="طلبات مفتوحة/الكل">${nStore(summary.open_order_count)} / ${nStore(summary.order_request_count)}</td><td data-label="طلبات تحتاج مراجعة">${nStore(summary.review_order_count)}</td><td data-label="سجلات الشحن">${nStore(summary.shipment_count)}</td><td data-label="العمولة">${escStore(commission)}</td><td class="store-open-cell"><button class="ghost store-detail-open" type="button" data-store-detail="${escStore(store.id)}">فتح التفاصيل</button></td></tr>`;
}
function renderStoreList() {
  const form = document.querySelector('#storeFilters');
  const search = String(form.elements.search.value || '').trim().toLocaleLowerCase();
  const status = form.elements.status.value;
  const stores = stateStore.stores.filter(store => (!status || store.status === status) && (!search || `${store.name || ''} ${store.slug || ''} ${store.website_url || ''}`.toLocaleLowerCase().includes(search)));
  document.querySelector('#storesBody').innerHTML = stores.length ? stores.map(storeRow).join('') : '<tr><td colspan="10" class="empty">لا توجد متاجر مطابقة</td></tr>';
}
function showDetailError(error) {
  const box = document.querySelector('#storeDetailError');
  box.textContent = Portal.errorText(error, 'تعذر تحميل تفاصيل المتجر');
  box.hidden = false;
}
function renderUnlinkedRows(type, records) {
  if (type === 'notifications') return records.map(row => `<tr><td dir="ltr">${escStore(row.tracking_number || '—')}</td><td>${labelValue(row.event_type)}</td><td>${labelValue(row.store_status)}</td><td>${labelValue(row.match_status)}</td><td>${Array.isArray(row.mismatch_fields) && row.mismatch_fields.length ? row.mismatch_fields.map(escStore).join('، ') : '—'}</td><td>${escStore(dateStore(row.received_at))}</td></tr>`).join('');
  return records.map(row => `<tr><td><code>${escStore(row.checkout_session_id || '—')}</code></td><td>${labelValue(row.event_type)}</td><td>${labelValue(row.source)}</td><td>${labelValue(row.actor_role)}</td><td>${escStore(dateStore(row.created_at))}</td></tr>`).join('');
}
async function loadUnlinked(type, append = false) {
  const state = stateStore.unlinked[type];
  if (!state || state.busy) return;
  state.busy = true;
  const body = document.querySelector(type === 'notifications' ? '#unlinkedNotificationsBody' : '#unlinkedEventsBody');
  const more = document.querySelector(type === 'notifications' ? '#unlinkedNotificationsMore' : '#unlinkedEventsMore');
  const offset = append ? state.offset : 0;
  more.disabled = true;
  if (!append) body.innerHTML = `<tr><td colspan="${type === 'notifications' ? 6 : 5}" class="muted">جارٍ التحميل…</td></tr>`;
  try {
    const params = new URLSearchParams({ type, limit: '50', offset: String(offset) });
    const response = await fetch(`/api/platform-store-unlinked?${params}`, { headers: Portal.auth() });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'تعذر تحميل سجلات التشغيل غير المرتبطة');
    const records = Array.isArray(data.records) ? data.records : [];
    const html = renderUnlinkedRows(type, records);
    if (append) { if (html) body.insertAdjacentHTML('beforeend', html); }
    else body.innerHTML = html || `<tr><td colspan="${type === 'notifications' ? 6 : 5}" class="empty">لا توجد سجلات</td></tr>`;
    state.offset = offset + records.length;
    state.hasMore = Boolean(data.hasMore);
    more.hidden = !state.hasMore;
  } catch (error) {
    const box = document.querySelector('#unlinkedStoreError');
    box.textContent = Portal.errorText(error, 'تعذر تحميل سجلات التشغيل غير المرتبطة');
    box.hidden = false;
    if (!append) body.innerHTML = '';
  } finally {
    more.disabled = false;
    state.busy = false;
  }
}
async function loadStores() {
  if (!Portal.session()) return;
  document.querySelector('#login').hidden = true;
  document.querySelector('#app').hidden = false;
  document.querySelector('#logout').hidden = false;
  const response = await fetch('/api/platform-stores', { headers: Portal.auth() });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'تعذر تحميل بيانات المتاجر');
  stateStore.stores = Array.isArray(data.stores) ? data.stores : [];
  document.querySelector('#storeError').hidden = true;
  document.querySelector('#unlinkedStoreError').hidden = true;
  renderStoreStats(stateStore.stores);
  renderStoreList();
  loadUnlinked('notifications');
  loadUnlinked('events');
}
function detailFilterParams() {
  const form = document.querySelector('#storeDetailFilters');
  const params = new URLSearchParams();
  const status = form.elements.status && form.elements.status.value;
  if (status) params.set('status', status);
  return params;
}
function setDetailFilterOptions(section) {
  const form = document.querySelector('#storeDetailFilters');
  const select = document.querySelector('#storeDetailStatus');
  const label = document.querySelector('#storeDetailStatusLabel');
  const options = section === 'orders'
    ? [['', 'كل حالات الطلب'], ['awaiting_store_confirmation', 'بانتظار المتجر'], ['store_confirmed', 'تم التأكيد'], ['processing', 'قيد التجهيز'], ['shipped', 'تم الشحن'], ['delivered', 'تم التسليم'], ['needs_review', 'يحتاج مراجعة'], ['store_rejected', 'مرفوض'], ['store_cancelled', 'ملغى'], ['completed', 'مكتمل'], ['cancelled', 'ملغى']]
    : section === 'commissions'
      ? [['', 'كل حالات العمولة'], ['pending', 'قيد الانتظار'], ['payable', 'مستحقة'], ['paid', 'مدفوعة']]
      : [];
  form.hidden = options.length === 0;
  if (!options.length) return;
  label.textContent = section === 'orders' ? 'حالة الطلب' : 'حالة العمولة';
  select.innerHTML = options.map(([value, text]) => `<option value="${value}">${text}</option>`).join('');
}
function tableMarkup(headers, rows, empty = 'لا توجد سجلات في هذا القسم') {
  return `<div class="activity-table-wrap"><table class="activity-table store-detail-table"><thead><tr>${headers.map(value => `<th>${value}</th>`).join('')}</tr></thead><tbody data-section-rows>${rows || `<tr><td colspan="${headers.length}" class="empty">${empty}</td></tr>`}</tbody></table></div>`;
}
function detailInfoMarkup(fields) {
  return `<div class="store-detail-info">${fields.map(([label, value, trustedHtml]) => `<div><b>${escStore(label)}</b><span>${trustedHtml ? value : escStore(value ?? '—')}</span></div>`).join('')}</div>`;
}
function renderOverview(data) {
  const store = data.store || {};
  const summary = data.summary || {};
  const cards = [
    ['المنتجات', `${nStore(summary.available_product_count)} متاح من ${nStore(summary.product_count)}`],
    ['العروض النشطة', nStore(summary.active_offer_count)],
    ['الطلبات', `${nStore(summary.open_order_count)} مفتوح من ${nStore(summary.order_request_count)}`],
    ['الشحن', nStore(summary.shipment_count)], ['تحتاج مراجعة', nStore(summary.review_order_count)],
    ['عمولة العقد', store.return_window_days ? '15%' : 'غير مفعّلة']
  ].map(([label, value]) => `<div class="store-detail-kpi"><small>${escStore(label)}</small><b>${escStore(value)}</b></div>`).join('');
  const info = detailInfoMarkup([
    ['معرّف المتجر', store.id], ['حالة المتجر', labelsStore[store.status] || store.status], ['الرابط المختصر', store.slug],
    ['الموقع الرسمي', store.website_url ? safeLink(store.website_url) : '—', true], ['الشعار', store.logo_url ? safeLink(store.logo_url, 'فتح الشعار') : '—', true],
    ['صورة المتجر', store.image_url ? safeLink(store.image_url, 'فتح الصورة') : '—', true], ['ترتيب الظهور', store.priority_rank],
    ['كود المتجر في رقم التتبع', store.order_code || 'غير محدد'], ['نسبة عمولة العقد', store.return_window_days ? '15%' : 'لم تُفعّل'], ['مهلة الإرجاع', store.return_window_days ? `${nStore(store.return_window_days)} يومًا` : 'غير محددة'], ['تاريخ الإنشاء', dateStore(store.created_at)],
    ['آخر تحديث', dateStore(store.updated_at)], ['الوصف', store.short_description]
  ]);
  return `<div class="store-detail-kpis">${cards}</div><section class="store-detail-block"><h3>بيانات المتجر</h3>${info}</section><section class="store-detail-block"><h3>شروط العمولة والإرجاع</h3><p class="muted">لا تحفظ الشروط إلا بعد توقيع التعاقد. العمولة الثابتة 15٪ من قيمة المنتجات فقط، ولا تشمل الشحن. يبدأ احتساب المهلة بعد إثبات تسليم موثوق، وليس بمجرد إدخال المتجر لحالة «تم التسليم».</p><p id="storeTermsError" class="platform-error" hidden></p><form id="storeCommercialTermsForm" class="platform-filters" data-store-id="${escStore(store.id)}"><label>العمولة: 15٪ من المنتجات (ثابتة)</label><label>كود المتجر في رقم التتبع (حروف إنجليزية كبيرة وأرقام) <input name="orderCode" type="text" minlength="2" maxlength="16" pattern="[A-Za-z][A-Za-z0-9]{1,15}" dir="ltr" autocapitalize="characters" autocomplete="off" value="${escStore(store.order_code || '')}" aria-label="كود المتجر في رقم التتبع"></label><label>مهلة الإرجاع/الاستبدال بالأيام <input name="returnWindowDays" type="number" min="1" max="365" step="1" required value="${store.return_window_days || ''}" aria-label="مدة مهلة الإرجاع بالأيام"></label><button class="ghost" type="submit">حفظ شروط العقد</button></form></section><section class="store-detail-block" id="storeAccountsBlock"><h3>حسابات المتجر</h3><p class="muted">الحسابات المسموح لها بدخول لوحة هذا المتجر ومتابعة طلباته. الربط وفكّه يُسجَّلان في سجل المنصة.</p><p id="storeAccountsError" class="platform-error" hidden></p><div id="storeAccountsBody"><p class="muted">جارٍ تحميل الحسابات…</p></div><form id="storeAccountForm" class="platform-filters" autocomplete="off"><input name="email" type="email" required maxlength="320" dir="ltr" placeholder="بريد حساب مسجّل ومؤكَّد في الموقع" aria-label="بريد الحساب"><button class="ghost" type="submit">ربط الحساب بالمتجر</button></form><p class="muted">الحساب لازم يكون مسجّلًا في الموقع وأكّد بريده. بعد الربط يصير حساب متجر ويفتح لوحة المتجر، ولا يستخدم «طلباتي» كعميل. حساب عميل له طلبات سابقة لا يُربط (استعمل بريدًا جديدًا للمتجر)، وعند فك آخر ربط يرجع حساب عميل عاديًا.</p></section>`;
}
function renderCatalogRows(rows) {
  return (rows || []).map(row => {
    const product = row.product || {}, brand = row.brand || {}, size = row.size || {};
    const available = row.is_available ? 'متاح' : 'غير متاح';
    const price = moneyStore(row.price, row.currency);
    const stock = row.stock_quantity == null ? 'غير محدد' : nStore(row.stock_quantity);
    const technical = detailInfoMarkup([
      ['معرّف سجل المتجر', row.id], ['معرّف الحجم', row.product_size_id], ['نسبة الخصم', row.discount_percentage == null ? '—' : `${row.discount_percentage}%`],
      ['السعر يشمل الضريبة', row.price_includes_tax ? 'نعم' : 'لا'], ['السعر يشمل الشحن', row.price_includes_shipping ? 'نعم' : 'لا'],
      ['الأكثر مبيعًا بالكتالوج', row.is_catalog_bestseller ? 'نعم' : 'لا'], ['تاريخ الإضافة', dateStore(row.created_at)], ['آخر تحديث', dateStore(row.updated_at)]
    ]);
    return `<tr><td><strong>${escStore(product.name || 'منتج غير مرتبط')}</strong><small>${escStore(product.slug || '')}</small></td><td>${escStore(brand.name || '—')}</td><td>${escStore(size.size_label || (size.size_ml ? `${size.size_ml} مل` : '—'))}</td><td>${price}<small>${row.original_price == null ? '' : `السعر قبل الخصم: ${moneyStore(row.original_price, row.currency)}`}</small></td><td>${stock}</td><td>${available}${row.is_new_arrival ? '<small>وصول جديد</small>' : ''}${row.is_coming_soon ? '<small>قريبًا</small>' : ''}<details class="store-audit-details"><summary>تفاصيل السجل</summary>${technical}</details></td><td>${labelValue(row.sync_status)}<small>${escStore(row.data_source || '—')}</small></td><td>${escStore(dateStore(row.last_synced_at))}</td><td>${row.product_url ? safeLink(row.product_url, 'فتح') : '—'}</td></tr>`;
  }).join('');
}
function renderOfferRows(rows) {
  return (rows || []).map(row => {
    const extra = detailInfoMarkup([['معرّف العرض', row.id], ['معرّف الحجم', row.product_size_id], ['أُنشئ في', dateStore(row.created_at)], ['آخر تحديث', dateStore(row.updated_at)]]);
    return `<tr><td><strong>${escStore(row.title || 'عرض')}</strong><small>${escStore(row.description || '')}</small><details class="store-audit-details"><summary>تفاصيل السجل</summary>${extra}</details></td><td>${escStore(row.product && row.product.name || 'كل منتجات المتجر')}</td><td>${escStore(row.brand && row.brand.name || '—')}</td><td>${labelValue(row.discount_type)} · ${nStore(row.discount_value)}</td><td>${row.is_active ? 'نشط' : 'غير نشط'}</td><td>${escStore(dateStore(row.start_date))}</td><td>${escStore(dateStore(row.end_date))}</td></tr>`;
  }).join('');
}
function renderOrderRows(rows) {
  return (rows || []).map(order => {
    const items = (order.items || []).map(item => `<div class="store-detail-line"><span>${escStore(item.product_name)} ${item.brand_name ? `· ${escStore(item.brand_name)}` : ''} ${item.size_label ? `· ${escStore(item.size_label)}` : ''} × ${nStore(item.quantity)}<small>سعر الوحدة: ${moneyStore(item.unit_price, item.currency)} · أُضيف: ${escStore(dateStore(item.created_at))}</small></span><b>${moneyStore(item.line_total, item.currency)}</b></div>`).join('') || '<p class="muted">لا توجد بنود محفوظة.</p>';
    const shipments = (order.shipments || []).map(shipment => `${labelValue(shipment.shipping_status)}${shipment.carrier_name ? ` · ${escStore(shipment.carrier_name)}` : ''}${shipment.tracking_code ? ` · ${escStore(shipment.tracking_code)}` : ''}${shipment.updated_at ? ` · ${escStore(dateStore(shipment.updated_at))}` : ''}`).join('؛ ') || 'لا يوجد سجل شحن';
    const events = (order.notifications || []).map(item => `${labelValue(item.event_type)} · ${labelValue(item.store_status)} · ${labelValue(item.match_status)} · ${escStore(dateStore(item.received_at))}`).join('؛ ') || 'لا توجد إشعارات مسجلة';
    const checks = (order.checks || []).map(item => `${labelValue(item.match_status)} · ${labelValue(item.event_type)} · ${escStore(dateStore(item.checked_at))}${Array.isArray(item.mismatch_fields) && item.mismatch_fields.length ? ` (${item.mismatch_fields.map(escStore).join('، ')})` : ''}`).join('؛ ') || 'لا توجد فحوص';
    const audit = (order.audit || []).map(item => `${labelValue(item.event_type)} · ${labelValue(item.actor_role)} · ${labelValue(item.source)} · ${escStore(dateStore(item.created_at))}`).join('؛ ') || 'لا توجد أحداث تشغيل';
    return `<article class="store-admin-order"><div class="store-admin-order-head"><div><small>رقم التتبع</small><strong dir="ltr">${escStore(order.tracking_number || '—')}</strong><small>معرّف الطلب: <code>${escStore(order.id)}</code></small></div><div>${labelValue(order.status)} · ${labelValue(order.reconciliation_status)}</div></div><div class="store-detail-overview"><span>المجموع الفرعي: <b>${moneyStore(order.subtotal, order.currency)}</b></span><span>الشحن: <b>${moneyStore(order.shipping_amount, order.currency)}</b></span><span>الإجمالي: <b>${moneyStore(order.total_amount ?? order.subtotal, order.currency)}</b></span><span>تاريخ الطلب: <b>${escStore(dateStore(order.created_at))}</b></span><span>مرجع المتجر: <b>${escStore(order.store_order_reference || '—')}</b></span><span>تتبع الطلب الموحد: <b dir="ltr">${escStore(order.checkout_tracking_number || '—')}</b></span></div><div class="store-detail-lines">${items}</div><details class="store-audit-details"><summary>الشحن والإشعارات والمطابقة والتدقيق</summary><div class="store-detail-info"><div><b>الشحن</b><span>${shipments}</span></div><div><b>الإشعارات</b><span>${events}</span></div><div><b>فحوص المطابقة</b><span>${checks}</span></div><div><b>أحداث التشغيل</b><span>${audit}</span></div>${order.failure_reason ? `<div><b>سبب الإخفاق</b><span>${escStore(order.failure_reason)}</span></div>` : ''}</div></details></article>`;
  }).join('');
}
function renderShipmentRows(rows) {
  return (rows || []).map(row => {
    const canVerify = !row.delivery_verified_at && ['handed_to_carrier', 'in_transit', 'out_for_delivery', 'delayed', 'delivered'].includes(row.shipping_status);
    const verification = row.delivery_verified_at
      ? `موثق من المنصة<small>${escStore(dateStore(row.delivery_verified_at))}</small><small>مرجع التحقق: ${escStore(row.delivery_verification_reference || '—')}</small>`
      : canVerify ? `<button class="ghost" type="button" data-verify-delivery="${escStore(row.request_id)}" data-delivered-at="${escStore(row.delivered_at || '')}">تحقق من التسليم</button><small>بعد مراجعة بوابة الناقل فقط</small>` : 'بانتظار تحديث الشحن';
    return `<tr><td dir="ltr">${escStore(row.order && row.order.tracking_number || row.request_id)}<small>${escStore(row.request_id)}</small></td><td>${labelValue(row.order && row.order.status)}</td><td>${escStore(row.carrier_name || '—')}</td><td dir="ltr">${escStore(row.tracking_code || '—')}</td><td>${labelValue(row.shipping_status)}</td><td>${escStore(dateStore(row.estimated_delivery_at))}</td><td>${escStore(dateStore(row.delivered_at))}</td><td>${verification}</td><td>${escStore(row.status_note || '—')}</td><td>${escStore(dateStore(row.created_at))}<small>آخر تحديث: ${escStore(dateStore(row.updated_at))}</small></td></tr>`;
  }).join('');
}
function renderCommissionRows(rows) {
  return (rows || []).map(row => {
    const item = row.item || {}, order = row.order || {}, product = item.product || {}, name = product.product && product.product.name || product.name || '—';
    const currency = product.currency || item.currency || '';
    const identifier = item.platform_order_number || order.tracking_number || order.id || '—';
    const merchantReference = item.merchant_order_reference || order.store_order_reference || '—';
    const settlement = row.status === 'payable' ? `<button class="ghost" type="button" data-settle-commission="${escStore(row.id)}">تسجيل التسوية</button>`
      : row.status === 'paid' ? `مدفوعة${row.payment_reference ? `<small>مرجع الدفع: ${escStore(row.payment_reference)}</small>` : ''}` : '—';
    return `<tr><td>${labelValue(row.status)}<small>معرّف العمولة: <code>${escStore(row.id)}</code></small></td><td>${nStore(row.rate)}%</td><td><strong>${moneyStore(row.amount, currency)}</strong></td><td>${escStore(name)}<small>${escStore(product.product && product.product.brand_name || product.brand_name || '')}</small></td><td>${nStore(item.quantity)}</td><td>${moneyStore(item.price_at_time ?? item.unit_price, currency)}<small>إجمالي المنتجات: ${moneyStore(item.line_total, currency)}</small></td><td dir="ltr">${escStore(identifier)}<small>مرجع التاجر: ${escStore(merchantReference)}</small></td><td>${row.return_deadline_at ? escStore(dateStore(row.return_deadline_at)) : 'بانتظار إثبات التسليم/المهلة'}<small>مدة الاسترجاع: ${row.return_window_days ? `${nStore(row.return_window_days)} يومًا` : 'غير محددة'}</small></td><td>${settlement}</td><td>${escStore(dateStore(row.created_at))}<small>آخر تحديث: ${escStore(dateStore(row.updated_at))}</small></td></tr>`;
  }).join('');
}
function renderSyncRows(rows) {
  return (rows || []).map(row => `<tr><td>${labelValue(row.status)}</td><td>${nStore(row.records_count)}</td><td>${escStore(dateStore(row.created_at))}</td><td>${escStore(dateStore(row.updated_at))}</td></tr>`).join('');
}
function renderReconciliationRows(rows) {
  const checks = (rows || []).flatMap(request => {
    const related = request.checks || [];
    return related.length ? related.map(check => ({ ...check, order: request })) : [{ tracking_number: request.tracking_number, event_type: '—', match_status: request.reconciliation_status || 'pending', mismatch_fields: [], checked_at: null, order: request }];
  });
  return checks.map(row => `<tr><td dir="ltr">${escStore(row.tracking_number || '—')}<small>${escStore(row.order && row.order.id || '—')}</small></td><td>${labelValue(row.event_type)}<small>${escStore(row.notification_id || '—')}</small></td><td>${labelValue(row.match_status)}</td><td>${Array.isArray(row.mismatch_fields) && row.mismatch_fields.length ? row.mismatch_fields.map(escStore).join('، ') : '—'}</td><td>${labelValue(row.order && row.order.status)}</td><td>${escStore(dateStore(row.checked_at))}<small>آخر تعديل للطلب: ${escStore(dateStore(row.order && row.order.updated_at))}</small></td></tr>`).join('');
}
function renderSectionRecords(section, records) {
  if (section === 'catalog') return renderCatalogRows(records);
  if (section === 'offers') return renderOfferRows(records);
  if (section === 'orders') return renderOrderRows(records);
  if (section === 'shipments') return renderShipmentRows(records);
  if (section === 'commissions') return renderCommissionRows(records);
  if (section === 'sync') return renderSyncRows(records);
  if (section === 'reconciliation') return renderReconciliationRows(records);
  return '';
}
function renderSection(data) {
  const rows = renderSectionRecords(data.section, data.records || []);
  if (data.section === 'overview') return renderOverview(data);
  const tableHeaders = {
    catalog: ['العطر', 'العلامة', 'الحجم', 'السعر', 'المخزون', 'التوفر', 'المزامنة والمصدر', 'آخر مزامنة', 'الرابط'],
    offers: ['العرض', 'العطر', 'العلامة', 'الخصم', 'الحالة', 'يبدأ', 'ينتهي'],
    shipments: ['رقم الطلب', 'حالة الطلب', 'شركة الشحن', 'رقم التتبع', 'حالة الشحن', 'التسليم المتوقع', 'تم التسليم', 'تحقق المنصة', 'ملاحظة التشغيل', 'تاريخ السجل والتحديث'],
    commissions: ['الحالة', 'النسبة', 'قيمة العمولة', 'المنتج', 'الكمية', 'سعر الوحدة/إجمالي المنتجات', 'رقم المنصة/مرجع التاجر', 'نهاية مهلة الإرجاع', 'التسوية', 'تاريخ التسجيل'],
    sync: ['الحالة', 'عدد السجلات', 'بدأت/سُجلت', 'آخر تحديث'],
    reconciliation: ['رقم التتبع', 'نوع الحدث', 'نتيجة المطابقة', 'الحقول المختلفة', 'حالة الطلب', 'وقت الفحص']
  };
  if (data.section === 'orders') return `<div class="store-admin-order-list" data-section-rows>${rows || '<p class="empty">لا توجد طلبات في هذا القسم</p>'}</div>`;
  return tableMarkup(tableHeaders[data.section] || [], rows);
}
async function loadStoreSection(section, append = false) {
  if (!stateStore.selected || stateStore.busy) return;
  stateStore.busy = true;
  stateStore.section = section;
  const panel = document.querySelector('#storeDetail');
  panel.hidden = false;
  document.querySelector('#storeDetailTitle').textContent = `تفاصيل ${stateStore.selected.name || 'المتجر'} · ${sectionLabels[section]}`;
  document.querySelector('#storeDetailSummary').textContent = 'بيانات إدارية للقراءة فقط؛ تفاصيل اتصال العملاء والحمولات الخام غير معروضة هنا.';
  document.querySelector('#storeDetailError').hidden = true;
  document.querySelector('#storeDetailMore').disabled = true;
  document.querySelector('#storeDetailMore').hidden = true;
  setDetailFilterOptions(section);
  for (const button of document.querySelectorAll('[data-store-section]')) button.setAttribute('aria-selected', String(button.dataset.storeSection === section));
  const offset = append ? stateStore.offset : 0;
  if (!append) {
    stateStore.offset = 0;
    document.querySelector('#storeDetailContent').innerHTML = '<p class="muted">جارٍ تحميل بيانات القسم…</p>';
  }
  try {
    const params = new URLSearchParams({ storeId: stateStore.selected.id, section, limit: String(stateStore.limit), offset: String(offset) });
    if (section === 'orders' || section === 'commissions') {
      const filters = detailFilterParams();
      for (const [key, value] of filters) if (value) params.set(key, value);
    }
    const response = await fetch(`/api/platform-store-detail?${params.toString()}`, { headers: Portal.auth() });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'تعذر تحميل التفاصيل');
    const html = renderSection(data);
    if (!append) document.querySelector('#storeDetailContent').innerHTML = html;
    if (!append && section === 'overview') loadStoreAccounts();
    else {
      const rowsContainer = document.querySelector('#storeDetailContent [data-section-rows]');
      const rowsHtml = renderSectionRecords(section, data.records || []);
      if (rowsContainer && rowsHtml) rowsContainer.insertAdjacentHTML('beforeend', rowsHtml);
    }
    stateStore.offset = offset + (data.records || []).length;
    stateStore.hasMore = Boolean(data.hasMore);
    const more = document.querySelector('#storeDetailMore');
    more.hidden = !stateStore.hasMore;
    more.disabled = false;
  } catch (error) {
    if (!append) document.querySelector('#storeDetailContent').innerHTML = '';
    showDetailError(error);
    document.querySelector('#storeDetailMore').disabled = false;
  } finally {
    stateStore.busy = false;
  }
}
const accountErrors = {
  invalid_email: 'اكتب بريدًا إلكترونيًا صحيحًا.',
  invalid_store_id: 'المتجر المطلوب غير صحيح.',
  invalid_account_id: 'الربط المطلوب غير صحيح.',
  store_not_found: 'المتجر لم يعد موجودًا، حدّث القائمة.',
  user_not_found: 'لا يوجد حساب مسجّل بهذا البريد. اطلب من صاحب المتجر أن ينشئ حسابًا في الموقع أولًا.',
  email_not_confirmed: 'هذا الحساب لم يؤكد بريده بعد. اطلب منه فتح رسالة التأكيد ثم أعد المحاولة.',
  platform_admin_not_linkable: 'هذا حساب مدير منصة ولا يُربط بمتجر.',
  customer_has_order_history: 'هذا الحساب عميل لديه طلبات سابقة، وتحويله إلى حساب متجر يُخفي سجل طلباته. استخدم بريدًا جديدًا للمتجر.',
  account_not_found: 'هذا الربط لم يعد موجودًا، حدّث القائمة.',
  store_accounts_unavailable: 'تعذر تحميل حسابات المتجر الآن، حاول بعد قليل.',
  store_accounts_request_failed: 'تعذر تنفيذ الطلب الآن، حاول بعد قليل.',
  store_account_link_failed: 'تعذر ربط الحساب الآن، حاول بعد قليل.',
  store_account_unlink_failed: 'تعذر فك الربط الآن، حاول بعد قليل.'
};
function accountErrorText(error) {
  const code = String(error && error.message !== undefined ? error.message : error || '');
  return accountErrors[code] || Portal.errorText(code, 'تعذر تنفيذ الطلب، حاول مرة أخرى.');
}
function showAccountsError(error) {
  const box = document.querySelector('#storeAccountsError');
  if (!box) return;
  box.textContent = error ? accountErrorText(error) : '';
  box.hidden = !error;
}
function accountRowsMarkup(accounts) {
  if (!accounts.length) return '<p class="empty">لا يوجد حساب مرتبط بهذا المتجر بعد، فلا أحد يقدر يدخل لوحته.</p>';
  const rows = accounts.map(account => `<tr><td dir="ltr">${escStore(account.email || '—')}</td><td>${escStore(account.fullName || '—')}</td><td>${labelValue(account.accountRole)}</td><td>${escStore(dateStore(account.createdAt))}</td><td><button class="ghost" type="button" data-unlink-account="${escStore(account.accountId)}" data-unlink-email="${escStore(account.email || '')}">فك الربط</button></td></tr>`).join('');
  return `<div class="activity-table-wrap"><table class="activity-table"><thead><tr><th>البريد</th><th>الاسم</th><th>الدور</th><th>مرتبط منذ</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>`;
}
async function refreshStoreCounts() {
  try {
    const response = await fetch('/api/platform-stores', { headers: Portal.auth() });
    const data = await response.json();
    if (!response.ok || !Array.isArray(data.stores)) return;
    stateStore.stores = data.stores;
    if (stateStore.selected) stateStore.selected = stateStore.stores.find(item => item.id === stateStore.selected.id) || stateStore.selected;
    renderStoreStats(stateStore.stores);
    renderStoreList();
  } catch (_) { /* the counts refresh on the next reload; the change itself is already saved */ }
}
async function storeAccountsRequest(method, payload, query) {
  const response = await fetch(`/api/platform-store-accounts${query || ''}`, {
    method,
    headers: payload ? { ...Portal.auth(), 'Content-Type': 'application/json' } : Portal.auth(),
    body: payload ? JSON.stringify(payload) : undefined
  });
  let data = null;
  try { data = await response.json(); } catch (_) { data = null; }
  if (!response.ok || !data || data.ok === false) throw new Error(data && data.error || 'store_accounts_request_failed');
  return data;
}
/* The code goes only when the field holds a different one: an empty or unchanged field leaves the store's code as it is (a store with orders refuses a change). */
function storeTermsPayload(storeId, returnWindowDays, orderCode, currentCode) {
  const body = { storeId, commissionRate: 15, returnWindowDays };
  const code = String(orderCode || '').trim().toUpperCase();
  if (code && code !== String(currentCode || '').toUpperCase()) body.orderCode = code;
  return body;
}
async function submitStoreTerms(form) {
  const store = stateStore.selected;
  const button = form.querySelector('button[type="submit"]');
  const returnWindowDays = Number(form.elements.returnWindowDays.value);
  const error = document.querySelector('#storeTermsError');
  if (!store || !Number.isInteger(returnWindowDays) || (button && button.disabled)) return;
  if (button) button.disabled = true;
  error.hidden = true;
  try {
    const response = await fetch('/api/platform-store-terms', { method: 'PUT', headers: { ...Portal.auth(), 'Content-Type': 'application/json' }, body: JSON.stringify(storeTermsPayload(store.id, returnWindowDays, form.elements.orderCode && form.elements.orderCode.value, store.order_code)) });
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error(data.error || 'store_terms_update_failed');
    Portal.toast('تم حفظ عمولة 15٪ ومدة الإرجاع لهذا المتجر.', 'info');
    await refreshStoreCounts();
    if (stateStore.selected) await loadStoreSection('overview');
  } catch (failure) {
    error.textContent = Portal.errorText(failure.message, 'تعذر حفظ شروط التعاقد.');
    error.hidden = false;
  } finally { if (button) button.disabled = false; }
}
async function settleCommission(button) {
  const commissionId = button.dataset.settleCommission;
  const paymentReference = window.prompt('أدخل مرجع التحويل/التسوية الذي يثبت دفع هذه العمولة:');
  if (paymentReference === null) return;
  const value = paymentReference.trim();
  if (!value || value.length > 160) return Portal.toast('مرجع التسوية مطلوب وبحد أقصى 160 حرفًا.', 'error');
  button.disabled = true;
  try {
    const response = await fetch('/api/platform-commission-payment', { method: 'POST', headers: { ...Portal.auth(), 'Content-Type': 'application/json' }, body: JSON.stringify({ commissionId, paymentReference: value }) });
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error(data.error || 'commission_payment_record_failed');
    Portal.toast('تم تسجيل العمولة كمدفوعة مع مرجع التسوية.', 'info');
    await loadStoreSection('commissions');
  } catch (failure) {
    button.disabled = false;
    Portal.toast(Portal.errorText(failure.message, 'تعذر تسجيل التسوية.'), 'error');
  }
}
async function verifyShipmentDelivery(button) {
  const requestId = button.dataset.verifyDelivery;
  const defaultTime = button.dataset.deliveredAt ? new Date(button.dataset.deliveredAt).toISOString() : new Date().toISOString();
  const deliveredAtText = window.prompt('بعد مراجعة بوابة شركة الشحن، أدخل وقت التسليم المثبت بصيغة ISO 8601 (مثال: 2026-11-04T14:30:00+02:00):', defaultTime);
  if (deliveredAtText === null) return;
  const deliveredAt = new Date(deliveredAtText.trim());
  if (Number.isNaN(deliveredAt.getTime()) || deliveredAt.getTime() > Date.now() + 5 * 60 * 1000) return Portal.toast('وقت التسليم غير صحيح أو يقع في المستقبل.', 'error');
  const evidenceReference = window.prompt('أدخل مرجعًا يمكن الرجوع إليه لإثبات التحقق من بوابة الناقل (رقم بوليصة/مرجع صفحة/ملاحظة):');
  if (evidenceReference === null) return;
  const evidence = evidenceReference.trim();
  if (evidence.length < 3 || evidence.length > 200) return Portal.toast('مرجع التحقق مطلوب وبحد أقصى 200 حرف.', 'error');
  button.disabled = true;
  try {
    const response = await fetch('/api/platform-verify-delivery', { method: 'POST', headers: { ...Portal.auth(), 'Content-Type': 'application/json' }, body: JSON.stringify({ requestId, deliveredAt: deliveredAt.toISOString(), evidenceReference: evidence }) });
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error(data.error || 'delivery_verification_failed');
    Portal.toast('تم توثيق التسليم وبدأ احتساب مهلة الإرجاع لهذا الطلب.', 'info');
    await loadStoreSection('shipments');
  } catch (failure) {
    button.disabled = false;
    Portal.toast(Portal.errorText(failure.message, 'تعذر توثيق التسليم.'), 'error');
  }
}
async function loadStoreAccounts() {
  const store = stateStore.selected;
  const body = document.querySelector('#storeAccountsBody');
  if (!store || !body) return;
  showAccountsError(null);
  try {
    const data = await storeAccountsRequest('GET', null, `?storeId=${encodeURIComponent(store.id)}`);
    if (stateStore.selected !== store || !document.querySelector('#storeAccountsBody')) return;
    body.innerHTML = accountRowsMarkup(data.accounts || []);
  } catch (error) {
    body.innerHTML = '';
    showAccountsError(error);
  }
}
async function submitStoreAccount(form) {
  const store = stateStore.selected;
  const button = form.querySelector('button[type="submit"]');
  const email = form.elements.email.value.trim();
  if (!store || !email || (button && button.disabled)) return;
  if (button) button.disabled = true;
  showAccountsError(null);
  try {
    const data = await storeAccountsRequest('POST', { storeId: store.id, email });
    form.reset();
    Portal.toast(data.alreadyLinked ? 'هذا الحساب مربوط بالمتجر من قبل.' : 'تم ربط الحساب بالمتجر.', 'info');
    await loadStoreAccounts();
    refreshStoreCounts();
  } catch (error) {
    showAccountsError(error);
  } finally {
    if (button) button.disabled = false;
  }
}
async function removeStoreAccount(button) {
  const email = button.dataset.unlinkEmail || 'هذا الحساب';
  if (!window.confirm(`فك ربط ${email} بالمتجر؟ لن يقدر بعدها على دخول لوحة المتجر.`)) return;
  button.disabled = true;
  showAccountsError(null);
  try {
    await storeAccountsRequest('DELETE', { accountId: button.dataset.unlinkAccount });
    Portal.toast('تم فك ربط الحساب.', 'info');
    await loadStoreAccounts();
    refreshStoreCounts();
  } catch (error) {
    button.disabled = false;
    showAccountsError(error);
  }
}
function openStore(storeId) {
  const store = stateStore.stores.find(item => item.id === storeId);
  if (!store) return;
  stateStore.selected = store;
  stateStore.offset = 0;
  document.querySelector('#storeDetail').hidden = false;
  loadStoreSection('overview');
  document.querySelector('#storeDetail').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function showStoreError(error) {
  if (document.querySelector('#login') && !document.querySelector('#login').hidden) {
    document.querySelector('#message').textContent = Portal.errorText(error, 'تعذر تسجيل الدخول');
    return;
  }
  const box = document.querySelector('#storeError');
  box.textContent = Portal.errorText(error, 'تعذر تحميل بيانات المتاجر');
  box.hidden = false;
}

document.querySelector('#refreshStores').addEventListener('click', () => loadStores().catch(showStoreError));
document.querySelector('#storeFilters').addEventListener('submit', event => { event.preventDefault(); renderStoreList(); });
document.querySelector('#storeFilters').elements.search.addEventListener('input', renderStoreList);
document.addEventListener('click', event => {
  const open = event.target.closest('[data-store-detail]');
  if (open) return openStore(open.dataset.storeDetail);
  const tab = event.target.closest('[data-store-section]');
  if (tab) return loadStoreSection(tab.dataset.storeSection);
  if (event.target.closest('#storeDetailMore')) return loadStoreSection(stateStore.section, true);
  if (event.target.closest('#unlinkedNotificationsMore')) return loadUnlinked('notifications', true);
  if (event.target.closest('#unlinkedEventsMore')) return loadUnlinked('events', true);
  const unlink = event.target.closest('[data-unlink-account]');
  if (unlink) return removeStoreAccount(unlink);
  const settle = event.target.closest('[data-settle-commission]');
  if (settle) return settleCommission(settle);
  const verify = event.target.closest('[data-verify-delivery]');
  if (verify) return verifyShipmentDelivery(verify);
  if (event.target.closest('#closeStoreDetail')) document.querySelector('#storeDetail').hidden = true;
});
document.addEventListener('submit', event => {
  const terms = event.target.closest && event.target.closest('#storeCommercialTermsForm');
  if (terms) { event.preventDefault(); return submitStoreTerms(terms); }
  const form = event.target.closest && event.target.closest('#storeAccountForm');
  if (form) { event.preventDefault(); submitStoreAccount(form); }
});
document.querySelector('#storeDetailFilters').addEventListener('submit', event => {
  event.preventDefault();
  stateStore.offset = 0;
  loadStoreSection(stateStore.section);
});
/* The shell (admin-shell.js) opens this page through its loader the first time it is shown, and again on «تحديث». */
AdminPages.register('stores', { load: () => loadStores(), onError: showStoreError });
