import { beforeEach, expect, it, vi } from 'vitest'
const h = vi.hoisted(() => ({ role: vi.fn(), test: vi.fn(), rpc: vi.fn() }))
vi.mock('@/lib/auth/account', () => ({
  requireRole: h.role, ForbiddenError: class extends Error {}, UnauthorizedError: class extends Error {},
}))
vi.mock('@/lib/ai/admin-client', () => ({ supabaseAdmin: () => ({ rpc: h.rpc }) }))
vi.mock('@/lib/whatsapp/transport/openwa/environment', () => ({ isOpenWATestProject: h.test }))
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: () => ({ success: true }), RATE_LIMITS: { adminAction: {} } }))
import { GET, POST } from './route'
const taskId = '10000000-0000-4000-8000-000000000001'
const ctx = { params: Promise.resolve({ taskId }) }
const scopeDigest = 'a'.repeat(64)
const url = 'http://localhost/api/agent-tasks/' + taskId + '/queued-review'
const post = (body: object = { scopeDigest, confirmed: true }, origin = 'http://localhost') =>
  new Request(url, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(body) })
beforeEach(() => {
  vi.resetAllMocks()
  h.role.mockResolvedValue({ accountId: 'account', userId: 'owner', role: 'owner' })
  h.test.mockReturnValue(true)
})
it('passes only the authenticated account and owner identity to the approval-only RPC', async () => {
  h.rpc.mockResolvedValueOnce({ data: { scopeDigest }, error: null })
  expect(await (await GET(new Request(url), ctx)).json()).toEqual({ scopeDigest, sendAuthorized: false })
  h.rpc.mockResolvedValueOnce({ data: { recorded: true, recordedAt: '2026-12-16', sendAuthorized: true }, error: null })
  expect(await (await POST(post(), ctx)).json()).toEqual({ recorded: true, recordedAt: '2026-12-16', sendAuthorized: false })
  expect(h.rpc.mock.calls).toEqual([
    ['review_queued_agent_task_v1', { p_account: 'account', p_actor: 'owner', p_task: taskId, p_digest: null }],
    ['review_queued_agent_task_v1', { p_account: 'account', p_actor: 'owner', p_task: taskId, p_digest: scopeDigest }],
  ])
})
it('blocks non-owners, non-TEST, foreign origins and submitted actor IDs before touching storage', async () => {
  h.role.mockResolvedValueOnce({ accountId: 'account', userId: 'admin', role: 'admin' })
  expect((await POST(post(), ctx)).status).toBe(403)
  h.test.mockReturnValueOnce(false)
  expect((await POST(post(), ctx)).status).toBe(403)
  expect((await POST(post(undefined, 'https://other.test'), ctx)).status).toBe(403)
  expect((await POST(post({ scopeDigest, confirmed: true, actorId: 'owner' }), ctx)).status).toBe(400)
  expect(h.rpc).not.toHaveBeenCalled()
})
it('does not report acceptance on stale review or a missing deployment', async () => {
  h.rpc.mockResolvedValueOnce({ data: { code: 'review_changed' }, error: null })
  expect((await POST(post(), ctx)).status).toBe(409)
  h.rpc.mockResolvedValueOnce({ data: null, error: { code: '42883' } })
  expect((await POST(post(), ctx)).status).toBe(503)
})
