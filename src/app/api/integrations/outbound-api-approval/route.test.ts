import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reviewedOutboundPayloadDigest } from '@/lib/whatsapp/outbound-policy-review-mode'

const mocks = vi.hoisted(() => ({ requireRole: vi.fn(), rpc: vi.fn() }))
vi.mock('@/lib/auth/account', () => ({
  requireRole: mocks.requireRole,
  toErrorResponse: () => new Response(null, { status: 403 }),
}))
vi.mock('@/lib/ai/admin-client', () => ({ supabaseAdmin: () => ({ rpc: mocks.rpc }) }))
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: () => ({ success: true }),
  RATE_LIMITS: { adminAction: {} },
}))

import { POST } from './route'

const accountId = '47000000-0000-4000-8000-000000000001'
const userId = '47000000-0000-4000-8000-000000000002'
const body = {
  apiKeyId: '47000000-0000-4000-8000-000000000003',
  conversationId: '47000000-0000-4000-8000-000000000004',
  connectionId: '47000000-0000-4000-8000-000000000005',
  to: '+12025550101',
  text: 'Fixture عربي "نص"\nline 2',
  attemptKey: 'exact-test',
  confirmed: true,
}
const ownerApproval = (patch: object = {}, origin = 'https://wacrm.example.test') => new Request(
  'https://wacrm.example.test/api/integrations/outbound-api-approval',
  {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({ ...body, ...patch }),
  },
)

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://lsfrjqeqranzicjdupxt.supabase.co')
  vi.stubEnv('WACRM_OUTBOUND_POLICY_REVIEW', 'true')
  mocks.requireRole.mockResolvedValue({ accountId, userId, role: 'owner' })
})
afterEach(() => vi.unstubAllEnvs())

describe('owner session API text approval', () => {
  it('passes authenticated actor, selected scope and exact digest only to the owner writer', async () => {
    const expiresAt = '2030-01-01T00:00:00Z'
    mocks.rpc.mockResolvedValue({ data: { approved: true, expiresAt }, error: null })
    const response = await POST(ownerApproval())
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toContain('no-store')
    expect(await response.json()).toEqual({ approved: true, expiresAt })
    expect(mocks.requireRole).toHaveBeenCalledExactlyOnceWith('owner')
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('approve_reviewed_api_text_v1', {
      p_account_id: accountId,
      p_owner_id: userId,
      p_key_id: body.apiKeyId,
      p_conversation_id: body.conversationId,
      p_connection_id: body.connectionId,
      p_e164: body.to,
      p_client_attempt_key: body.attemptKey,
      p_payload_digest: reviewedOutboundPayloadDigest({ content: { kind: 'text', text: body.text } }),
    })
    expect(mocks.rpc.mock.calls[0][1].p_payload_digest).toBe('8620d9bae74b3a77b5002eb9b518aece8911c4662ec893dac9d95f745d42e596')
  })

  it.each([{ owner_id: userId }, { consent_id: userId }, { confirmed: false }, { to: '12025550101' }, { text: ' ' }])(
    'rejects forged or incomplete approval input %j', async patch => {
      expect((await POST(ownerApproval(patch))).status).toBe(400)
      expect(mocks.rpc).not.toHaveBeenCalled()
    },
  )

  it('blocks cross-origin clients, non-owners, and disabled test review before any write', async () => {
    expect((await POST(ownerApproval({}, 'https://other.example.test'))).status).toBe(403)
    vi.stubEnv('WACRM_OUTBOUND_POLICY_REVIEW', 'false')
    expect((await POST(ownerApproval())).status).toBe(403)
    vi.stubEnv('WACRM_OUTBOUND_POLICY_REVIEW', 'true')
    mocks.requireRole.mockRejectedValue(new Error('not owner'))
    expect((await POST(ownerApproval())).status).toBe(403)
    expect(mocks.rpc).not.toHaveBeenCalled()
  })

  it('fails closed on missing SQL, revoked or absent evidence', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: '42883' } })
    expect((await POST(ownerApproval())).status).toBe(503)
    mocks.rpc.mockResolvedValueOnce({ data: null, error: null })
    expect((await POST(ownerApproval())).status).toBe(409)
  })
})
