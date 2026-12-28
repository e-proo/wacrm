# SOF-54 — W07 TEST policy decision packet (REVIEW REQUIRED)
Date: 2026-12-09. Environment: pinned hosted TEST only. No production release.
This is a proposed exact bilingual disclosure, not approved terms. Do not place it in the published catalog or write a registry row without named Product/Legal sign-off. Current approved catalog and hosted registry are empty.

## Proposed AR wording (review text)
1. OpenWA تكامل اختياري ذاتي الاستضافة عبر جهاز مرتبط بواتساب ويب، وليس واجهة Meta Cloud API الرسمية أو تكاملًا معتمدًا من Meta. يبقى Meta الخيار الرسمي الافتراضي، ولا يجري التحويل تلقائيًا بين المزودين.
2. قد تنقطع الجلسة أو تحتاج إعادة ربط أو تتعرض للتقييد. لا يضمن WACRM استمرار الخدمة أو وصول كل رسالة. يلتزم مالك الحساب بالأنظمة وشروط المنصة وموافقات المستلمين، ويحظر إرسال الرسائل غير المرغوبة.
3. تقتصر هذه الموافقة المقترحة على اختبار TEST المحدود لجلسة محددة ومستهدفين مختارين صراحةً. لا تعني الموافقة على مخاطر المزود موافقة المستلم، ولا تعتمد نطاق المهمة أو تبدأ العامل أو الإرسال. تظل ضوابط الإيقاف والحدود والتحقق من الهوية والموافقة الفردية نافذة.
4. مفاتيح المصادقة ورموز QR وبيانات المستلمين سرية. لا يشاركها المسؤول إلا وفق صلاحياته. عند انقطاع الجلسة أو غموض نتيجة الإرسال، يُوقف الإرسال الجديد وتُراجع الأدلة قبل أي إجراء؛ لا يُعاد إرسال رسالة غير محسومة تلقائيًا.
5. يمكن لمالك الحساب إلغاء موافقته، ويمكن للمسؤول المخوّل تعليق الجلسة. لا يسترجع الإلغاء طلبًا بدأ مزود الخدمة معالجته، وتظل نتائج الإرسال السابقة خاضعة للتسوية.

## Proposed EN wording (review text)
1. OpenWA is an optional self-hosted WhatsApp Web linked-device integration, not the official Meta Cloud API or a Meta-endorsed integration. Meta remains the official default; providers are never silently switched.
2. A session may disconnect, require relinking, or become restricted. WACRM does not guarantee continued availability or delivery of every message. The account owner must comply with applicable laws, platform terms and recipient permission; unsolicited messaging is prohibited.
3. This proposed acceptance is limited to a bounded TEST exercise, a specific session, and explicitly selected recipients. Provider risk acceptance is not recipient consent, task-scope approval, worker start, or send permission. Stop controls, limits, identity verification and individual recipient consent remain effective.
4. Authentication keys, QR codes and recipient information are confidential and may only be handled within authorized access. On disconnect or uncertain delivery, hold new sends and review evidence before acting; do not automatically retransmit an unresolved message.
5. The account owner can revoke acceptance and an authorized administrator can suspend the session. Revocation cannot recall an already-started provider request; previous outcomes still require reconciliation.

## Approval gate — not completed
- Product: named approver and date, exact AR/EN version and scope.
- Legal/compliance: named approver and date, confirm exact final wording against current platform rules and applicable jurisdictions. Existing references: https://whatsappbusiness.com/policy/ and https://www.whatsapp.com/legal/WhatsApp-Terms-for-WhatsApp-Business-App .
- Security/support: named reviewers, audit retention, access restrictions, stop/reconciliation evidence.
- Engineering: only after sign-off, use a new immutable version (not draft ID), store exact AR/EN terms and approval reference in approved-policy-catalog.ts, compute openWAPolicyTextDigest from exact UTF-8 text, independently compare SHA-256 against reviewed SQL publication. Use a separate additive migration, pinned TEST and no activation by migration. Catalog or DB alone is insufficient for acceptance.
- Account owner: authenticated explicit accept of published exact version/digest through existing control UI. No approval on the owner's behalf.
- Authorized session operator: bind activation to accepted event, verify session, current membership, Pilot off and STOP. W07 enforce in TEST only after compatible deployment and separate go/no-go.
- Production: never use this TEST decision as production approval.

## Explicitly not approved
No actual recipient consent, scope enrollment, worker start, live send, external transmission, or production rollout. Do not use the synthetic CI policy row. The code branch contains review preparation only. 
