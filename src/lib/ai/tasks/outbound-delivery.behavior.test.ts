import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocked = vi.hoisted(() => ({
  rpc: vi.fn(),
  isMarked: vi.fn(),
  resolveEvidence: vi.fn(),
  preflight: vi.fn(),
  assertCircuit: vi.fn(),
  recordCircuit: vi.fn(),
}))

vi.mock('../admin-client', () => ({
  supabaseAdmin: () => ({
    from(table: string) {
      const rows: Record<string, unknown> = {
        ai_agent_task_outbound_messages: {
          id: 'reservation',
          account_id: 'account',
          task_id: 'task',
          task_target_id: 'target',
          run_id: 'run',
          status: 'reserved',
          message_kind: 'text',
          candidate_text: 'A permitted test message',
          template_name: null,
          template_language: null,
          template_params: [],
          idempotency_key: 'task:target:attempt:1',
          local_message_id: null,
          whatsapp_message_id: null,
          provider: 'openwa',
          connection_id: 'connection',
        },
        ai_agent_task_targets: {
          contact_id: 'contact',
          conversation_id: 'conversation',
        },
        conversations: {
          id: 'conversation',
          user_id: 'user',
          contact_id: 'contact',
        },
      }
      const query = {
        select() { return query },
        eq() { return query },
        async maybeSingle() {
          return { data: rows[table] ?? null, error: null }
        },
      }
      return query
    },
    rpc: mocked.rpc,
  }),
}))

vi.mock('./normal-test-execution', () => ({
  normalTestReservationMarked: mocked.isMarked,
  resolveNormalTestExecutionEvidence: mocked.resolveEvidence,
  beginNormalTestDispatch: vi.fn(),
}))

vi.mock('./outbound-connection', () => ({
  preflightAgentTaskConnection: mocked.preflight,
}))

vi.mock('../runtime/circuit-breaker', () => ({
  assertRuntimeCircuitClosed: mocked.assertCircuit,
  circuitErrorCode: vi.fn(() => 'CIRCUIT_ERROR'),
  recordRuntimeCircuitEvent: mocked.recordCircuit,
  RuntimeCircuitOpenError: class RuntimeCircuitOpenError extends Error {},
}))

vi.mock('@/lib/whatsapp/transport/guardrails', () => ({
  OpenWAPreDispatchDenied: class OpenWAPreDispatchDenied extends Error {
    providerDispatchAttempted = false
    code: string
    constructor(message: string, code = message) {
      super(message)
      this.code = code
    }
  },
}))

import { deliverAgentTaskOutboundReservation } from './outbound-delivery'

const transport = {
  sendText: vi.fn().mockResolvedValue({
    local_message_id: 'local-message',
    whatsapp_message_id: 'provider-message',
  }),
  sendTemplate: vi.fn(),
}

beforeEach(() => {
  vi.clearAllMocks()
  mocked.isMarked.mockResolvedValue(true)
  mocked.resolveEvidence.mockResolvedValue({
    p_channel: 'channel',
    p_membership: 'membership',
    p_identity_fingerprint: 'fingerprint',
  })
  mocked.preflight.mockResolvedValue(true)
  mocked.assertCircuit.mockResolvedValue(undefined)
  mocked.recordCircuit.mockResolvedValue(undefined)
  mocked.rpc.mockImplementation(async (name: string) => {
    if (name === 'claim_normal_test_agent_task_outbound_message_v1') {
      return { data: { claimed: true }, error: null }
    }
    if (name === 'finalize_normal_test_agent_task_preclaim_denial_v1') {
      return { data: 'finalized', error: null }
    }
    if (name === 'mark_normal_test_agent_task_preclaim_reconciliation_v1') {
      return { data: 'marked', error: null }
    }
    return { data: true, error: null }
  })
})

async function deliver() {
  return deliverAgentTaskOutboundReservation({
    reservationId: 'reservation',
    workerId: 'worker',
    transport,
  })
}

