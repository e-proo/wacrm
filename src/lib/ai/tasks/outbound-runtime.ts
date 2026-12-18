import { sof115TaskTextBindingEnabled } from './sof115-task-text-binding'
import { supabaseAdmin } from '../admin-client'
import { agentRunClaimArgs, type AgentRunClaim } from '../runtime/inbound-run-claim'
import {normalTestRunSelected,resolveNormalTestExecutionEvidence} from './normal-test-execution'
import { resolveTaskMessageConnection, TaskMessageConnectionError } from './outbound-message-connection'
import { recordRuntimeCircuitEvent } from '../runtime/circuit-breaker'
import { CURRENT_AGENT_TASK_PLATFORM } from './current-platform'
import {
  assertValidOutboundMessageCandidate,
  type AgentTaskOutboundMessageCandidate,
} from './outbound-policy'

export interface AgentTaskOutboundReservationDecision {
  reserved: boolean
  reason: string
  reservationId: string | null
  status: string | null
  messageKind: 'text' | 'template' | null
  sessionWindowActive: boolean | null
  idempotencyKey: string | null
}

export type PrepareAgentTaskOutboundResult =
  | {
      status: 'reserved' | 'denied'
      candidate: AgentTaskOutboundMessageCandidate
      decision: AgentTaskOutboundReservationDecision
    }
  | {
      status: 'denied'
      candidate: null
      decision: null
    }
  | {
      status:
        | 'run_not_found'
        | 'run_not_claimed'
        | 'task_not_found'
        | 'target_not_found'
        | 'task_type_not_registered'
        | 'message_policy_not_registered'
      candidate: null
      decision: null
    }

/**
 * Convert an already-claimed outbound Agent Run into a durable outbound
 * reservation. This function never calls Meta/WhatsApp.
 *
 * The domain-owned policy prepares the candidate, then the database is the
 * final authority for session-window/template/suppression/follow-up checks.
 */
