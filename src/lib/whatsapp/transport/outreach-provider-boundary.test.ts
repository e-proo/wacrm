import type { SupabaseClient } from '@supabase/supabase-js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { assertWhatsAppOutreachDispatchAllowed } from '../outreach-dispatch-guard'
import { bindReviewedAutomatedOutboundFence, bindReviewedManualOutboundFence, reviewedOutboundPayloadDigest } from '../outbound-policy-review-mode'
import { resolveMetaTransport } from './meta-adapter'
import { resolveOpenWATransport } from './openwa/adapter'
import { assertOpenWAOperationalSendAllowed } from './openwa/operational-consent-gate'

const { metaText, openwaText } = vi.hoisted(() => ({
  metaText: vi.fn(async () => ({ messageId: 'mock-meta' })),
  openwaText: vi.fn(async () => ({ providerMessageId: 'mock-openwa', raw: {} })),
}))
vi.mock('@/lib/whatsapp/meta-api', () => ({ sendTextMessage: metaText }))
vi.mock('@/lib/whatsapp/encryption', () => ({
  decrypt: () => 'test-only-token',
  isLegacyFormat: () => false,
  encrypt: vi.fn(),
}))
vi.mock('./openwa/credentials', () => ({
  resolveOpenWAClient: vi.fn(async () => ({ client: { sendText: openwaText } })),
}))
vi.mock('./openwa/operational-consent-gate', () => ({
  assertOpenWAOperationalSendAllowed: vi.fn(async () => undefined),
}))

const accountId = '10000000-0000-4000-8000-000000000001'
const contactId = '20000000-0000-4000-8000-000000000001'
const previousWork = '2026-12-14T12:34:56.123455Z'
const successfulLift = '2026-12-14T12:34:56.123456Z'
const newWork = '2026-12-14T12:34:56.123457Z'
// Synthetic UTC fixture. Actual cutoff ordering must be proved in candidate SQL.
function guardRpc() {
  return vi.fn(async (_name: string, args: { p_work_created_at: string }) => ({
    data: args.p_work_created_at > successfulLift, error: null,
  }))
}
const connectionId = '30000000-0000-4000-8000-000000000001'
type Provider = 'meta_cloud' | 'openwa'

function connectionDb(provider: Provider) {
  return {
    from(table: string) {
      const row = table === 'whatsapp_connections'
        ? { account_id: accountId, id: connectionId, status: 'connected', session_id: 'demo', provider, provider_external_id: 'demo' }
        : { account_id: accountId, id: connectionId, phone_number_id: 'demo', access_token: 'test-only' }
      const q = { select: () => q, eq: () => q, is: () => q, maybeSingle: async () => ({ data: row, error: null }) }
      return q
    },
  } as unknown as SupabaseClient
}

const fixture = (provider: Provider) => provider === 'meta_cloud'
  ? resolveMetaTransport(connectionDb(provider), accountId)
  : resolveOpenWATransport(connectionDb(provider), accountId, connectionId)

describe('SOF-115 final adapter callback (synthetic providers)', () => {
  beforeEach(() => vi.clearAllMocks())

  it.each<Provider>(['meta_cloud', 'openwa'])('%s never calls its provider if the guard denies old work', async (provider) => {
    const rpc = guardRpc()
    const { transport } = await fixture(provider)
    await expect(transport.send({
      accountId, connectionId, recipient: '15551234567', workload: 'broadcast',
      content: { kind: 'text', text: 'fixture' }, idempotencyKey: 'fixture:old-work',
      beforeProviderDispatch: () => assertWhatsAppOutreachDispatchAllowed({ rpc }, { accountId, contactId, workCreatedAt: previousWork }),
    })).rejects.toMatchObject({ code: 'OUTREACH_SUPPRESSED_OR_OLD_WORK' })
    expect(rpc).toHaveBeenCalledOnce()
    expect(metaText).not.toHaveBeenCalled()
    expect(openwaText).not.toHaveBeenCalled()
    if (provider === 'openwa') expect(assertOpenWAOperationalSendAllowed).toHaveBeenCalledOnce()
  })

  it.each<Provider>(['meta_cloud', 'openwa'])('%s calls only the resolved provider after a positive last-boundary check', async (provider) => {
    const rpc = guardRpc()
    const { transport } = await fixture(provider)
    await expect(transport.send({
      accountId, connectionId, recipient: '15551234567', workload: 'broadcast',
      content: { kind: 'text', text: 'fixture' }, idempotencyKey: 'fixture:new-work',
      beforeProviderDispatch: () => assertWhatsAppOutreachDispatchAllowed({ rpc }, { accountId, contactId, workCreatedAt: newWork }),
    })).resolves.toMatchObject({ provider, connectionId })
    const called = provider === 'meta_cloud' ? metaText : openwaText
    const notCalled = provider === 'meta_cloud' ? openwaText : metaText
    expect(called).toHaveBeenCalledOnce()
    expect(notCalled).not.toHaveBeenCalled()
    expect(rpc.mock.invocationCallOrder[0]).toBeLessThan(called.mock.invocationCallOrder[0])
  })

  it('does not replace W07: a blocked OpenWA session denies even genuinely new work', async () => {
    const rpc = guardRpc()
    vi.mocked(assertOpenWAOperationalSendAllowed).mockRejectedValueOnce(new Error('W07 denied'))
    const { transport } = await fixture('openwa')
    await expect(transport.send({
      accountId, connectionId, recipient: '15551234567', workload: 'broadcast',
      content: { kind: 'text', text: 'fixture' }, idempotencyKey: 'fixture:new-work-blocked-by-w07',
      beforeProviderDispatch: () => assertWhatsAppOutreachDispatchAllowed({ rpc }, { accountId, contactId, workCreatedAt: newWork }),
    })).rejects.toThrow('W07 denied')
    expect(rpc).not.toHaveBeenCalled()
    expect(openwaText).not.toHaveBeenCalled()
  })
})


