import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reviewedOutboundPayloadDigest } from '@/lib/whatsapp/outbound-policy-review-mode'
import { POST } from './route'

const { rpc, requireRole } = vi.hoisted(() => ({ rpc: vi.fn(), requireRole: vi.fn() }))
vi.mock('@/lib/auth/account', () => ({
  requireRole, ForbiddenError: class extends Error {}, UnauthorizedError: class extends Error {},
}))
vi.mock('@/lib/flows/admin-client', () => ({ supabaseAdmin: () => ({ rpc }) }))

const id = 'd9aff782-ffdd-4f2d-8ab7-015dbeb09ab3'
const accountId = '48c65819-f073-4c60-816e-77d38fd4278a'
const userId = 'e02e8543-30e3-48eb-9509-399960d92a9c'
const connectionId = 'ef72a5ad-6f69-4e67-a27f-4a7a6a49ed41'
const fingerprint = 'a'.repeat(64)
const url = 'https://wacrm.example.test/api/whatsapp/broadcast/' + id + '/review'
const preview = { previewFingerprint: fingerprint, bodyText: 'Synthetic hello', recipient: '12025550101',
  campaignName: 'Synthetic campaign', connectionId,
  payloadDigest: reviewedOutboundPayloadDigest({ content: { kind: 'text', text: 'Synthetic hello' } }),
}
const invoke = (body: unknown, origin = new URL(url).origin) => POST(new Request(url, { method: 'POST',
  headers: { 'content-type': 'application/json', origin }, body: JSON.stringify(body),
}), { params: Promise.resolve({ id }) })

beforeEach(() => {
  vi.resetAllMocks()
  requireRole.mockResolvedValue({ role: 'owner', accountId, userId })
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://lsfrjqeqranzicjdupxt.supabase.co')
  vi.stubEnv('WACRM_TEST_SUPABASE_URLS', '')
  vi.stubEnv('WACRM_OUTBOUND_POLICY_REVIEW', 'true')
})
afterEach(() => vi.unstubAllEnvs())

describe('review of one fresh campaign', () => {
  it('returns the exact pinned preview without making any reserve or send call', async () => {
    rpc.mockResolvedValueOnce({ data: preview })
    const result = await invoke({ path: 'campaign' })
    expect(result.status).toBe(200)
    expect(result.headers.get('Cache-Control')).toBe('private, no-store')
    expect(await result.json()).toMatchObject({ previewFingerprint: fingerprint, bodyText: preview.bodyText,
      recipient: preview.recipient, dispatchAttempted: false })
    expect(rpc).toHaveBeenCalledExactlyOnceWith('review_bounded_openwa_campaign_v1', {
      p_account_id: accountId, p_actor_id: userId, p_broadcast_id: id, p_path: 'campaign', p_expected_preview: null,
    })
  })
  it('records only explicit same-origin confirmation for the authenticated owner', async () => {
    rpc.mockResolvedValueOnce({ data: { recorded: true, grantId: id, expiresAt: '2026-12-18T00:00:00Z' } })
    const result = await invoke({ path: 'broadcast', confirmFingerprint: fingerprint })
    expect(result.status).toBe(200)
    expect(await result.json()).toMatchObject({ recorded: true, grantId: id, dispatchAttempted: false })
    expect(rpc).toHaveBeenCalledExactlyOnceWith('review_bounded_openwa_campaign_v1', {
      p_account_id: accountId, p_actor_id: userId, p_broadcast_id: id, p_path: 'broadcast',
      p_expected_preview: fingerprint,
    })
  })
  it('fails closed if the reviewed wire bytes disagree with the database digest', async () => {
    rpc.mockResolvedValueOnce({ data: { ...preview, bodyText: 'Synthetic changed' } })
    expect((await invoke({ path: 'campaign' })).status).toBe(503)
  })
  it('rejects stale/missing evidence', async () => {
    rpc.mockResolvedValueOnce({ data: { code: 'review_changed' } })
    expect((await invoke({ path: 'campaign', confirmFingerprint: fingerprint })).status).toBe(409)
  })
  it('rejects nonowners, cross-origin writes, and caller-supplied proof', async () => {
    requireRole.mockResolvedValueOnce({ role: 'manager', accountId, userId })
    expect((await invoke({ path: 'campaign' })).status).toBe(403)
    expect((await invoke({ path: 'campaign' }, 'https://other.example.test')).status).toBe(403)
    expect((await invoke({ path: 'campaign', consentId: id })).status).toBe(400)
    expect(rpc).not.toHaveBeenCalled()
  })
  it('does not expose the writer outside review mode', async () => {
    vi.stubEnv('WACRM_OUTBOUND_POLICY_REVIEW', 'false')
    expect((await invoke({ path: 'campaign' })).status).toBe(403)
    expect(rpc).not.toHaveBeenCalled()
  })
})
