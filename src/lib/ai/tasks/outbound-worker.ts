import { supabaseAdmin } from '../admin-client'
import {
  claimAgentExecution,
  loadAgentExecutionRevision,
  runClaimedAgentExecution,
  type AgentExecutionContext,
} from '../runtime/execution'
import { loadAccountRuntimePolicy } from '../runtime/runtime-policy'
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

async function failOutboundRun(input: {
  runId: string
  code: string
  delaySeconds?: number
}): Promise<void> {
  const { error } = await supabaseAdmin().rpc('fail_agent_task_outbound_run', {
    p_run_id: input.runId,
    p_error_code: errorCode(input.code),
    p_delay_secs: Math.max(0, Math.min(input.delaySeconds ?? 60, 86_400)),
  })
  if (error) throw error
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
          await assertOpenWAOperationalSendAllowed(db,run.account_id,transport.connectionId)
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

    try {
      const claim = await claimAgentExecution({
        runId: run.id,
        workerId: input.workerId,
        leaseSeconds: 300,
      })
      if (claim !== 'claimed') {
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
        await failOutboundRun({ runId: run.id, code: revision.error })
        result.failed += 1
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
        await failOutboundRun({
          runId: run.id,
          code: 'AGENT_OUTBOUND_TARGET_CONTEXT_MISSING',
        })
        result.failed += 1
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
        await failOutboundRun({
          runId: run.id, code: 'AGENT_OUTBOUND_TASK_CONTEXT_MISSING',
        })
        result.failed += 1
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
        await failOutboundRun({
          runId: run.id, code: 'AGENT_OUTBOUND_MESSAGE_POLICY_NOT_REGISTERED',
        })
        result.failed += 1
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
          await failOutboundRun({
            runId: run.id,
            code: !auth.ok ? auth.code : 'AGENT_OUTBOUND_AUTH_CONTEXT_MISMATCH',
          })
          result.failed += 1
          continue
        }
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
          })

      if (execution.status === 'failed' || execution.status === 'needs_human') {
        await failOutboundRun({
          runId: run.id,
          code:
            execution.error ??
            (execution.status === 'needs_human'
              ? 'AGENT_OUTBOUND_NEEDS_HUMAN'
              : 'AGENT_OUTBOUND_EXECUTION_FAILED'),
        })
        result.failed += 1
        continue
      }

      const reservation = await prepareAndReserveCurrentTaskOutboundMessage({
        runId: run.id,
        modelCandidateText: execution.customerMessage,
      })

      if (reservation.status !== 'reserved') {
        const code =
          reservation.decision?.reason ??
          reservation.status
        await failOutboundRun({ runId: run.id, code })
        result.denied += 1
        continue
      }

      const reservationId = reservation.decision.reservationId
      if (!reservationId) {
        await failOutboundRun({
          runId: run.id,
          code: 'AGENT_OUTBOUND_RESERVATION_ID_MISSING',
        })
        result.failed += 1
        continue
      }

      result.reserved += 1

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

      await failOutboundRun({
        runId: run.id,
        code: delivery.reason || delivery.status,
      })
      result.denied += 1
    } catch (workerError) {
      result.failed += 1
      const detail =
        workerError instanceof Error
          ? workerError.message
          : String(workerError)
      console.error(
        '[agent outbound worker] run failed:',
        run.id,
        workerError,
      )
      try {
        await failOutboundRun({ runId: run.id, code: detail })
      } catch (persistError) {
        console.error(
          '[agent outbound worker] failure transition failed:',
          run.id,
          persistError,
        )
      }
    }
  }

  return result
}
