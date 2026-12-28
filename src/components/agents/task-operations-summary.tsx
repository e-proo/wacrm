import Link from 'next/link'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { OperationStatus, type OperationStatusTone } from '@/components/ui/operation-status'
import { summarizeTaskOperations, type ScheduleObservation } from '@/lib/ai/tasks/operations-summary'

type Worker = Parameters<typeof summarizeTaskOperations>[0] & {
  enabled?: boolean
  schedules?: ScheduleObservation | null
  scannedAt: string
  tasks: {queued:number;running:number;paused:number;scheduled:number;validating:number}
}
type Catalog = {
  connections: Array<{provider:string;ready:boolean;archived:boolean}>
  agents: Array<{status:string;published:boolean;coverageVersions:number[]}>
  tasks: unknown[]
}
const labels = {
  unknown:'الحالة غير مؤكدة',blocked:'التنفيذ محظور',paused:'العامل موقوف',
  degraded:'تحتاج متابعة',observed:'مؤشرات الحساب سليمة',
} as const
const tones:Record<keyof typeof labels,OperationStatusTone> = {
  unknown:'neutral',blocked:'blocked',paused:'blocked',degraded:'attention',observed:'positive',
}
const reasons:Record<string,string> = {
  worker_unobserved:'لا يوجد فحص عامل حديث؛ حدّث الحالة.',
  kill_switch:'مفتاح الإيقاف العام مفعّل.',
  outbound_disabled:'بوابة إرسال المهام على مستوى الحساب معطّلة.',
  worker_disabled:'الحساب لا يسمح بالتقاط مهام جديدة؛ هذا لا يعني توقف المجدول.',
  reconciliation:'توجد رسائل تحتاج التحقق من النتيجة؛ لا تعاود إرسالها.',
  scheduler_unhealthy:'نبضات الجدولة متأخرة أو متوقفة؛ افحص المجدول.',
  incomplete_observation:'بيانات ناقصة أو محدودة؛ لا يمكن تأكيد الجاهزية.',
  account_signals_only:'مؤشرات الحساب فقط، وليست موافقة مستلم أو إذن إرسال.',
}
const count = (n:number|null|undefined) => typeof n==='number' ? String(n) : 'غير متاح'

