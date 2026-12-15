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

export function isInternalOpenWATestPolicy(version: unknown): boolean {
  return typeof version === 'string' && version.startsWith(OPENWA_TEST_POLICY_PREFIX)
}
