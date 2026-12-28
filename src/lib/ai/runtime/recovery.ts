import type { SupabaseClient } from '@supabase/supabase-js'

export interface RecoverySweepResult {
  scanned: number
  reaped: number
  /** Legacy inbound attempts without an authoritative no-effect proof. */
  requiresReview: number
  /** RPC failure or unconfirmed outcome; never reported as reaped. */
  recoveryErrors: number
}

/**
 * Legacy inbound dispatch has no durable, replay-safe boundary for every
 * model/tool/reply effect. Lease expiry alone is not proof that it is safe
 * to execute again. Preserve those rows for operator reconciliation.
 * Keep Task-backed and other existing recovery behavior, but fence its
 * update against a concurrent renewal/reclaim and count only actual writes.
 */
export async function sweepAgentRuns(
  db: SupabaseClient,
  opts: { now?: Date } = {},
): Promise<RecoverySweepResult> {
  const now = (opts.now ?? new Date()).toISOString()
  const [expired, heldClaims, heldQueued] = await Promise.all([
    db.from('ai_agent_runs')
      .select('id, account_id, attempt_count, claimed_by, lease_expires_at')
      .eq('status', 'claimed')
      .or('run_mode.neq.inbound,task_id.not.is.null')
      .lt('lease_expires_at', now)
      .order('lease_expires_at', { ascending: true })
      .limit(200),
    db.from('ai_agent_runs').select('id', { count: 'exact', head: true })
      .eq('run_mode', 'inbound').is('task_id', null).eq('status', 'claimed')
      .or(`lease_expires_at.is.null,lease_expires_at.lt.${now}`),
    // Older sweep versions may already have put attempted runs back in queue.
    db.from('ai_agent_runs').select('id', { count: 'exact', head: true })
      .eq('run_mode', 'inbound').is('task_id', null).eq('status', 'queued')
      .gt('attempt_count', 0),
  ])
  if (expired.error) throw expired.error
  if (heldClaims.error) throw heldClaims.error
  if (heldQueued.error) throw heldQueued.error
  if (heldClaims.count == null || heldQueued.count == null) {
    throw new Error('AGENT_RECOVERY_REVIEW_COUNT_UNAVAILABLE')
  }
  let reaped = 0
  let recoveryErrors = 0
  for (const row of expired.data ?? []) {
    const r = row as {
      id: string; account_id: string; attempt_count: number
      claimed_by: string | null; lease_expires_at: string
    }
    // State transition, compare-and-set and audit share one DB transaction.
    // No direct-update fallback if the paired RPC is unavailable.
    const { data: outcome, error } = await db.rpc('recover_expired_agent_run_v1', {
      p_account_id: r.account_id,
      p_run_id: r.id,
      p_expected_attempt: r.attempt_count,
      p_expected_owner: r.claimed_by,
      p_expected_expiry: r.lease_expires_at,
      p_cutoff: now,
    })
    if (error || (outcome !== null && outcome !== 'queued' && outcome !== 'failed')) {
      recoveryErrors++
      console.error('[ai sweep] atomic recovery outcome unconfirmed')
      continue
    }
    if (outcome === 'queued' || outcome === 'failed') reaped++
  }
  return {
    scanned: (expired.data ?? []).length,
    reaped,
    requiresReview: heldClaims.count + heldQueued.count,
    recoveryErrors,
  }
}
