import type { SupabaseClient } from '@supabase/supabase-js'
import { inboundRunClaimArgs, type InboundRunClaim } from './inbound-run-claim'

export class RuntimeBudgetError extends Error {
  constructor(readonly code: string) {
    super(code)
    this.name = 'RuntimeBudgetError'
  }
}

export async function reserveRuntimeBudget(args: {
  db: SupabaseClient
  accountId: string
  runId: string | null
  estimatedInputTokens: number
  estimatedOutputTokens: number
  inboundClaim?: InboundRunClaim
}): Promise<void> {
  if (!args.runId) return
  if (args.inboundClaim && (args.inboundClaim.accountId !== args.accountId || args.inboundClaim.runId !== args.runId)) {
    throw new RuntimeBudgetError('AGENT_RUN_CLAIM_CONTEXT_MISMATCH')
  }
  const { data, error } = await args.db.rpc(
    args.inboundClaim ? 'reserve_inbound_run_budget_v1' : 'reserve_ai_agent_runtime_budget',
    {
      ...(args.inboundClaim ? inboundRunClaimArgs(args.inboundClaim) : {
        p_account_id: args.accountId, p_run_id: args.runId,
      }),
      p_estimated_input_tokens: Math.max(0, Math.floor(args.estimatedInputTokens)),
      p_estimated_output_tokens: Math.max(0, Math.floor(args.estimatedOutputTokens)),
    },
  )
  if (error) throw error
  if (typeof data === 'string' && data) throw new RuntimeBudgetError(data)
  if (args.inboundClaim && data !== null) throw new RuntimeBudgetError('AGENT_RUN_BUDGET_UNCONFIRMED')
}

export async function releaseRuntimeBudget(
  db: SupabaseClient, runId: string | null, inboundClaim?: InboundRunClaim,
): Promise<void> {
  if (!runId) return
  if (inboundClaim && inboundClaim.runId !== runId) {
    console.error('[ai runtime] budget release claim mismatch')
    return
  }
  const { data, error } = await db.rpc(
    inboundClaim ? 'release_inbound_run_budget_v1' : 'release_ai_agent_runtime_budget',
    inboundClaim ? inboundRunClaimArgs(inboundClaim) : { p_run_id: runId },
  )
  if (error || (inboundClaim && data !== true)) console.error('[ai runtime] budget release unconfirmed')
}
