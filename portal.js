window.Portal = {
  session() {
    try { return JSON.parse(localStorage.getItem('elan_auth_session') || 'null'); }
    catch (_) { return null; }
  },
  login: async form => {
    let response, data;
    try {
      const cfg = await fetch('/api/config').then(result => result.json());
      // The "are you a person" check (turnstile.js). No site key configured: the token is '' and the request is exactly as it was.
      const captcha = window.ElanTurnstile ? await window.ElanTurnstile.token(form) : '';
      const credentials = { email: form.email.value.trim(), password: form.password.value };
      response = await fetch(`${cfg.url}/auth/v1/token?grant_type=password`, {
        method: 'POST',
        headers: { apikey: cfg.key, 'Content-Type': 'application/json' },
        body: JSON.stringify(window.ElanTurnstile ? window.ElanTurnstile.body(credentials, captcha) : credentials)
      });
      data = await response.json();
    } catch (error) {
      // A check that could not be completed already carries a sentence for the visitor.
      if (error && /^captcha_/.test(error.code || '')) throw error;
      throw new Error('تعذر الاتصال بالخدمة، تحقق من الإنترنت وحاول مرة أخرى.');
    }
    if (!response.ok || !data.access_token) {
      throw new Error(Portal.errorMessages[data.error_code] || Portal.errorMessages[data.error] || 'تعذر تسجيل الدخول، حاول مرة أخرى.');
    }
    localStorage.setItem('elan_auth_session', JSON.stringify(data));
    return data;
  },
  auth() {
    const session = Portal.session();
    return session && session.access_token ? { Authorization: `Bearer ${session.access_token}` } : {};
  },
  logout: async () => {
    try {
      const identity = window.GuestIdentity;
      if (identity && typeof identity.prepareLogout === 'function') {
        await Promise.race([identity.prepareLogout(), new Promise(resolve => setTimeout(resolve, 1500))]);
      }
    } catch (_) {}
    try { if (window.ElanAuth) await window.ElanAuth.signOut(); } catch (_) {}
    localStorage.removeItem('elan_auth_session');
    try { sessionStorage.setItem('elan_flash', 'logout'); } catch (_) {}   // the page that loads next says goodbye on screen
    // The cart is saved in the account, so the browser's copy of it is only a cache. A later sign-in on a shared device
    // would merge it into somebody else's cart, so it goes. The orders copy (elan_orders) is left as it is: the
    // order history lives in the database and logging out never touches it. The favourites are saved in the account too,
    // so their local copy goes with the cart.
    try {
      localStorage.removeItem('elan_cart');
      localStorage.removeItem('elan_cart_owner');
      localStorage.removeItem('elan_favs');
      localStorage.removeItem('elan_favs_owner');
    } catch (_) {}
    location.reload();
  },
  notifications: { items: [], timer: null, lastSeen: null }
};

Portal.escape = value => String(value ?? '').replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
}[character]));

// A tracking number starts with digits (<customer>-<date>-ELAN-<store>-<n>-<n>, with -1, -2 on a product line). Inside an Arabic sentence the browser would
// lay its parts out in the wrong order, so a sentence that may carry one is written with Portal.escapeText, which keeps each number left-to-right as one piece.
Portal.TRACKING_IN_TEXT = /\b\d{1,9}-\d{8}-ELAN-[A-Z][A-Z0-9]{1,15}-\d{6,}-\d{4,}(?:-\d{1,3})?\b/g;
Portal.escapeText = value => Portal.escape(value).replace(Portal.TRACKING_IN_TEXT, '<bdi dir="ltr">$&</bdi>');

