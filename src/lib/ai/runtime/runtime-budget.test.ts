import type { SupabaseClient } from '@supabase/supabase-js'
import { describe, expect, it, vi } from 'vitest'
import { reserveRuntimeBudget, releaseRuntimeBudget } from './runtime-budget'

const claim = { accountId: 'account-a', runId: 'run-a', workerId: 'worker-a', attempt: 2 }
const fixture = (data: unknown, error: unknown = null) => {
  const rpc = vi.fn().mockResolvedValue({ data, error })
  return { db: { rpc } as unknown as SupabaseClient, rpc }
}
const request = { accountId: claim.accountId, runId: claim.runId, estimatedInputTokens: 10, estimatedOutputTokens: 20 }

describe('runtime budget generation fencing', () => {
  it.each(['inbound', 'outbound'] as const)('passes the exact %s claim to reserve and release', async (mode) => {
    const f = fixture(null)
    const executionClaim = { mode, claim }
    await reserveRuntimeBudget({ ...request, db: f.db, executionClaim })
    expect(f.rpc).toHaveBeenCalledWith('reserve_agent_run_budget_fenced_v1', {
      p_account_id: claim.accountId, p_run_id: claim.runId, p_worker_id: claim.workerId,
      p_attempt: 2, p_run_mode: mode, p_estimated_input_tokens: 10, p_estimated_output_tokens: 20,
    })
    f.rpc.mockResolvedValue({ data: true, error: null })
    await releaseRuntimeBudget(f.db, claim.runId, executionClaim)
    expect(f.rpc).toHaveBeenCalledWith('release_agent_run_budget_fenced_v1', {
      p_account_id: claim.accountId, p_run_id: claim.runId, p_worker_id: claim.workerId, p_attempt: 2, p_run_mode: mode,
    })
    expect(f.rpc).toHaveBeenCalledTimes(2)
  })

  it('fails closed without invoking a legacy reserve on stale generation or bad context', async () => {
    const f = fixture('AGENT_RUN_CLAIM_LOST')
    await expect(reserveRuntimeBudget({ ...request, db: f.db, executionClaim: { mode: 'outbound', claim } })).rejects.toThrow('AGENT_RUN_CLAIM_LOST')
    await expect(reserveRuntimeBudget({ ...request, db: f.db, executionClaim: { mode: 'outbound', claim: { ...claim, accountId: 'other' } } })).rejects.toThrow('AGENT_RUN_CLAIM_CONTEXT_MISMATCH')
    await expect(reserveRuntimeBudget({ ...request, runId: null, db: f.db, executionClaim: { mode: 'outbound', claim } })).rejects.toThrow('AGENT_RUN_CLAIM_CONTEXT_MISMATCH')
    expect(f.rpc).toHaveBeenCalledTimes(1)
  })

  it('does not fall back to run-id-only release on denied generation', async () => {
    const f = fixture(false)
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      await releaseRuntimeBudget(f.db, claim.runId, { mode: 'outbound', claim })
      expect(f.rpc).toHaveBeenCalledTimes(1)
      expect(f.rpc.mock.calls[0][0]).toBe('release_agent_run_budget_fenced_v1')
      expect(log).toHaveBeenCalled()
    } finally { log.mockRestore() }
  })

  it('preserves the existing unclaimed/simulation contract', async () => {
    const f = fixture(null)
    await reserveRuntimeBudget({ ...request, db: f.db })
    await releaseRuntimeBudget(f.db, claim.runId)
    expect(f.rpc).toHaveBeenNthCalledWith(1, 'reserve_ai_agent_runtime_budget', {
      p_account_id: claim.accountId, p_run_id: claim.runId,
      p_estimated_input_tokens: 10, p_estimated_output_tokens: 20,
    })
    expect(f.rpc).toHaveBeenNthCalledWith(2, 'release_ai_agent_runtime_budget', { p_run_id: claim.runId })
  })
})