describe('SOF-112 preclaim delivery behavior', () => {
  it.each([
    ['revoked consent', 'recipient_consent_revoked'],
    ['expired consent', 'recipient_consent_expired'],
    ['identity mismatch', 'recipient_identity_unverified'],
    ['rollout flag disabled after reserve', 'normal_test_policy_not_enabled'],
  ])('atomically finalizes %s without claiming or calling the provider', async (_label, reason) => {
    mocked.resolveEvidence.mockResolvedValue(reason)

    const result = await deliver()

    expect(result).toMatchObject({
      status: 'denied',
      reason: 'normal_test_preclaim_denied',
      reservationId: 'reservation',
    })
    expect(mocked.rpc).toHaveBeenCalledWith(
      'finalize_normal_test_agent_task_preclaim_denial_v1',
      expect.objectContaining({
        p_reservation_id: 'reservation',
        p_worker_id: 'worker',
        p_reason_code: reason,
      }),
    )
    expect(mocked.rpc).not.toHaveBeenCalledWith(
      'claim_normal_test_agent_task_outbound_message_v1',
      expect.anything(),
    )
    expect(transport.sendText).not.toHaveBeenCalled()
  })

  it('finalizes a known denial returned by the atomic claim RPC', async () => {
    mocked.rpc.mockImplementation(async (name: string) => {
      if (name === 'claim_normal_test_agent_task_outbound_message_v1') {
        return { data: { claimed: false, reason: 'recipient_consent_revoked' }, error: null }
      }
      if (name === 'finalize_normal_test_agent_task_preclaim_denial_v1') {
        return { data: 'finalized', error: null }
      }
      return { data: 'marked', error: null }
    })

    const result = await deliver()

    expect(result.status).toBe('denied')
    expect(mocked.rpc).toHaveBeenCalledWith(
      'finalize_normal_test_agent_task_preclaim_denial_v1',
      expect.objectContaining({ p_reason_code: 'recipient_consent_revoked' }),
    )
    expect(transport.sendText).not.toHaveBeenCalled()
  })

  it('denies a legacy reservation when account cutover is disabled', async () => {
    mocked.isMarked.mockResolvedValue(false)
    mocked.rpc.mockImplementation(async (name: string) => {
      if (name === 'claim_bound_agent_task_outbound_message') {
        return { data: { claimed: false, reason: 'account_outbound_disabled' }, error: null }
      }
      return { data: true, error: null }
    })

    const result = await deliver()

    expect(result).toMatchObject({ status: 'denied', reason: 'account_outbound_disabled' })
    expect(transport.sendText).not.toHaveBeenCalled()
  })

  it('finalizes an account cutover denial without provider I/O', async () => {
    mocked.rpc.mockImplementation(async (name: string) => {
      if (name === 'claim_normal_test_agent_task_outbound_message_v1') {
        return { data: { claimed: false, reason: 'account_outbound_disabled' }, error: null }
      }
      if (name === 'finalize_normal_test_agent_task_preclaim_denial_v1') {
        return { data: 'finalized', error: null }
      }
      return { data: 'marked', error: null }
    })

    const result = await deliver()

    expect(result).toMatchObject({ status: 'denied', reason: 'normal_test_preclaim_denied' })
    expect(mocked.rpc).toHaveBeenCalledWith(
      'finalize_normal_test_agent_task_preclaim_denial_v1',
      expect.objectContaining({ p_reason_code: 'account_outbound_disabled' }),
    )
    expect(transport.sendText).not.toHaveBeenCalled()
  })

  it('persists reconciliation when the finalizer RPC outcome is unknown', async () => {
    mocked.resolveEvidence.mockResolvedValue('recipient_consent_expired')
    mocked.rpc.mockImplementation(async (name: string) => {
      if (name === 'finalize_normal_test_agent_task_preclaim_denial_v1') {
        return { data: null, error: new Error('database timeout') }
      }
      return { data: 'marked', error: null }
    })

    const result = await deliver()

    expect(result).toMatchObject({
      status: 'requires_reconciliation',
      reason: 'normal_test_preclaim_state_unconfirmed',
    })
    expect(mocked.rpc).toHaveBeenCalledWith(
      'mark_normal_test_agent_task_preclaim_reconciliation_v1',
      expect.objectContaining({
        p_reason_code: 'normal_test_preclaim_finalizer_outcome_unknown',
      }),
    )
    expect(transport.sendText).not.toHaveBeenCalled()
  })

  it('persists reconciliation when the claim RPC outcome is unknown', async () => {
    mocked.rpc.mockImplementation(async (name: string) => {
      if (name === 'claim_normal_test_agent_task_outbound_message_v1') {
        return { data: null, error: new Error('database timeout') }
      }
      return { data: 'marked', error: null }
    })

    const result = await deliver()

    expect(result).toMatchObject({
      status: 'requires_reconciliation',
      reason: 'normal_test_claim_outcome_unknown',
    })
    expect(mocked.rpc).toHaveBeenCalledWith(
      'mark_normal_test_agent_task_preclaim_reconciliation_v1',
      expect.objectContaining({
        p_reason_code: 'normal_test_claim_outcome_unknown',
      }),
    )
    expect(transport.sendText).not.toHaveBeenCalled()
  })
})
