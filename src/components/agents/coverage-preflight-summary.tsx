import {OperationStatus} from '@/components/ui/operation-status'
import type {CoveragePreflight} from '@/lib/ai/tasks/coverage-preflight-contract'
const evidence:Record<string,string>={
  not_checked:'لم يُفحص الدليل المستقل',recipient_consent_required:'لا يوجد دليل موافقة',
  recipient_consent_expired:'الدليل منتهٍ',recipient_consent_revoked:'الدليل ملغى',
  recipient_identity_unverified:'الهوية غير مؤكدة',recipient_consent_evidence_current:'دليل حالي — ليس إذن إرسال',
  recipient_consent_unavailable:'فحص الدليل غير متاح',normal_test_policy_not_enabled:'المسار المستقل غير مفعّل',
}
const owner={no_denial_observed:'لم يُرصد مانع W07',denied:'W07 يمنع الإرسال',unknown:'غير مؤكد',legacy_test:'مسار TEST القديم؛ ليس اعتمادًا',not_applicable:'غير محدد لهذا المسار'}
const pilot={on:'مفعّل',off:'غير مفعّل',unknown:'غير مؤكد',not_applicable:'لا ينطبق أو المسار غير محسوم'}
const pilotReview={no_deferral_observed:'لم يُرصد مانع في فحص Pilot',deferred:'توجد قيود تؤخر التنفيذ',unknown:'غير مؤكد قبل حسم المسار',not_applicable:'غير محسوم لهذا المسار'}
export function CoveragePreflightSummary({value}:{value:CoveragePreflight}){
  return <div className="space-y-3 rounded-md border p-3 text-sm">
    <p className="font-medium">نتيجة الفحص المسبق — قراءة فقط</p>
    <p className="text-xs text-muted-foreground">مؤشرات وقت الفحص، وليست تصريح إرسال. لا يجري حجز ميزانية أو تفعيل جلسة أو إنشاء مهمة. قد يتطلب اعتماد نطاق المهمة وجود مهمة فعلية.</p>
    <dl className="grid gap-2 sm:grid-cols-2 text-xs">
      <div><dt>طلب التغطية</dt><dd>{value.request==='active'?'نشط':'غير متاح'}</dd></div>
      <div><dt>سياسة الحساب</dt><dd>{value.runtime==='enabled'?'شروط الإنشاء الأساسية مفعّلة':'تمنع إنشاء المهمة'}</dd></div>
      <div><dt>الاتصال</dt><dd>{({latest_unresolved:'أحدث وارد — لم يُحسم',meta:'Meta Cloud حسب السجل',openwa:'OpenWA حسب السجل',unavailable:'غير متاح'})[value.route]}</dd></div>
      <div><dt>Pilot</dt><dd>{pilot[value.pilot]} · {pilotReview[value.pilotReview]}</dd></div>
      <div><dt>موافقة المالك / W07</dt><dd>{owner[value.ownerReview]}</dd></div>
    </dl>
    <ul className="space-y-2" aria-label="نتائج المستهدفين">
      {value.recipients.map((r,i)=><li key={r.contactId} className="space-y-1 rounded-md border p-2">
        <p className="break-words font-medium">{i+1}. {r.name||'المستهدف المختار'}</p>
        <OperationStatus tone={r.selection!=='present'||r.suppression==='active'?'blocked':r.suppression==='unknown'?'attention':'neutral'}
          label={r.selection==='missing'?'جهة غير متاحة':r.selection==='requester'?'صاحب طلب التغطية — غير مسموح':r.suppression==='active'?'حظر أو انسحاب نشط':r.suppression==='unknown'?'قيود التواصل غير مؤكدة':'لم يُرصد حظر نشط'}
          description={evidence[r.evidence]||'الدليل غير مؤكد'}/>
      </li>)}
    </ul>
    <p className="text-xs text-muted-foreground">لا تُحذف أي جهة من القائمة بصمت. الحظر أو عدم تأكيده يمنع الإدراج من هذا النموذج؛ صلاحية Pilot وW07 والهوية والميزانية تُعاد مراجعتها في مسار التنفيذ. لا يعني انتهاء الحظر موافقة.</p>
  </div>
}
