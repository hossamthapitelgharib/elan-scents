# Élan Scents على Cloudflare Workers

الموقع كله (الملفات الثابتة + `/api/*` + محرر المالك) يعمل من Worker واحد باسم `elan-scents`.
هذا هو مضيف المشروع (قرار حسام 2026-10-22). على Railway بقيت خدمة `elan-editor` فقط، تحوّل لينك المحرر القديم إلى هنا.

## ماذا يوجد في المستودع
- `wrangler.jsonc`: إعداد الـ Worker (الاسم، مجلد الملفات الثابتة `dist/`، المسارات التي يعمل فيها الكود أولاً، المتغيرات غير السرية).
- `scripts/build-cloudflare.js`: يُشغَّل تلقائياً قبل كل نشر (`build.command`). يبني `dist/` (نفس الملفات العامة التي يقدّمها `railway/server.js` بالضبط، مع ملف `_headers` مولَّد من `vercel.json`) ويضمّ صفحات المحرر الخاصة داخل الـ Worker (`cloudflare/generated/`، غير مرفوع).
- `cloudflare/worker-core.js`: يحوّل الطلب إلى `req`/`res` على طريقة Node ويشغّل نفس ملفات `api/*.js` و`railway/editor-host.js` بدون تعديل في منطقها.
- فيديو الصفحة الرئيسية (`assets/hero.mp4`) يمر عبر الـ Worker (`run_worker_first`) لأن طبقة الملفات الثابتة في Cloudflare لا تردّ على طلبات `Range` (تعيد الملف كاملاً بـ 200) وSafari/iPhone لا يشغّل الفيديو بدونها؛ `worker-core.js` يردّ بـ 206. أي فيديو جديد يُضاف إلى `run_worker_first` (اختبار يفشل إن نُسي).
- `cloudflare/api-registry.js`: قائمة ثابتة بدوال الـ API (الحزمة لا تستطيع قراءة المجلد وقت التشغيل). اختبار يفشل إن أضفتَ ملفاً في `api/` ونسيتَ القائمة.
- `tests/cloudflare-*.test.js`: يتأكدان أن الملفات العامة مطابقة لـ Railway بالبايت، وأن رؤوس الكاش مطابقة، وأن ردّ الـ Worker مطابق لردّ خادم Railway لنفس الطلب.

## الإعداد (مرة واحدة، من لوحة Cloudflare)
1. **Workers & Pages ← `elan-scents` ← Settings ← Builds**: المستودع `hossamthapitelgharib/elan-scents` والفرع `main` مربوطان؛ كل دفع إلى `main` يُبنى ويُنشر تلقائياً (بما فيه حفظات المحرر) وتظهر نتيجته على الكوميت باسم «Workers Builds: elan-scents». Build command فارغ (الـ Worker يبنّي نفسه)، وأمر النشر `npx wrangler deploy`.
2. **Settings ← Variables and Secrets**: أضف الأسرار التالية بنوع **Secret** (لا تُكتب في الكود ولا في المحادثات):

| الاسم | مطلوب؟ | ملاحظة |
|---|---|---|
| `SUPABASE_SERVICE_ROLE_KEY` | نعم | **Secret**؛ بدونه لا تعمل دوال `/api` ولا دخول المحرر بالبريد. من Supabase ← Project Settings ← API Keys، أو انسخه من Variables في خدمة Railway `elan-editor` |
| `GITHUB_TOKEN` | للمحرر | **Secret**؛ بدونه يعمل المحرر للقراءة فقط ولا يحفظ على `main`. صلاحية Contents: Read and write على هذا المستودع |
| `STORE_ORDER_WEBHOOK_SECRET` | للتوافق المؤقت فقط | المسار القديم مغلق في الإنتاج؛ لا يُفعّل إلا أثناء انتقال موثق |
| `EDITOR_SESSION_SECRET` | نعم للمحرر | **Secret مستقل** عشوائي طويل؛ لا يُستخدم `SUPABASE_SERVICE_ROLE_KEY` كبديل لتشفير جلسات المحرر |
| `GUEST_HASH_SECRET` | لا | إن لم يُضبط يُستعمل `SUPABASE_SERVICE_ROLE_KEY` وهو القيمة التي كان مضبوطاً عليها على Railway، فيستمر سجل الضيوف. لا تضعه بقيمة أخرى |