// The API and Supabase answer with English codes; the portals are Arabic, so a person never sees a raw code.
Portal.errorMessages = {
  invalid_credentials: 'البريد الإلكتروني أو كلمة المرور غير صحيحة.',
  invalid_grant: 'البريد الإلكتروني أو كلمة المرور غير صحيحة.',
  captcha_failed: 'لم يكتمل التحقق الأمني. حاول مرة أخرى.',
  email_not_confirmed: 'لم يتم تأكيد البريد الإلكتروني بعد، افتح رسالة التأكيد أولًا.',
  over_request_rate_limit: 'محاولات كثيرة، انتظر قليلًا ثم حاول مرة أخرى.',
  over_email_send_rate_limit: 'محاولات كثيرة، انتظر قليلًا ثم حاول مرة أخرى.',
  too_many_requests: 'محاولات كثيرة، انتظر قليلًا ثم حاول مرة أخرى.',
  unauthorized: 'انتهت جلسة الدخول، سجّل الدخول من جديد.',
  first_notices_unavailable: 'تعذر تحميل الإشعارات الأولى الآن، حاول بعد قليل.',
  platform_alerts_unavailable: 'تعذر تحديث الرسائل الآن، حاول بعد قليل.',
  notice_not_found: 'هذا الإشعار لم يعد موجودًا.',
  invalid_notice_id: 'رقم الإشعار غير صحيح.',
  invalid_search: 'اكتب في البحث حروفًا إنجليزية وأرقامًا وشرطة فقط.',
  invalid_type: 'نوع الرسالة المطلوب غير صحيح.',
  notification_update_failed: 'تعذر تحديث حالة الرسالة، حاول مرة أخرى.',
  notification_id_required: 'اختر الرسالة المطلوبة أولًا.',
  login_required: 'انتهت جلسة الدخول، سجّل الدخول من جديد.',
  forbidden: 'هذا الحساب غير مصرح له بفتح هذه الصفحة.',
  role_check_failed: 'تعذر التحقق من صلاحية الحساب الآن، حاول بعد قليل.',
  supabase_service_configuration_missing: 'الخدمة غير مهيأة حاليًا، تواصل مع مسؤول المنصة.',
  invalid_page: 'رقم الصفحة المطلوبة غير صحيح.',
  invalid_order_endpoint: 'عنوان استقبال الطلبات غير صالح: يجب أن يكون عنوان https كاملًا بلا منفذ ولا بيانات دخول.',
  invalid_payment_hosts: 'مضيفات نافذة الدفع غير صالحة: اكتب اسم المضيف فقط (مثل pay.store.example) بلا https ولا مسار ولا منفذ، وحتى عشرة مضيفات مفصولة بفاصلة.',
  customer_data_unavailable: 'تعذر تحميل بيانات العملاء الآن، حاول بعد قليل.',
  customer_cart_data_unavailable: 'تعذر تحميل سلال العملاء الآن، حاول بعد قليل.',
  customer_activity_unavailable: 'تعذر تحميل سجل النشاط الآن، حاول بعد قليل.',
  customer_search_history_unavailable: 'تعذر تحميل سجل البحث الآن، حاول بعد قليل.',
  customer_not_found: 'لم يعد هذا العميل موجودًا، حدّث القائمة.',
  invalid_customer: 'بيانات العميل المطلوبة غير صحيحة.',
  guest_analytics_unavailable: 'تعذر تحميل التحليلات الآن، حاول بعد قليل.',
  store_order_read_failed: 'تعذر تحميل الطلبات الآن، حاول بعد قليل.',
  dashboard_read_failed: 'تعذر تحميل الطلبات الآن، حاول بعد قليل.',
  supabase_read_failed: 'تعذر تحميل الطلبات الآن، حاول بعد قليل.',
  customer_dashboard_failed: 'تعذر تحميل طلباتك الآن، حاول بعد قليل.',
  method_not_allowed: 'الطلب غير مدعوم.',
  invalid_status: 'حالة الطلب المطلوبة غير صحيحة.',
  invalid_match_status: 'حالة المطابقة المطلوبة غير صحيحة.',
  invalid_date: 'التاريخ المدخل غير صحيح.',
  store_access_denied: 'هذا الطلب لا يتبع متجرك.',
  reason_required: 'اكتب السبب الذي سيراه العميل ثم أعد المحاولة.',
  store_access_check_failed: 'تعذر التحقق من ربط حسابك بالمتجر الآن، حاول بعد قليل.',
  store_dashboard_failed: 'تعذر تحميل طلبات المتجر الآن، حاول بعد قليل.',
  invalid_status_transition: 'لا يمكن نقل الطلب إلى هذه الحالة من حالته الحالية.',
  order_status_changed: 'تغيّرت حالة الطلب قبل تنفيذ التحديث.',
  financial_update_locked: 'لا يمكن تعديل المبالغ بعد شحن الطلب.',
  order_not_found: 'هذا الطلب لم يعد موجودًا.',
  invalid_request_id: 'رقم الطلب غير صحيح.',
  invalid_amount: 'المبلغ المدخل غير صحيح.',
  store_update_failed: 'تعذر تحديث الطلب الآن، حاول بعد قليل.',
  supabase_update_failed: 'تعذر حفظ التحديث الآن، حاول بعد قليل.',
  order_not_shippable: 'لا يمكن تسجيل شحن لطلب مرفوض أو ملغى.',
  invalid_shipping_transition: 'لا يمكن الرجوع إلى حالة شحن سابقة.',
  shipment_status_changed: 'تغيّرت حالة الشحنة قبل حفظ التحديث.',
  shipment_read_failed: 'تعذر قراءة بيانات الشحن الآن، حاول بعد قليل.',
  shipment_save_failed: 'تعذر حفظ بيانات الشحن الآن، حاول بعد قليل.',
  shipment_update_failed: 'تعذر حفظ بيانات الشحن الآن، حاول بعد قليل.',
  'estimatedDeliveryAt is invalid': 'تاريخ التسليم المتوقع غير صحيح.',
  'requestId and valid status are required': 'بيانات التحديث غير مكتملة، حدّث الصفحة وحاول مرة أخرى.',
  'requestId and valid shippingStatus are required': 'بيانات الشحن غير مكتملة، حدّث الصفحة وحاول مرة أخرى.',
  invalid_store_id: 'المتجر المطلوب غير صحيح.',
  request_failed: 'تعذر تحميل البيانات، حاول مرة أخرى.',
  order_summary_unavailable: 'تعذر تحميل ملخص الطلبات الآن، حاول بعد قليل.',
  product_rankings_unavailable: 'تعذر تحميل ترتيب العطور الآن، حاول بعد قليل.',
  invalid_limit: 'عدد الصفوف المطلوب غير صحيح.',
  customer_summary_unavailable: 'تعذر تحميل ملخص العملاء الآن، حاول بعد قليل.',
  store_data_unavailable: 'تعذر تحميل بيانات المتاجر الآن، حاول بعد قليل.',
  store_summary_incomplete: 'ملخص المتاجر غير مكتمل الآن، حدّث الصفحة بعد قليل.',
  unlinked_store_data_unavailable: 'تعذر تحميل سجلات التشغيل غير المرتبطة الآن، حاول بعد قليل.',
  audit_log_unavailable: 'تعذر تحميل سجل العمليات الآن، حاول بعد قليل.',
  store_detail_unavailable: 'تعذر تحميل تفاصيل المتجر الآن، حاول بعد قليل.',
  store_not_found: 'هذا المتجر لم يعد موجودًا، حدّث القائمة.',
  invalid_store_detail_request: 'طلب تفاصيل المتجر غير صحيح، حدّث الصفحة.',
  invalid_unlinked_record_type: 'نوع السجلات المطلوب غير صحيح، حدّث الصفحة.',
  invalid_order_status: 'حالة الطلب المطلوبة غير صحيحة.',
  invalid_reconciliation_status: 'حالة المطابقة المطلوبة غير صحيحة.',
  invalid_commission_status: 'حالة العمولة المطلوبة غير صحيحة.',
  invalid_return_window: 'مدة الإرجاع يجب أن تكون بين يوم واحد و365 يومًا.',
  commission_rate_fixed: 'نسبة العمولة المتفق عليها حاليًا ثابتة عند 15٪.',
  store_terms_update_failed: 'تعذر حفظ شروط التعاقد لهذا المتجر.',
  invalid_order_code: 'كود المتجر حروف إنجليزية كبيرة وأرقام فقط، يبدأ بحرف، من حرفين إلى 16.',
  order_code_taken: 'هذا الكود مستعمل لمتجر آخر، اختر كودًا مختلفًا.',
  order_code_locked: 'لا يتغيّر كود المتجر بعد أن صار له طلبات.',
  invalid_commission_id: 'رقم سجل العمولة غير صحيح.',
  payment_reference_required: 'أدخل مرجع التحويل/التسوية (حتى 160 حرفًا).',
  commission_not_found: 'سجل العمولة غير موجود.',
  commission_not_payable: 'لا يمكن تسجيل التسوية قبل أن تصبح العمولة مستحقة.',
  commission_belongs_to_claim: 'هذه العمولة داخل مطالبة طلبها؛ يُسجَّل سدادها من صفحة «المطالبات والمديونيات».',
  commission_payment_record_failed: 'تعذر تسجيل تسوية العمولة.',
  settlement_data_unavailable: 'تعذر تحميل تسويات العمولات الآن، حاول بعد قليل.',
  invalid_settlement_status: 'حالة التسوية المطلوبة غير صحيحة.',
  invalid_settlement_action: 'إجراء التسوية المطلوب غير صحيح.',
  invalid_settlementId: 'رقم التسوية غير صحيح.',
  evidence_reference_required: 'أدخل مرجع إثبات التحويل.',
  evidence_file_required: 'اختر ملف إثبات الدفع.',
  evidence_file_too_large: 'حجم ملف الإثبات يتجاوز 10 ميجابايت.',
  unsupported_evidence_type: 'يسمح فقط بملفات PDF أو JPG أو PNG.',
  invalid_evidence_file: 'ملف الإثبات غير صالح أو لا يطابق نوعه المعلن.',
  evidence_upload_failed: 'تعذر رفع ملف إثبات الدفع.',
  evidence_record_failed: 'تعذر تسجيل ملف إثبات الدفع.',
  evidence_not_found: 'ملف الإثبات غير موجود.',
  evidence_sign_failed: 'تعذر إنشاء رابط مؤقت لملف الإثبات.',
  invalid_evidence_identifier: 'معرّف ملف الإثبات غير صالح.',
  invalid_evidence_reference: 'مرجع إثبات التحويل غير صحيح.',
  settlement_or_commission_not_found: 'التسوية أو العمولة غير موجودة.',
  settlement_state_conflict: 'لا يمكن تنفيذ الإجراء من حالة التسوية الحالية.',
  commission_settlement_failed: 'تعذر تحديث تسوية العمولة.',
  invalid_delivery_evidence: 'أدخل وقت التسليم المثبت ومرجع تحقق صالحًا.',
  delivery_already_verified: 'تم توثيق تسليم هذا الطلب من قبل.',
  delivery_verification_conflict: 'تعذر تأكيد التسليم؛ راجع حالة الشحن وتاريخ التسليم.',
  delivery_verification_failed: 'تعذر حفظ توثيق التسليم.',
  shipment_not_found: 'لا يوجد سجل شحن لهذا الطلب.',
  weak_password: 'كلمة المرور ضعيفة، اختر كلمة أطول وأصعب في التخمين.',
  same_password: 'كلمة المرور الجديدة يجب أن تختلف عن القديمة.',
  email_address_invalid: 'البريد الإلكتروني غير صحيح.',
  validation_failed: 'البيانات المدخلة غير صحيحة.',
  payment_method_required: 'أضف طريقة دفع واحدة على الأقل في قسم «طرق الدفع» قبل تأكيد الطلبات.',
  payment_required: 'لا يمكن تجهيز الطلب أو شحنه قبل أن يسجّل العميل الدفع أو يختار الدفع عند الاستلام.',
  payment_terms_fixed: 'شروط الدفع ثُبّتت عند تأكيد الطلب ولا تتغير.',
  invalid_payment_page: 'اكتب عنوان صفحة الدفع كاملًا ويبدأ بـ https://',
  online_method_needs_page: 'الدفع الإلكتروني يحتاج عنوان صفحة دفع.',
  cod_has_no_payment_page: 'الدفع عند الاستلام لا يحتاج عنوان صفحة دفع.',
  label_required: 'اكتب اسم طريقة الدفع كما يراه العميل (80 حرفًا على الأكثر).',
  hosted_config_must_be_public: 'لا تكتب أسرارًا أو بيانات بطاقات هنا؛ صفحة الدفع لدى المتجر تتولى ذلك.',
  invalid_payment_method: 'بيانات طريقة الدفع غير صحيحة.',
  payment_method_save_failed: 'تعذر حفظ طريقة الدفع الآن، حاول بعد قليل.',
  payment_methods_failed: 'تعذر تحميل طرق الدفع الآن، حاول بعد قليل.',
  store_required: 'حدّد المتجر أولًا.',
  session_not_found: 'انتهت صلاحية الرابط، اطلب رابطًا جديدًا.',
  bad_jwt: 'انتهت صلاحية الرابط، اطلب رابطًا جديدًا.'
};
Portal.errorText = (error, fallback) => {
  const raw = String(error && error.message !== undefined ? error.message : error == null ? '' : error).trim();
  if (Portal.errorMessages[raw]) return Portal.errorMessages[raw];
  if (/[؀-ۿ]/.test(raw)) return raw;
  if (/failed to fetch|networkerror|load failed|network request failed/i.test(raw)) return 'تعذر الاتصال بالخدمة، تحقق من الإنترنت وحاول مرة أخرى.';
  const text = fallback || 'حدث خطأ غير متوقع، حاول مرة أخرى.';
  // An API code we have no sentence for is kept in brackets, so support can still tell what failed.
  return /^[a-z][a-z0-9_]{2,60}$/.test(raw) ? `${text} (${raw})` : text;
};

