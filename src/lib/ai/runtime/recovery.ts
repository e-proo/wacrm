import type { SupabaseClient } from '@supabase/supabase-js'

export interface RecoverySweepResult {
  scanned: number
  reaped: number
  /** Legacy inbound attempts without an authoritative no-effect proof. */
  requiresReview: number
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
  for (const row of expired.data ?? []) {
    const r = row as {
      id: string; account_id: string; attempt_count: number
      claimed_by: string | null; lease_expires_at: string
    }
    const nextStatus = r.attempt_count >= 10 ? 'failed' : 'queued'
    const update = db.from('ai_agent_runs')
      .update({
        status: nextStatus,
        lease_expires_at: null,
        claimed_by: null,
        available_at: now,
        error_code: nextStatus === 'failed' ? 'LEASE_LOST_MAX_ATTEMPTS' : null,
        completed_at: nextStatus === 'failed' ? now : null,
      })
      .eq('id', r.id)
      .eq('account_id', r.account_id)
      .eq('status', 'claimed')
      .eq('attempt_count', r.attempt_count)
      .eq('lease_expires_at', r.lease_expires_at)
      .lt('lease_expires_at', now)
      .or('run_mode.neq.inbound,task_id.not.is.null')
    const fenced = r.claimed_by === null
      ? update.is('claimed_by', null)
      : update.eq('claimed_by', r.claimed_by)
    const { data: changed, error: updateError } = await fenced.select('id').maybeSingle()
    if (updateError) {
      console.error('[ai sweep] fenced recovery update failed')
      continue
    }
    if (!changed) continue
    reaped++
    const { error: auditError } = await db.rpc('append_agent_run_event', {
      p_account_id: r.account_id,
      p_run_id: r.id,
      p_event_type: nextStatus === 'failed' ? 'failed' : 'claimed',
      p_actor_type: 'system',
      p_actor_id: 'recovery-sweep',
      p_payload: { reason: 'lease_expired', attempt: r.attempt_count },
    })
    // The legacy audit and mutation are still separate transactions.
    if (auditError) console.error('[ai sweep] recovery audit append failed')
  }
  return {
    scanned: (expired.data ?? []).length,
    reaped,
    requiresReview: heldClaims.count + heldQueued.count,
  }
}
