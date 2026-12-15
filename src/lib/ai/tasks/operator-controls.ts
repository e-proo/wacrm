import { isOpenWATestProject } from '@/lib/whatsapp/transport/guardrails'
import { isAdditionalOpenWATestProject } from '@/lib/whatsapp/transport/openwa/environment'
import { supabaseAdmin } from '../admin-client'

/**
 * The per-account control is additive to every existing policy/consent gate.
 * A missing row preserves legacy TEST behavior but never enables TEST1.
 * A storage error fails closed.
 */
export async function isTestAgentTaskWorkerEnabled(
  db: ReturnType<typeof supabaseAdmin>,
  accountId: string,
): Promise<boolean> {
  if (!isOpenWATestProject()) return true
  const { data, error } = await db.from('ai_runtime_policies')
    .select('task_worker_enabled')
    .eq('account_id', accountId)
    .maybeSingle()
  if (error) throw error
  return isAdditionalOpenWATestProject() ? data?.task_worker_enabled === true : data?.task_worker_enabled !== false
}