Portal.toast = (text, kind = 'info') => {
  let box = document.querySelector('#portalToast');
  if (!box) {
    box = document.createElement('div');
    box.id = 'portalToast';
    document.body.appendChild(box);
  }
  const item = document.createElement('div');
  item.className = `portal-toast ${kind}`;
  item.textContent = text;
  box.appendChild(item);
  setTimeout(() => item.remove(), 5000);
};

function notificationOrderDetails(order) {
  if (!order || typeof order !== 'object') return '';
  const esc = value => Portal.escape(value == null || value === '' ? '—' : value);
  const amount = value => Number.isFinite(Number(value)) ? Number(value).toLocaleString('ar-EG', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—';
  const customer = order.customer || {}, store = order.store || {};
  const shipment = order.shipment || {};
  const statusLabels = { awaiting_store_confirmation: 'بانتظار المتجر', store_confirmed: 'تم التأكيد', processing: 'قيد التجهيز', shipped: 'تم الشحن', delivered: 'تم التسليم', completed: 'مكتمل', needs_review: 'يحتاج مراجعة', store_rejected: 'مرفوض', store_cancelled: 'ملغى', cancelled: 'ملغى', preparing: 'قيد التجهيز', handed_to_carrier: 'سُلّم لشركة الشحن', in_transit: 'في الطريق', out_for_delivery: 'خرج للتسليم', delayed: 'متأخر', returned: 'مرتجع' };
  const statusLabel = value => esc(statusLabels[value] || value);
  const items = Array.isArray(order.items) ? order.items.slice(0, 100).map(item => `<li><b>${esc(item.productName || 'منتج')}</b>${item.brandName ? ` · ${esc(item.brandName)}` : ''}${item.size ? ` · ${esc(item.size)}` : ''} × ${esc(item.quantity)}<small>${amount(item.unitPrice)} ${esc(order.currency || '')} للواحدة · الإجمالي ${amount(item.lineTotal)} ${esc(order.currency || '')}</small></li>`).join('') : '';
  const tracking = order.trackingNumber ? `<b dir="ltr">${esc(order.trackingNumber)}</b>` : '—';
  const result = order.matched === true ? 'مطابق' : order.matched === false ? `يحتاج مراجعة${Array.isArray(order.mismatches) && order.mismatches.length ? `: ${order.mismatches.map(esc).join('، ')}` : ''}` : '—';
  const totals = order.shipping != null || order.total != null ? `<br><b>شحن المتجر:</b> ${amount(order.shipping)} ${esc(order.currency || '')}<br><b>إجمالي المتجر:</b> ${amount(order.total)} ${esc(order.currency || '')}` : '';
  const shipmentDetails = shipment.carrier || shipment.trackingCode || shipment.status ? `<p><b>الشحن:</b> ${statusLabel(shipment.status)} · ${esc(shipment.carrier)} · <span dir="ltr">${esc(shipment.trackingCode)}</span></p>` : '';
  return `<details class="notification-order-details"><summary>تفاصيل الطلب · ${tracking}</summary><div class="notification-order-body"><p><b>المتجر:</b> ${esc(store.name)}<br><b>رقم التتبع الموحد:</b> <span dir="ltr">${esc(order.checkoutTrackingNumber || order.trackingNumber)}</span><br><b>رقم طلب المتجر:</b> <span dir="ltr">${esc(order.storeOrderReference)}</span><br><b>حالة الطلب:</b> ${statusLabel(order.status)}<br><b>المطابقة:</b> ${result}<br><b>قيمة السلة:</b> ${amount(order.subtotal)} ${esc(order.currency || '')}${totals}<br><b>عدد البنود:</b> ${esc(order.itemCount)}</p><p><b>اسم العميل:</b> ${esc(customer.name)}<br><b>الهاتف:</b> <span dir="ltr">${esc(customer.phone)}</span><br><b>البريد:</b> <span dir="ltr">${esc(customer.email)}</span><br><b>العنوان:</b> ${esc(customer.address)}<br><b>ملاحظات:</b> ${esc(customer.notes)}</p>${shipmentDetails}<ul>${items || '<li>لا توجد بنود مسجلة</li>'}</ul></div></details>`;
}

Portal.renderNotifications = () => {
  const wrap = document.querySelector('#portalNotifications');
  if (!wrap) return;
  const list = Portal.notifications.items;
  const unread = list.filter(notification => !notification.is_read).length;
  const count = wrap.querySelector('[data-notification-count]');
  count.textContent = unread > 99 ? '99+' : String(unread);
  count.hidden = unread === 0;
  wrap.querySelector('[data-notification-list]').innerHTML = list.length
    ? list.map(notification => `<article class="notification-entry"><button class="notification-row ${notification.is_read ? 'read' : 'unread'}" data-notification-id="${Portal.escape(notification.id)}"><span class="notification-dot"></span><span><b>${Portal.escapeText(notification.title)}</b><small>${Portal.escapeText(notification.body)}</small><em>${new Date(notification.created_at).toLocaleString('ar-EG')}</em></span></button>${notificationOrderDetails(notification.order)}</article>`).join('')
    : '<p class="notification-empty">لا توجد إشعارات</p>';
};

Portal.refreshNotifications = async (announce = false) => {
  if (!Portal.session()) return;
  try {
    const response = await fetch('/api/notifications?limit=50', { headers: Portal.auth() });
    const data = await response.json();
    if (!response.ok || !Array.isArray(data.notifications)) return;
    const previous = Portal.notifications.lastSeen;
    Portal.notifications.items = data.notifications;
    Portal.notifications.lastSeen = Portal.notifications.items[0]?.id || previous;
    Portal.renderNotifications();
    if (announce && previous && Portal.notifications.items[0]?.id !== previous) {
      Portal.toast(Portal.notifications.items[0].title, 'warning');
    }
  } catch (_) {}
};

Portal.startNotifications = async () => {
  if (document.querySelector('#portalNotifications')) return;
  // The admin panel has its own alert centre (admin-alerts.js: sound, messages, first-notice counter) and one bell of its own.
  if (document.body && document.body.hasAttribute('data-own-alerts')) return;
  const header = document.querySelector('header');
  if (!header) return;
  const box = document.createElement('div');
  box.id = 'portalNotifications';
  box.innerHTML = '<button class="notification-bell" aria-label="الإشعارات" data-notification-toggle>الإشعارات <span data-notification-count hidden>0</span></button><div class="notification-popover" hidden><div class="notification-head"><b>الإشعارات</b><button data-notification-close>×</button></div><div data-notification-list></div></div>';
  header.appendChild(box);
  box.addEventListener('click', async event => {
    if (event.target.closest('[data-notification-toggle]')) {
      box.querySelector('.notification-popover').hidden = !box.querySelector('.notification-popover').hidden;
      return;
    }
    if (event.target.closest('[data-notification-close]')) {
      box.querySelector('.notification-popover').hidden = true;
      return;
    }
    const row = event.target.closest('[data-notification-id]');
    if (!row) return;
    try {
      const response = await fetch('/api/notifications', {
        method: 'PATCH',
        headers: { ...Portal.auth(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: row.dataset.notificationId })
      });
      if (!response.ok) return;
      const item = Portal.notifications.items.find(notification => notification.id === row.dataset.notificationId);
      if (item) item.is_read = true;
      Portal.renderNotifications();
    } catch (_) {}
  });
  await Portal.refreshNotifications();
  if (Portal.notifications.timer) clearInterval(Portal.notifications.timer);
  Portal.notifications.timer = setInterval(() => { if (!document.hidden) Portal.refreshNotifications(true); }, 30000);
};

document.addEventListener('click', event => {
  if (event.target.id === 'logout') Portal.logout();
});
window.addEventListener('elan-auth-expired', () => {
  Portal.toast('انتهت جلسة الدخول، سجّل الدخول من جديد', 'warning');
  setTimeout(() => location.reload(), 2500);
});
/* The goodbye after signing out is shown by the page that loads next (the storefront does the same with the same key). */
Portal.showFlash = () => {
  let flash = '';
  try { flash = sessionStorage.getItem('elan_flash') || ''; sessionStorage.removeItem('elan_flash'); } catch (_) {}
  if (flash === 'logout') Portal.toast('تم تسجيل الخروج بنجاح');
};
Portal.welcomeText = 'أهلًا ومرحبًا بك ونتمنى لك رحلة تسويقية ممتعة';
document.addEventListener('DOMContentLoaded', () => { Portal.showFlash(); Portal.startNotifications(); });
