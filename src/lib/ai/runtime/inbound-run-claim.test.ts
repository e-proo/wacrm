import type { SupabaseClient } from '@supabase/supabase-js'
import { describe, expect, it, vi } from 'vitest'
import { claimInboundRun, finishInboundRun, isInboundRunClaimCurrent } from './inbound-run-claim'

const input = { accountId: 'account-a', runId: 'run-a', workerId: 'worker-a' }
const claim = { ...input, attempt: 2 }
const setup = (data: unknown, error: unknown = null) => {
  const rpc = vi.fn().mockResolvedValue({ data, error })
  return { db: { rpc } as unknown as SupabaseClient, rpc }
}

describe('inbound run generation contract', () => {
  it('obtains the generation from the atomic claim RPC, not a later row read', async () => {
    const f = setup(2)
    expect(await claimInboundRun(f.db, input)).toEqual(claim)
    expect(f.rpc).toHaveBeenCalledWith('claim_inbound_agent_run_v1', {
      p_account_id: input.accountId, p_run_id: input.runId, p_worker_id: input.workerId, p_lease_secs: 300,
    })
  })
  it.each([null, 'claimed', 0, 11])('rejects unconfirmed generation %s', async (data) => {
    expect(await claimInboundRun(setup(data).db, input)).toBeNull()
  })
  it('fails closed for checkpoint and settlement errors', async () => {
    const f = setup(true, { code: 'PGRST202' })
    expect(await isInboundRunClaimCurrent(f.db, claim)).toBe(false)
    expect(await finishInboundRun(f.db, claim, { outcome: 'failed' })).toBe(false)
  })
  it.each([true, false, null])('settles a correlated message only on confirmed RPC result %s', async (data) => {
    const f = setup(data)
    const result = await finishInboundRun(f.db, claim, {
      outcome: 'succeeded', messageId: 'correlated-event-message', inputTokens: 7, outputTokens: 9,
    })
    expect(result).toBe(data === true)
    expect(f.rpc).toHaveBeenCalledTimes(1)
    expect(f.rpc).toHaveBeenCalledWith('finish_inbound_agent_run_v1', {
      p_account_id: input.accountId, p_run_id: input.runId, p_worker_id: input.workerId, p_attempt: 2,
      p_outcome: 'succeeded', p_error_code: null, p_message_id: 'correlated-event-message',
      p_input_tokens: 7, p_output_tokens: 9,
    })
  })
  it('forwards exact owner/generation and outcome without direct update fallback', async () => {
    const f = setup(false)
    expect(await finishInboundRun(f.db, claim, { outcome: 'succeeded', messageId: 'message-a', inputTokens: 1, outputTokens: 2 })).toBe(false)
    expect(f.rpc).toHaveBeenCalledWith('finish_inbound_agent_run_v1', {
      p_account_id: input.accountId, p_run_id: input.runId, p_worker_id: input.workerId, p_attempt: 2,
      p_outcome: 'succeeded', p_error_code: null, p_message_id: 'message-a', p_input_tokens: 1, p_output_tokens: 2,
    })
  })
})