export async function prepareAndReserveCurrentTaskOutboundMessage(input: {
  runId: string
  modelCandidateText?: string | null
  /** Worker callers must pass the generation; omitted only for legacy service callers. */
  claim?: AgentRunClaim
}): Promise<PrepareAgentTaskOutboundResult> {
  const db = supabaseAdmin()

  if (input.claim && input.claim.runId !== input.runId) {
    return { status: 'run_not_claimed', candidate: null, decision: null }
  }
  const runQuery = db.from('ai_agent_runs')
    .select('id, account_id, task_id, task_target_id, run_mode, status, counterparty_role')
    .eq('id', input.runId)
  const { data: run, error: runError } = await (
    input.claim ? runQuery.eq('account_id', input.claim.accountId) : runQuery
  ).maybeSingle()
  if (runError) throw runError
  if (!run) {
    return { status: 'run_not_found', candidate: null, decision: null }
  }

  const runRow = run as {
    id: string
    account_id: string
    task_id: string | null
    task_target_id: string | null
    run_mode: string
    status: string
    counterparty_role: string | null
  }

  if (
    runRow.run_mode !== 'outbound' ||
    runRow.status !== 'claimed' ||
    !runRow.task_id ||
    !runRow.task_target_id
  ) {
    return { status: 'run_not_claimed', candidate: null, decision: null }
  }

  const [{ data: task, error: taskError }, { data: target, error: targetError }] =
    await Promise.all([
      db
        .from('ai_agent_tasks')
        .select(
          'id, account_id, task_type, task_type_version, objective, task_context, target_policy, channel',
        )
        .eq('account_id', runRow.account_id)
        .eq('id', runRow.task_id)
        .maybeSingle(),
      db
        .from('ai_agent_task_targets')
        .select('id, account_id, task_id, counterparty_role, conversation_id, contact_id')
        .eq('account_id', runRow.account_id)
        .eq('task_id', runRow.task_id)
        .eq('id', runRow.task_target_id)
        .maybeSingle(),
    ])

  if (taskError) throw taskError
  if (targetError) throw targetError
  if (!task) {
    return { status: 'task_not_found', candidate: null, decision: null }
  }
  if (!target) {
    return { status: 'target_not_found', candidate: null, decision: null }
  }

  const taskRow = task as {
    id: string
    account_id: string
    task_type: string
    task_type_version: number
    objective: string
    task_context: Record<string, unknown> | null
    target_policy: Record<string, unknown> | null
    channel: string
  }
  const targetRow = target as {
    id: string
    counterparty_role: string
    conversation_id: string | null
    contact_id: string | null
  }

  const manifest = CURRENT_AGENT_TASK_PLATFORM.taskTypes.get(
    taskRow.task_type,
    taskRow.task_type_version,
  )
  if (!manifest) {
    return {
      status: 'task_type_not_registered',
      candidate: null,
      decision: null,
    }
  }

  if (!manifest.allowedChannels.includes(taskRow.channel as never)) {
    throw new Error('OUTBOUND_TASK_CHANNEL_NOT_ALLOWED')
  }

  const policy = CURRENT_AGENT_TASK_PLATFORM.outboundMessagePolicies.get(
    manifest.messagePolicy.key,
    manifest.messagePolicy.version,
  )
  if (!policy || policy.domain !== manifest.domain) {
    return {
      status: 'message_policy_not_registered',
      candidate: null,
      decision: null,
    }
  }

  // V1 keeps its Meta-template-only frozen behavior. V2 must know the
  // server-resolved provider before choosing the deterministic message.
  let expectedProvider: 'meta_cloud' | 'openwa' | null = null
  let connectionId: string | null = null
  if (manifest.messagePolicy.version >= 2) {
    if (!targetRow.conversation_id || !targetRow.contact_id) {
      return { status: 'denied', candidate: null, decision: null }
    }
    try {
      const binding = await resolveTaskMessageConnection(db, {
        accountId: runRow.account_id,
        conversationId: targetRow.conversation_id,
        contactId: targetRow.contact_id,
        targetPolicy: taskRow.target_policy ?? {},
      })
      expectedProvider = binding.provider
      connectionId = binding.connectionId
    } catch (error) {
      if (!(error instanceof TaskMessageConnectionError)) throw error
      await recordRuntimeCircuitEvent({
        accountId: runRow.account_id,
        scopeType: 'task_type',
        scopeKey: taskRow.task_type + '@' + taskRow.task_type_version,
        outcome: 'rejection',
        errorCode: error.code,
        runId: runRow.id,
        taskId: taskRow.id,
      })
      return {
        status: 'denied',
        candidate: null,
        decision: null,
      }
    }
  }

  const candidate = assertValidOutboundMessageCandidate(
    await policy.prepare({
      accountId: runRow.account_id,
      runId: runRow.id,
      taskId: taskRow.id,
      taskTargetId: targetRow.id,
      taskType: taskRow.task_type,
      taskTypeVersion: taskRow.task_type_version,
      objective: taskRow.objective,
      taskContext: Object.freeze({ ...(taskRow.task_context ?? {}) }),
      targetPolicy: Object.freeze({ ...(taskRow.target_policy ?? {}) }),
      counterpartyRole:
        targetRow.counterparty_role || runRow.counterparty_role || 'counterparty',
      policy: manifest.messagePolicy,
      modelCandidateText: input.modelCandidateText?.trim() || null,
      whatsappProvider: expectedProvider ?? undefined,
    }),
  )

  const params =
    candidate.kind === 'template' ? [...candidate.params] : []

  const normalSelected = expectedProvider==='openwa' && await normalTestRunSelected(db,runRow.account_id,runRow.id)
  const normalScope = normalSelected && connectionId && targetRow.contact_id && targetRow.conversation_id
    ? await resolveNormalTestExecutionEvidence(db,{accountId:runRow.account_id,contactId:targetRow.contact_id,
      conversationId:targetRow.conversation_id,connectionId})
    : 'recipient_identity_unverified'
  if (normalSelected && (typeof normalScope==='string' || candidate.kind!=='text')) {
    return {status:'denied',candidate,decision:{reserved:false,
      reason:typeof normalScope==='string'?normalScope:'normal_test_stage_invalid',
      reservationId:null,status:null,messageKind:candidate.kind,sessionWindowActive:null,idempotencyKey:null}}
  }
  const normalProof = normalSelected && typeof normalScope !== 'string' ? normalScope : null
  const reservationArgs = {
    p_policy_key: policy.key,
    p_policy_version: policy.version,
    p_message_kind: candidate.kind,
    p_candidate_text: candidate.kind === 'text' ? candidate.text : null,
    p_template_name: candidate.kind === 'template' ? candidate.templateName : null,
    p_template_language: candidate.kind === 'template' ? candidate.language : null,
    p_template_params: params,
    p_max_followups: manifest.followupPolicy.maxFollowups,
    p_minimum_interval_minutes: manifest.followupPolicy.minimumIntervalMinutes,
    p_maximum_interval_minutes: manifest.followupPolicy.maximumIntervalMinutes,
    p_stop_on_reply: manifest.followupPolicy.stopOnReply,
  }
  const reviewTaskText = candidate.kind === 'text' && sof115TaskTextBindingEnabled()
  // The scoped candidate requires the server's current Run lease and attempt.
  // Never fall back to an unfenced reservation when enabled.
  if (reviewTaskText && !input.claim) {
    return {status:'denied',candidate,decision:{reserved:false,reason:'recipient_consent_unavailable',
      reservationId:null,status:null,messageKind:'text',sessionWindowActive:null,idempotencyKey:null}}
  }
  const { data, error } = input.claim
    ? await db.rpc(reviewTaskText ? 'reserve_sof115_agent_task_text_fenced_v1' : 'reserve_outbound_agent_run_fenced_v1', {
        ...agentRunClaimArgs(input.claim), ...reservationArgs,
        p_reservation_mode: normalSelected ? 'normal_test' : expectedProvider ? 'expected_provider' : 'bound',
        p_expected_provider: normalSelected ? null : expectedProvider,
        p_connection: normalProof?.p_connection ?? null,
        p_channel: normalProof?.p_channel ?? null,
        p_membership: normalProof?.p_membership ?? null,
        p_identity_fingerprint: normalProof?.p_identity_fingerprint ?? null,
      })
    : await db.rpc(
        normalSelected ? 'reserve_normal_test_agent_task_outbound_message_v1' :
          expectedProvider ? 'reserve_expected_provider_agent_task_outbound_message' : 'reserve_bound_agent_task_outbound_message',
        { p_run_id: runRow.id, ...reservationArgs,
          ...(normalProof ? { p_connection: normalProof.p_connection, p_channel: normalProof.p_channel,
            p_membership: normalProof.p_membership, p_identity_fingerprint: normalProof.p_identity_fingerprint }
            : expectedProvider ? { p_expected_provider: expectedProvider } : {}),
        },
      )
  if (error) {
    const guardReason = outboundBudgetGuardReason(error) ??
      (error.message?.includes('AGENT_TASK_PROVIDER_CHANGED') ? 'provider_changed' : null)
    if (!guardReason) throw error

    await recordRuntimeCircuitEvent({
      accountId: runRow.account_id,
      scopeType: 'task_type',
      scopeKey: taskRow.task_type + '@' + taskRow.task_type_version,
      outcome: 'rejection',
      errorCode: guardReason,
      runId: runRow.id,
      taskId: taskRow.id,
    })

    return {
      status: 'denied',
      candidate,
      decision: {
        reserved: false,
        reason: guardReason,
        reservationId: null,
        status: null,
        messageKind: candidate.kind,
        sessionWindowActive: null,
        idempotencyKey: null,
      },
    }
  }

  const decision = normalizeReservationDecision(data)

  if (!decision.reserved) {
    await recordRuntimeCircuitEvent({
      accountId: runRow.account_id,
      scopeType: 'task_type',
      scopeKey: taskRow.task_type + '@' + taskRow.task_type_version,
      outcome: 'rejection',
      errorCode: decision.reason,
      runId: runRow.id,
      taskId: taskRow.id,
    })
  }

  return {
    status: decision.reserved ? 'reserved' : 'denied',
    candidate,
    decision,
  }
}

