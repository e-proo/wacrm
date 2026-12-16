import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { OpenWAPreDispatchDenied } from './transport/guardrails'
import { WhatsAppTransportError, type WhatsAppTransportSendRequest } from './transport/types'
const h = vi.hoisted(() => ({ resolve: vi.fn(), review: vi.fn() }))
vi.mock('./outbound-policy-review-mode', async (original) => ({
  ...(await original<typeof import('./outbound-policy-review-mode')>()),
  isOutboundPolicyReviewEnabled: h.review,
}))
vi.mock('./transport/router', () => ({ resolveWhatsAppTransport: h.resolve }))
import { deliverBroadcast, type BroadcastPlan } from './broadcast-core'
function setupDatabase(rpc = vi.fn()) {
  const writes: Record<string, unknown>[] = []
  const db = { rpc, from: (table: string) => {
    if (table !== 'broadcast_recipients') throw new Error('Unexpected table ' + table)
    const q: Record<string, unknown> = {
      update: (value: Record<string, unknown>) => { writes.push(value); return q },
      eq: () => q,
      select: () => q,
      maybeSingle: async () => ({ data: { id: 'recipient-1' }, error: null }),
      then: (cb: (value: { data: null; error: null }) => unknown) => Promise.resolve(cb({ data: null, error: null })),
    }
    return q
  } } as unknown as SupabaseClient
  return { db, writes }
}
function plan(): BroadcastPlan {
  return {
    accountId: 'account-1', connectionId: 'connection-1', provider: 'openwa',
    broadcastId: 'broadcast-1', templateName: 'greeting', templateLanguage: 'en',
    templateRow: { body_text: 'Hi {{1}}' } as never,
    planned: [{ recipientRowId: 'recipient-1', phone: '967700000001', params: ['Ali'] }],
    rejected: 0,
  }
}
describe('provider-neutral durable campaign delivery', () => {
  beforeEach(() => { vi.clearAllMocks(); h.review.mockReturnValue(false) })
  it.each(['openwa', 'meta_cloud'] as const)('denies %s campaign authority before any reservation or provider call', async provider => {
    const { db, writes } = setupDatabase()
    const send = vi.fn()
    h.review.mockReturnValue(true)
    h.resolve.mockResolvedValue({ connectionId: 'connection-1', transport: { provider, send } })
    await expect(deliverBroadcast(db, { ...plan(), provider })).rejects.toMatchObject({
      code: 'campaign_outbound_authority_unavailable', status: 409,
    })
    expect(writes).toEqual([])
    expect(h.resolve).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  })
  it('claims the target before the provider call and records native identity', async () => {
    const { db, writes } = setupDatabase()
    const send = vi.fn(async (request: unknown) => {
      expect(writes[0]).toMatchObject({ status: 'sending' })
      expect(request).toMatchObject({
        idempotencyKey: 'broadcast:broadcast-1:recipient-1',
        workload: 'broadcast', content: { kind: 'text', text: 'Hi Ali' },
      })
      return { provider: 'openwa', connectionId: 'connection-1', providerMessageId: 'native-id' }
    })
    h.resolve.mockResolvedValue({ connectionId: 'connection-1', transport: { provider: 'openwa', send } })
    const results = await deliverBroadcast(db, plan())
    expect(results).toMatchObject([{ status: 'sent', providerMessageId: 'native-id' }])
    expect(writes[1]).toMatchObject({ status: 'sent', provider_message_id: 'native-id' })
    expect(send).toHaveBeenCalledTimes(1)
  })
  it('holds a timeout for reconciliation instead of flagging it retryable', async () => {
    const { db, writes } = setupDatabase()
    const send = vi.fn().mockRejectedValue(new WhatsAppTransportError('ambiguous_outcome', 'Timeout'))
    h.resolve.mockResolvedValue({ connectionId: 'connection-1', transport: { provider: 'openwa', send } })
    const results = await deliverBroadcast(db, plan())
    expect(results[0].status).toBe('requires_reconciliation')
    expect(writes[1]).toMatchObject({ status: 'requires_reconciliation', error_message: 'RECONCILIATION_REQUIRED' })
    expect(send).toHaveBeenCalledTimes(1)
  })
  it('treats only proven pre-dispatch denials as unsent', async () => {
    const { db, writes } = setupDatabase()
    const send = vi.fn().mockRejectedValue(new OpenWAPreDispatchDenied('Pilot denied'))
    h.resolve.mockResolvedValue({ connectionId: 'connection-1', transport: { provider: 'openwa', send } })
    const results = await deliverBroadcast(db, {
      ...plan(), planned: [...plan().planned, { recipientRowId: 'recipient-2', phone: '967700000002', params: ['Sara'] }],
    })
    expect(results).toHaveLength(1)
    expect(results[0].status).toBe('failed')
    expect(writes[1]).toMatchObject({ status: 'failed', error_message: 'PRE_DISPATCH_DENIED' })
    expect(send).toHaveBeenCalledTimes(1)
  })
  it('never retries an already-sending or unknown recipient', async () => {
    const { db, writes } = setupDatabase()
    const send = vi.fn()
    h.resolve.mockResolvedValue({ connectionId: 'connection-1', transport: { provider: 'openwa', send } })
    const results = await deliverBroadcast(db, {
      ...plan(), planned: [{ ...plan().planned[0], status: 'requires_reconciliation' }],
    })
    expect(results[0].status).toBe('skipped')
    expect(writes).toHaveLength(0)
    expect(send).not.toHaveBeenCalled()
  })
})

