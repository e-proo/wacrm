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

function fixture(rows: unknown[], changed: unknown, reviewClaims = 1, reviewQueued = 2) {
  const expired = chain({ data: rows, error: null })
  const held = chain({ count: reviewClaims, error: null })
  const queued = chain({ count: reviewQueued, error: null })
  const update = chain({ data: changed, error: null })
  const from = vi.fn().mockReturnValueOnce(expired).mockReturnValueOnce(held)
    .mockReturnValueOnce(queued).mockReturnValue(update)
  const rpc = vi.fn().mockResolvedValue({ error: null })
  return { db: { from, rpc } as unknown as SupabaseClient, expired, held, queued, update, from, rpc }
}

describe('Agent recovery review fence', () => {
  it('observes ambiguous legacy inbound work without requeue or mutation', async () => {
    const f = fixture([], null)
    expect(await sweepAgentRuns(f.db, { now })).toEqual({ scanned: 0, reaped: 0, requiresReview: 3 })
    expect(f.expired.or).toHaveBeenCalledWith('run_mode.neq.inbound,task_id.not.is.null')
    expect(f.held.is).toHaveBeenCalledWith('task_id', null)
    expect(f.queued.gt).toHaveBeenCalledWith('attempt_count', 0)
    expect(f.from).toHaveBeenCalledTimes(3)
    expect(f.update.update).not.toHaveBeenCalled()
    expect(f.rpc).not.toHaveBeenCalled()
  })

  it('does not count or audit a CAS lost to another worker', async () => {
    const f = fixture([row], null)
    expect(await sweepAgentRuns(f.db, { now })).toEqual({ scanned: 1, reaped: 0, requiresReview: 3 })
    expect(f.update.eq).toHaveBeenCalledWith('account_id', row.account_id)
    expect(f.update.eq).toHaveBeenCalledWith('attempt_count', row.attempt_count)
    expect(f.update.eq).toHaveBeenCalledWith('lease_expires_at', row.lease_expires_at)
    expect(f.update.eq).toHaveBeenCalledWith('claimed_by', row.claimed_by)
    expect(f.update.lt).toHaveBeenCalledWith('lease_expires_at', now.toISOString())
    expect(f.rpc).not.toHaveBeenCalled()
  })

  it('keeps existing non-legacy recovery and audits only a confirmed update', async () => {
    const f = fixture([row], { id: row.id })
    expect(await sweepAgentRuns(f.db, { now })).toEqual({ scanned: 1, reaped: 1, requiresReview: 3 })
    expect(f.update.update).toHaveBeenCalledWith(expect.objectContaining({ status: 'queued' }))
    expect(f.update.or).toHaveBeenCalledWith('run_mode.neq.inbound,task_id.not.is.null')
    expect(f.rpc).toHaveBeenCalledWith('append_agent_run_event', expect.objectContaining({
      p_account_id: row.account_id, p_run_id: row.id,
    }))
  })
})