export async function sweepAgentTaskOutboundReservations(
  now = new Date(),
): Promise<{ requiresReconciliation: number; cancelled: number }> {
  const db = supabaseAdmin()
  const { data, error } = await db.rpc('sweep_agent_task_outbound_messages', {
    p_now: now.toISOString(),
  })
  if (error) throw error

  const raw =
    data && typeof data === 'object'
      ? (data as Record<string, unknown>)
      : {}

  return {
    requiresReconciliation:
      Number(raw.requires_reconciliation ?? 0) || 0,
    cancelled: Number(raw.cancelled ?? 0) || 0,
  }
}

function normalizeReservationDecision(
  raw: unknown,
): AgentTaskOutboundReservationDecision {
  const value =
    raw && typeof raw === 'object'
      ? (raw as Record<string, unknown>)
      : {}

  const kind =
    value.message_kind === 'text' || value.message_kind === 'template'
      ? value.message_kind
      : null

  return {
    reserved: value.reserved === true,
    reason:
      typeof value.reason === 'string' && value.reason
        ? value.reason
        : 'unknown',
    reservationId:
      typeof value.reservation_id === 'string'
        ? value.reservation_id
        : null,
    status:
      typeof value.status === 'string' ? value.status : null,
    messageKind: kind,
    sessionWindowActive:
      typeof value.session_window_active === 'boolean'
        ? value.session_window_active
        : null,
    idempotencyKey:
      typeof value.idempotency_key === 'string'
        ? value.idempotency_key
        : null,
  }
}


function outboundBudgetGuardReason(error: unknown): string | null {
  const text =
    error && typeof error === 'object' && 'message' in error
      ? String((error as { message?: unknown }).message ?? '')
      : error instanceof Error
        ? error.message
        : String(error ?? '')
  const upper = text.toUpperCase()

  const codes = [
    'AI_KILL_SWITCH',
    'MULTI_AGENT_DISABLED',
    'OUTBOUND_TASK_DELIVERY_DISABLED',
    'ACCOUNT_DAILY_MESSAGE_BUDGET_EXCEEDED',
    'AGENT_PAUSED',
    'TASK_NOT_RUNNING',
    'TASK_DAILY_MESSAGE_BUDGET_EXCEEDED',
    'AGENT_BUDGET_MESSAGES_EXCEEDED',
    'AGENT_TASK_TYPE_DISABLED',
    'TASK_TYPE_DAILY_MESSAGE_LIMIT_EXCEEDED',
    'AGENT_CHANNEL_DISABLED',
    'CHANNEL_DAILY_MESSAGE_LIMIT_EXCEEDED',
  ] as const

  const code = codes.find((candidate) => upper.includes(candidate))
  if (!code) return null

  if (code === 'AGENT_BUDGET_MESSAGES_EXCEEDED') {
    const action = ['HANDOFF', 'PAUSE', 'CHEAPER_AGENT'].find((value) =>
      upper.includes(':' + value),
    )
    return action ? code + ':' + action.toLowerCase() : code
  }

  return code
}