describe.each<Provider>(['meta_cloud', 'openwa'])('%s provider-bound all-path review', provider => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://lsfrjqeqranzicjdupxt.supabase.co')
    vi.stubEnv('WACRM_OUTBOUND_POLICY_REVIEW', 'true')
  })
  afterEach(() => vi.unstubAllEnvs())

  const request = {
    accountId, connectionId, recipient: '15551234567', workload: 'manual',
    content: { kind: 'text', text: 'fixture' }, idempotencyKey: 'fixture:manual-review',
  } as const

  it.each(['agent','automation','broadcast','api'] as const)('denies unverified %s even if it presents a callback', async workload => {
    const { transport } = await fixture(provider)
    const callback = vi.fn(async () => {})
    await expect(transport.send({...request, workload, beforeProviderDispatch:callback}))
      .rejects.toMatchObject({providerDispatchAttempted:false, denialReason:'outbound_policy_review_unverified_route'})
    expect(callback).not.toHaveBeenCalled()
    expect(metaText).not.toHaveBeenCalled()
    expect(openwaText).not.toHaveBeenCalled()
  })

  it('runs the bound manual cutoff check and sends a verified request only once per bound attempt', async () => {
    const { transport } = await fixture(provider)
    const rpc = guardRpc()
    const beforeProviderDispatch = bindReviewedManualOutboundFence(provider, request,
      () => assertWhatsAppOutreachDispatchAllowed({ rpc }, { accountId, contactId, workCreatedAt:newWork }))
    const bound = {...request,beforeProviderDispatch}
    await expect(transport.send({...bound,recipient:'15551234568'})).rejects.toMatchObject({providerDispatchAttempted:false})
    await expect(transport.send(bound)).resolves.toMatchObject({ provider, connectionId })
    await expect(transport.send(bound)).rejects.toMatchObject({providerDispatchAttempted:false})
    expect(rpc).toHaveBeenCalledTimes(1)
    expect(provider === 'meta_cloud' ? metaText : openwaText).toHaveBeenCalledTimes(1)
    expect(provider === 'meta_cloud' ? openwaText : metaText).not.toHaveBeenCalled()
  })

  it('denies an attempt bound to a different provider before invoking the verifier', async () => {
    const { transport } = await fixture(provider)
    const other = provider === 'meta_cloud' ? 'openwa' : 'meta_cloud'
    const verify = vi.fn(async () => {})
    const beforeProviderDispatch = bindReviewedManualOutboundFence(other, request, verify)
    await expect(transport.send({...request, beforeProviderDispatch})).rejects.toMatchObject({providerDispatchAttempted:false})
    expect(verify).not.toHaveBeenCalled()
    expect(metaText).not.toHaveBeenCalled()
    expect(openwaText).not.toHaveBeenCalled()
  })

  it('does not retry a bound attempt after an uncertain provider outcome', async () => {
    const { transport } = await fixture(provider)
    const verify = vi.fn(async () => {})
    const beforeProviderDispatch = bindReviewedManualOutboundFence(provider, request, verify)
    const send = provider === 'meta_cloud' ? metaText : openwaText
    const other = provider === 'meta_cloud' ? openwaText : metaText
    send.mockRejectedValueOnce(new Error('timeout after transmission'))
    await expect(transport.send({...request, beforeProviderDispatch})).rejects.toThrow()
    await expect(transport.send({...request, beforeProviderDispatch})).rejects.toMatchObject({providerDispatchAttempted:false})
    expect(verify).toHaveBeenCalledOnce()
    expect(send).toHaveBeenCalledOnce()
    expect(other).not.toHaveBeenCalled()
  })

  it('passes a manual suppression denial through without calling the provider', async () => {
    const { transport } = await fixture(provider)
    const rpc = guardRpc()
    const beforeProviderDispatch = bindReviewedManualOutboundFence(provider, request,
      () => assertWhatsAppOutreachDispatchAllowed({ rpc }, { accountId, contactId, workCreatedAt:previousWork }))
    await expect(transport.send({...request,beforeProviderDispatch})).rejects.toMatchObject({code:'OUTREACH_SUPPRESSED_OR_OLD_WORK'})
    expect(metaText).not.toHaveBeenCalled()
    expect(openwaText).not.toHaveBeenCalled()
  })
})

