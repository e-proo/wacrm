import type { SupabaseClient } from '@supabase/supabase-js'

export type AgentRunClaim = Readonly<{
  accountId: string
  runId: string
  workerId: string
  attempt: number
}>

export type InboundRunClaim = AgentRunClaim

export function agentRunClaimArgs(claim: AgentRunClaim) {
  return { p_account_id: claim.accountId, p_run_id: claim.runId,
    p_worker_id: claim.workerId, p_attempt: claim.attempt }
}

export const inboundRunClaimArgs = agentRunClaimArgs

export async function claimInboundRun(
  db: SupabaseClient, input: Omit<InboundRunClaim, 'attempt'>,
): Promise<InboundRunClaim | null> {
  const { data, error } = await db.rpc('claim_inbound_agent_run_v1', {
    p_account_id: input.accountId, p_run_id: input.runId,
    p_worker_id: input.workerId, p_lease_secs: 300,
  })
  if (error || typeof data !== 'number' || !Number.isInteger(data) || data < 1 || data > 10) return null
  return { ...input, attempt: data }
}

/** Advisory checkpoint only; the effect owner must enforce its own atomic fence. */
export async function isInboundRunClaimCurrent(db: SupabaseClient, claim: InboundRunClaim): Promise<boolean> {
  const { data, error } = await db.rpc('is_inbound_agent_run_claim_current_v1', inboundRunClaimArgs(claim))
  return !error && data === true
}

export type InboundRunOutcome =
  | { outcome: 'failed' | 'handoff_requested'; errorCode?: string }
  | { outcome: 'succeeded'; messageId: string; inputTokens: number; outputTokens: number }

export async function finishInboundRun(
  db: SupabaseClient, claim: InboundRunClaim, result: InboundRunOutcome,
): Promise<boolean> {
  const { data, error } = await db.rpc('finish_inbound_agent_run_v1', {
    ...inboundRunClaimArgs(claim), p_outcome: result.outcome,
    p_error_code: result.outcome === 'succeeded' ? null : result.errorCode ?? null,
    p_message_id: result.outcome === 'succeeded' ? result.messageId : null,
    p_input_tokens: result.outcome === 'succeeded' ? result.inputTokens : null,
    p_output_tokens: result.outcome === 'succeeded' ? result.outputTokens : null,
  })
  return !error && data === true
}
