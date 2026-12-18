import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/lib/api/v1/respond'

const mocks = vi.hoisted(() => ({
  review: true,
  requireApiKey: vi.fn(),
  resolve: vi.fn(),
  send: vi.fn(),
  validate: vi.fn(),
}))
vi.mock('@/lib/auth/api-context', () => ({ requireApiKey: mocks.requireApiKey }))
vi.mock('@/lib/whatsapp/resolve-conversation', () => ({ resolveConversationByPhone: mocks.resolve }))
vi.mock('@/lib/whatsapp/send-message', () => ({
  sendMessageToConversation: mocks.send,
  validateSendMessageParams: mocks.validate,
  SendMessageError: class extends Error {},
}))
vi.mock('@/lib/whatsapp/outbound-policy-review-mode', async original => ({
  ...(await original<typeof import('@/lib/whatsapp/outbound-policy-review-mode')>()),
  isOutboundPolicyReviewEnabled: () => mocks.review,
}))

import { POST } from './route'

const request = (body: Record<string, unknown>, key?: string) => new Request('https://example.test/api/v1/messages', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', ...(key ? { 'Idempotency-Key': key } : {}) },
  body: JSON.stringify({ to: '+12025550199', text: 'Synthetic fixture', ...body }),
})

beforeEach(() => {
  vi.resetAllMocks()
  mocks.review = true
  mocks.requireApiKey.mockResolvedValue({
    authType: 'api_key', supabase: {}, accountId: 'trusted-account', keyId: 'trusted-key',
    scopes: ['messages:send'], createdBy: 'user',
  })
  mocks.resolve.mockResolvedValue({
    conversationId: 'conversation', contactId: 'contact', contactCreated: false,
  })
  mocks.send.mockResolvedValue({ messageId: 'message', whatsappMessageId: 'provider-fixture' })
})

describe('public messages API outbound policy review', () => {
  it('authenticates the real key scope before even evaluating a declared grant', async () => {
    mocks.requireApiKey.mockRejectedValue(new ApiError('forbidden', 'Missing scope', 403))
    const req = request({ owner_approved: true }, 'attempt-1')
    const response = await POST(req)
    expect(response.status).toBe(403)
    expect((await response.json()).error.code).toBe('forbidden')
    expect(mocks.requireApiKey).toHaveBeenCalledExactlyOnceWith(req, 'messages:send')
    expect(mocks.resolve).not.toHaveBeenCalled()
    expect(mocks.send).not.toHaveBeenCalled()
  })

  it.each([
    [{}, undefined, 'outbound_attempt_key_required'],
    [{ idempotency_key: 'unstable key' }, undefined, 'outbound_attempt_key_required'],
    [{ idempotency_key: 'key-a' }, 'key-b', 'outbound_attempt_key_conflict'],
  ] as const)('rejects missing and ambiguous attempt identities %#', async (body, key, code) => {
    const response = await POST(request(body, key))
    expect(response.status).toBe(400)
    expect((await response.json()).error.code).toBe(code)
    expect(mocks.resolve).not.toHaveBeenCalled()
    expect(mocks.send).not.toHaveBeenCalled()
  })

  it('does not trust purported authorization, scope, or approval from a repeated caller payload', async () => {
    const body = {
      owner_approved: true, providerApproved: true, recipient_eligible: true, pilot: false,
      account_id: 'foreign-account', workload: 'manual', connection_id: 'foreign-session',
      purpose: 'self-asserted-purpose', type: 'template', template: { name: 'fixture' },
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await POST(request(body, 'same-key'))
      expect(response.status).toBe(403)
      expect((await response.json()).error.code).toBe('outbound_integration_approval_required')
    }
    expect(mocks.resolve).not.toHaveBeenCalled()
    expect(mocks.send).not.toHaveBeenCalled()
  })

  it('preserves legacy exact account, origin classification and stable key outside review', async () => {
    mocks.review = false
    const response = await POST(request({ account_id: 'foreign', workload: 'manual' }, 'stable-key'))
    expect(response.status).toBe(201)
    expect(mocks.resolve).toHaveBeenCalledExactlyOnceWith({}, 'trusted-account', '+12025550199', null)
    expect(mocks.send).toHaveBeenCalledExactlyOnceWith({}, 'trusted-account', expect.objectContaining({
      conversationId: 'conversation', workload: 'api', idempotencyKey: 'stable-key',
    }))
  })
})


describe('review API exact grant lookup', () => {
  const accountId = '47000000-0000-4000-8000-000000000001'
  const keyId = '47000000-0000-4000-8000-000000000002'
  const grant = {
    approvalId: '47000000-0000-4000-8000-000000000003',
    conversationId: '47000000-0000-4000-8000-000000000004',
    contactId: '47000000-0000-4000-8000-000000000005',
    connectionId: '47000000-0000-4000-8000-000000000006',
  }
  const rpc = vi.fn()
  const supabase = { rpc }
  beforeEach(() => {
    rpc.mockReset()
    mocks.requireApiKey.mockResolvedValue({ accountId, keyId, supabase })
  })
  it('passes only a key-scoped server lookup into the protected conversation path', async () => {
    rpc.mockResolvedValue({ data: grant, error: null })
    const response = await POST(request({}, 'clean-attempt'))
    expect(response.status).toBe(201)
    expect(rpc).toHaveBeenCalledExactlyOnceWith('inspect_reviewed_api_outbound_attempt_v1', {
      p_account_id: accountId, p_key_id: keyId, p_attempt_key: 'api:' + keyId + ':clean-attempt',
      p_e164: '+12025550199', p_payload_digest: expect.stringMatching(/^[a-f0-9]{64}$/),
    })
    expect(mocks.resolve).not.toHaveBeenCalled()
    expect(mocks.send).toHaveBeenCalledExactlyOnceWith(supabase, accountId, expect.objectContaining({
      reviewedOutbound: { path: 'api', approvalId: grant.approvalId }, workload: 'api',
      conversationId: grant.conversationId, expectedContactId: grant.contactId, connectionId: grant.connectionId,
      idempotencyKey: 'api:' + keyId + ':clean-attempt', contentText: 'Synthetic fixture',
    }))
  })
  it.each([{ data: null, error: { code: 'PGRST202' } }, { data: null }, { data: { approvalId: 'malformed' } }])(
    'never creates a contact or reserves a message without a valid grant (%j)', async result => {
      rpc.mockResolvedValue(result)
      const response = await POST(request({}, 'clean-attempt'))
      expect(response.status).toBe(403)
      expect(mocks.resolve).not.toHaveBeenCalled()
      expect(mocks.send).not.toHaveBeenCalled()
    },
  )
  it('rejects caller-selected connection or grant before database lookup', async () => {
    await expect(POST(request({ approvalId: grant.approvalId, connection_id: grant.connectionId }, 'clean-attempt')))
      .resolves.toMatchObject({ status: 403 })
    expect(rpc).not.toHaveBeenCalled()
    expect(mocks.send).not.toHaveBeenCalled()
  })
})
