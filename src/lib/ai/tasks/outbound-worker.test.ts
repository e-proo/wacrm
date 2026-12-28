import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocked = vi.hoisted(() => ({
  loadPolicy: vi.fn(),
  assertCircuit: vi.fn(),
  claim: vi.fn(),
  current: vi.fn(),
  failure: vi.fn(),
  loadRevision: vi.fn(),
  model: vi.fn(),
  authorize: vi.fn(),
  reserve: vi.fn(),
  delivery: vi.fn(),
  rpc: vi.fn(),
  isTest: vi.fn(),
  transport: vi.fn(),
  preflight: vi.fn(),
  normalSelected: vi.fn(),
  normalEnabled: vi.fn(),
  workerEnabled: vi.fn(),
  version: 2,
  taskType: 'coverage.sourcing',
  taskStatus: 'running',
}))

vi.mock('../admin-client', () => ({
  supabaseAdmin: () => ({
    from(table: string) {
      const q = {
        select() { return q },
        eq() { return q },
        lte() { return q },
        order() { return q },
        limit() {
          if (table === 'ai_agent_runs') {
            return Promise.resolve({ data: [{
              id: 'run', account_id: 'account', conversation_id: 'conversation',
              ai_agent_id: 'agent', agent_revision_id: 'revision',
              provider_connection_id: 'ai-provider', plane: 'customer',
              task_id: 'task', task_target_id: 'target',
              counterparty_role: 'coverage_supplier',
            }], error: null })
          }
          throw Error('unexpected list ' + table)
        },
        async maybeSingle() {
          if (table === 'ai_agent_task_targets') {
            return { data: {
              contact_id: 'contact', conversation_id: 'conversation',
              counterparty_role: 'coverage_supplier',
            }, error: null }
          }
          if (table === 'ai_agent_tasks') {
            return { data: {
              task_type: mocked.taskType, task_type_version: mocked.version,
              status: mocked.taskStatus,
              target_policy: { whatsappConnectionId: 'whatsapp-connection' },
            }, error: null }
          }
          throw Error('unexpected row ' + table)
        },
      }
      return q
    },
    rpc: mocked.rpc,
  }),
}))
vi.mock('../runtime/runtime-policy', () => ({
  loadAccountRuntimePolicy: mocked.loadPolicy,
}))
vi.mock('@/lib/whatsapp/transport/guardrails', () => ({
  isOpenWATestProject: mocked.isTest,
}))
vi.mock('./outbound-message-connection', () => ({
  resolveTaskMessageConnection: mocked.transport,
}))
vi.mock('./test-openwa-task-admission', () => ({
  deferredTestOpenWATaskReason: mocked.preflight,
}))
vi.mock('./operator-controls', () => ({
  isTestAgentTaskWorkerEnabled: mocked.workerEnabled,
}))
vi.mock('./normal-test-execution', () => ({
  normalTestRunSelected: mocked.normalSelected,
  normalTestExecutionEnabled: mocked.normalEnabled,
}))
vi.mock('../runtime/circuit-breaker', () => ({
  assertRuntimeCircuitClosed: mocked.assertCircuit,
  RuntimeCircuitOpenError: class RuntimeCircuitOpenError extends Error {},
}))
vi.mock('../runtime/execution', () => ({
  loadAgentExecutionRevision: mocked.loadRevision,
  runClaimedAgentExecution: mocked.model,
}))
vi.mock('./capability-policy', () => ({
  authorizeStoredAgentTask: mocked.authorize,
}))
vi.mock('./outbound-runtime', () => ({
  prepareAndReserveCurrentTaskOutboundMessage: mocked.reserve,
}))
vi.mock('./outbound-delivery', () => ({
  deliverAgentTaskOutboundReservation: mocked.delivery,
}))
vi.mock('./current-platform', () => ({
  CURRENT_AGENT_TASK_PLATFORM: {
    taskTypes: {
      get: (name: string, version: number) => name === 'coverage.sourcing'
        ? {
            key: name, version, domain: 'coverage',
            messagePolicy: { key: 'coverage.sourcing_message', version },
          } : null,
    },
    outboundMessagePolicies: {
      get: (name: string, version: number) => name === 'coverage.sourcing_message'
        ? {
            key: name, domain: 'coverage', version,
            ...(version === 2 ? { generation: 'deterministic' } : {}),
          } : null,
    },
  },
}))

