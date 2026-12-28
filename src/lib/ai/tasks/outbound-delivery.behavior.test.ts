import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocked = vi.hoisted(() => ({
  rpc: vi.fn(),
  isMarked: vi.fn(),
  resolveEvidence: vi.fn(),
  preflight: vi.fn(),
  assertCircuit: vi.fn(),
  recordCircuit: vi.fn(),
  reviewEnabled: vi.fn(),
  reservationOverrides: {} as Record<string, unknown>,
}))

vi.mock('@/lib/whatsapp/outbound-policy-review-mode', async original => ({
  ...(await original<typeof import('@/lib/whatsapp/outbound-policy-review-mode')>()),
  isOutboundPolicyReviewEnabled: mocked.reviewEnabled,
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
          ...mocked.reservationOverrides,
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

vi.mock('./recipient-consent-evidence', () => ({
  resolveFrozenTaskConsentScope: mocked.resolveEvidence,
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
  vi.stubEnv('WACRM_SOF115_TASK_FINAL_FENCE_REVIEW','')
  vi.clearAllMocks()
  mocked.reviewEnabled.mockReturnValue(false)
  mocked.reservationOverrides = {}
  transport.sendText.mockReset().mockResolvedValue({local_message_id:'local-message',whatsapp_message_id:'provider-message'})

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

afterEach(() => vi.unstubAllEnvs())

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


describe('SOF-115 scoped Task text claim and last-boundary wiring', () => {
  const enableReview = () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL','https://pqirsnfupofhulmewakq.supabase.co')
    vi.stubEnv('WACRM_SOF115_TASK_FINAL_FENCE_REVIEW','true')
  }
  it('uses the scoped claim and settles a marked old attempt without the adapter',async()=>{
    enableReview()
    mocked.rpc.mockImplementation(async(name:string)=>{
      if(name==='claim_sof115_agent_task_text_v1')return {data:{claimed:false,reason:'suppressed'},error:null}
      if(name==='finalize_normal_test_agent_task_preclaim_denial_v1')return {data:'finalized',error:null}
      throw Error(name)
    })
    expect(await deliver()).toMatchObject({status:'denied',reason:'normal_test_preclaim_denied'})
    expect(mocked.rpc).toHaveBeenCalledWith('claim_sof115_agent_task_text_v1',expect.objectContaining({p_normal:true,p_worker_id:'worker',p_channel:'channel'}))
    expect(mocked.rpc).not.toHaveBeenCalledWith('claim_normal_test_agent_task_outbound_message_v1',expect.anything())
    expect(transport.sendText).not.toHaveBeenCalled()
    expect(transport.sendTemplate).not.toHaveBeenCalled()
  })
  it('rechecks an unmarked task after claim at the transport boundary without dispatch on veto',async()=>{
    enableReview()
    mocked.isMarked.mockResolvedValue(false)
    const provider=vi.fn()
    transport.sendText.mockImplementation(async input=>{
      expect(input.beforeOpenWATaskDispatch).toBeUndefined()
      await input.beforeScopedTaskTextDispatch()
      return provider()
    })
    mocked.rpc.mockImplementation(async(name:string)=>{
      if(name==='claim_sof115_agent_task_text_v1')return {data:{claimed:true},error:null}
      if(name==='check_sof115_bound_task_text_dispatch_v1')return {data:'suppressed',error:null}
      if(name==='finalize_agent_task_outbound_pre_dispatch_denial')return {data:true,error:null}
      throw Error(name)
    })
    expect(await deliver()).toMatchObject({status:'denied',reason:'openwa_pre_dispatch_denied'})
    expect(mocked.rpc).toHaveBeenCalledWith('claim_sof115_agent_task_text_v1',expect.objectContaining({p_normal:false}))
    expect(mocked.rpc).toHaveBeenCalledWith('check_sof115_bound_task_text_dispatch_v1',expect.objectContaining({
      p_reservation:'reservation',p_run:'run',p_contact:'contact',p_worker:'worker',p_provider:'openwa',
    }))
    expect(provider).not.toHaveBeenCalled()
  })
  it('does not fall back to legacy when the candidate claim is unavailable',async()=>{
    enableReview()
    mocked.rpc.mockImplementation(async(name:string)=>{
      if(name==='claim_sof115_agent_task_text_v1')return {data:null,error:Error('unknown')}
      if(name==='mark_normal_test_agent_task_preclaim_reconciliation_v1')return {data:'marked',error:null}
      throw Error(name)
    })
    expect(await deliver()).toMatchObject({status:'requires_reconciliation'})
    expect(mocked.rpc).not.toHaveBeenCalledWith('claim_normal_test_agent_task_outbound_message_v1',expect.anything())
    expect(transport.sendText).not.toHaveBeenCalled()
  })
  it('never enables the new claim on a different project',async()=>{
    enableReview()
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL','https://another.supabase.co')
    expect(await deliver()).toMatchObject({status:'sent'})
    expect(mocked.rpc).toHaveBeenCalledWith('claim_normal_test_agent_task_outbound_message_v1',expect.anything())
    expect(mocked.rpc).not.toHaveBeenCalledWith('claim_sof115_agent_task_text_v1',expect.anything())
  })
})

describe('all-path policy review cannot dispatch an unproved Agent Task', () => {
  it.each([
    { message_kind: 'text', provider: 'openwa' },
    { message_kind: 'text', provider: 'meta_cloud' },
    { message_kind: 'template', provider: 'meta_cloud' },
  ])('denies $provider $message_kind before any claim or provider call', async (row) => {
    mocked.reviewEnabled.mockReturnValue(true)
    mocked.reservationOverrides = row
    expect(await deliver()).toMatchObject({
      status: 'denied', reason: 'outbound_policy_task_authority_unavailable',
    })
    expect(mocked.rpc).not.toHaveBeenCalled()
    expect(mocked.preflight).not.toHaveBeenCalled()
    expect(transport.sendText).not.toHaveBeenCalled()
    expect(transport.sendTemplate).not.toHaveBeenCalled()
  })

  it('does not reclassify an in-flight outcome as known unsent', async () => {
    mocked.reviewEnabled.mockReturnValue(true)
    mocked.reservationOverrides = { status: 'sending' }
    expect(await deliver()).toMatchObject({ status: 'requires_reconciliation' })
    expect(mocked.rpc).not.toHaveBeenCalled()
    expect(transport.sendText).not.toHaveBeenCalled()
    expect(transport.sendTemplate).not.toHaveBeenCalled()
  })

  it('preserves an existing successful receipt without resending', async () => {
    mocked.reviewEnabled.mockReturnValue(true)
    mocked.reservationOverrides = { status: 'sent', whatsapp_message_id: 'existing' }
    expect(await deliver()).toMatchObject({ status: 'already_sent', whatsappMessageId: 'existing' })
    expect(mocked.rpc).not.toHaveBeenCalled()
    expect(transport.sendText).not.toHaveBeenCalled()
    expect(transport.sendTemplate).not.toHaveBeenCalled()
  })
})

describe('Legacy normal-test evidence is not approval under the new policy', () => {
  it('reaches the stub provider only under the legacy contract; a new-policy permit is still required', async () => {
    expect(await deliver()).toMatchObject({ status: 'sent' })
    expect(transport.sendText).toHaveBeenCalledTimes(1)
    transport.sendText.mockClear()
    mocked.rpc.mockClear()
    mocked.reviewEnabled.mockReturnValue(true)
    const result = await deliver()
    expect(result).toMatchObject({ status: 'denied', reason: 'outbound_policy_task_authority_unavailable' })
    expect(mocked.rpc).not.toHaveBeenCalled()
    expect(transport.sendText).not.toHaveBeenCalled()
  })
})

describe('reviewed exact task and schedule reservation boundary', () => {
  const approvalId = '47000000-0000-4000-8000-000000000001'
  const occurrenceId = '47000000-0000-4000-8000-000000000002'
  const scope = { approvalId, accountId: 'account', taskId: 'task', runId: 'run' }
  const use = (reviewed: NonNullable<Parameters<typeof deliverAgentTaskOutboundReservation>[0]['reviewed']>) =>
    deliverAgentTaskOutboundReservation({ reservationId: 'reservation', workerId: 'worker', reviewed, transport })

  beforeEach(() => mocked.reviewEnabled.mockReturnValue(true))
  it.each(['agent', 'scheduled'] as const)('claims only the reviewed %s origin, then delegates exact text and settles', async path => {
    mocked.rpc.mockImplementation(async (name: string) => ({
      data: name === 'claim_reviewed_agent_outbound_reservation_v1' ? { claimed: true } : true, error: null,
    }))
    await expect(use(path === 'agent' ? { ...scope, path } : { ...scope, path, occurrenceId }))
      .resolves.toMatchObject({ status: 'sent' })
    expect(mocked.rpc).toHaveBeenCalledWith('claim_reviewed_agent_outbound_reservation_v1', expect.objectContaining({
      p_path: path, p_account_id: 'account', p_task_id: 'task', p_run_id: 'run',
      p_occurrence_id: path === 'agent' ? null : occurrenceId, p_reservation_id: 'reservation', p_approval_id: approvalId,
      p_payload_digest: expect.stringMatching(/^[a-f0-9]{64}$/),
    }))
    expect(transport.sendText).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      reviewedTaskOutbound: { path, approvalId }, text: 'A permitted test message',
      engineIdempotencyKey: 'task:target:attempt:1', connectionId: 'connection',
    }))
    expect(transport.sendText.mock.calls[0][0]).not.toHaveProperty('beforeOpenWATaskDispatch')
    expect(mocked.rpc).toHaveBeenCalledWith('complete_agent_task_outbound_message', expect.objectContaining({
      p_reservation_id: 'reservation', p_whatsapp_message_id: 'provider-message',
    }))
  })
  it('does not claim an old or different reservation and has no legacy fallback', async () => {
    await expect(use({ ...scope, path: 'agent', taskId: 'other' })).resolves.toMatchObject({ status: 'denied' })
    await expect(use({ ...scope, path: 'scheduled', occurrenceId: 'not-an-occurrence' })).resolves.toMatchObject({ status: 'denied' })
    mocked.reviewEnabled.mockReturnValue(false)
    await expect(use({ ...scope, path: 'agent' })).resolves.toMatchObject({ status: 'denied' })
    expect(mocked.rpc).not.toHaveBeenCalled()
    expect(transport.sendText).not.toHaveBeenCalled()
  })
  it('does not consume, terminalize, or dispatch a reservation with an absent approval RPC', async () => {
    mocked.rpc.mockResolvedValue({ data: null, error: { code: 'PGRST202' } })
    await expect(use({ ...scope, path: 'agent' })).resolves.toMatchObject({ status: 'denied' })
    expect(mocked.rpc).toHaveBeenCalledTimes(1)
    expect(mocked.rpc.mock.calls[0][0]).toBe('claim_reviewed_agent_outbound_reservation_v1')
    expect(transport.sendText).not.toHaveBeenCalled()
  })
})
