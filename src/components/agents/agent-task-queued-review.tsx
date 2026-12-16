'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { useAuth } from '@/hooks/use-auth'
import { isTestSupabaseUrl } from '../../../scripts/test-environment.mjs'

export function AgentTaskQueuedReview({ taskId }: { taskId: string }) {
  const { accountRole } = useAuth()
  const [scope, setScope] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [recorded, setRecorded] = useState(false)
  const [error, setError] = useState('')
  if (accountRole !== 'owner' || !isTestSupabaseUrl(process.env.NEXT_PUBLIC_SUPABASE_URL)) return null

  async function review() {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const response = await fetch('/api/agent-tasks/' + encodeURIComponent(taskId) + '/queued-review',
        scope ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scopeDigest: scope, confirmed: true }) } : undefined)
      const data = await response.json()
      if (!response.ok) {
        setScope(null)
        setError(data.code === 'review_changed' ? 'تغيّرت المهمة؛ افتح المراجعة من جديد.' : 'تعذّر تسجيل المراجعة. تحقق من نسخة الاختبار والاتصال.')
      } else if (!scope && /^[0-9a-f]{64}$/.test(data.scopeDigest ?? '')) {
        setScope(data.scopeDigest)
      } else if (scope && data.recorded === true && data.sendAuthorized === false) {
        setRecorded(true)
      }
    } catch { setError('تعذّر التحقق من المراجعة. أعد المحاولة.') }
    finally { setBusy(false) }
  }

  return <div className="space-y-2 text-sm">
    {recorded ? <p role="status">سُجّلت الموافقة على نسخة المهمة. لم يبدأ التنفيذ ولم يُمنح إذن إرسال.</p> : <>
      {scope ? <p>تسجّل موافقتك على إعدادات هذه المهمة الحالية فقط. لا يغيّر هذا حالة المهمة ولا يشغّل الإرسال.</p> : null}
      <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void review()}>
        {busy ? 'جارٍ التحقق…' : scope ? 'تأكيد الموافقة دون تشغيل' : 'مراجعة موافقة المالك'}
      </Button>
    </>}
    {error ? <p role="alert">{error}</p> : null}
  </div>
}
