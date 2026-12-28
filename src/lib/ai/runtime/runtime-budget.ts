import type { SupabaseClient } from '@supabase/supabase-js'
import { agentRunClaimArgs, type AgentRunClaim } from './inbound-run-claim'

/** A live execution claim, never inferred from a run-id-only context. */
export type ClaimedRuntimeBudget = Readonly<{
  mode: 'inbound' | 'outbound'
  claim: AgentRunClaim
}>

export class RuntimeBudgetError extends Error {
  constructor(readonly code: string) {
    super(code)
    this.name = 'RuntimeBudgetError'
  }
}

function budgetClaimArgs(execution: ClaimedRuntimeBudget) {
  return { ...agentRunClaimArgs(execution.claim), p_run_mode: execution.mode }
}

export async function reserveRuntimeBudget(args: {
  db: SupabaseClient
  accountId: string
  runId: string | null
  estimatedInputTokens: number
  estimatedOutputTokens: number
  executionClaim?: ClaimedRuntimeBudget
}): Promise<void> {
  const execution = args.executionClaim
  if (execution && (execution.claim.accountId !== args.accountId || execution.claim.runId !== args.runId)) {
    throw new RuntimeBudgetError('AGENT_RUN_CLAIM_CONTEXT_MISMATCH')
  }
  if (!args.runId) return
  const { data, error } = await args.db.rpc(
    execution ? 'reserve_agent_run_budget_fenced_v1' : 'reserve_ai_agent_runtime_budget',
    {
      ...(execution ? budgetClaimArgs(execution) : { p_account_id: args.accountId, p_run_id: args.runId }),
      p_estimated_input_tokens: Math.max(0, Math.floor(args.estimatedInputTokens)),
      p_estimated_output_tokens: Math.max(0, Math.floor(args.estimatedOutputTokens)),
    },
  )
  if (error) throw error
  if (typeof data === 'string' && data) throw new RuntimeBudgetError(data)
  if (execution && data !== null) throw new RuntimeBudgetError('AGENT_RUN_BUDGET_UNCONFIRMED')
}

export async function releaseRuntimeBudget(
  db: SupabaseClient, runId: string | null, execution?: ClaimedRuntimeBudget,
): Promise<void> {
  if (execution && execution.claim.runId !== runId) {
    console.error('[ai runtime] budget release claim mismatch')
    return
  }
  if (!runId) return
  const { data, error } = await db.rpc(
    execution ? 'release_agent_run_budget_fenced_v1' : 'release_ai_agent_runtime_budget',
    execution ? budgetClaimArgs(execution) : { p_run_id: runId },
  )
  if (error || (execution && data !== true)) console.error('[ai runtime] budget release unconfirmed')
}