`SUPABASE_URL` و`SUPABASE_ANON_KEY` (قيمتان عامتان يستلمهما متصفح كل زائر من `/api/config`) و`EDITOR_ENV` و`EDITOR_TARGET_BRANCH` و`GITHUB_REPO` موجودة في `wrangler.jsonc`، فلا تضفها. أما `EDITOR_SITE_ORIGIN` و`ELAN_EDITOR_ORIGIN` و`ELAN_STORE_ORIGIN` فإن لم تُضبط يستعمل الـ Worker العنوان الذي زرتَه به (المحرر والمتجر على أصل واحد)؛ اضبطها فقط إن استعملت أكثر من نطاق.

`STATE_STORE_REQUIRED=1` إعداد غير سري في `wrangler.jsonc`: يفرض عداد المعدل الذري المشترك عبر RPC في Supabase ويمنع الرجوع لحد محلي قابل للتجاوز. الترحيل المطبق هو `20261102201001_shared_rate_limit_buckets.sql`؛ يخزن HMAC لمفتاح endpoint/client/window لا عنوان IP الخام، ولا يمنح أدوار المتصفح أو `service_role` وصولًا مباشرًا للجدول. عند تعذر Supabase، ترفض المسارات المحدودة الطلب مؤقتًا بدل تجاوز الحماية. كل فحص موزع يضيف طلب REST داخليًا إلى Supabase.
تتطلب مسارات webhook توقيع `HMAC-SHA256` على `timestamp.event_id.JSON(body)` ضمن نافذة خمس دقائق ما لم يُضبط `STORE_WEBHOOK_SIGNATURE_REQUIRED=0` صراحةً. المسار القديم ذو السر المشترك مغلق افتراضيًا ولا يُفتح إلا بـ`LEGACY_WEBHOOK_ENABLED=1`؛ وعند فتحه يتطلب التوقيع أيضًا ما لم يُعطّل صراحةً. إعداد الإنتاج في `wrangler.jsonc` يثبت `STORE_WEBHOOK_SIGNATURE_REQUIRED=1` و`LEGACY_WEBHOOK_ENABLED=0`. يجب على كل متجر حفظ سر عشوائي لا يقل عن 16 حرفًا وإرسال `X-Store-Id`, `X-Store-Webhook-Secret`, `X-Webhook-Timestamp`, `X-Webhook-Id`, و`X-Webhook-Signature`.
سياسة العمولة الأولية في الترحيل `20261104143407_commission_policy_snapshot.sql`، وتصحيح دفتر `public.commissions` في `20261104143446_commission_snapshot_unified_ledger_fix.sql`، هي 15% من قيمة خطوط المنتجات فقط، مع استبعاد الشحن. تُلتقط النسبة في `store_order_requests.commission_rate` لحظة إنشاء الطلب ولا تتأثر بتغيير إعداد المتجر لاحقًا؛ الحساب يعتمد على `line_total` بعد خصم المرتجعات، وليس على `shipping_amount`.
`observability.redact_query_string=true` في `wrangler.jsonc`؛ يحذف query strings من عناوين الطلبات التي تُسجَّل في logs وtraces، ويُعاد تفعيله تلقائيًا مع كل نشر.
3. افتح `https://elan-scents.hossamthapitelgharib.workers.dev/health` (يردّ `ok`) ثم `/` و`/api/config` و`/editor`.

## نطاق خاص (لاحقاً)
- النطاق: Settings ← Domains & Routes ← Add Custom Domain. الموقع الآن على `workers.dev` بقرار حسام.
- غيّر رابط الـ webhook في أي متجر مربوط (`/api/store-order-status` وأخواتها) إلى العنوان الجديد، وحدّث Site URL وRedirect URLs في Supabase ← Authentication ← URL Configuration.

## حدود الخطة المجانية (Workers Free)
- الملفات الثابتة بلا حد ولا تُحسب طلبات؛ الطلبات التي تشغّل الكود (`/api/*` و`/editor`) حدّها 100 ألف في اليوم.
- 10 ملي ثانية CPU للطلب الواحد و50 طلباً خارجياً (Supabase/GitHub) للطلب. صفحة المحرر تُحسب هاشاتها وقت البناء لهذا السبب. لو ظهر الخطأ 1102 في اللوحة فالمعالجة تحتاج الخطة المدفوعة (5$ شهرياً) وهذا قرار مالك.
- المسارات التي تستخدم `createDistributedLimiter` تعدّ عبر Supabase RPC ذريًا ومشتركًا بين نسخ Worker؛ الطلبات محدودة تفشل مغلقة عند غياب الخدمة. أما محددات الذاكرة المحلية غير المتزامنة فتبقى لكل isolate.

## تشغيل محلي
`npx wrangler dev` (يحتاج ملف `.dev.vars` فيه نفس الأسرار، وهو مستثنى من Git).
