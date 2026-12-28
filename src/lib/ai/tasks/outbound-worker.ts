import { isOutboundPolicyReviewEnabled } from '@/lib/whatsapp/outbound-policy-review-mode'
import { supabaseAdmin } from '../admin-client'
import {
  loadAgentExecutionRevision,
  runClaimedAgentExecution,
  type AgentExecutionContext,
} from '../runtime/execution'
import { loadAccountRuntimePolicy } from '../runtime/runtime-policy'
import { agentRunClaimArgs, type AgentRunClaim } from '../runtime/inbound-run-claim'
import {
  assertRuntimeCircuitClosed,
  RuntimeCircuitOpenError,
} from '../runtime/circuit-breaker'
import { deliverAgentTaskOutboundReservation } from './outbound-delivery'
import { prepareAndReserveCurrentTaskOutboundMessage } from './outbound-runtime'
import { CURRENT_AGENT_TASK_PLATFORM } from './current-platform'
import { authorizeStoredAgentTask } from './capability-policy'
import { deferredTestOpenWATaskReason } from './test-openwa-task-admission'
import { normalTestRunSelected,normalTestExecutionEnabled } from './normal-test-execution'
import { previewNormalTestTaskStage } from './normal-test-stage'
import { assertOpenWAOperationalSendAllowed } from '@/lib/whatsapp/transport/openwa/operational-consent-gate'
import { isOpenWATestProject } from '@/lib/whatsapp/transport/guardrails'
import { resolveTaskMessageConnection } from './outbound-message-connection'
import { isTestAgentTaskWorkerEnabled } from './operator-controls'

export interface AgentTaskOutboundWorkerResult {
  scanned: number
  gated: number
  attempted: number
  reserved: number
  sent: number
  reconciliation: number
  denied: number
  failed: number
}

interface QueuedOutboundRun {
  id: string
  account_id: string
  conversation_id: string
  ai_agent_id: string
  agent_revision_id: string
  provider_connection_id: string
  plane: 'customer'
  task_id: string
  task_target_id: string
  counterparty_role: string | null
}

function errorCode(value: string): string {
  return value
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 120) || 'AGENT_OUTBOUND_FAILED'
}

async function claimOutboundRun(
  db: ReturnType<typeof supabaseAdmin>, input: Omit<AgentRunClaim, 'attempt'>,
): Promise<AgentRunClaim | null> {
  const { data, error } = await db.rpc('claim_outbound_agent_run_v1', {
    p_account_id: input.accountId, p_run_id: input.runId,
    p_worker_id: input.workerId, p_lease_secs: 300,
  })
  if (error) throw new Error('AGENT_OUTBOUND_CLAIM_UNCONFIRMED')
  if (data === null) return null
  if (typeof data !== 'number' || !Number.isInteger(data) || data < 1 || data > 10) {
    throw new Error('AGENT_OUTBOUND_CLAIM_UNCONFIRMED')
  }
  return { ...input, attempt: data }
}

async function isOutboundRunCurrent(db: ReturnType<typeof supabaseAdmin>, claim: AgentRunClaim): Promise<boolean> {
  const { data, error } = await db.rpc('is_outbound_agent_run_claim_current_v1', agentRunClaimArgs(claim))
  return !error && data === true
}

async function failOutboundRun(db: ReturnType<typeof supabaseAdmin>, claim: AgentRunClaim, code: string): Promise<string | null> {
  const { data, error } = await db.rpc('fail_agent_task_outbound_run_fenced_v1', {
    ...agentRunClaimArgs(claim), p_error_code: errorCode(code), p_delay_secs: 60,
  })
  if (error) throw new Error('AGENT_OUTBOUND_FAILURE_UNCONFIRMED')
  return typeof data === 'string' ? data : null
}

/**
 * Process queued outbound Agent Task runs.
 *
 * The account-level outbound Task delivery gate is checked before claiming a
 * run. With the default false value this function is a no-op for live
 * transport, preserving the Service Platform Meta Gate C/D invariant while
 * the rest of the Task Platform can be verified.
 */
