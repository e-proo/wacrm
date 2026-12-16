import type { SupabaseClient } from '@supabase/supabase-js'
import { isOpenWATestProject } from '@/lib/whatsapp/transport/openwa/environment'

type TrialScope = Readonly<{
  accountId: string
  taskId: string
  targetId: string
  runId: string
  // Operator-approved cutoff, never inferred from the oldest queued row.
  createdNotBefore: string
}>

type TrialPreview = Readonly<{
  status: 'ready_for_review' | 'scope_not_ready' | 'preview_unavailable' | 'invalid_scope' | 'not_test'
  sendAuthorized: false
}>

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** Internal, read-only preparation. Never substitute this for a dispatch
 * permit, enable a worker from its result, or fall back to the queue. */
export async function previewSingleTaskTrialRun(
  db: SupabaseClient,
  scope: TrialScope,
  now = new Date(),
): Promise<TrialPreview> {
  const result = (status: TrialPreview['status']): TrialPreview => ({ status, sendAuthorized: false })
  if (!isOpenWATestProject()) return result('not_test')
  const { accountId, taskId, targetId, runId, createdNotBefore } = scope
  const cutoff = Date.parse(createdNotBefore)
  const at = now.getTime()
  if (![accountId, taskId, targetId, runId].every(value => typeof value === 'string' && UUID.test(value)) ||
    !Number.isFinite(at) || !Number.isFinite(cutoff) || new Date(cutoff).toISOString() !== createdNotBefore ||
    cutoff > at || at - cutoff > 60 * 60_000) return result('invalid_scope')

  try {
    const [task, run] = await Promise.all([
      db.from('ai_agent_tasks')
        .select('id,account_id,created_at,status,task_type,task_type_version,trigger_type,channel,max_targets,max_attempts_per_target')
        .eq('account_id', accountId).eq('id', taskId)
        .gte('created_at', createdNotBefore).lte('created_at', now.toISOString()).maybeSingle(),
      db.from('ai_agent_runs')
        .select('id,account_id,task_id,task_target_id,run_mode,status')
        .eq('account_id', accountId).eq('task_id', taskId).eq('task_target_id', targetId).eq('id', runId)
        .eq('run_mode', 'outbound').eq('status', 'queued').maybeSingle(),
    ])
    if (task.error || run.error) return result('preview_unavailable')
    const t = task.data
    const r = run.data
    const created = Date.parse(t?.created_at)
    if (!t || t.account_id !== accountId || t.id !== taskId || !Number.isFinite(created) ||
      created < cutoff || created > at || !['running', 'paused'].includes(t.status) ||
      t.task_type !== 'coverage.sourcing' || t.task_type_version !== 2 ||
      t.trigger_type !== 'manual' || t.channel !== 'whatsapp' ||
      t.max_targets !== 1 || t.max_attempts_per_target !== 1 ||
      !r || r.account_id !== accountId || r.task_id !== taskId || r.task_target_id !== targetId ||
      r.id !== runId || r.run_mode !== 'outbound' || r.status !== 'queued') {
      return result('scope_not_ready')
    }
    return result('ready_for_review')
  } catch {
    return result('preview_unavailable')
  }
}