import { processAgentTaskOutboundRunQueue } from './outbound-worker'

beforeEach(() => {
  vi.clearAllMocks()
  mocked.version = 2
  mocked.taskType = 'coverage.sourcing'
  mocked.taskStatus = 'running'
  mocked.loadPolicy.mockResolvedValue({
    killSwitch: false, multiAgentEnabled: true,
    recoveryWorkerEnabled: true, outboundTaskDeliveryEnabled: true,
  })
  mocked.assertCircuit.mockResolvedValue(undefined)
  mocked.isTest.mockReturnValue(false)
  mocked.transport.mockResolvedValue({
    connectionId: 'whatsapp-connection', provider: 'openwa',
  })
  mocked.preflight.mockResolvedValue(null)
  mocked.normalSelected.mockResolvedValue(false)
  mocked.normalEnabled.mockReturnValue(false)
  mocked.workerEnabled.mockResolvedValue(true)
  mocked.claim.mockResolvedValue({ data: 1, error: null })
  mocked.current.mockResolvedValue({ data: true, error: null })
  mocked.failure.mockResolvedValue({ data: 'queued', error: null })
  mocked.loadRevision.mockResolvedValue({ ok: true, revision: { id: 'revision' } })
  mocked.model.mockResolvedValue({
    status: 'needs_human', error: null, customerMessage: null,
    usage: { inputTokens: 10, outputTokens: 10 },
  })
  mocked.authorize.mockResolvedValue({
    ok: true,
    task: {
      accountId: 'account', agentId: 'agent',
      agentRevisionId: 'revision', taskType: 'coverage.sourcing',
      taskTypeVersion: 2,
    },
  })
  mocked.reserve.mockResolvedValue({
    status: 'reserved',
    decision: { reservationId: 'reservation' },
  })
  mocked.delivery.mockResolvedValue({ status: 'sent' })
  mocked.rpc.mockImplementation((name: string, args: unknown) => {
    if (name === 'claim_outbound_agent_run_v1') return mocked.claim(args)
    if (name === 'is_outbound_agent_run_claim_current_v1') return mocked.current(args)
    if (name === 'fail_agent_task_outbound_run_fenced_v1') return mocked.failure(args)
    throw Error('unexpected rpc '+name)
  })
})

