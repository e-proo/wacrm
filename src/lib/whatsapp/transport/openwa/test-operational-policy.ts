/** An internal TEST candidate, not an approved Product/Legal policy, and not
 * a substitute for recipient consent. Publication is a separate DB action.
 */
export const OPENWA_TEST_POLICY_PREFIX = 'openwa-internal-test-'
export const OPENWA_TEST_POLICY = Object.freeze({
  version: OPENWA_TEST_POLICY_PREFIX + 'v1',
  ar: [
    'سياسة التشغيل الداخلي التجريبي لـ OpenWA (TEST فقط).',
    'OpenWA اتصال غير رسمي عبر جهاز مرتبط. قد تنقطع الجلسة أو تُقيّد، ولا يُضمن وصول الرسالة.',
    'يُستخدم هذا الإصدار لاختبار إرسال يدوي، إلى رقم تجريبي تملكه أو تملك إذنًا صريحًا لاختباره. لا يسمح بتشغيل البث أو الأتمتة أو الإرسال التلقائي للمهام.',
    'موافقة المالك منفصلة عن إذن المستلم وقيود عدم التواصل وPilot وحدود الإرسال. وتحتاج كل جلسة إلى تفعيل مستقل بعد الموافقة.',
    'تعطيل السياسة يوقف إرسال OpenWA الجديد المعتمد عليها. لا يلغي طلبًا بدأ لدى المزود. لا تُعد إرسال نتيجة غير مؤكدة قبل تسويتها.',
    'تُحمى مفاتيح الجلسة وبيانات المستلمين. هذه السياسة ليست اعتمادًا للإنتاج؛ ويظل Meta التكامل الرسمي.',
  ].join('\n\n'),
  en: [
    'Internal OpenWA operating policy (TEST only).',
    'OpenWA is an unofficial linked-device connection. A session may disconnect or be restricted, and delivery is not guaranteed.',
    'Use this version for a manual send test to a number you own or have explicit permission to test. It does not permit broadcasts, automation, or automated task delivery.',
    'Owner acceptance is separate from recipient permission, suppression, Pilot, and sending limits. Each session separately requires activation after acceptance.',
    'Disabling the policy stops new OpenWA sends that depend on it. It does not cancel a request already started at the provider. Reconcile uncertain results before retrying.',
    'Protect session keys and recipient data. This is not a production approval; Meta remains the official integration.',
  ].join('\n\n'),
})

// A distinct text/hash and owner decision are required to change the admission
// rules. The previously published v1 text and its checks remain immutable.
export const OPENWA_TEST_POLICY_V2 = Object.freeze({
  version: OPENWA_TEST_POLICY_PREFIX + 'v2',
  ar: [
    'سياسة التشغيل الداخلي التجريبي لـ OpenWA (TEST فقط).',
    'OpenWA اتصال غير رسمي عبر جهاز مرتبط. قد تنقطع الجلسة أو تُقيّد، ولا يُضمن وصول الرسالة.',
    'يُستخدم هذا الإصدار لاختبار الإرسال اليدوي فقط إلى جهات لديك إذن للتواصل معها. عند تشغيل Pilot تُطبّق قائمته وحدوده. عند إيقافه لا يلزم اعتماد رقم اختبار إضافي.',
    'تظل موافقة المالك وتفعيل الجلسة وقيود عدم التواصل والإيقاف وحدود الإرسال مطلوبة. لا يسمح هذا الإصدار بالبث أو الأتمتة أو الإرسال التلقائي للمهام.',
    'تعطيل السياسة يوقف إرسال OpenWA الجديد المعتمد عليها. لا يلغي طلبًا بدأ لدى المزود. لا تُعد إرسال نتيجة غير مؤكدة قبل تسويتها.',
    'تُحمى مفاتيح الجلسة وبيانات المستلمين. هذه السياسة ليست اعتمادًا للإنتاج؛ ويظل Meta التكامل الرسمي.',
  ].join('\n\n'),
  en: [
    'Internal OpenWA operating policy (TEST only).',
    'OpenWA is an unofficial linked-device connection. A session may disconnect or be restricted, and delivery is not guaranteed.',
    'Use this version only to test manual sending to people you have permission to contact. When Pilot is on, its recipient list and limits apply. When it is off, no additional test-number approval is required.',
    'Owner acceptance, session activation, suppression, pause and sending limits still apply. This version does not permit broadcasts, automation or automated task delivery.',
    'Disabling the policy stops new OpenWA sends that depend on it. It does not cancel a request already started at the provider. Reconcile uncertain results before retrying.',
    'Protect session keys and recipient data. This is not a production approval; Meta remains the official integration.',
  ].join('\n\n'),
})

// A new version, never a reinterpretation of an existing acceptance.
export const OPENWA_TEST_POLICY_V4 = Object.freeze({
  version: OPENWA_TEST_POLICY_PREFIX + 'v4-all-path-review',
  ar: [
    'سياسة اختبار مسارات الإرسال عبر OpenWA. هذه السياسة للاختبار فقط، وليست إذن تشغيل للإنتاج.',
    'يعتمد المالك نسخة العمل ونطاقه قبل الإرسال الآلي. يحتاج كل مستلم إذنًا صالحًا لهذا الغرض. لا تلغي الموافقة الحظر أو سحب الإذن، ولا يؤدي إيقاف Pilot إلى منح إذن.',
    'تحتاج كل جلسة إلى تفعيل مستقل بعد قبول الإصدار. يُتحقق من التفويض والاتصال والحظر وحدود الإرسال قبل كل محاولة. لا تُستأنف الأعمال القديمة ولا تُكرر محاولة نتيجتها غير مؤكدة.',
    'OpenWA اتصال غير رسمي عبر جهاز مرتبط. قد تنقطع الجلسة أو تُقيّد، ولا يُضمن وصول الرسالة. لا يرسل OpenWA قوالب Meta ولا يستبدل مزوّد الإرسال تلقائيًا.',
  ].join('\n\n'),
  en: [
    'OpenWA outbound path review policy. This applies to testing only and is not a production release.',
    'The owner approves the exact work revision and scope before automated dispatch. Each recipient needs current permission for its purpose. Approval does not override suppression or withdrawal; switching Pilot off does not grant permission.',
    'Each session requires separate activation after accepting this version. Authorization, connection, suppression and limits are checked before each attempt. Old work does not resume and uncertain attempts are not retried.',
    'OpenWA is an unofficial linked-device connection. The session may disconnect or be restricted and delivery is not guaranteed. OpenWA cannot send Meta templates and does not switch providers automatically.',
  ].join('\n\n'),
})

export function getInternalOpenWATestTerms(version: string) {
  return [OPENWA_TEST_POLICY, OPENWA_TEST_POLICY_V2, OPENWA_TEST_POLICY_V4].find(terms => terms.version === version) ?? null
}

export function isInternalOpenWATestPolicy(version: unknown): boolean {
  return typeof version === 'string' && version.startsWith(OPENWA_TEST_POLICY_PREFIX)
}
