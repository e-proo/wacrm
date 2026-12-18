import { NextResponse } from 'next/server'
import { requireAgentCapability, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import { isOpenWATestProject } from '@/lib/whatsapp/transport/guardrails'
import { isOpenWAControlSameOrigin } from '@/lib/whatsapp/transport/openwa/operational-control-api'
import { isAdditionalOpenWATestProject } from '@/lib/whatsapp/transport/openwa/environment'
import { evaluateSchedulerPulse } from '@/lib/ai/tasks/scheduler-health'
import { evaluateAccountTaskReadiness } from '@/lib/ai/tasks/task-readiness'
import { projectScheduleObservation } from '@/lib/ai/tasks/operations-summary'

export const runtime = 'nodejs'
const noStore = { 'Cache-Control': 'private, no-store, max-age=0' }

function deny(error: string, code: string, status: number) {
  return NextResponse.json({ error, code }, { status, headers: noStore })
}

async function status(accountId: string, isOwner: boolean) {
  const db = supabaseAdmin()
  const [
    { data: policy, error: pe },
    { data: tasks, error: te },
    { data: outbound, error: oe },
    { data: health, error: he },
  ] = await Promise.all([
    db.from('ai_runtime_policies').select('task_worker_enabled,outbound_task_delivery_enabled,kill_switch')
      .eq('account_id', accountId).maybeSingle(),
    db.from('ai_agent_tasks').select('status')
      .eq('account_id', accountId)
      .in('status', ['queued', 'scheduled', 'validating', 'running', 'paused'])
      .limit(1000),
    db.from('ai_agent_task_outbound_messages').select('status')
      .eq('account_id', accountId)
      .in('status', ['reserved', 'sending', 'requires_reconciliation'])
      .limit(1000),
    // Existing SCH-4 RPC: tenant-scoped schedule metrics + one redacted
    // global TEST heartbeat. Never query another account's task rows.
    db.rpc('inspect_agent_task_schedule_health', { p_account_id: accountId }),
  ])
  if (pe || te || oe) throw pe ?? te ?? oe
  // A heartbeat read failure must not prevent an admin from stopping new
  // work for this account. Report unknown rather than a stale green signal.
  const schedulerUnavailable = Boolean(he || !health || typeof health !== 'object' || Array.isArray(health))
  const counts = { queued: 0, running: 0, paused: 0, scheduled: 0, validating: 0 }
  for (const task of tasks ?? []) {
    const key = task.status as keyof typeof counts
    if (key in counts) counts[key] += 1
  }
  const scheduler = evaluateSchedulerPulse(schedulerUnavailable ? null : health)
  const observed = (value: unknown) => typeof value === 'boolean' ? value : null
  return {
    // Preserve the historic control behavior; do not present it as observed policy.
    enabled: isAdditionalOpenWATestProject() ? policy?.task_worker_enabled === true : policy?.task_worker_enabled !== false,
    canEnableWorker: isOwner,
    scheduler,
    accountReadiness: evaluateAccountTaskReadiness({
      pulse: scheduler,
      workerEnabled: observed(policy?.task_worker_enabled),
      outboundEnabled: observed(policy?.outbound_task_delivery_enabled),
      killSwitch: observed(policy?.kill_switch),
    }),
    schedulerUnavailable,
    schedules: schedulerUnavailable ? null : projectScheduleObservation(health),
    tasks: counts,
    outbound: {
      queued: (outbound ?? []).filter(row => row.status === 'reserved').length,
      inFlight: (outbound ?? []).filter(row => row.status === 'sending').length,
      reconciliation: (outbound ?? []).filter(row => row.status === 'requires_reconciliation').length,
    },
    scannedAt: new Date().toISOString(),
    // Bounded scan. Avoid pretending counts are exhaustive if >1000.
    truncated: (tasks ?? []).length >= 1000 || (outbound ?? []).length >= 1000,
  }
}

export async function GET() {
  try {
    if (!isOpenWATestProject()) return deny('Worker controls are TEST only', 'TEST_ONLY', 403)
    const ctx = await requireAgentCapability('agents.manage_tasks')
    return NextResponse.json(await status(ctx.accountId, ctx.role === 'owner'), { headers: noStore })
  } catch (error) { return toErrorResponse(error) }
}

/** Account-scoped worker permission. STOP remains an emergency control for
 * task operators. START is an explicit owner action through a separate,
 * transactional clean-queue fence. Neither action starts a process.
 */
export async function POST(request: Request) {
  try {
    if (!isOpenWATestProject()) return deny('Worker controls are TEST only', 'TEST_ONLY', 403)
    const ctx = await requireAgentCapability('agents.manage_tasks')
    const body: unknown = await request.json().catch(() => null)
    if (!body || typeof body !== 'object' || Array.isArray(body) || !('action' in body)) {
      return deny('Invalid worker control action', 'INVALID_ACTION', 400)
    }
    if (body.action !== 'start' && body.action !== 'stop') {
      return deny('Invalid worker control action', 'INVALID_ACTION', 400)
    }

    const actor = { p_account_id: ctx.accountId, p_actor_user_id: ctx.userId }
    if (body.action === 'start') {
      if (!isOpenWAControlSameOrigin(request)) return deny('Same-origin JSON required', 'WORKER_ORIGIN_REQUIRED', 403)
      if (ctx.role !== 'owner') return deny('Only the account owner may enable the worker',
        'WORKER_OWNER_REQUIRED', 403)
      if (!('confirmation' in body) || body.confirmation !== 'ENABLE_TEST_TASK_WORKER') {
        return deny('Explicit account worker confirmation is required', 'WORKER_CONFIRMATION_REQUIRED', 400)
      }
      const { data, error } = await supabaseAdmin().rpc('enable_reviewed_test_agent_task_worker', actor)
      // Never fall back to the older setter when the safe rollout RPC is missing.
      if (error?.code === 'PGRST202' || error?.code === '42883') {
        return deny('Safe worker enablement is unavailable for this database',
          'WORKER_START_UNAVAILABLE', 409)
      }
      if (error) throw error
      const result = data as { updated?: boolean; reason?: string } | null
      if (!result?.updated) return deny('Worker permission was not changed',
        result?.reason ?? 'WORKER_CONTROL_REJECTED', result?.reason === 'WORKER_OWNER_REQUIRED' ? 403 : 409)
    } else {
      const { data, error } = await supabaseAdmin().rpc('set_agent_task_worker_enabled', {
        ...actor,
        p_enabled: false,
      })
      if (error) throw error
      const result = data as { updated?: boolean; reason?: string } | null
      if (!result?.updated) return deny('Worker control was not changed',
        result?.reason ?? 'WORKER_CONTROL_REJECTED', 409)
    }
    return NextResponse.json(await status(ctx.accountId, ctx.role === 'owner'), { headers: noStore })
  } catch (error) { return toErrorResponse(error) }
}