export async function processAgentTaskOutboundRunQueue(input: {
  workerId: string
  limit?: number
}): Promise<AgentTaskOutboundWorkerResult> {
  if (!input.workerId.trim()) {
    throw new Error('AGENT_OUTBOUND_WORKER_ID_REQUIRED')
  }

  // The batch policy review has no authority to claim pre-existing work.
  // Guard delivery separately, in case a caller already holds a reservation.
  if (isOutboundPolicyReviewEnabled()) {
    return { scanned: 0, gated: 0, attempted: 0, reserved: 0, sent: 0, reconciliation: 0, denied: 0, failed: 0 }
  }

  const db = supabaseAdmin()
  const limit = Math.max(1, Math.min(input.limit ?? 20, 100))
  const { data, error } = await db
    .from('ai_agent_runs')
    .select(
      'id, account_id, conversation_id, ai_agent_id, agent_revision_id, provider_connection_id, plane, task_id, task_target_id, counterparty_role',
    )
    .eq('run_mode', 'outbound')
    .eq('status', 'queued')
    .lte('available_at', new Date().toISOString())
    .order('available_at', { ascending: true })
    .limit(limit)
  if (error) throw error

  const result: AgentTaskOutboundWorkerResult = {
    scanned: (data ?? []).length,
    gated: 0,
    attempted: 0,
    reserved: 0,
    sent: 0,
    reconciliation: 0,
    denied: 0,
    failed: 0,
  }

  for (const raw of data ?? []) {
    const run = raw as QueuedOutboundRun
    if (!run.task_id || !run.task_target_id) {
      result.failed += 1
      continue
    }

    // Stop before one-attempt claim; an in-flight provider send still needs
    // its normal settlement/reconciliation path.
    if (!(await isTestAgentTaskWorkerEnabled(db, run.account_id))) {
      result.gated += 1
      continue
    }
    // The legacy pause_agent_task RPC only pauses the Task row. Never allow
    // already-queued outbound Runs to bypass that pause or a manual close.
    const { data: taskState, error: taskStateError } = await db.from('ai_agent_tasks')
      .select('status').eq('account_id', run.account_id)
      .eq('id', run.task_id).maybeSingle()
    if (taskStateError) throw taskStateError
    if (!taskState || taskState.status !== 'running') {
      result.gated += 1
      continue
    }
    const policy = await loadAccountRuntimePolicy(db, run.account_id)
    if (
      policy.killSwitch ||
      !policy.multiAgentEnabled ||
      !policy.recoveryWorkerEnabled ||
      !policy.outboundTaskDeliveryEnabled
    ) {
      result.gated += 1
      continue
    }

    try {
      await assertRuntimeCircuitClosed({
        accountId: run.account_id,
        scopeType: 'channel',
        scopeKey: 'whatsapp',
      })
    } catch (error) {
      if (error instanceof RuntimeCircuitOpenError) {
        result.gated += 1
        continue
      }
      throw error
    }

    // Only on pinned TEST: re-evaluate the exact WhatsApp session and
    // recipient BEFORE claiming the one-attempt Run. Critically,
    // ai_agent_runs.provider_connection_id is the AI MODEL provider, NOT
    // whatsapp_connections.id. Obtain transport through the same frozen
    // Task policy resolver used by the SQL reservation instead.
    // Pause/revoked grants leave the Run QUEUED, never terminalize/send it.
    if (isOpenWATestProject()) {
      try {
        const [
          { data: taskTarget, error: targetLookupError },
          { data: task, error: taskLookupError },
        ] = await Promise.all([
          db.from('ai_agent_task_targets')
            .select('contact_id,conversation_id')
            .eq('account_id', run.account_id)
            .eq('task_id', run.task_id)
            .eq('id', run.task_target_id)
            .maybeSingle(),
          db.from('ai_agent_tasks')
            .select('target_policy')
            .eq('account_id', run.account_id)
            .eq('id', run.task_id)
            .maybeSingle(),
        ])
        if (targetLookupError || taskLookupError) {
          throw targetLookupError ?? taskLookupError
        }
        if (!taskTarget?.contact_id || !taskTarget.conversation_id || !task) {
          result.gated += 1
          continue
        }
        const policy = task.target_policy && typeof task.target_policy === 'object' &&
          !Array.isArray(task.target_policy)
          ? task.target_policy as Record<string, unknown>
          : {}
        const transport = await resolveTaskMessageConnection(db, {
          accountId: run.account_id,
          conversationId: taskTarget.conversation_id,
          targetPolicy: policy,
        })
        const normalSelected = transport.provider==='openwa' && await normalTestRunSelected(db,run.account_id,run.id)
        if (normalSelected && normalTestExecutionEnabled()) {
          // Do not consume an outbound attempt if W07 itself has no current approval.
          await assertOpenWAOperationalSendAllowed(db,run.account_id,transport.connectionId,undefined,'agent')
        }
        const hold = normalSelected
          ? (!normalTestExecutionEnabled() ? 'normal_test_policy_not_enabled' :
            await previewNormalTestTaskStage(db,{stage:'preclaim',accountId:run.account_id,runId:run.id,
              contactId:taskTarget.contact_id,conversationId:taskTarget.conversation_id,connectionId:transport.connectionId}))
          : await deferredTestOpenWATaskReason({
          db, accountId: run.account_id,
          connectionId: transport.connectionId,
          contactIds: [taskTarget.contact_id],
          conversationId: taskTarget.conversation_id,
        })
        if (normalSelected ? hold !== 'normal_test_scope_evidence_current' : Boolean(hold)) {
          result.gated += 1
          continue
        }
      } catch (preflightError) {
        result.gated += 1
        console.error('[agent outbound worker] TEST WhatsApp transport preflight unavailable',
          run.id.slice(0, 8), preflightError)
        continue
      }
    }

    result.attempted += 1

    let claim: AgentRunClaim | null = null
    const isCurrent = () => claim ? isOutboundRunCurrent(db, claim) : Promise.resolve(false)
    const settleFailure = async (code: string, counter: 'failed' | 'denied') => {
      // Never settle using a guessed generation (including a lost claim response).
      if (!claim) {
        result.reconciliation += 1
        return
      }
      try {
        const outcome = await failOutboundRun(db, claim, code)
        if (outcome === 'queued' || outcome === 'exhausted' || outcome === 'paused' || outcome === 'cancelled') {
          result[counter] += 1
        } else if (outcome === 'claim_lost') {
          result.denied += 1
        } else {
          // Existing reservation, terminal/changed target, or unknown result:
          // do not retry or report a failure transition that was not confirmed.
          result.reconciliation += 1
        }
      } catch {
        result.reconciliation += 1
        console.error('[agent outbound worker] fenced failure outcome unconfirmed')
      }
    }

    try {
      claim = await claimOutboundRun(db, { accountId: run.account_id, runId: run.id, workerId: input.workerId })
      if (!claim) {
        result.denied += 1
        continue
      }

      const revision = await loadAgentExecutionRevision({
        accountId: run.account_id,
        agentId: run.ai_agent_id,
        revisionId: run.agent_revision_id,
        providerConnectionId: run.provider_connection_id,
      })
      if (!revision.ok) {
        await settleFailure(revision.error, 'failed')
        continue
      }

      const { data: target, error: targetError } = await db
        .from('ai_agent_task_targets')
        .select('contact_id, conversation_id, counterparty_role')
        .eq('account_id', run.account_id)
        .eq('task_id', run.task_id)
        .eq('id', run.task_target_id)
        .maybeSingle()
      if (targetError) throw targetError
      if (!target?.contact_id || !target.conversation_id) {
        await settleFailure('AGENT_OUTBOUND_TARGET_CONTEXT_MISSING', 'failed')
        continue
      }

      const context: AgentExecutionContext = {
        accountId: run.account_id,
        runId: run.id,
        mode: 'outbound',
        agentId: run.ai_agent_id,
        revisionId: run.agent_revision_id,
        conversationId: target.conversation_id,
        contactId: target.contact_id,
        taskId: run.task_id,
        taskTargetId: run.task_target_id,
        plane: 'customer',
        counterpartyRole:
          target.counterparty_role ??
          run.counterparty_role ??
          'task_counterparty',
        channel: 'whatsapp',
        sourceMessageId: null,
      }

      // The Coverage V2 message is a deterministic, domain-owned policy.
      // It deliberately ignores model prose: running the shared model loop
      // first can produce a spurious handoff (and consume a one-attempt Task)
      // even though no model-generated outreach is authorized or needed.
      //
      // Opt-in is per registered/frozen message policy version. Legacy tasks
      // and model-authored policies retain model-first and handoff semantics.
      const { data: storedTask, error: storedTaskError } = await db
        .from('ai_agent_tasks')
        .select('task_type, task_type_version')
        .eq('account_id', run.account_id)
        .eq('agent_id', run.ai_agent_id)
        .eq('agent_revision_id', run.agent_revision_id)
        .eq('id', run.task_id)
        .maybeSingle()
      if (storedTaskError) throw storedTaskError
      if (!storedTask) {
        await settleFailure('AGENT_OUTBOUND_TASK_CONTEXT_MISSING', 'failed')
        continue
      }
      const manifest = CURRENT_AGENT_TASK_PLATFORM.taskTypes.get(
        storedTask.task_type, storedTask.task_type_version,
      )
      const messagePolicy = manifest
        ? CURRENT_AGENT_TASK_PLATFORM.outboundMessagePolicies.get(
            manifest.messagePolicy.key, manifest.messagePolicy.version,
          )
        : null
      if (!manifest || !messagePolicy || messagePolicy.domain !== manifest.domain) {
        await settleFailure('AGENT_OUTBOUND_MESSAGE_POLICY_NOT_REGISTERED', 'failed')
        continue
      }

      const deterministic = messagePolicy.generation === 'deterministic'
      // Normally runClaimedAgentExecution performs this authorization. For
      // policies that deliberately skip the model, perform it explicitly:
      // still enforce Task status, frozen revision, capabilities and tool scope.
      if (deterministic) {
        const auth = await authorizeStoredAgentTask(db, {
          taskId: run.task_id,
          taskTypes: CURRENT_AGENT_TASK_PLATFORM.taskTypes,
        })
        if (!auth.ok ||
            auth.task.accountId !== run.account_id ||
            auth.task.agentId !== run.ai_agent_id ||
            auth.task.agentRevisionId !== run.agent_revision_id ||
            auth.task.taskType !== storedTask.task_type ||
            auth.task.taskTypeVersion !== storedTask.task_type_version) {
          await settleFailure(!auth.ok ? auth.code : 'AGENT_OUTBOUND_AUTH_CONTEXT_MISMATCH', 'failed')
          continue
        }
      }

      if (!await isCurrent()) {
        result.denied += 1
        continue
      }
      const execution = deterministic
        ? {
            status: 'no_message' as const,
            customerMessage: null,
            usage: { inputTokens: 0, outputTokens: 0 },
            error: null,
          }
        : await runClaimedAgentExecution({
            context,
            revision: revision.revision,
            isExecutionCurrent: isCurrent,
            executionClaim: { mode: 'outbound', claim },
          })

      if (execution.status === 'failed' || execution.status === 'needs_human') {
        await settleFailure(
          execution.error ?? (execution.status === 'needs_human'
            ? 'AGENT_OUTBOUND_NEEDS_HUMAN' : 'AGENT_OUTBOUND_EXECUTION_FAILED'),
          'failed',
        )
        continue
      }

      if (!await isCurrent()) {
        result.denied += 1
        continue
      }
      const reservation = await prepareAndReserveCurrentTaskOutboundMessage({
        runId: run.id,
        modelCandidateText: execution.customerMessage,
        claim,
      })

      if (reservation.status !== 'reserved') {
        const code =
          reservation.decision?.reason ??
          reservation.status
        await settleFailure(code, 'denied')
        continue
      }

      const reservationId = reservation.decision.reservationId
      if (!reservationId) {
        await settleFailure('AGENT_OUTBOUND_RESERVATION_ID_MISSING', 'failed')
        continue
      }

      result.reserved += 1

      if (!await isCurrent()) {
        result.reconciliation += 1
        continue
      }
      const delivery = await deliverAgentTaskOutboundReservation({
        reservationId,
        workerId: input.workerId,
        inputTokens: execution.usage.inputTokens,
        outputTokens: execution.usage.outputTokens,
      })

      if (delivery.status === 'sent' || delivery.status === 'already_sent') {
        result.sent += 1
        continue
      }

      if (delivery.status === 'requires_reconciliation') {
        result.reconciliation += 1
        continue
      }

      // This specific denial has already atomically terminalized the
      // reservation, run, and target as *unsent* in SQL. Calling failOutboundRun
      // again would create a misleading duplicate failure transition.
      if (delivery.status === 'denied' &&
          (delivery.reason === 'openwa_pre_dispatch_denied' ||
           delivery.reason === 'normal_test_preclaim_denied')) {
        // Both outcomes have already atomically finalized their reservation,
        // Run and Target. Do not issue a second failure transition.
        result.denied += 1
        continue
      }

      await settleFailure(delivery.reason || delivery.status, 'denied')
    } catch (workerError) {
      const detail = workerError instanceof Error ? workerError.message : 'AGENT_OUTBOUND_WORKER_FAILED'
      console.error('[agent outbound worker] execution interrupted')
      await settleFailure(detail, 'failed')
    }
  }

  return result
}
