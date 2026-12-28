import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reviewedOutboundPayloadDigest } from '@/lib/whatsapp/outbound-policy-review-mode'
import type { WhatsAppTransportSendRequest } from '@/lib/whatsapp/transport/types'
import { POST } from './route'

const h = vi.hoisted(() => ({
  rpc: vi.fn(), role: vi.fn(), resolve: vi.fn(), resolveTemplate: vi.fn(), from: vi.fn(), provider: vi.fn(),
}))
vi.mock('@/lib/auth/account', () => ({
  requireRole: h.role, ForbiddenError: class extends Error {}, UnauthorizedError: class extends Error {},
}))
vi.mock('@/lib/flows/admin-client', () => ({ supabaseAdmin: () => ({ rpc: h.rpc, from: h.from }) }))
vi.mock('@/lib/whatsapp/template-body', () => ({ resolveTemplateRow: h.resolveTemplate }))
vi.mock('@/lib/whatsapp/transport/router', () => ({ resolveWhatsAppTransport: h.resolve }))

const id = 'd9aff782-ffdd-4f2d-8ab7-015dbeb09ab3'
const accountId = '48c65819-f073-4c60-816e-77d38fd4278a'
const userId = 'e02e8543-30e3-48eb-9509-399960d92a9c'
const connectionId = 'ef72a5ad-6f69-4e67-a27f-4a7a6a49ed41'
const recipientId = '38e48395-ce13-434b-8d33-f45d1726f923'
const grantId = '6e217a69-f543-4c63-ad8c-00ec8526a025'
const templateId = 'd759f377-86fb-4d3e-9da2-e642e2b7cc77'
const recipient = '12025550101'
const text = 'Synthetic test only'
const url = 'https://wacrm.example.test/api/whatsapp/broadcast/' + id + '/review/dispatch'
const authority = { path: 'campaign', recipientId, recipient, connectionId, templateId,
  templateName: 'synthetic', templateLanguage: 'en_US',
  payloadDigest: reviewedOutboundPayloadDigest({ content: { kind: 'text', text } }),
}
const request = (input: unknown = { grantId }, origin = new URL(url).origin) =>
  new Request(url, { method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify(input) })
const invoke = (input?: unknown, origin?: string) => POST(request(input, origin), { params: Promise.resolve({ id }) })
const writes: unknown[] = []

beforeEach(() => {
  vi.resetAllMocks()
  writes.length = 0
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://lsfrjqeqranzicjdupxt.supabase.co')
  vi.stubEnv('WACRM_TEST_SUPABASE_URLS', '')
  vi.stubEnv('WACRM_OUTBOUND_POLICY_REVIEW', 'true')
  h.role.mockResolvedValue({ role: 'owner', accountId, userId })
  h.resolveTemplate.mockResolvedValue({
    language: 'en_US', row: { id: templateId, body_text: text, header_type: null },
  })
  h.resolve.mockResolvedValue({ connectionId, transport: { provider: 'openwa', send: async (wire: WhatsAppTransportSendRequest) => {
    if (wire.content.kind !== 'text' || !wire.idempotencyKey || !wire.beforeProviderDispatch) throw new Error('bad test wire')
    await wire.beforeProviderDispatch({ accountId: wire.accountId, connectionId: wire.connectionId, recipient: wire.recipient,
      text: wire.content.text, idempotencyKey: wire.idempotencyKey })
    return h.provider(wire)
  } } })
  h.provider.mockResolvedValue({ provider: 'openwa', connectionId, providerMessageId: 'fake-accepted' })
  const q = {
    update(value: unknown) { writes.push(value); return q },
    eq() { return q },
    then(cb: (value: { error: null }) => unknown) { return Promise.resolve(cb({ error: null })) },
  }
  h.from.mockImplementation((table: string) => {
    expect(table).toBe('broadcast_recipients')
    return q
  })
})
afterEach(() => vi.unstubAllEnvs())

describe('bounded owner campaign dispatch with real delivery core and fake provider', () => {
  it('dispatches the exact approved one-recipient request with no queue and refuses replay', async () => {
    let attempted = false
    h.rpc.mockImplementation(async (name: string) => {
      if (name === 'inspect_owner_openwa_campaign_dispatch_v1') return { data: attempted ? null : authority }
      if (name === 'reserve_reviewed_campaign_outbound_attempt_v1') {
        if (attempted) return { data: false }
        attempted = true
        return { data: true }
      }
      expect(name).toBe('begin_reviewed_campaign_outbound_attempt_v1')
      return { data: true }
    })
    const first = await invoke()
    expect(first.status).toBe(200)
    expect(await first.json()).toMatchObject({ status: 'sent', providerMessageId: 'fake-accepted' })
    expect((await invoke()).status).toBe(409)
    expect(h.rpc.mock.calls[0][1]).toEqual({
      p_account_id: accountId, p_actor_id: userId, p_broadcast_id: id, p_grant_id: grantId,
    })
    expect(h.rpc.mock.calls[1][1]).toEqual(h.rpc.mock.calls[2][1])
    expect(h.provider).toHaveBeenCalledOnce()
    expect(h.provider.mock.calls[0][0]).toMatchObject({ recipient, idempotencyKey: 'broadcast:' + id + ':' + recipientId,
      content: { kind: 'text', text } })
    expect(writes).toEqual([expect.objectContaining({ status: 'sent' })])
  })
  it('keeps an ambiguous provider outcome without a second attempt', async () => {
    h.rpc.mockResolvedValueOnce({ data: authority }).mockResolvedValueOnce({ data: true })
      .mockResolvedValueOnce({ data: true }).mockResolvedValueOnce({ data: null })
    h.provider.mockRejectedValueOnce(new Error('synthetic lost provider acknowledgement'))
    const uncertain = await invoke()
    expect(uncertain.status).toBe(202)
    expect(await uncertain.json()).toEqual({ status: 'requires_reconciliation' })
    expect((await invoke()).status).toBe(409)
    expect(h.provider).toHaveBeenCalledOnce()
    expect(writes).toEqual([expect.objectContaining({ status: 'requires_reconciliation' })])
  })
  it('denies changed template, revocation after reserve, and absent approval', async () => {
    h.rpc.mockResolvedValueOnce({ data: authority }).mockResolvedValueOnce({ data: authority })
      .mockResolvedValueOnce({ data: true }).mockResolvedValueOnce({ data: false }).mockResolvedValueOnce({ data: null })
    h.resolveTemplate.mockResolvedValueOnce({ language: 'en_US', row: { id: templateId, body_text: 'Modified' } })
    expect((await invoke()).status).toBe(409)
    const refused = await invoke()
    expect(refused.status).toBe(409)
    expect(await refused.json()).toMatchObject({ status: 'failed', code: 'REVIEWED_PRE_DISPATCH_DENIED' })
    expect((await invoke()).status).toBe(409)
    expect(h.provider).not.toHaveBeenCalled()
  })
  it('rejects a browser outside the authorized account/session and supplied routing fields', async () => {
    h.role.mockResolvedValueOnce({ role: 'agent', accountId, userId })
    expect((await invoke()).status).toBe(403)
    expect((await invoke({ grantId }, 'https://external.example.test')).status).toBe(403)
    expect((await invoke({ grantId, recipient: '12025550199' })).status).toBe(400)
    expect(h.rpc).not.toHaveBeenCalled()
    expect(h.provider).not.toHaveBeenCalled()
  })
})