export function TaskOperationsSummary({catalog,worker,refreshing,onRefresh,onSchedules}: {
  catalog:Catalog|null; worker:Worker|null; refreshing:boolean;onRefresh:()=>void;onSchedules:()=>void
}) {
  const summary = summarizeTaskOperations(worker)
  const available = catalog?.connections.filter(c=>!c.archived)
  const eligibleAgents = catalog?.agents.filter(a=>a.status==='active'&&a.published&&a.coverageVersions.length>0)
  const workerPolicy = worker?.accountReadiness?.workerEnabled
  const workerPolicyLabel = workerPolicy == null
    ? worker?.enabled === true
      ? 'غير مرصودة؛ سلوك التوافق يسمح بالتقاط المهام لكنه لا يؤكد الجاهزية.'
      : 'غير مرصودة؛ لا يمكن تأكيد الجاهزية.'
    : workerPolicy ? 'مفعّلة حسب السجل' : 'موقوفة حسب السجل'
  const next = summary.reason==='reconciliation' ? 'راجع الرسائل غير المؤكدة قبل أي إعادة محاولة.'
    : summary.state==='unknown' ? 'حدّث الحالة وافحص اتصال الخادم.'
    : summary.reason==='scheduler_unhealthy' ? 'راجع حالة المجدول وسجل الأخطاء.'
    : summary.state==='paused'||summary.state==='blocked' ? 'راجع سياسة الحساب وبوابة التنفيذ؛ لا تستأنف تلقائيًا.'
    : 'راجع الجلسة والمستهدف والموافقات الخاصة بالمهمة.'
  return <Card>
    <CardHeader><div className="flex flex-wrap items-center justify-between gap-2">
      <CardTitle className="text-base">مركز عمليات المهام</CardTitle>
      <Button type="button" variant="outline" size="sm" disabled={refreshing} onClick={onRefresh}>تحديث المؤشرات</Button>
    </div><p className="text-xs text-muted-foreground">مراقبة الجدولة والعامل: TEST فقط. لا يغيّر هذا الفحص أي سياسة ولا يبدأ تنفيذًا.</p></CardHeader>
    <CardContent className="space-y-3 text-sm">
      <OperationStatus tone={tones[summary.state]} label={labels[summary.state]} description={reasons[summary.reason]} />
      <p className="text-sm">الإجراء التالي: {next}</p>
      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
        <div className="min-w-0 rounded-md border p-3"><p className="font-medium">الاتصالات المعروضة</p>
          <p className="text-xs text-muted-foreground">{available ? 'Meta: '+available.filter(c=>c.provider==='meta_cloud'&&c.ready).length+' · OpenWA: '+available.filter(c=>c.provider==='openwa'&&c.ready).length+' جاهزة حسب السجل' : 'غير متاح'}</p>
          <p className="text-xs text-muted-foreground">ليست فحصًا مباشرًا للمزوّد. القائمة محدودة بأحدث 100 اتصال.</p></div>
        <div className="min-w-0 rounded-md border p-3"><p className="font-medium">الوكلاء</p>
          <p className="text-xs text-muted-foreground">{eligibleAgents ? eligibleAgents.length+' وكيل نشط بمنشور يدعم Coverage ضمن أحدث 100' : 'غير متاح'}</p></div>
        <div className="min-w-0 rounded-md border p-3"><p className="font-medium">المهام</p>
          <p className="text-xs text-muted-foreground">انتظار: {count(worker?.tasks.queued)} · تنفيذ: {count(worker?.tasks.running)} · توقف: {count(worker?.tasks.paused)}</p>
          <p className="text-xs text-muted-foreground">سياسة العامل: {workerPolicyLabel}</p>
          <p className="text-xs text-muted-foreground">{worker?.truncated ? 'نتائج محدودة؛ ليست إجمالي الحساب' : 'العدادات من فحص العامل'}</p></div>
        <div className="min-w-0 rounded-md border p-3"><p className="font-medium">الجدولة</p>
          <p className="text-xs text-muted-foreground">مفعّلة: {count(worker?.schedules?.enabledSchedules)} · متراكمة: {count(worker?.schedules?.backlog)} · تعثر: {count(worker?.schedules?.dead)}</p>
          <Button type="button" size="sm" variant="link" className="h-auto p-0" onClick={onSchedules}>إدارة الجدولة</Button></div>
        <div className="min-w-0 rounded-md border p-3"><p className="font-medium">الإرسال والمصالحة</p>
          <p className="text-xs text-muted-foreground">محجوزة: {count(worker?.outbound.queued)} · قيد الإرسال: {count(worker?.outbound.inFlight)} · تحتاج مصالحة: {count(worker?.outbound.reconciliation)}</p></div>
        <div className="min-w-0 rounded-md border p-3"><p className="font-medium">Pilot والموافقات</p>
          <p className="text-xs text-muted-foreground">تُفحص لكل جلسة ومستهدف؛ لا يوجد اعتماد عام.</p>
          <Link href="/settings?tab=whatsapp" className="text-sm underline underline-offset-4">إدارة WhatsApp والموافقات</Link></div>
      </div>
      <details className="rounded-md border p-3"><summary className="cursor-pointer font-medium">التفاصيل والأعمال الأخرى</summary>
        <p className="mt-2 text-xs text-muted-foreground">آخر فحص حديث: {worker ? new Date(worker.scannedAt).toLocaleString('ar') : 'غير متاح'} · حجوزات جدولة عالقة: {count(worker?.schedules?.staleClaims)} · تأخر الاستحقاق (ثانية): {count(worker?.schedules?.dueLagSeconds)}</p>
        <p className="mt-2 text-xs text-muted-foreground">الأتمتة والحملات: لا توجد قراءة موحدة للجاهزية في هذه النسخة. استخدم صفحاتها الحالية.</p>
        <div className="mt-2 flex flex-wrap gap-3"><Link href="/automations" className="underline underline-offset-4">الأتمتة</Link><Link href="/broadcasts" className="underline underline-offset-4">الحملات</Link></div>
      </details>
    </CardContent>
  </Card>
}
