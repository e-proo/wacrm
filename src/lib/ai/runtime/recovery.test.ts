import type { SupabaseClient } from '@supabase/supabase-js'
import { describe, expect, it, vi } from 'vitest'
import { sweepAgentRuns } from './recovery'

const now = new Date('2026-12-12T22:00:00Z')
const row = {
  id: 'run-a', account_id: 'account-a', attempt_count: 2,
  claimed_by: 'worker-a', lease_expires_at: '2026-12-12T21:59:00Z',
}

function chain(result: unknown) {
  const builder = {
    select: vi.fn(), eq: vi.fn(), is: vi.fn(), or: vi.fn(), lt: vi.fn(),
    gt: vi.fn(), limit: vi.fn(), order: vi.fn(), update: vi.fn(),
    maybeSingle: vi.fn().mockResolvedValue(result),
    then: (resolve: (value: unknown) => unknown) => Promise.resolve(result).then(resolve),
  }
  for (const key of ['select', 'eq', 'is', 'or', 'lt', 'gt', 'limit', 'order', 'update'] as const) {
    builder[key].mockReturnValue(builder)
  }
  return builder
}

function fixture(rows: unknown[], outcome: unknown, reviewClaims = 1, reviewQueued = 2) {
  const expired = chain({ data: rows, error: null })
  const held = chain({ count: reviewClaims, error: null })
  const queued = chain({ count: reviewQueued, error: null })
  const update = chain({ data: null, error: null })
  const from = vi.fn().mockReturnValueOnce(expired).mockReturnValueOnce(held)
    .mockReturnValueOnce(queued).mockReturnValue(update)
  const rpc = vi.fn().mockResolvedValue({ data: outcome, error: null })
  return { db: { from, rpc } as unknown as SupabaseClient, expired, held, queued, update, from, rpc }
}

describe('Agent recovery review fence', () => {
  it('observes ambiguous legacy inbound work without requeue or mutation', async () => {
    const f = fixture([], null)
    expect(await sweepAgentRuns(f.db, { now })).toEqual({ scanned: 0, reaped: 0, requiresReview: 3, recoveryErrors: 0 })
    expect(f.expired.or).toHaveBeenCalledWith('run_mode.neq.inbound,task_id.not.is.null')
    expect(f.held.is).toHaveBeenCalledWith('task_id', null)
    expect(f.queued.gt).toHaveBeenCalledWith('attempt_count', 0)
    expect(f.from).toHaveBeenCalledTimes(3)
    expect(f.update.update).not.toHaveBeenCalled()
    expect(f.rpc).not.toHaveBeenCalled()
  })

  it('does not count or audit a CAS lost to another worker', async () => {
    const f = fixture([row], null)
    expect(await sweepAgentRuns(f.db, { now })).toEqual({ scanned: 1, reaped: 0, requiresReview: 3, recoveryErrors: 0 })
    expect(f.rpc).toHaveBeenCalledWith('recover_expired_agent_run_v1', {
      p_account_id: row.account_id, p_run_id: row.id,
      p_expected_attempt: row.attempt_count, p_expected_owner: row.claimed_by,
      p_expected_expiry: row.lease_expires_at, p_cutoff: now.toISOString(),
    })
    expect(f.update.update).not.toHaveBeenCalled()
  })

  it.each(['queued', 'failed'])('counts only confirmed atomic recovery: %s', async (outcome) => {
    const f = fixture([row], outcome)
    expect(await sweepAgentRuns(f.db, { now })).toEqual({
      scanned: 1, reaped: 1, requiresReview: 3, recoveryErrors: 0,
    })
    expect(f.rpc).toHaveBeenCalledTimes(1)
    expect(f.from).toHaveBeenCalledTimes(3)
    expect(f.update.update).not.toHaveBeenCalled()
  })

  it('reports RPC failure without falling back to direct mutation or audit', async () => {
    const f = fixture([row], null)
    f.rpc.mockResolvedValue({ data: null, error: { code: 'PGRST202' } })
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      expect(await sweepAgentRuns(f.db, { now })).toEqual({
        scanned: 1, reaped: 0, requiresReview: 3, recoveryErrors: 1,
      })
      expect(f.rpc).toHaveBeenCalledTimes(1)
      expect(f.from).toHaveBeenCalledTimes(3)
      expect(f.update.update).not.toHaveBeenCalled()
    } finally { log.mockRestore() }
  })
})