describe('campaign review at the real single-recipient delivery entrypoint', () => {
  const approval = { approvalId: '47000000-0000-4000-8000-000000000001', path: 'campaign' } as const
  const pending = () => ({ ...plan(), planned: [{ ...plan().planned[0], status: 'pending' }] })
  beforeEach(() => {
    vi.clearAllMocks()
    h.review.mockReturnValue(true)
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://lsfrjqeqranzicjdupxt.supabase.co')
    vi.stubEnv('WACRM_OUTBOUND_POLICY_REVIEW', 'true')
  })
  afterEach(() => vi.unstubAllEnvs())

  function fakeTransport(providerCall: (request: WhatsAppTransportSendRequest) => unknown) {
    h.resolve.mockResolvedValue({
      connectionId: 'connection-1',
      transport: { provider: 'openwa', send: async (request: WhatsAppTransportSendRequest) => {
        if (request.content.kind !== 'text' || !request.idempotencyKey) throw new Error('wrong fixture')
        expect(request.beforeProviderDispatch).toBeTypeOf('function')
        await request.beforeProviderDispatch!({
          accountId: request.accountId, connectionId: request.connectionId, recipient: request.recipient,
          text: request.content.text, idempotencyKey: request.idempotencyKey,
        })
        return providerCall(request)
      } },
    })
  }

  it('uses matching reserve and begin evidence, with no legacy CAS or duplicate send', async () => {
    let reserved = false
    const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
      expect(args).toMatchObject({ p_approval_id: approval.approvalId, p_path: 'campaign',
        p_attempt_key: 'broadcast:broadcast-1:recipient-1', p_provider: 'openwa', p_recipient: '967700000001' })
      if (name === 'reserve_reviewed_campaign_outbound_attempt_v1') {
        if (reserved) return { data: false, error: null }
        reserved = true
        return { data: true, error: null }
      }
      expect(name).toBe('begin_reviewed_campaign_outbound_attempt_v1')
      expect(reserved).toBe(true)
      return { data: true, error: null }
    })
    const providerCall = vi.fn(async () => ({ provider: 'openwa', connectionId: 'connection-1', providerMessageId: 'fake-native' }))
    fakeTransport(providerCall)
    const { db, writes } = setupDatabase(rpc)
    await expect(deliverBroadcast(db, pending(), approval)).resolves.toMatchObject([{ status: 'sent' }])
    expect(rpc.mock.calls[0][1]).toEqual(rpc.mock.calls[1][1])
    expect(writes).toEqual([expect.objectContaining({ status: 'sent' })])
    await expect(deliverBroadcast(db, pending(), approval)).rejects.toMatchObject({ status: 409 })
    expect(providerCall).toHaveBeenCalledOnce()
  })

  it('observes permission revocation between reservation and provider', async () => {
    const rpc = vi.fn(async (name: string) => ({
      data: name === 'reserve_reviewed_campaign_outbound_attempt_v1', error: null,
    }))
    const { db, writes } = setupDatabase(rpc)
    const providerCall = vi.fn()
    fakeTransport(providerCall)
    await expect(deliverBroadcast(db, pending(), approval)).resolves
      .toMatchObject([{ status: 'failed', error: 'REVIEWED_PRE_DISPATCH_DENIED' }])
    expect(providerCall).not.toHaveBeenCalled()
    expect(writes).toEqual([expect.objectContaining({ status: 'failed', error_message: 'REVIEWED_PRE_DISPATCH_DENIED' })])
  })

  it('refuses cohort batches and never falls back if review mode is off', async () => {
    const { db, writes } = setupDatabase()
    await expect(deliverBroadcast(db, { ...pending(), planned: [...pending().planned, ...pending().planned] }, approval))
      .rejects.toMatchObject({ status: 409 })
    h.review.mockReturnValue(false)
    await expect(deliverBroadcast(db, pending(), approval)).rejects.toMatchObject({ status: 409 })
    expect(h.resolve).not.toHaveBeenCalled()
    expect(writes).toEqual([])
  })
})