describe.each<Provider>(['meta_cloud', 'openwa'])('%s exact automated final-fence contract', provider => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://lsfrjqeqranzicjdupxt.supabase.co')
    vi.stubEnv('WACRM_OUTBOUND_POLICY_REVIEW', 'true')
  })
  afterEach(() => vi.unstubAllEnvs())
  const grantId = '47000000-0000-4000-8000-000000000001'
  const terms = [
    ['agent', 'agent', 'agent'],
    ['scheduled', 'agent', 'scheduled'],
    ['automation', 'automation', 'automation'],
    ['broadcast', 'broadcast', 'campaign'],
    ['campaign', 'broadcast', 'campaign'],
    ['api', 'api', 'api'],
  ] as const

  it.each(terms)('uses the %s grant only for its exact payload/attempt', async (path, workload, rpcKind) => {
    const { transport } = await fixture(provider)
    const request = {
      accountId, connectionId, recipient: '15551234567', idempotencyKey: 'fixture:' + path,
      workload, content: { kind: 'text', text: 'exact fixture' },
    } as const
    const rpc = vi.fn(async () => ({ data: true, error: null }))
    const beforeProviderDispatch = bindReviewedAutomatedOutboundFence({ rpc } as unknown as SupabaseClient, path, provider, request, grantId)
    const bound = { ...request, beforeProviderDispatch }
    await expect(transport.send({ ...bound, content: { kind: 'text', text: 'exact fixture ' } }))
      .rejects.toMatchObject({ providerDispatchAttempted: false })
    await expect(transport.send({ ...bound, idempotencyKey: 'fixture:another-attempt' }))
      .rejects.toMatchObject({ providerDispatchAttempted: false })
    expect(rpc).not.toHaveBeenCalled()
    await expect(transport.send(bound)).resolves.toMatchObject({ provider, connectionId })
    await expect(transport.send(bound)).rejects.toMatchObject({ providerDispatchAttempted: false })
    expect(rpc).toHaveBeenCalledExactlyOnceWith('begin_reviewed_' + rpcKind + '_outbound_attempt_v1', {
      p_path: path, p_account_id: accountId, p_connection_id: connectionId, p_provider: provider,
      p_recipient: request.recipient, p_attempt_key: request.idempotencyKey, p_approval_id: grantId,
      p_payload_digest: reviewedOutboundPayloadDigest(request),
    })
    const send = provider === 'meta_cloud' ? metaText : openwaText
    expect(send).toHaveBeenCalledOnce()
    expect(rpc.mock.invocationCallOrder[0]).toBeLessThan(send.mock.invocationCallOrder[0])
  })

  it.each([
    { data: null, error: { code: 'PGRST202' } }, { data: false, error: null }, { data: { allowed: true }, error: null },
  ])('refuses missing, denied or malformed transactional evidence: %j', async evidence => {
    const { transport } = await fixture(provider)
    const request = {
      accountId, connectionId, recipient: '15551234567', idempotencyKey: 'fixture:api-denied',
      workload: 'api', content: { kind: 'text', text: 'exact fixture' },
    } as const
    const rpc = vi.fn(async () => evidence)
    const beforeProviderDispatch = bindReviewedAutomatedOutboundFence({ rpc } as unknown as SupabaseClient, 'api', provider, request, grantId)
    const bound = { ...request, beforeProviderDispatch }
    await expect(transport.send(bound)).rejects.toMatchObject({ providerDispatchAttempted: false })
    await expect(transport.send(bound)).rejects.toMatchObject({ providerDispatchAttempted: false })
    expect(rpc).toHaveBeenCalledOnce()
    expect(metaText).not.toHaveBeenCalled()
    expect(openwaText).not.toHaveBeenCalled()
  })
})
