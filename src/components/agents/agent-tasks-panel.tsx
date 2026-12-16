'use client'

import Link from 'next/link'
import type { TaskInboxRoute } from '@/lib/ai/tasks/task-inbox-route'
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { coverageScheduleSeed, type ScheduleSeed, type TaskDraftWorkspace } from '@/lib/ai/tasks/task-draft-workspace'
import { RefreshCw, ShieldAlert, Send, Settings2, Square, Play, CheckCircle2, XCircle, ScanSearch, Activity, AlertTriangle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { OperationStatus } from '@/components/ui/operation-status'
import { AgentTaskMultiContactPicker } from './agent-task-contact-picker'
import { AgentTaskOwnerScopeReview } from './agent-task-owner-scope-review'
import { AgentTaskRecipientConsentEditor } from './agent-task-recipient-consent-editor'
import { AgentTaskCutoverControls } from './agent-task-cutover-controls'
import type { SchedulerPulse } from '@/lib/ai/tasks/scheduler-health'
import { isFreshObservation, type ScheduleObservation } from '@/lib/ai/tasks/operations-summary'
import { TaskOperationsSummary } from './task-operations-summary'
import { reviewCoverageForm, canAdvanceCoverageStep, coverageSubmissionFingerprint, type CoverageFormStep } from '@/lib/ai/tasks/coverage-form-review'
import { isCoveragePreflight, permitsQueueReview, type CoveragePreflight } from '@/lib/ai/tasks/coverage-preflight-contract'
import { CoveragePreflightSummary } from './coverage-preflight-summary'
import { readSubmissionRejection } from '@/lib/ai/tasks/submission-outcome'

interface Connection {
  id: string
  name: string
  provider: 'meta_cloud' | 'openwa'
  status: string
  ready: boolean
  archived: boolean
}
interface Agent {
  id: string
  name: string
  slug: string
  status: string
  published: boolean
  publishedRevisionId?: string | null
  coverageVersions: number[]
  maxManualTargets: number
}
interface CoverageRequest {
  id: string
  requested_amount: string | number
  currency: string
  status: string
}
interface Task {
  id: string
  agentId: string
  taskType: string
  version: number
  status: string
  connectionId: string | null
  selectedContactId: string | null
  selectedContactIds: string[]
  coverageRequestId: string | null
  maxTargets: number
  maxAttemptsPerTarget: number
  createdAt: string
  completedAt?: string | null
  manualClosureKind?: 'cancelled' | 'finished_incomplete' | 'finished_complete' | null
  manualClosedAt?: string | null
  manualClosureNote?: string | null
}
interface ResponseData {
  connections: Connection[]
  agents: Agent[]
  coverageRequests: CoverageRequest[]
  tasks: Task[]
  outboundDeliveryEnabled: boolean
  devTaskWorkerActive?: boolean
  taskWorkerEnabled?: boolean
}
interface WorkerStatus {
  enabled: boolean
  canEnableWorker?: boolean
  scheduler: SchedulerPulse
  schedulerUnavailable: boolean
  schedules?: ScheduleObservation | null
  accountReadiness?: { workerEnabled: boolean | null; outboundEnabled: boolean | null; killSwitch: boolean | null }
  tasks: { queued: number; running: number; paused: number; scheduled: number; validating: number }
  outbound: { queued: number; inFlight: number; reconciliation?: number }
  scannedAt: string
  truncated: boolean
}
interface TaskRecipientProgress {
  contactId: string
  pilotApproval?: 'approved' | 'missing' | 'unverified' | null
  name: string | null
  phone: string | null
  targetStatus: string | null
  repliedAt?: string | null
  humanTakeover?: boolean
  attemptCount: number
  skipReason: string | null
  failureCode: string | null
  outboundStatus: string | null
  provider: string | null
  recordedRoute?: TaskInboxRoute | null
  errorCode: string | null
  denialReason?: string | null
  supplierStage?: string | null
  offeredAmount?: string | null
  commissionPerThousand?: string | null
  supplierDetails?: string | null
  changeRequestCode?: number | null
  changeRequestStatus?: string | null
}
interface TaskProgressResponse {
  taskStatus: string
  holdReason?: string | null
  recipients: TaskRecipientProgress[]
}
const uuidReceipt=(value:string)=>/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
const terminalTaskStatuses = new Set(['completed','partially_completed','failed','cancelled'])
const taskStatusLabel: Record<string, string> = {
  draft: 'مسودة', validating: 'قيد التحقق', scheduled: 'مجدولة', queued: 'بانتظار التنفيذ',
  running: 'قيد التنفيذ', paused: 'متوقفة مؤقتًا', completed: 'مكتملة',
  partially_completed: 'مكتملة جزئيًا', failed: 'فشلت', cancelled: 'أُلغيت',
}
const closureLabel: Record<string, string> = {
  cancelled: 'أُلغيت بأمر المسؤول',
  finished_incomplete: 'أُنهيت يدويًا — غير مكتملة',
  finished_complete: 'أُنهيت مكتملة بعد التحقق من النتائج',
}
const controlErrorLabel: Record<string, string> = {
  in_flight_or_reconciliation: 'توجد عملية إرسال جارية أو تحتاج مطابقة؛ لا يمكن إغلاق المهمة حتى تستقر نتيجتها. الإلغاء لا يسترجع رسالة قد أُرسلت.',
  targets_not_completed: 'لا يمكن اعتبار المهمة مكتملة لأن بعض المستهدفين لم يكتملوا. استخدم «إنهاء غير مكتملة».',
  coverage_not_fulfilled: 'طلب التغطية لم يصل بعد إلى حالة fulfilled؛ لا يمكن توثيق المهمة كمكتملة.',
  already_terminal: 'المهمة مغلقة بالفعل ولا يمكن تغيير نتيجتها.',
  TASK_STATE_CHANGED_OR_NOT_FOUND: 'تغيّرت حالة المهمة أو لم تعد متاحة.',
}
const supplierStageLabel: Record<string, string> = {
  availability: 'تأكيد القدرة على التوفير',
  amount: 'جمع مبلغ التغطية المتاح',
  commission: 'تحديد عمولة المورد لكل ألف',
  details: 'جمع تفاصيل التغطية والتنفيذ',
  confirmation: 'بانتظار تأكيد المورد النهائي',
  submitting: 'جارٍ تسجيل عرض المورد لدى الإدارة',
  submitted: 'رُفع عرض المورد للمراجعة الإدارية',
  needs_human: 'يتطلب متابعة بشرية لإكمال الرفع',
  declined: 'رفض المورد توفير التغطية',
}
const changeApprovalLabel: Record<string, string> = {
  pending: 'بانتظار موافقة الإدارة',
  approved: 'وافقت الإدارة؛ بانتظار تنفيذ التسجيل',
  executed: 'اعتمدت الإدارة وأُنشئ عرض التغطية',
  rejected: 'رفضت الإدارة العرض',
  expired: 'انتهت صلاحية طلب الاعتماد',
  cancelled: 'أُلغي طلب الاعتماد',
  failed: 'تعذر تنفيذ الطلب الموافق عليه',
}
const targetStatusLabel: Record<string, string> = {
  candidate: 'مرشح', eligible: 'مؤهل', queued: 'في الانتظار',
  preparing: 'قيد التحضير', sending: 'قيد الإرسال',
  contacted: 'تم التواصل', awaiting_reply: 'بانتظار الرد',
  replied: 'تم الرد', in_progress: 'قيد المعالجة',
  completed: 'اكتمل', skipped: 'تم التجاوز',
  failed: 'تعثر', paused_for_human: 'بانتظار مراجعة بشرية',
}
const taskHoldLabel: Record<string, string> = {
  connection_not_ready: 'جلسة واتساب المختارة غير جاهزة؛ تحقق من الاتصال.',
  connection_paused: 'إرسال هذه الجلسة موقوف. لن يبدأ العامل حتى تستأنفه بصلاحية المسؤول.',
  connection_circuit_open: 'الحماية أوقفت الإرسال مؤقتًا بسبب مشكلة في الاتصال.',
  pilot_guardrail_missing: 'إعدادات OpenWA Pilot لهذه الجلسة غير مكتملة.',
  pilot_recipient_not_verified: 'تعذّر مطابقة رقم واحد أو أكثر مع هوية OpenWA الصحيحة على هذه الجلسة.',
  pilot_recipient_not_approved: 'بعض الأرقام المحددة لم تُعتمد بعد في OpenWA Agent Pilot، أو انتهت صلاحية الاعتماد. اعتمد جميع الأرقام المقصودة قبل التشغيل.',
}
const guardrailDenialLabel: Record<string, string> = {
  OPENWA_SEND_BLOCKED_BY_WACRM_GUARDRAIL_FIRST_TOUCH_DAILY_CAP: 'وصل حد أول تواصل اليومي؛ افتح إعدادات OpenWA وعدّل الحد أثناء توقف Pilot. لم تُرسل الرسالة.',
  OPENWA_SEND_BLOCKED_BY_WACRM_GUARDRAIL_HOURLY_CAP: 'وصل الحد الساعي العام للجلسة. لم تُرسل الرسالة.',
  OPENWA_SEND_BLOCKED_BY_WACRM_GUARDRAIL_DAILY_CAP: 'وصل الحد اليومي العام للجلسة. لم تُرسل الرسالة.',
  OPENWA_SEND_BLOCKED_BY_WACRM_GUARDRAIL_PILOT_WORKLOAD_HOURLY_CAP: 'وصل الحد الساعي لنوع الإرسال في Pilot. لم تُرسل الرسالة.',
  OPENWA_SEND_BLOCKED_BY_WACRM_GUARDRAIL_PILOT_WORKLOAD_DAILY_CAP: 'وصل الحد اليومي لنوع الإرسال في Pilot. لم تُرسل الرسالة.',
  OPENWA_SEND_BLOCKED_BY_WACRM_GUARDRAIL_MANUAL_PAUSE: 'الجلسة موقوفة. لم تُرسل الرسالة.',
  OPENWA_SEND_BLOCKED_BY_WACRM_GUARDRAIL_FAILURE_CIRCUIT_OPEN: 'دائرة الحماية أوقفت الإرسال. لم تُرسل الرسالة.',
}
const outboundStatusLabel: Record<string, string> = {
  reserved: 'محجوز', queued: 'بانتظار الإرسال',
  sending: 'قيد الإرسال', sent: 'أُرسل',
  failed: 'فشل', cancelled: 'أُلغي',
  needs_reconciliation: 'يلزم التحقق من نتيجة الإرسال',
}

const workerControlErrorLabel: Record<string, string> = {
  WORKER_OWNER_REQUIRED: 'فقط مالك الحساب يستطيع السماح بالتقاط مهام جديدة.',
  WORKER_CONFIRMATION_REQUIRED: 'يلزم تأكيد صريح من مالك الحساب.',
  WORKER_START_UNAVAILABLE: 'قاعدة الاختبار لا تحتوي على ترحيل تمكين العامل الآمن بعد.',
  WORKER_RUNTIME_POLICY_MISSING: 'سياسة تشغيل المهام غير موجودة لهذا الحساب.',
  WORKER_EMERGENCY_STOP_ACTIVE: 'مفتاح الإيقاف الطارئ مفعّل؛ لم يتغير إذن العامل.',
  WORKER_EXISTING_TASKS: 'لم يُفعّل العامل: توجد مهام أو عمليات سابقة غير منتهية. راجعها أولًا.',
  WORKER_EXISTING_SCHEDULES: 'لم يُفعّل العامل: توجد جداول نشطة أو حجوزات قيد المعالجة. راجعها أولًا.',
  WORKER_EXISTING_OUTBOUND: 'لم يُفعّل العامل: توجد رسائل معلّقة أو نتائج إرسال تحتاج مصالحة.',
}

async function loadResponse<T>(response: Response, errors?: Record<string, string>): Promise<T> {
  const text = await response.text()
  let data: Record<string, unknown>
  try {
    data = JSON.parse(text) as Record<string, unknown>
  } catch {
    throw new Error(`الخادم أعاد استجابة غير صالحة (HTTP ${response.status}). تحقق من خادم WACRM.`)
  }
  if (!response.ok) {
    const label = typeof data.code === 'string' ? errors?.[data.code] : undefined
    throw new Error(label ?? (typeof data.error === 'string' ? data.error : `HTTP ${response.status}`))
  }
  return data as T
}

function connectionLabel(value: Connection) {
  const provider = value.provider === 'openwa' ? 'OpenWA' : 'Meta Cloud'
  return `${value.name} · ${provider} · ${value.status}${value.archived ? ' · مؤرشفة' : ''}`
}

/**
 * Task-level transport, not the Agent's global/provider-of-model settings.
 * One Task can use OpenWA and a different Task of the same Agent can use Meta.
 * No credentials or raw OpenWA engine settings ever enter this client.
 */
export function AgentTasksPanel({ onOpenSchedules,workspace }: { onOpenSchedules: (seed?:ScheduleSeed) => void;workspace:TaskDraftWorkspace }) {
  const workspaceState=useSyncExternalStore(workspace.subscribe,workspace.getSnapshot,workspace.getSnapshot)
  const draft=workspaceState.draft
  const pending=workspaceState.pending
  const [data, setData] = useState<ResponseData | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState<string | null>(null)

  const [agentId, setAgentId] = useState(draft.agentId)
  const [requestId, setRequestId] = useState(draft.requestId)
  const [selectedConnection, setSelectedConnection] = useState(draft.connectionId)
  const [selectedContactIds, setSelectedContactIds] = useState([...draft.contactIds])
  const [contactEligible, setContactEligible] = useState<boolean | null>(null)
  const [maxAttempts, setMaxAttempts] = useState(draft.attempts)
  const [formStep, setFormStep] = useState<CoverageFormStep>(1)
  const [reviewedScope, setReviewedScope] = useState<string | null>(null)
  const [preview,setPreview] = useState<{scope:string;receivedAt:number;value:CoveragePreflight}|null>(null)
  const [previewBusy,setPreviewBusy] = useState(false)
  const [previewError,setPreviewError] = useState<string|null>(null)
  const [evidenceBusy,setEvidenceBusy] = useState(false)
  const previewRequest = useRef<AbortController|null>(null)
  const invalidatePreview=useCallback(()=>{
    previewRequest.current?.abort();previewRequest.current=null
    setPreview(null);setPreviewBusy(false);setPreviewError(null);setReviewedScope(null)
  },[])
  const evidenceMutation=useCallback((active:boolean)=>{setEvidenceBusy(active);invalidatePreview()},[invalidatePreview])
  const submitInFlight = useRef(false)
  const reviewHeading = useRef<HTMLHeadingElement>(null)
  const changeStep = (next: CoverageFormStep) => {
    setReviewedScope(null)
    setFormStep(next)
    // Focus the same stable heading after navigation (including keyboard users).
    reviewHeading.current?.focus()
  }

  const [editingId, setEditingId] = useState<string | null>(null)
  const [editConnection, setEditConnection] = useState('')
  const [editContactIds, setEditContactIds] = useState<string[]>([])
  const [editContactEligible, setEditContactEligible] = useState<boolean | null>(null)
  const [editAttempts, setEditAttempts] = useState(1)
  const [progressTaskId, setProgressTaskId] = useState<string | null>(null)
  const [progress, setProgress] = useState<TaskProgressResponse | null>(null)
  const [progressLoading, setProgressLoading] = useState(false)
  const [progressError, setProgressError] = useState<string | null>(null)
  const progressRequest = useRef<AbortController | null>(null)
  useEffect(()=>{workspace.saveDraft({agentId,requestId,connectionId:selectedConnection,contactIds:selectedContactIds,attempts:maxAttempts})},[workspace,agentId,requestId,selectedConnection,selectedContactIds,maxAttempts])
  const lastReceipt=useRef(workspaceState.receipt)
  useEffect(()=>{
    if(lastReceipt.current===workspaceState.receipt)return
    lastReceipt.current=workspaceState.receipt
    if(!workspaceState.receipt)return
    setAgentId('');setRequestId('');setSelectedConnection('');setSelectedContactIds([]);setMaxAttempts(1);setContactEligible(null);setFormStep(1);invalidatePreview()
  },[workspaceState.receipt,invalidatePreview])
  const [tasksRefreshedAt, setTasksRefreshedAt] = useState<string | null>(null)
  const [workerSnapshot, setWorkerStatus] = useState<WorkerStatus | null>(null)
  const [workerReceivedAt, setWorkerReceivedAt] = useState<number | null>(null)
  const [dataReceivedAt, setDataReceivedAt] = useState<number | null>(null)
  const [clock, setClock] = useState(0)
  const workerStatus = isFreshObservation(workerReceivedAt, clock) ? workerSnapshot : null
  const catalogFresh = isFreshObservation(dataReceivedAt, clock)
  const [workerBusy, setWorkerBusy] = useState(false)
  const [workerError, setWorkerError] = useState<string | null>(null)
  const workerRequest = useRef<AbortController | null>(null)
  const catalogRequest = useRef<AbortController | null>(null)
  const workerMutation = useRef(false)

  const reload = useCallback(async (quiet = false): Promise<ResponseData | null> => {
    if (quiet && catalogRequest.current) return null
    catalogRequest.current?.abort()
    const controller = new AbortController()
    catalogRequest.current = controller
    const timeout = window.setTimeout(() => controller.abort(), 15_000)
    if (!quiet) { setLoading(true); setError(null) }
    try {
      const json = await loadResponse<ResponseData>(await fetch('/api/agent-tasks', {
        cache: 'no-store', signal: controller.signal,
      }))
      if (catalogRequest.current !== controller || controller.signal.aborted) return null
      setData(json)
      const received = Date.now()
      setDataReceivedAt(received); setClock(received)
      return json
    } catch (cause) {
      if (catalogRequest.current === controller) {
        setDataReceivedAt(null)
        if (!quiet) setError(cause instanceof Error ? cause.message : 'تعذّر تحميل المهام والاتصالات.')
      }
      return null
    } finally {
      window.clearTimeout(timeout)
      if (catalogRequest.current === controller) { catalogRequest.current = null; setLoading(false) }
    }
  }, [])

  useEffect(() => {
    void reload()
    return () => { catalogRequest.current?.abort(); catalogRequest.current = null; progressRequest.current?.abort() }
  }, [reload])

  const scanWorker = useCallback(async (silent = false) => {
    if (workerMutation.current || workerRequest.current) return
    const controller = new AbortController()
    workerRequest.current = controller
    const timeout = window.setTimeout(() => controller.abort(), 15_000)
    if (!silent) setWorkerBusy(true)
    try {
      const snapshot = await loadResponse<WorkerStatus>(
        await fetch('/api/agent-tasks/worker', { cache: 'no-store', signal: controller.signal }),
      )
      if (workerRequest.current !== controller || controller.signal.aborted) return
      setWorkerStatus(snapshot)
      const received = Date.now()
      setWorkerReceivedAt(received); setClock(received)
      setWorkerError(null)
    } catch (cause) {
      if (workerRequest.current !== controller) return
      setWorkerStatus(null); setWorkerReceivedAt(null)
      setWorkerError(cause instanceof Error ? cause.message : 'تعذّر فحص العامل.')
    } finally {
      window.clearTimeout(timeout)
      if (workerRequest.current === controller) {
        workerRequest.current = null
        if (!silent) setWorkerBusy(false)
      }
    }
  }, [])
  useEffect(() => {
    void scanWorker()
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void scanWorker(true)
    }, 30_000)
    const clockTimer = window.setInterval(() => setClock(Date.now()), 5_000)
    const onVisible = () => {
      setClock(Date.now())
      if (document.visibilityState === 'visible') { void scanWorker(true); void reload(true) }
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.clearInterval(timer); window.clearInterval(clockTimer)
      document.removeEventListener('visibilitychange', onVisible)
      workerRequest.current?.abort(); workerRequest.current = null
    }
  }, [scanWorker, reload])

  async function changeWorkerPermission(action: 'start' | 'stop') {
    if (!workerStatus || workerBusy || workerMutation.current) return
    if (action === 'start' && (!workerStatus.canEnableWorker || workerStatus.enabled)) return
    if (action === 'stop' && !workerStatus.enabled) return
    const confirmation = action === 'start'
      ? 'السماح للعامل بالتقاط مهام جديدة لهذا الحساب؟ لن يبدأ عامل جديد أو تُفتح بوابة الإرسال، ويُرفض الطلب إذا كان هناك عمل قديم غير منتهٍ.'
      : 'إيقاف التقاط أعمال جديدة لهذا الحساب؟ الأعمال التي بدأت بالفعل تستمر أو تدخل مسار المصالحة؛ لن تُحذف نتائجها.'
    if (!window.confirm(confirmation)) return
    // Invalidate an older GET before mutation so it cannot overwrite its receipt.
    workerMutation.current = true
    workerRequest.current?.abort(); workerRequest.current = null
    setWorkerBusy(true)
    setWorkerError(null)
    try {
      const snapshot = await loadResponse<WorkerStatus>(await fetch('/api/agent-tasks/worker', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(action === 'start' ? { action, confirmation: 'ENABLE_TEST_TASK_WORKER' } : { action }),
      }), workerControlErrorLabel)
      setWorkerStatus(snapshot)
      const received = Date.now()
      setWorkerReceivedAt(received); setClock(received)
      setSuccess(action === 'start'
        ? 'سُمح للعامل بالتقاط مهام جديدة لهذا الحساب. لم تتغير بوابة الإرسال.'
        : 'تم إيقاف التقاط مهام جديدة لهذا الحساب.')
      await reload()
    } catch (cause) {
      setWorkerStatus(null); setWorkerReceivedAt(null)
      setWorkerError(cause instanceof Error ? cause.message : 'تعذّر تأكيد تغيير إذن العامل؛ افحص الحالة.')
    } finally { workerMutation.current = false; setWorkerBusy(false) }
  }

  async function controlTask(task: Task,
    action: 'pause' | 'resume' | 'cancel' | 'finish_incomplete' | 'finish_complete') {
    if (busy || terminalTaskStatuses.has(task.status)) return
    const prompts: Record<typeof action,string> = {
      pause: 'إيقاف هذه المهمة مؤقتًا؟ قد تكتمل عملية إرسال بدأت بالفعل.',
      resume: 'استئناف المهمة؟ سيتمكن العامل من تنفيذ الأعمال المتبقية.',
      cancel: 'إلغاء هذه المهمة نهائيًا؟ سيُلغى العمل غير المرسل، ولن يمكن استئنافها.',
      finish_incomplete: 'إنهاء هذه المهمة الآن بوصفها غير مكتملة؟ ستُحفظ نتائجها الفعلية دون ادعاء النجاح.',
      finish_complete: 'إنهاء هذه المهمة بوصفها مكتملة؟ لن يُسمح بذلك إلا إذا كانت جميع النتائج وطلب التغطية مكتملين.',
    }
    if (!window.confirm(prompts[action])) return
    let note: string | null = null
    if (['cancel','finish_incomplete','finish_complete'].includes(action)) {
      const entered = window.prompt('ملاحظة الإغلاق (اختيارية، حتى 500 حرف):', '')
      if (entered === null) return
      note = entered.slice(0, 500)
    }
    setBusy(true)
    setError(null)
    setSuccess(null)
    try {
      const result = await loadResponse<{ updated: boolean; status: string }>(
        await fetch('/api/agent-tasks/' + encodeURIComponent(task.id) + '/control', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action, note }),
        }),
      )
      setSuccess('تم تحديث المهمة: ' + (taskStatusLabel[result.status] ?? result.status))
      setEditingId(null)
      await reload()
      if (progressTaskId === task.id) await toggleProgress(task.id, true)
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'تعذّر تغيير حالة المهمة.'
      setError(controlErrorLabel[message] ?? message)
    } finally { setBusy(false) }
  }

  // Task status changes asynchronously through the TEST worker. Keep the
  // existing list current without disabling the form or reloading the page.
  const hasPendingTasks = Boolean(data?.tasks.some((task) =>
    ['queued', 'scheduled', 'running', 'validating'].includes(task.status)))
  useEffect(() => {
    const interval = window.setInterval(() => {
      if (!busy && document.visibilityState === 'visible') void reload(true)
    }, hasPendingTasks ? 15_000 : 30_000)
    return () => window.clearInterval(interval)
  }, [hasPendingTasks, busy, reload])

  const connections = data?.connections ?? []
  const available = connections.filter((c) => c.ready && !c.archived)
  const currentReady = selectedConnection === 'latest' ||
    available.some((c) => c.id === selectedConnection)
  const selectedProvider = connections.find((c) => c.id === selectedConnection)?.provider
  const selectedAgent = data?.agents.find((agent) => agent.id === agentId)
  const agentCanUseCoverage = Boolean(selectedAgent?.coverageVersions.length)
  const agentCanUseOpenWA = selectedAgent?.coverageVersions.includes(2) === true
  const maxManualContacts = Math.max(1, Math.min(20, selectedAgent?.maxManualTargets ?? 1))

  const selectedRequest = data?.coverageRequests.find(req => req.id === requestId)
  const formReview = reviewCoverageForm({
    catalogFresh,
    agentValid:Boolean(selectedAgent?.status === 'active' && selectedAgent.published && agentCanUseCoverage),
    requestValid:Boolean(selectedRequest && ['active','partially_reserved'].includes(selectedRequest.status)),
    routeSelected:Boolean(selectedConnection),routeReady:currentReady,
    providerCompatible:selectedProvider !== 'openwa' || agentCanUseOpenWA,
    targetIds:selectedContactIds,maxTargets:maxManualContacts,attempts:maxAttempts,
    selectionChecked:contactEligible,outboundEnabled:data?.outboundDeliveryEnabled === true,
  })
  const payload = {
    agentId,coverageRequestId:requestId,
    whatsappConnectionId:selectedConnection === 'latest' ? null : selectedConnection,
    selectedContactIds,maxTargets:selectedContactIds.length,maxAttemptsPerTarget:maxAttempts,
  }
  // Published revision changes invalidate the preflight and final acknowledgement.
  const scopeFingerprint = JSON.stringify([coverageSubmissionFingerprint(payload),selectedAgent?.publishedRevisionId??null])
  const currentPreview=preview?.scope===scopeFingerprint && isFreshObservation(preview.receivedAt,clock) ? preview.value : null
  const previewAllowsQueue=permitsQueueReview(currentPreview,selectedContactIds)
  const canCreate = !pending && !workspaceState.schedulePending && Boolean(selectedAgent?.publishedRevisionId) && !busy && !evidenceBusy && !previewBusy && formStep === 4 && formReview.canSubmit && previewAllowsQueue && reviewedScope === scopeFingerprint

  useEffect(()=>{invalidatePreview();return ()=>{previewRequest.current?.abort();previewRequest.current=null}},[scopeFingerprint,invalidatePreview])
  async function inspectSelection(){
    if(!formReview.step3||previewRequest.current||busy||evidenceBusy)return
    const startedAt=Date.now()
    const controller=new AbortController();previewRequest.current=controller
    setPreview(null);setPreviewError(null);setReviewedScope(null);setPreviewBusy(true)
    const timer=window.setTimeout(()=>controller.abort(),30_000)
    try{
      const params=new URLSearchParams({coverageRequestId:requestId,connectionId:selectedConnection,contactIds:selectedContactIds.join(',')})
      const value=await loadResponse<unknown>(await fetch('/api/agent-tasks/preflight?'+params,{cache:'no-store',signal:controller.signal}))
      if(previewRequest.current!==controller||controller.signal.aborted)return
      if(!isCoveragePreflight(value,selectedContactIds))throw Error('نتيجة الفحص ناقصة.')
      const receivedAt=Date.now();setPreview({scope:scopeFingerprint,receivedAt:startedAt,value});setClock(receivedAt)
    }catch{if(previewRequest.current===controller)setPreviewError('تعذّر تأكيد الفحص المسبق. أعد المحاولة؛ لا يُفترض أن المستهدفين مؤهلون.')}
    finally{window.clearTimeout(timer);if(previewRequest.current===controller){previewRequest.current=null;setPreviewBusy(false)}}
  }

  useEffect(() => {
    if (!formReview.canSubmit || !previewAllowsQueue) setReviewedScope(null)
  }, [formReview.canSubmit,previewAllowsQueue])

  async function createTask() {
    const revisionId=selectedAgent?.publishedRevisionId
    if (!revisionId || !canCreate || submitInFlight.current || !isFreshObservation(preview?.receivedAt??null,Date.now()) || !isFreshObservation(dataReceivedAt,Date.now())) return
    if (!window.confirm(
      `سيتم إنشاء مهمة لـ ${selectedContactIds.length} جهة اتصال. عند تشغيل العامل قد تُرسل رسالة WhatsApp لكل جهة مؤهلة. هل تأكدت من موافقة الجميع وحدود الإرسال؟`,
    )) return
    if(!isFreshObservation(preview?.receivedAt??null,Date.now())||!isFreshObservation(dataReceivedAt,Date.now())){invalidatePreview();return}
    const submissionId=crypto.randomUUID()
    if(!workspace.begin({submissionId,revisionId,draft:{agentId,requestId,connectionId:selectedConnection,contactIds:selectedContactIds,attempts:maxAttempts}}))return
    submitInFlight.current = true
    setBusy(true);setError(null);setSuccess(null)
    const abort=new AbortController()
    const timeout=window.setTimeout(()=>abort.abort(),30_000)
    try {
      const response=await fetch('/api/agent-tasks',{
        method:'POST',headers:{'content-type':'application/json'},signal:abort.signal,
        body:JSON.stringify({...payload,submissionId,expectedRevisionId:revisionId}),
      })
      if(await readSubmissionRejection(response,submissionId)){
        workspace.reject(submissionId);invalidatePreview();setFormStep(3)
        setError('رفض الخادم الطلب قبل إنشاء مهمة. راجع الإعدادات وأعد الفحص.');return
      }
      const result=await loadResponse<{taskId:string;created:boolean}>(response)
      if(typeof result.taskId!=='string'||!uuidReceipt(result.taskId)||typeof result.created!=='boolean')throw Error('نتيجة الطلب غير مؤكدة')
      // The server receipt is sufficient, even when the bounded list refresh fails.
      workspace.confirm(submissionId,result)
      setSuccess(result.created?'أعاد الخادم إيصال إنشاء المهمة '+result.taskId:'أعاد الخادم المهمة الموجودة '+result.taskId)
      await reload()
    } catch {
      workspace.uncertain(submissionId)
      setError('لم يُحسم الطلب. لا تُعد الإدراج؛ تحقق من الإيصال المحفوظ أولًا.')
    } finally {window.clearTimeout(timeout);submitInFlight.current=false;setBusy(false)}
  }

  async function reconcileSubmission(){
    const submission=pending?.submission
    if(!submission||!workspace.beginReconciliation(submission.submissionId))return
    setError(null)
    const abort=new AbortController();const timer=window.setTimeout(()=>abort.abort(),15_000)
    try{
      const params=new URLSearchParams({submissionId:submission.submissionId,revisionId:submission.revisionId,
        agentId:submission.draft.agentId,coverageRequestId:submission.draft.requestId})
      const result=await loadResponse<{state:string;taskId?:string}>(await fetch('/api/agent-tasks/submission?'+params,{cache:'no-store',signal:abort.signal}))
      if(result.state==='recorded'&&typeof result.taskId==='string'&&uuidReceipt(result.taskId)){
        workspace.confirm(submission.submissionId,{taskId:result.taskId,created:false})
        setSuccess('تم العثور على إيصال المهمة '+result.taskId+'؛ لم يُعد إرسال الطلب.')
        await reload()
      }else setError('لم يظهر إيصال مؤكد حتى الآن. غياب الإيصال ليس دليلًا على عدم إنشاء المهمة.')
    }catch{setError('تعذّر التحقق من الإيصال؛ لا تُعد الإدراج.')}
    finally{window.clearTimeout(timer);workspace.uncertain(submission.submissionId)}
  }

  async function refreshCurrentTasks() {
    const latest = await reload()
    if (latest) {
      setTasksRefreshedAt(new Date().toLocaleTimeString('ar', {
        hour: '2-digit', minute: '2-digit', second: '2-digit',
      }))
      if (progressTaskId) await toggleProgress(progressTaskId, true)
    }
  }

  function beginEdit(task: Task) {
    setEditingId(task.id)
    setEditConnection(task.connectionId ?? 'latest')
    setEditContactIds(task.selectedContactIds.length
       ? task.selectedContactIds
       : task.selectedContactId ? [task.selectedContactId] : [])
    setEditContactEligible(null)
    setEditAttempts(task.maxAttemptsPerTarget)
    setError(null)
    setSuccess(null)
  }

  async function toggleProgress(taskId: string, refresh = false) {
    progressRequest.current?.abort()
    if (progressTaskId === taskId && !refresh) {
      setProgressTaskId(null)
      setProgress(null)
      return
    }
    const controller = new AbortController()
    progressRequest.current = controller
    setProgressTaskId(taskId)
    setProgress(null)
    setProgressError(null)
    setProgressLoading(true)
    try {
      const next = await loadResponse<TaskProgressResponse>(await fetch(
        '/api/agent-tasks/' + encodeURIComponent(taskId) + '/progress',
        { cache: 'no-store', signal: controller.signal },
      ))
      if (!controller.signal.aborted) setProgress(next)
    } catch (cause) {
      if (!controller.signal.aborted) {
        setProgressError(cause instanceof Error ? cause.message : 'تعذّر تحميل حالة الأرقام.')
      }
    } finally {
      if (!controller.signal.aborted) setProgressLoading(false)
    }
  }

  async function saveEdit() {
    if (!editingId || !editConnection || busy ||
        editContactIds.length < 1 || editContactIds.length > (data?.tasks.find(t => t.id === editingId)?.maxTargets ?? 0) ||
         editContactEligible !== true) return
    if (editConnection !== 'latest' &&
        !available.some((connection) => connection.id === editConnection)) {
      setError('الجلسة المختارة غير جاهزة أو مؤرشفة.')
      return
    }
    setBusy(true)
    setError(null)
    setSuccess(null)
    try {
      await loadResponse<{ ok: boolean }>(
        await fetch('/api/agent-tasks', {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            taskId: editingId,
            whatsappConnectionId: editConnection === 'latest' ? null : editConnection,
            selectedContactIds: editContactIds,
            maxTargets: editContactIds.length,
            maxAttemptsPerTarget: editAttempts,
          }),
        }),
      )
      setSuccess('حُفظت إعدادات المهمة المعلقة. الجلسات المستخدمة في الرسائل المحجوزة لا تتغير.')
      setEditingId(null)
      await reload()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'تعذّر تعديل المهمة.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-4" dir="rtl">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">مهام الوكلاء — اتصال WhatsApp لكل مهمة</h2>
          <p className="text-sm text-muted-foreground">
            اختر اتصالًا محددًا لمهمة Coverage. يمكنك استخدام جلسات Meta أو OpenWA
            مختلفة للوكيل نفسه، مع الحفاظ على الربط الثابت لكل رسالة.
          </p>
        </div>
        <Button type="button" variant="outline" disabled={loading || busy} onClick={() => void reload()}>
          <RefreshCw className="ms-2 h-4 w-4" /> تحديث الاتصالات
        </Button>
      </div>

      {error ? <p role="alert" className="rounded-md border border-destructive/50 p-3 text-sm text-destructive">{error}</p> : null}
      {success ? <p role="status" className="rounded-md border p-3 text-sm">{success}</p> : null}

      <TaskOperationsSummary catalog={catalogFresh ? data : null} worker={workerStatus}
        refreshing={loading || workerBusy} onRefresh={() => { void reload(); void scanWorker() }}
        onSchedules={() => onOpenSchedules()} />
      {!catalogFresh && data ? <p role="status" className="text-sm text-muted-foreground">بيانات قائمة المهام قديمة أو غير مؤكدة؛ حدّثها قبل إنشاء مهمة.</p> : null}
      <Card>
        <CardHeader><CardTitle className="text-base">سياسات المهام والموافقات</CardTitle></CardHeader>
        <CardContent className="grid gap-3 text-sm sm:grid-cols-2">
          <div className="rounded-md border p-3"><p className="font-medium">1. وضع Pilot للجلسة</p><p className="text-xs text-muted-foreground">وضع اختبار منفصل عن دليل موافقة المستلم. تُطبق قائمة المستهدفين وحدود Pilot عند اختيار مساره.</p></div>
          <div className="rounded-md border p-3"><p className="font-medium">2. موافقة المستلم والانسحاب</p><p className="text-xs text-muted-foreground">دليل صريح مرتبط بالهوية والجلسة. الحظر أو الانسحاب يمنع التواصل ولو سُجل دليل جديد.</p></div>
          <div className="rounded-md border p-3"><p className="font-medium">3. موافقة المالك ونطاق المهمة</p><p className="text-xs text-muted-foreground">اعتماد سياسة OpenWA ونطاق TEST المحدود لا يفعّلان التنفيذ تلقائيًا.</p></div>
          <div className="rounded-md border p-3"><p className="font-medium">4. التنفيذ والعامل</p><p className="text-xs text-muted-foreground">بوابة الحساب والحدود ونبضات الجدولة مستقلة. الإيقاف يمنع التقاط عمل جديد؛ الاستئناف يحتاج بوابة منضبطة.</p></div>
        </CardContent>
      </Card>
      <AgentTaskCutoverControls onChanged={async () => { await reload() }} />

      <Card>
        <CardHeader><CardTitle className="text-base">إنشاء مهمة Coverage</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          {loading ? <p className="text-sm text-muted-foreground">جارٍ تحميل البيانات...</p> : null}
          {data && !data.outboundDeliveryEnabled ? (
            <p className="flex items-start gap-2 rounded-md border p-3 text-sm text-muted-foreground">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
              بوابة إرسال Agent Task معطّلة حاليًا في TEST. سيبقى إنشاء المهام الحية
              موقوفًا حتى اعتماد بوابة التنفيذ المناسبة؛ تسجيل الموافقة أو تغيير Pilot لا يفتح هذه البوابة تلقائيًا.
            </p>
          ) : null}
          {data && !available.some((x) => x.provider === 'openwa') ? (
            <p className="text-sm text-amber-700 dark:text-amber-400">
              لا توجد جلسة OpenWA جاهزة وغير مؤرشفة. تظهر الجلسات الجديدة بعد تسجيلها
              وإعادة تحميل القائمة؛ لن يتم استخدام Meta بدل OpenWA دون اختيارك.
            </p>
          ) : null}
          <p className="text-xs text-muted-foreground">تُحفظ إعدادات المسودة في ذاكرة صفحة الوكلاء لهذا الحساب والمستخدم فقط؛ لا تبقى بعد تحديث الصفحة أو إغلاقها. لا تُحفظ الموافقات أو نتيجة الفحص.</p>
          {workspaceState.receipt?<p role="status" className="text-sm">إيصال آخر مهمة: {workspaceState.receipt.taskId}</p>:null}
          {workspaceState.schedulePending?<p role="status" className="text-sm">يوجد طلب حفظ جدولة غير محسوم؛ راجع تبويب الجدولة قبل إدراج مهمة جديدة.</p>:null}
          {pending?<div role="status" className="space-y-2 rounded-md border p-3 text-sm"><p>طلب إدراج غير محسوم: {pending.submission.submissionId}. لا يمكن تغيير المسودة أو إدراج مهمة جديدة من هذا النموذج قبل حسم الإيصال. لا تغلق الصفحة قبل المراجعة.</p><Button type="button" variant="outline" disabled={pending.inFlight} onClick={()=>void reconcileSubmission()}>{pending.inFlight?'جارٍ التحقق…':'التحقق من إيصال الطلب دون إعادة إدراجه'}</Button></div>:null}
          <fieldset disabled={Boolean(pending)||busy} className="min-w-0 space-y-4">
          <ol aria-label="خطوات تجهيز المهمة" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {(['الوكيل والطلب والجلسة','المستهدفون','الموافقات والمراجعة','قرار التنفيذ'] as const).map((label,index) => (
              <li key={label} aria-current={formStep===index+1 ? 'step' : undefined}
                className={`rounded-md border p-2 text-xs ${formStep===index+1 ? 'border-primary font-semibold' : 'text-muted-foreground'}`}>
                {index+1}. {label}
              </li>
            ))}
          </ol>
          <h3 ref={reviewHeading} tabIndex={-1} className="text-sm font-medium focus-visible:outline-none">
            الخطوة {formStep} من 4
          </h3>
          <p className="text-xs text-muted-foreground">التجهيز هنا محلي داخل الصفحة؛ لا ينشئ مهمة ولا يرسل رسالة. تسجيل جهة اتصال أو موافقة إجراء مستقل إذا اخترته صراحةً.</p>
          <div hidden={formStep!==1} className="space-y-3">
            <p className="text-xs text-muted-foreground">نوع المهمة الحالي: Coverage sourcing. اختر الوكيل وطلب التغطية وجلسة واتساب.</p>
          <div className="grid gap-3 md:grid-cols-2">
            <label className="space-y-1 text-sm">
              <span className="font-medium">الوكيل المنشور</span>
              <select value={agentId} onChange={(e) => { setAgentId(e.target.value); setReviewedScope(null) }}
                className="h-10 w-full rounded-md border bg-background px-3" disabled={loading || busy}>
                <option value="">— اختر وكيلًا —</option>
                {(data?.agents ?? []).map((agent) => (
                  <option key={agent.id} value={agent.id} disabled={agent.status !== 'active' || !agent.published || !agent.coverageVersions.length}>
                    {agent.name} · {agent.status}{!agent.published ? ' · دون نسخة منشورة' : ''}{!agent.coverageVersions.length ? ' · لم تُنشَر مهمة Coverage' : ''}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1 text-sm">
              <span className="font-medium">طلب Coverage المصدر</span>
              <select value={requestId} onChange={(e) => { setRequestId(e.target.value); setSelectedContactIds([]); setContactEligible(null); setReviewedScope(null) }}
                className="h-10 w-full rounded-md border bg-background px-3" disabled={loading || busy}>
                <option value="">— اختر طلب تغطية —</option>
                {(data?.coverageRequests ?? []).map((req) => (
                  <option key={req.id} value={req.id}>
                    {req.id.slice(0, 8)} · {req.requested_amount} {req.currency} · {req.status}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label className="block space-y-1 text-sm">
            <span className="font-medium">جلسة WhatsApp لهذه المهمة</span>
            <select value={selectedConnection} onChange={(e) => { setSelectedConnection(e.target.value); setReviewedScope(null) }}
              className="h-10 w-full rounded-md border bg-background px-3" disabled={loading || busy}>
              <option value="">— اختر اتصالًا صراحةً —</option>
              <option value="latest">استخدم اتصال أحدث رسالة واردة من المستهدف (دون انتقال تلقائي)</option>
              {connections.map((connection) => (
                <option key={connection.id} value={connection.id} disabled={!connection.ready || connection.archived}>
                  {connectionLabel(connection)}{connection.ready ? '' : ' · غير متاحة'}
                </option>
              ))}
            </select>
            <span className="block text-xs text-muted-foreground">
              لا تُرسل أي رسالة عبر اتصال آخر إذا توقفت هذه الجلسة. تتطلب OpenWA
              سياسة Coverage V2 والتحقق من الهوية والأهلية وفق المسار المصرّح به.
            </span>
          </label>
          </div>
          <div hidden={formStep!==2} className="space-y-3">
          <p className="rounded-md border p-2 text-sm">
            <span className="font-medium">جلسة WhatsApp المختارة: </span>
            {selectedConnection === 'latest'
              ? 'اتصال أحدث رسالة واردة من المستهدف'
              : connections.find(c => c.id === selectedConnection)?.name ?? 'غير متاحة'}
            {!currentReady && <span className="block text-xs text-muted-foreground">أصبحت الجلسة غير متاحة؛ ارجع إلى الخطوة الأولى لتغييرها.</span>}
          </p>
          <AgentTaskMultiContactPicker
            selectedContactIds={selectedContactIds}
            onChange={(ids) => { setSelectedContactIds(ids); setContactEligible(null); setReviewedScope(null) }}
            maxSelected={maxManualContacts}
            coverageRequestId={requestId}
            allowPhoneRegistration={selectedProvider === 'openwa' && selectedConnection !== 'latest'}
            whatsappConnectionId={selectedConnection === 'latest' ? null : selectedConnection}
            disabled={loading || busy}
            onEligibilityChange={setContactEligible}
          />
          </div>
          <div hidden={formStep!==3} className="space-y-3">
            <OperationStatus tone={contactEligible===true ? 'neutral' : 'attention'}
              label={contactEligible===true ? 'تم التحقق من اختيار جهات الاتصال' : 'اختيار المستهدفين غير مؤكد'}
              description="هذا فحص اختيار CRM وليس إثبات أهلية الإرسال. راجع الموافقات والحظر وسياسة الجلسة بصورة مستقلة." />
          {selectedProvider === 'openwa' && selectedConnection !== 'latest' && selectedContactIds.length > 0 ? (
            <AgentTaskRecipientConsentEditor
              key={selectedConnection + ':' + selectedContactIds.join(',')}
              contactIds={selectedContactIds} connectionId={selectedConnection} disabled={loading || busy || previewBusy} onMutation={evidenceMutation}
            />
          ) : null}
          {selectedProvider === 'openwa' && !agentCanUseOpenWA && selectedAgent ? (
            <p className="text-sm text-amber-700 dark:text-amber-400">
              هذا الوكيل لا يملك Coverage sourcing V2 في نسخته المنشورة. انشر نسخة Builder تتضمن V2 أولًا.
            </p>
          ) : null}
          {selectedProvider === 'openwa' ? (
            <p className="text-xs text-muted-foreground">
              اعتماد Pilot يخص مسار Pilot فقط. الموافقة المستقلة دليل منفصل على الجلسة المختارة؛
              المسار العادي المحدود في TEST يحتاج نطاقًا معتمدًا وبوابات تنفيذ مستقلة.
              لا تكفي أي موافقة بمفردها، وتبقى قيود الانسحاب والحظر والحدود والإيقاف نافذة.
            </p>
          ) : null}
            <Button type="button" variant="outline" disabled={!formReview.step3||previewBusy||busy||evidenceBusy} onClick={()=>void inspectSelection()}>{previewBusy?'جارٍ الفحص...':'فحص المستهدفين والسياسات دون إرسال'}</Button>
            {previewError?<p role="alert" className="text-sm text-destructive">{previewError}</p>:null}
            {currentPreview?<CoveragePreflightSummary value={currentPreview}/>:<p className="text-xs text-muted-foreground">يلزم فحص حديث لكل المستهدفين قبل الإدراج.</p>}
            <p className="text-xs text-muted-foreground">قد تُرفض المهمة أو يتوقف إرسالها عند تحقق الخادم من الموافقات والسياسات. لا تُعتمد الموافقة تلقائيًا.</p>
          </div>
          <div hidden={formStep!==4} className="space-y-3">
            <dl className="grid gap-2 rounded-md border p-3 text-sm sm:grid-cols-2">
              <div><dt className="text-xs text-muted-foreground">الوكيل</dt><dd>{selectedAgent?.name ?? 'غير محدد'}</dd></div>
              <div><dt className="text-xs text-muted-foreground">طلب التغطية</dt><dd>{selectedRequest?.id.slice(0,8) ?? 'غير محدد'}</dd></div>
              <div><dt className="text-xs text-muted-foreground">مسار الاتصال</dt><dd>{selectedConnection==='latest' ? 'أحدث اتصال وارد — يحسمه الخادم' : connections.find(c=>c.id===selectedConnection)?.name ?? 'غير محدد'}</dd></div>
              <div><dt className="text-xs text-muted-foreground">المستهدفون</dt><dd>{selectedContactIds.length} جهة · {maxAttempts} محاولة كحد أقصى لكل جهة</dd></div>
            </dl>
            <details className="rounded-md border p-3"><summary className="cursor-pointer text-sm font-medium">الإعدادات المتقدمة</summary><div className="mt-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1 text-sm">
              <span className="font-medium">عدد الأرقام المختارة</span>
              <Input type="number" min={1} max={maxManualContacts} value={selectedContactIds.length} readOnly disabled />
            </label>
            <label className="space-y-1 text-sm">
              <span className="font-medium">أقصى محاولات لكل مستهدف</span>
              <Input type="number" min={1} max={20} value={maxAttempts}
                onChange={(e) => { setMaxAttempts(Number(e.target.value)); setReviewedScope(null) }}
                disabled={busy} />
            </label>
          </div>
            </div></details>
            {!previewAllowsQueue?<div className="space-y-2"><p role="status" className="text-sm text-muted-foreground">الفحص المسبق غير حديث أو توجد موانع؛ راجع الخطوة الثالثة أو أعد الفحص.</p><Button type="button" variant="outline" disabled={!formReview.step3||previewBusy||busy||evidenceBusy} onClick={()=>void inspectSelection()}>إعادة الفحص</Button>{previewError?<p role="alert" className="text-xs text-destructive">{previewError}</p>:null}</div>:null}
            {currentPreview?<CoveragePreflightSummary value={currentPreview}/>:null}
            {!formReview.canSubmit ? <p role="status" className="text-sm text-muted-foreground">لا يمكن إدراج المهمة الآن. تحقق من حداثة القائمة، اختيار المستهدفين، الجلسة، حدود المحاولات وبوابة الإرسال.</p> : null}
            <label className="flex items-start gap-2 rounded-md border p-3 text-sm">
              <input type="checkbox" checked={reviewedScope===scopeFingerprint} disabled={busy || evidenceBusy || previewBusy || !formReview.canSubmit || !previewAllowsQueue}
                onChange={e => setReviewedScope(e.target.checked ? scopeFingerprint : null)} />
              <span>راجعت هذه الإعدادات وأطلب إدراج المهمة في قائمة التنفيذ. قد يبدأ العامل التواصل فور تحقق الشروط؛ هذه ليست مسودة ولا موافقة مستلم.</span>
            </label>
            <Button type="button" onClick={() => void createTask()} disabled={!canCreate}>
              <Send className="ms-2 h-4 w-4" /> {busy ? 'جارٍ معالجة الطلب...' : 'إدراج المهمة للتنفيذ'}
            </Button>
            <p className="text-xs text-muted-foreground">للجدولة استخدم المسار الحالي المستقل؛ لا تُنشأ مهمة من هذا الانتقال.</p>
            <Button type="button" variant="outline" disabled={busy||evidenceBusy||previewBusy||!formReview.step3||!coverageScheduleSeed({agentId,requestId,connectionId:selectedConnection,contactIds:selectedContactIds,attempts:maxAttempts},agentCanUseOpenWA)} onClick={()=>{
              const seed=coverageScheduleSeed({agentId,requestId,connectionId:selectedConnection,contactIds:selectedContactIds,attempts:maxAttempts},agentCanUseOpenWA)
              if(seed)onOpenSchedules(seed)
            }}>نقل الإعدادات إلى الجدولة الموقوفة</Button>
            <p className="text-xs text-muted-foreground">الانتقال ينقل الوكيل والطلب والجلسة المحددة والمستهدفين فقط إلى Coverage V2؛ حدود المحاولات في الجدولة تتبع السياسة المعتمدة، ويجب إعادة المعاينة. لا ينقل أي موافقة.</p>
          </div>
          <div className="flex flex-wrap justify-between gap-2 border-t pt-3">
            <Button type="button" variant="outline" disabled={busy || evidenceBusy || previewBusy || formStep===1}
              onClick={() => changeStep((formStep-1) as CoverageFormStep)}>السابق</Button>
            {formStep<4 ? <Button type="button" disabled={busy || evidenceBusy || previewBusy || !canAdvanceCoverageStep(formStep,formReview) || (formStep===3&&!currentPreview)}
              onClick={() => changeStep((formStep+1) as CoverageFormStep)}>التالي</Button> : null}
          </div>
          <Button type="button" variant="ghost" onClick={()=>{if(workspace.clearDraft()){setAgentId('');setRequestId('');setSelectedConnection('');setSelectedContactIds([]);setMaxAttempts(1);setFormStep(1);setContactEligible(null);invalidatePreview()}}}>مسح المسودة المحلية</Button>
          </fieldset>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-base">عامل المهام — تحكم TEST وفحص قائمة الانتظار</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <p className="text-xs text-muted-foreground">
            إيقاف العامل يمنع التقاط أعمال جديدة لهذا الحساب، ولا يوقف جلسة واتساب أو يلغي رسالة
            بدأ المزوّد إرسالها. الإرسال غير المؤكد يتطلب مطابقة.
          </p>
          {workerError && <p role="alert" className="rounded-md border border-destructive/50 bg-destructive/5 p-3 text-sm text-destructive">
            تعذّر تحديث حالة المراقبة: {workerError}. لا يمكن تأكيد نشاط العامل حتى يعود الفحص.
          </p>}
          {workerStatus ? (
            <div className="space-y-3">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <div className="min-w-0 rounded-lg border bg-muted/20 p-3">
                  <div className="mb-2 flex items-center gap-2 text-sm font-medium">
                    <Activity className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                    نبضات جدولة TEST
                  </div>
                  <OperationStatus
                    tone={workerStatus.scheduler.state === 'healthy' ? 'positive' : workerStatus.scheduler.state === 'stopped' ? 'blocked' : 'attention'}
                    label={workerStatus.scheduler.state === 'healthy' ? 'نشاط حديث'
                      : workerStatus.scheduler.state === 'delayed' ? 'تأخر أو تعثر'
                      : workerStatus.scheduler.state === 'stopped' ? 'توقفت النبضات'
                      : workerStatus.scheduler.state === 'missing' ? 'لم تُسجل نبضات' : 'الحالة غير مؤكدة'}
                    description="مؤشر الجدولة، وليس إذن الإرسال."
                  />
                </div>
                <div className="min-w-0 rounded-lg border bg-muted/20 p-3">
                  <p className="mb-2 text-sm font-medium">صلاحية عامل الحساب</p>
                  <OperationStatus
                    tone={workerStatus.accountReadiness?.workerEnabled === true ? 'positive' : workerStatus.accountReadiness?.workerEnabled === false ? 'blocked' : 'neutral'}
                    label={workerStatus.accountReadiness?.workerEnabled === true ? 'مسموح'
                      : workerStatus.accountReadiness?.workerEnabled === false ? 'موقوف' : 'غير مؤكدة'}
                    description="مستقلة عن نشاط المجدول."
                  />
                </div>
                <div className="min-w-0 rounded-lg border p-3">
                  <p className="mb-2 text-sm font-medium">بوابة إرسال المهام</p>
                  <OperationStatus
                    tone={workerStatus.accountReadiness?.outboundEnabled === true ? 'positive' : workerStatus.accountReadiness?.outboundEnabled === false ? 'blocked' : 'neutral'}
                    label={workerStatus.accountReadiness?.outboundEnabled === true ? 'مفعّلة'
                      : workerStatus.accountReadiness?.outboundEnabled === false ? 'معطّلة' : 'غير مؤكدة'}
                    description="لا تتجاوز موافقة المستهدف أو قيود الجلسة."
                  />
                </div>
                <div className="min-w-0 rounded-lg border p-3">
                  <p className="mb-2 text-sm font-medium">مفتاح الإيقاف العام</p>
                  <OperationStatus
                    tone={workerStatus.accountReadiness?.killSwitch === true ? 'blocked' : workerStatus.accountReadiness?.killSwitch === false ? 'neutral' : 'attention'}
                    label={workerStatus.accountReadiness?.killSwitch === true ? 'مفعّل'
                      : workerStatus.accountReadiness?.killSwitch === false ? 'غير مفعّل' : 'غير مؤكد'}
                    description="الحالة المرصودة من سياسة الحساب."
                  />
                </div>
              </div>
              {workerStatus.enabled && workerStatus.scheduler.state !== 'healthy' && (
                <div role="alert" className="flex gap-2 rounded-lg border border-amber-500/40 bg-amber-500/5 p-3 text-sm text-amber-800 dark:text-amber-300">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>
                    {workerStatus.schedulerUnavailable
                      ? 'تعذّر قراءة نبضات قاعدة البيانات. حالة العامل غير مؤكدة؛ افحص اتصال WACRM مع Supabase.'
                      : workerStatus.scheduler.state === 'stopped'
                      ? 'لم تنجح دورة جدولة خلال آخر 3 دقائق أو أكثر. افحص حاوية scheduler وسجلاتها على VPS.'
                      : workerStatus.scheduler.state === 'delayed'
                        ? 'نبضات جدولة المهام متأخرة أو توجد إخفاقات متتالية. راجع العامل قبل الاعتماد على التنفيذ التلقائي.'
                        : 'لا يمكن إثبات تشغيل الجدولة من قاعدة البيانات حاليًا. راجع خدمة scheduler وإعداد TEST.'}
                    {' '}هذا تنبيه مراقبة فقط؛ لا يرسل رسائل أو يعيد إرسال نتائج غير مؤكدة.
                  </span>
                </div>
              )}
              <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-3">
                <div className="rounded-md border p-2">
                  <p className="text-muted-foreground">آخر نجاح</p>
                  <p className="mt-1 font-medium">{workerStatus.scheduler.secondsSinceSuccess === null
                    ? 'غير متاح'
                    : workerStatus.scheduler.secondsSinceSuccess < 60
                      ? String(workerStatus.scheduler.secondsSinceSuccess) + ' ثانية'
                      : String(Math.floor(workerStatus.scheduler.secondsSinceSuccess / 60)) + ' دقيقة'}</p>
                </div>
                <div className="rounded-md border p-2">
                  <p className="text-muted-foreground">الدورات المسجلة</p>
                  <p className="mt-1 font-medium" dir="ltr">{workerStatus.scheduler.tickCount}</p>
                </div>
                <div className="rounded-md border p-2">
                  <p className="text-muted-foreground">إخفاقات متتالية</p>
                  <p className="mt-1 font-medium" dir="ltr">{workerStatus.scheduler.consecutiveFailures}</p>
                </div>
              </div>
              <p className="text-xs text-muted-foreground">
                انتظار: {workerStatus.tasks.queued} · تنفيذ: {workerStatus.tasks.running} ·
                توقف مؤقت: {workerStatus.tasks.paused} · جدولة: {workerStatus.tasks.scheduled} ·
                Outbound محجوز: {workerStatus.outbound.queued} · قيد الإرسال: {workerStatus.outbound.inFlight} ·
                تحتاج مصالحة: {workerStatus.outbound.reconciliation ?? 'غير متاح'}
                {workerStatus.truncated ? ' · الفحص يعرض أول 1000 سجل فقط' : ''}
              </p>
              <p className="text-xs text-muted-foreground">
                آخر فحص: {new Date(workerStatus.scannedAt).toLocaleTimeString('ar')}
                {' · '}تحديث تلقائي كل 30 ثانية أثناء فتح الصفحة.
              </p>
              <p className="text-xs text-muted-foreground">
                المصدر: نبضات TEST المشتركة في قاعدة البيانات؛ لا تحدد ما إذا كان المنفذ Docker أو Windows أو GitHub.
                زر الإيقاف يخص صلاحية التقاط مهام هذا الحساب؛ لا يوقف حاوية Docker ولا يلغي العمل الجاري.
              </p>
            </div>
          ) : !workerError ? <p className="text-xs text-muted-foreground">{workerSnapshot ? 'انتهت صلاحية آخر فحص؛ حدّث الحالة.' : 'جارٍ التحقق من حالة العامل...'}</p> : null}
          <div className="flex flex-wrap items-center gap-2">
            {workerStatus?.enabled ? (
              <Button type="button" size="sm" variant="destructive"
                disabled={workerBusy} onClick={() => void changeWorkerPermission('stop')}>
                <Square className="ms-2 h-4 w-4" />
                إيقاف التقاط مهام جديدة
              </Button>
            ) : workerStatus?.canEnableWorker ? (
              <Button type="button" size="sm" variant="outline"
                disabled={workerBusy} onClick={() => void changeWorkerPermission('start')}>
                السماح بالتقاط مهام جديدة
              </Button>
            ) : (
              <p className="text-xs text-muted-foreground">
                {workerStatus?.enabled === false ? 'العامل موقوف لهذا الحساب؛ فقط المالك يستطيع السماح بالتقاط مهام جديدة.' : 'حالة العامل غير مؤكدة؛ افحص الحالة أولًا.'}
              </p>
            )}
            <Button type="button" size="sm" variant="outline" disabled={workerBusy}
              onClick={() => void scanWorker()}>
              <ScanSearch className="ms-2 h-4 w-4" />
              {workerBusy ? 'جارٍ الفحص...' : 'فحص المهام الآن'}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            الفحص للقراءة فقط؛ لا يرسل رسائل ولا يشغّل دورة تنفيذ.
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="space-y-1">
              <CardTitle className="text-base">المهام الحالية وتعديل الجلسة</CardTitle>
              <p className="text-xs text-muted-foreground">
                المعروضة: {data?.tasks.length ?? 0} مهمة
                {tasksRefreshedAt ? ` · آخر تحديث: ${tasksRefreshedAt}` : ''}
                {hasPendingTasks ? ' · تحديث تلقائي كل 15 ثانية' : ' · تحديث تلقائي كل 30 ثانية'}
              </p>
              <p className="text-xs text-muted-foreground">
                نبضات جدولة TEST: {workerStatus?.scheduler.state === 'healthy' ? 'نبضات ناجحة حديثًا'
                  : workerStatus?.scheduler.state === 'stopped' ? 'تنبيه: تأخر النبضات'
                  : workerStatus?.scheduler.state === 'delayed' ? 'تنبيه: تأخر أو تعثر'
                  : 'حالة النبضات غير مؤكدة'}
              </p>
            </div>
            <Button type="button" size="sm" variant="outline" disabled={loading || busy}
              onClick={() => void refreshCurrentTasks()} aria-label="تحديث المهام الحالية">
              <RefreshCw className={`ms-2 h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
              {loading ? 'جارٍ التحديث...' : 'تحديث المهام'}
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          {(data?.tasks ?? []).length === 0 && !loading ? (
            <p className="text-sm text-muted-foreground">لا توجد مهام Agent Task مسجلة حاليًا.</p>
          ) : null}
          {(data?.tasks ?? []).map((task) => {
            const conn = connections.find((c) => c.id === task.connectionId)
            const editable = task.status === 'queued' || task.status === 'scheduled'
            return (
              <div key={task.id} className="space-y-3 rounded-md border p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-sm">
                    <span className="font-semibold">{task.taskType}@{task.version}</span>
                    <span className="mx-2 text-muted-foreground">·</span>
                    <span>{task.manualClosureKind
                        ? closureLabel[task.manualClosureKind] ?? taskStatusLabel[task.status] ?? task.status
                        : taskStatusLabel[task.status] ?? task.status}</span>
                    {task.manualClosedAt && (
                      <p className="mt-1 text-xs text-muted-foreground">
                        أُغلقت: {new Date(task.manualClosedAt).toLocaleString('ar')}
                        {task.manualClosureNote ? ' · ملاحظة: ' + task.manualClosureNote : ''}
                      </p>
                    )}
                    {task.status === 'queued' && conn?.provider === 'openwa' ? (
                      <p className="mt-1 text-xs text-amber-700 dark:text-amber-400">
                        المهمة في قائمة الانتظار. يتحقق الخادم من سياسة المسار والجلسة والموافقات والعامل قبل التنفيذ؛ لا يعني الانتظار وجود إذن إرسال.
                      </p>
                    ) : null}
                    <p className="mt-1 text-xs text-muted-foreground" dir="ltr">
                      {task.id.slice(0, 8)} · {conn ? connectionLabel(conn) : (task.connectionId ? 'اتصال غير متاح' : 'اتصال أحدث وارد')}
                      {task.selectedContactIds.length > 0
                         ? ` · ${task.selectedContactIds.length} جهة محددة` : ' · استهداف تلقائي'}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button type="button" size="sm" variant="outline"
                      onClick={() => void toggleProgress(task.id)}>
                      {progressTaskId === task.id ? 'إخفاء حالة الأرقام' : 'حالة كل رقم'}
                    </Button>
                    <Button type="button" size="sm" variant="outline"
                      disabled={!editable || busy} onClick={() => beginEdit(task)}>
                      <Settings2 className="ms-2 h-4 w-4" /> تعديل إعدادات المهمة
                    </Button>
                    {!terminalTaskStatuses.has(task.status) && (
                      <>
                        {task.status === 'paused' ? (
                          <Button type="button" size="sm" variant="outline" disabled={busy}
                            onClick={() => void controlTask(task, 'resume')}>
                            <Play className="ms-2 h-4 w-4" /> استئناف المهمة
                          </Button>
                        ) : ['queued','scheduled','running'].includes(task.status) ? (
                          <Button type="button" size="sm" variant="outline" disabled={busy}
                            onClick={() => void controlTask(task, 'pause')}>
                            <Square className="ms-2 h-4 w-4" /> إيقاف مؤقت
                          </Button>
                        ) : null}
                        <Button type="button" size="sm" variant="outline" disabled={busy}
                          onClick={() => void controlTask(task, 'finish_incomplete')}>
                          إنهاء غير مكتملة
                        </Button>
                        <Button type="button" size="sm" variant="outline" disabled={busy}
                          onClick={() => void controlTask(task, 'finish_complete')}>
                          <CheckCircle2 className="ms-2 h-4 w-4" /> إنهاء كمكتملة
                        </Button>
                        <Button type="button" size="sm" variant="destructive" disabled={busy}
                          onClick={() => void controlTask(task, 'cancel')}>
                          <XCircle className="ms-2 h-4 w-4" /> إلغاء المهمة
                        </Button>
                      </>
                    )}
                  </div>
                </div>
                {progressTaskId === task.id ? (
                  <div className="space-y-2 rounded-md border bg-muted/20 p-3">
                    <p className="text-sm font-semibold">نتائج المستهدفين لهذا الطلب</p>
                    {progressLoading ? <p className="text-xs text-muted-foreground">جارٍ تحميل الحالة...</p> : null}
                    {progressError ? <p role="alert" className="text-xs text-destructive">{progressError}</p> : null}
                    {progress?.holdReason ? (
                      <p role="status" className="rounded-md border border-amber-400/50 p-2 text-sm text-amber-700 dark:text-amber-400">
                        العامل مؤجّل مؤقتًا: {taskHoldLabel[progress.holdReason] ?? progress.holdReason}
                      </p>
                    ) : null}
                    {!progressLoading && progress && progress.recipients.length === 0 ? (
                      <p className="text-xs text-muted-foreground">لا توجد أرقام محددة في هذه المهمة.</p>
                    ) : null}
                    {progress?.recipients.map((recipient, index) => (
                      <div key={recipient.contactId} className="space-y-1 rounded-md border bg-background p-2 text-xs">
                        <p className="font-medium">{index + 1}. {recipient.name || 'جهة اتصال'} · <bdi>{recipient.phone || recipient.contactId.slice(0, 8)}</bdi></p>
                        {task.connectionId && task.version===2 && task.taskType==='coverage.sourcing' && task.maxTargets<=3 && task.maxAttemptsPerTarget===1 && !terminalTaskStatuses.has(task.status) ? <AgentTaskOwnerScopeReview key={task.id+':'+recipient.contactId} taskId={task.id} contactId={recipient.contactId}/> : null}
                        {recipient.pilotApproval && (
                          <p role="status" className={recipient.pilotApproval === 'approved'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-amber-700 dark:text-amber-400'}>
                            اعتماد OpenWA Agent Pilot: {recipient.pilotApproval === 'approved'
                              ? 'معتمد لهذا الرقم'
                              : recipient.pilotApproval === 'missing'
                                ? 'غير معتمد — هذا الرقم يمنع تنفيذ المجموعة'
                                : 'تعذّر التحقق من هوية الرقم أو اعتماده'}
                          </p>
                        )}
                        <p>حالة المستهدف: {recipient.targetStatus
                          ? targetStatusLabel[recipient.targetStatus] || recipient.targetStatus
                          : 'لم يبدأ التنفيذ'}</p>
                        <p>الإرسال: {recipient.outboundStatus
                          ? outboundStatusLabel[recipient.outboundStatus] || recipient.outboundStatus
                          : 'لم تُحجز رسالة'} · المحاولات: {recipient.attemptCount}
                          {recipient.provider ? ' · ' + (recipient.provider === 'openwa' ? 'OpenWA' : 'Meta Cloud') : ''}</p>
                        {recipient.repliedAt ? <p>أول رد مرتبط بالمستهدف: {new Date(recipient.repliedAt).toLocaleString('ar')}</p>:null}
                        {recipient.humanTakeover===true ? <p role="status" className="font-medium">المستهدف متوقف للتحكم البشري. لا يعني ذلك إلغاء إرسال بدأ بالفعل.</p>:null}
                        {recipient.recordedRoute ? <div className="space-y-1 border-t pt-1">
                          <p>الاتصال المسجل لهذه المحاولة: <bdi>{recipient.recordedRoute.connectionId.slice(0,8)}</bdi> · {recipient.recordedRoute.provider==='openwa'?'OpenWA':'Meta Cloud'}</p>
                          {recipient.recordedRoute.href?<Link className="underline underline-offset-4" href={recipient.recordedRoute.href}>عرض سجل المحادثة المرتبط في Inbox</Link>:<p className="text-muted-foreground">لا يوجد رابط سجل مؤكد لهذه المحاولة أو أن Inbox المحدد غير مفعّل.</p>}
                          <p className="text-muted-foreground">سجل تاريخي للمحاولة، لا يثبت التسليم ولا يحدد جلسة الرد البشري.</p>
                        </div>:null}
                        {recipient.supplierStage && (
                          <div className="mt-2 space-y-1 rounded-md border p-2">
                            <p className="font-semibold">سير تفاوض التغطية: {supplierStageLabel[recipient.supplierStage] ?? recipient.supplierStage}</p>
                            {recipient.offeredAmount && <p>المبلغ المعروض: {recipient.offeredAmount} SAR</p>}
                            {recipient.commissionPerThousand !== null && recipient.commissionPerThousand !== undefined &&
                              <p>عمولة المورد: {recipient.commissionPerThousand} لكل 1000</p>}
                            {recipient.supplierDetails && <p className="break-words">تفاصيل المورد: {recipient.supplierDetails}</p>}
                            {recipient.changeRequestCode !== null && recipient.changeRequestCode !== undefined ? (
                              <p className="font-medium">
                                مقترح الإدارة CHG-{recipient.changeRequestCode} ·
                                {' '}{changeApprovalLabel[recipient.changeRequestStatus ?? ''] ?? recipient.changeRequestStatus}
                              </p>
                            ) : (
                              <p className="text-muted-foreground">
                                لم يُنشأ طلب اعتماد إداري بعد. يجب استكمال التفاصيل وتأكيد المورد النهائي أولًا.
                              </p>
                            )}
                          </div>
                        )}
                        {recipient.skipReason || recipient.failureCode || recipient.errorCode ? (
                          <p className="text-amber-700 dark:text-amber-400">
                            السبب: {recipient.denialReason
                               ? guardrailDenialLabel[recipient.denialReason] ?? 'رفض WACRM الإرسال قبل محاولة التوصيل.'
                               : recipient.errorCode || recipient.failureCode || recipient.skipReason}
                          </p>
                        ) : null}
                      </div>
                    ))}
                    <p className="text-xs text-muted-foreground">
                      إنشاء المهمة لا يعني وصول الرسالة لكل رقم. حالات الإرسال غير المؤكدة تتطلب مطابقة مع المزوّد دون إعادة إرسال تلقائي.
                    </p>
                    <Button size="sm" type="button" variant="outline" disabled={progressLoading}
                      onClick={() => void toggleProgress(task.id, true)}>
                      تحديث حالة الأرقام
                    </Button>
                  </div>
                ) : null}
                {editingId === task.id ? (
                  <div className="space-y-3 rounded-md bg-muted/30 p-3">
                    <p className="text-xs text-muted-foreground">
                      لا يسمح النظام بالتعديل إذا بدأ اختيار المستهدفين أو توجد عمليات إرسال،
                      حتى لا تتغير الجلسة أثناء التنفيذ.
                    </p>
                    <label className="block space-y-1 text-sm">
                      <span className="font-medium">الاتصال الجديد للمهام غير المنفذة</span>
                      <select value={editConnection} onChange={(e) => setEditConnection(e.target.value)}
                        className="h-10 w-full rounded-md border bg-background px-3">
                        <option value="latest">اتصال أحدث رسالة واردة</option>
                        {connections.map((c) => (
                          <option key={c.id} value={c.id} disabled={!c.ready || c.archived || (c.provider === 'openwa' && task.taskType === 'coverage.sourcing' && task.version < 2)}>
                            {connectionLabel(c)}
                          </option>
                        ))}
                      </select>
                    </label>
                    <AgentTaskMultiContactPicker
                       selectedContactIds={editContactIds}
                       onChange={setEditContactIds}
                       maxSelected={task.maxTargets}
                      coverageRequestId={task.coverageRequestId ?? ''}
                      onEligibilityChange={setEditContactEligible}
                    />
                    <div className="grid gap-3 sm:grid-cols-2">
                      <label className="space-y-1 text-sm">
                        الحد الأقصى للمستهدفين
                        <Input type="number" min={1} max={task.maxTargets} value={editContactIds.length} readOnly disabled />
                      </label>
                      <label className="space-y-1 text-sm">
                        المحاولات لكل مستهدف
                        <Input type="number" min={1} max={task.maxAttemptsPerTarget} value={editAttempts}
                          onChange={(e) => setEditAttempts(Number(e.target.value))} />
                      </label>
                    </div>
                    <div className="flex gap-2">
                      <Button size="sm" disabled={busy || editContactIds.length < 1 || editContactIds.length > task.maxTargets || editContactEligible !== true} onClick={() => void saveEdit()}>حفظ إعدادات المهمة</Button>
                      <Button type="button" size="sm" variant="outline" onClick={() => setEditingId(null)}>إلغاء</Button>
                    </div>
                  </div>
                ) : null}
              </div>
            )
          })}
        </CardContent>
      </Card>
    </div>
  )
}