describe('TEST outbound transport binding, separate from AI model provider', () => {
  it('does not read or claim the general queue in policy review mode', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://lsfrjqeqranzicjdupxt.supabase.co')
    vi.stubEnv('WACRM_OUTBOUND_POLICY_REVIEW', 'true')
    try {
      expect(await processAgentTaskOutboundRunQueue({ workerId: 'review-only' })).toEqual({
        scanned: 0, gated: 0, attempted: 0, reserved: 0, sent: 0, reconciliation: 0, denied: 0, failed: 0,
      })
      expect(mocked.rpc).not.toHaveBeenCalled()
      expect(mocked.loadPolicy).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('never claims a queued Run while the account Task worker is disabled', async () => {
    mocked.isTest.mockReturnValue(true)
    mocked.workerEnabled.mockResolvedValue(false)
    const result = await processAgentTaskOutboundRunQueue({
      workerId: 'worker-disabled', limit: 1,
    })
    expect(result).toMatchObject({ scanned: 1, gated: 1, attempted: 0, sent: 0 })
    expect(mocked.claim).not.toHaveBeenCalled()
    expect(mocked.reserve).not.toHaveBeenCalled()
    expect(mocked.delivery).not.toHaveBeenCalled()
  })

  it('does not consume a Run attempt for a sticky normal-mode scope when rollout is switched off', async () => {
    mocked.isTest.mockReturnValue(true)
    mocked.normalSelected.mockResolvedValue(true)
    mocked.normalEnabled.mockReturnValue(false)
    const result = await processAgentTaskOutboundRunQueue({
      workerId: 'normal-test-disabled', limit: 1,
    })
    expect(result).toMatchObject({ scanned: 1, gated: 1, attempted: 0, sent: 0 })
    expect(mocked.normalSelected).toHaveBeenCalledWith(expect.anything(), 'account', 'run')
    expect(mocked.preflight).not.toHaveBeenCalled()
    expect(mocked.claim).not.toHaveBeenCalled()
    expect(mocked.reserve).not.toHaveBeenCalled()
    expect(mocked.delivery).not.toHaveBeenCalled()
  })

  it('uses the frozen WhatsApp Task connection for preclaim Pilot, retaining AI provider for model revision', async () => {
    mocked.isTest.mockReturnValue(true)
    const result = await processAgentTaskOutboundRunQueue({
      workerId: 'test-agent-task', limit: 1,
    })
    expect(result).toMatchObject({ attempted: 1, gated: 0, sent: 1 })
    expect(mocked.transport).toHaveBeenCalledWith(
      expect.anything(), {
        accountId: 'account', conversationId: 'conversation',
        targetPolicy: { whatsappConnectionId: 'whatsapp-connection' },
      },
    )
    expect(mocked.preflight).toHaveBeenCalledWith({
      db: expect.anything(), accountId: 'account',
      connectionId: 'whatsapp-connection', contactIds: ['contact'],
      conversationId: 'conversation',
    })
    expect(mocked.loadRevision).toHaveBeenCalledWith({
      accountId: 'account', agentId: 'agent', revisionId: 'revision',
      providerConnectionId: 'ai-provider',
    })
    expect(mocked.preflight).not.toHaveBeenCalledWith(
      expect.objectContaining({ connectionId: 'ai-provider' }),
    )
  })

  it('does not claim an already queued outbound Run after the parent Task was paused/closed', async () => {
    for (const status of ['paused','cancelled','partially_completed']) {
      mocked.taskStatus = status
      const result = await processAgentTaskOutboundRunQueue({
        workerId: 'paused-task', limit: 1,
      })
      expect(result).toMatchObject({ scanned: 1, gated: 1, attempted: 0, sent: 0 })
      expect(mocked.claim).not.toHaveBeenCalled()
      expect(mocked.reserve).not.toHaveBeenCalled()
    }
  })

  it('leaves outbound Run queued without claiming or reserving when exact WhatsApp grant is missing', async () => {
    mocked.isTest.mockReturnValue(true)
    mocked.preflight.mockResolvedValue('pilot_recipient_not_approved')
    const result = await processAgentTaskOutboundRunQueue({
      workerId: 'test-agent-task', limit: 1,
    })
    expect(result).toMatchObject({ attempted: 0, gated: 1, sent: 0 })
    expect(mocked.claim).not.toHaveBeenCalled()
    expect(mocked.reserve).not.toHaveBeenCalled()
    expect(mocked.delivery).not.toHaveBeenCalled()
  })

  it('keeps a normal-mode closed-window Run queued without claiming, reserving or sending', async () => {
    mocked.isTest.mockReturnValue(true)
    mocked.preflight.mockResolvedValue('connection_session_window_closed')
    const result = await processAgentTaskOutboundRunQueue({
      workerId: 'test-agent-task', limit: 1,
    })
    expect(result).toMatchObject({ attempted: 0, gated: 1, sent: 0 })
    expect(mocked.claim).not.toHaveBeenCalled()
    expect(mocked.reserve).not.toHaveBeenCalled()
    expect(mocked.delivery).not.toHaveBeenCalled()
  })

  it('does not claim or send when the pinned WhatsApp session is absent or unavailable', async () => {
    mocked.isTest.mockReturnValue(true)
    mocked.transport.mockRejectedValue(new Error('connection_not_ready'))
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const result = await processAgentTaskOutboundRunQueue({
        workerId: 'test-agent-task', limit: 1,
      })
      expect(result).toMatchObject({ attempted: 0, gated: 1, sent: 0 })
      expect(mocked.claim).not.toHaveBeenCalled()
      expect(mocked.reserve).not.toHaveBeenCalled()
    } finally { spy.mockRestore() }
  })
})

describe('SOF-112 finalized delivery outcomes', () => {
  it('does not issue a second Run failure after an atomic known-unsent finalization', async () => {
    mocked.delivery.mockResolvedValue({
      status: 'denied', reason: 'normal_test_preclaim_denied',
      reservationId: 'reservation', localMessageId: null, whatsappMessageId: null,
    })
    const outcome = await processAgentTaskOutboundRunQueue({ workerId: 'sof112', limit: 1 })
    expect(outcome).toMatchObject({ attempted: 1, reserved: 1, denied: 1, failed: 0 })
    expect(mocked.rpc).not.toHaveBeenCalledWith(
      'fail_agent_task_outbound_run_fenced_v1', expect.anything(),
    )
  })

  it('keeps ambiguous delivery outcomes in reconciliation without a second failure transition', async () => {
    mocked.delivery.mockResolvedValue({
      status: 'requires_reconciliation', reason: 'normal_test_claim_outcome_unknown',
      reservationId: 'reservation', localMessageId: null, whatsappMessageId: null,
    })
    const outcome = await processAgentTaskOutboundRunQueue({ workerId: 'sof112-unknown', limit: 1 })
    expect(outcome).toMatchObject({ attempted: 1, reserved: 1, reconciliation: 1, failed: 0 })
    expect(mocked.rpc).not.toHaveBeenCalledWith(
      'fail_agent_task_outbound_run_fenced_v1', expect.anything(),
    )
  })
})

describe('SOF-63 deterministic domain outbound policy', () => {
  it('reserves deterministic Coverage V2 without asking the LLM to handoff', async () => {
    const outcome = await processAgentTaskOutboundRunQueue({ workerId: 'sof63', limit: 1 })
    expect(outcome).toMatchObject({
      attempted: 1, reserved: 1, sent: 1, failed: 0, denied: 0,
    })
    expect(mocked.authorize).toHaveBeenCalledOnce()
    expect(mocked.model).not.toHaveBeenCalled()
    expect(mocked.reserve).toHaveBeenCalledWith({
      runId: 'run', modelCandidateText: null,
      claim: { accountId: 'account', runId: 'run', workerId: 'sof63', attempt: 1 },
    })
    expect(mocked.delivery).toHaveBeenCalledWith({
      reservationId: 'reservation', workerId: 'sof63',
      inputTokens: 0, outputTokens: 0,
    })
  })

  it('fails closed if the frozen Task authorization cannot be verified', async () => {
    mocked.authorize.mockResolvedValue({ ok: false, code: 'AGENT_CAPABILITY_MISSING' })
    const outcome = await processAgentTaskOutboundRunQueue({ workerId: 'sof63', limit: 1 })
    expect(outcome.failed).toBe(1)
    expect(outcome.sent).toBe(0)
    expect(mocked.reserve).not.toHaveBeenCalled()
    expect(mocked.rpc).toHaveBeenCalledWith('fail_agent_task_outbound_run_fenced_v1',
      expect.objectContaining({ p_error_code: 'AGENT_CAPABILITY_MISSING' }))
  })

  it('fails closed when the authorized revision does not match the claimed run', async () => {
    mocked.authorize.mockResolvedValue({
      ok: true,
      task: {
        accountId: 'foreign-account', agentId: 'agent',
        agentRevisionId: 'revision', taskType: 'coverage.sourcing', taskTypeVersion: 2,
      },
    })
    const outcome = await processAgentTaskOutboundRunQueue({ workerId: 'sof63', limit: 1 })
    expect(outcome.failed).toBe(1)
    expect(mocked.reserve).not.toHaveBeenCalled()
  })

  it('preserves legacy model-first V1 handoff and never sends', async () => {
    mocked.version = 1
    const outcome = await processAgentTaskOutboundRunQueue({ workerId: 'sof63', limit: 1 })
    expect(outcome.failed).toBe(1)
    expect(outcome.sent).toBe(0)
    expect(mocked.model).toHaveBeenCalledOnce()
    expect(mocked.reserve).not.toHaveBeenCalled()
    expect(mocked.authorize).not.toHaveBeenCalled()
  })

  it('honors kill switch and never claims or reserves on a disabled runtime', async () => {
    mocked.loadPolicy.mockResolvedValue({
      killSwitch: true, multiAgentEnabled: true,
      recoveryWorkerEnabled: true, outboundTaskDeliveryEnabled: true,
    })
    const outcome = await processAgentTaskOutboundRunQueue({ workerId: 'sof63', limit: 1 })
    expect(outcome.gated).toBe(1)
    expect(outcome.attempted).toBe(0)
    expect(mocked.claim).not.toHaveBeenCalled()
    expect(mocked.reserve).not.toHaveBeenCalled()
  })
})

describe('outbound Run generation fencing', () => {
  it('does not settle on a lost or unconfirmed claim', async () => {
    mocked.claim.mockResolvedValueOnce({ data: null, error: null })
    const lost = await processAgentTaskOutboundRunQueue({ workerId: 'worker', limit: 1 })
    expect(lost).toMatchObject({ denied: 1, failed: 0, reserved: 0 })
    expect(mocked.failure).not.toHaveBeenCalled()
    mocked.claim.mockRejectedValueOnce(new Error('connection lost'))
    const unknown = await processAgentTaskOutboundRunQueue({ workerId: 'worker', limit: 1 })
    expect(unknown).toMatchObject({ reconciliation: 1, failed: 0, reserved: 0 })
    expect(mocked.failure).not.toHaveBeenCalled()
    expect(mocked.reserve).not.toHaveBeenCalled()
  })

  it('never prepares or delivers after losing the generation checkpoint', async () => {
    mocked.current.mockResolvedValue({ data: false, error: null })
    const outcome = await processAgentTaskOutboundRunQueue({ workerId: 'worker', limit: 1 })
    expect(outcome).toMatchObject({ denied: 1, failed: 0, reserved: 0 })
    expect(mocked.claim).toHaveBeenCalledWith({
      p_account_id: 'account', p_run_id: 'run', p_worker_id: 'worker', p_lease_secs: 300,
    })
    expect(mocked.current).toHaveBeenCalledWith({
      p_account_id: 'account', p_run_id: 'run', p_worker_id: 'worker', p_attempt: 1,
    })
    expect(mocked.model).not.toHaveBeenCalled()
    expect(mocked.reserve).not.toHaveBeenCalled()
    expect(mocked.delivery).not.toHaveBeenCalled()
  })

  it('does not count unconfirmed failure as settled or retry the failure RPC', async () => {
    mocked.authorize.mockResolvedValue({ ok: false, code: 'AGENT_CAPABILITY_MISSING' })
    mocked.failure.mockRejectedValueOnce(new Error('connection lost'))
    const outcome = await processAgentTaskOutboundRunQueue({ workerId: 'worker', limit: 1 })
    expect(outcome).toMatchObject({ reconciliation: 1, failed: 0, sent: 0 })
    expect(mocked.failure).toHaveBeenCalledTimes(1)
    expect(mocked.failure).toHaveBeenCalledWith({
      p_account_id: 'account', p_run_id: 'run', p_worker_id: 'worker', p_attempt: 1,
      p_error_code: 'AGENT_CAPABILITY_MISSING', p_delay_secs: 60,
    })
  })

  it('retains reservation recovery ownership after a denied delivery', async () => {
    mocked.delivery.mockResolvedValue({ status: 'denied', reason: 'reservation_busy' })
    mocked.failure.mockResolvedValue({ data: 'reconciliation_required', error: null })
    const outcome = await processAgentTaskOutboundRunQueue({ workerId: 'worker', limit: 1 })
    expect(outcome).toMatchObject({ reconciliation: 1, failed: 0, reserved: 1, sent: 0 })
  })
})
