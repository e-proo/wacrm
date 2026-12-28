import { beforeEach, describe, expect, it, vi } from 'vitest'
import { POST } from './route'

const m = vi.hoisted(() => ({
  requireRole: vi.fn(), rpc: vi.fn(), review: vi.fn(), deliver: vi.fn(),
}))
vi.mock('@/lib/auth/account', () => ({
  requireRole: m.requireRole, ForbiddenError: class extends Error {}, UnauthorizedError: class extends Error {},
}))
vi.mock('@/lib/ai/admin-client', () => ({ supabaseAdmin: () => ({ rpc: m.rpc }) }))
vi.mock('@/lib/ai/tasks/outbound-delivery', () => ({ deliverAgentTaskOutboundReservation: m.deliver }))
vi.mock('@/lib/whatsapp/outbound-policy-review-mode', () => ({ isOutboundPolicyReviewEnabled: m.review }))
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: () => ({ success: true }), RATE_LIMITS: {} }))

const account = '11111111-1111-4111-8111-111111111111'
const owner = '22222222-2222-4222-8222-222222222222'
const taskId = '33333333-3333-4333-8333-333333333333'
const reservationId = '44444444-4444-4444-8444-444444444444'
const runId = '55555555-5555-4555-8555-555555555555'
const approvalId = '66666666-6666-4666-8666-666666666666'
const occurrenceId = '77777777-7777-4777-8777-777777777777'
const payloadDigest = 'a'.repeat(64)
const valid = { confirmed: true, reservationId, payloadDigest }
const endpoint = 'http://localhost:3000/api/agent-tasks/' + taskId + '/reviewed-delivery'
function send(body: unknown = valid, origin = 'http://localhost:3000') {
  return POST(new Request(endpoint, {
    method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(body),
  }), { params: Promise.resolve({ taskId }) })
}
beforeEach(() => {
  vi.resetAllMocks()
  m.requireRole.mockResolvedValue({ accountId: account, userId: owner, role: 'owner' })
  m.review.mockReturnValue(true)
  m.rpc.mockResolvedValue({ data: { runId, approvalId, path: 'agent', occurrenceId: null }, error: null })
  m.deliver.mockResolvedValue({ reservationId, status: 'sent' })
})

describe('owner-reviewed exact task delivery', () => {
  it.each([
    { path: 'agent', firing: null }, { path: 'scheduled', firing: occurrenceId },
  ])('uses the actual $path lane with trusted DB identity, not the caller’s data', async ({ path, firing }) => {
    m.rpc.mockResolvedValue({ data: { runId, approvalId, path, occurrenceId: firing }, error: null })
    const response = await send()
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ status: 'sent', reservationId })
    expect(m.rpc).toHaveBeenCalledExactlyOnceWith('inspect_reviewed_task_delivery_v1', {
      p_account: account, p_actor: owner, p_task: taskId, p_reservation: reservationId, p_payload_digest: payloadDigest,
    })
    expect(m.deliver).toHaveBeenCalledExactlyOnceWith({
      reservationId, workerId: expect.stringMatching(/^reviewed-task:/),
      reviewed: { accountId: account, path, taskId, approvalId, runId, ...(firing ? { occurrenceId: firing } : {}) },
    })
  })

  it.each([{ ...valid, path: 'scheduled' }, { ...valid, account }, { ...valid, approvalId },
    { ...valid, confirmed: false }, { ...valid, payloadDigest: 'not-a-digest' }])('rejects untrusted input before SQL', async body => {
    expect((await send(body)).status).toBe(400)
    expect(m.rpc).not.toHaveBeenCalled()
    expect(m.deliver).not.toHaveBeenCalled()
  })

  it.each([
    { data: null, error: null, status: 409 },
    { data: null, error: { message: 'private sql error' }, status: 503 },
    { data: { runId, approvalId, path: 'scheduled', occurrenceId: null }, error: null, status: 409 },
  ])('does not start delivery without an exact server grant', async ({ data, error, status }) => {
    m.rpc.mockResolvedValue({ data, error })
    expect((await send()).status).toBe(status)
    expect(m.deliver).not.toHaveBeenCalled()
  })

  it('requires the actual owner, enabled review and same origin', async () => {
    m.requireRole.mockResolvedValueOnce({ role: 'admin' })
    expect((await send()).status).toBe(403)
    m.review.mockReturnValueOnce(false)
    expect((await send()).status).toBe(403)
    expect((await send(valid, 'https://example.invalid')).status).toBe(403)
    expect(m.rpc).not.toHaveBeenCalled()
  })

  it('never retries an uncertain provider outcome', async () => {
    m.deliver.mockRejectedValue(new Error('unknown after handoff'))
    const response = await send()
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ code: 'requires_reconciliation' })
    expect(m.deliver).toHaveBeenCalledOnce()
  })
})
