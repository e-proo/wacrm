import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ auth: vi.fn(), rpc: vi.fn(), read: vi.fn(), scope: vi.fn(), testProject: vi.fn() }))
vi.mock('@/lib/auth/account', () => ({
  requireRole: h.auth, ForbiddenError: class ForbiddenError extends Error {}, UnauthorizedError: class UnauthorizedError extends Error {},
}))
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: () => ({ success: true }), RATE_LIMITS: { adminAction: {} } }))
vi.mock('@/lib/whatsapp/transport/openwa/environment', () => ({ isOpenWATestProject: h.testProject }))
vi.mock('@/lib/ai/tasks/recipient-consent-evidence', () => ({ resolveFrozenTaskConsentScope: h.scope }))
vi.mock('@/lib/ai/admin-client', () => ({ supabaseAdmin: () => ({ rpc: h.rpc, from: h.read }) }))

import { POST } from './route'

const id = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0')
const account = id(1), owner = id(2), task = id(3), conversation = id(4), contact = id(5), connection = id(6)
const url = 'https://wacrm.example.test/api/agent-tasks/' + task + '/prepared-text'
const scope = { p_account: account, p_contact: contact, p_connection: connection, p_channel: id(7), p_membership: id(8), p_identity_fingerprint: '\\x' + 'c'.repeat(64) }
function call(extra: Record<string, unknown> = {}, origin = 'https://wacrm.example.test') {
  return POST(new Request(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({ conversationId: conversation, text: 'رسالة تجريبية', ...extra }) }),
  { params: Promise.resolve({ taskId: task }) })
}

beforeEach(() => {
  vi.resetAllMocks()
  h.auth.mockResolvedValue({ accountId: account, userId: owner, role: 'owner' })
  h.testProject.mockReturnValue(true)
  h.scope.mockResolvedValue(scope)
  h.rpc.mockImplementation(async (name: string) => {
    if (name === 'review_queued_agent_task_v1') return { data: { scopeDigest: 'a'.repeat(64), sendAuthorized: false } }
    if (name === 'agent_task_recipient_consent_status') return { data: { reason: 'recipient_consent_evidence_current', revision: 1 } }
    throw Error('unexpected RPC ' + name)
  })
  h.read.mockImplementation((table: string) => {
    const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: table === 'ai_agent_tasks'
      ? { target_policy: { selectedContactId: contact, whatsappConnectionId: connection } } : { digest: 'b'.repeat(64) } }) }
    return q
  })
})

describe('read-only owner task text preview', () => {
  it('uses server-derived task/recipient scope, returns a text-bound digest and invokes no write RPC', async () => {
    const first = await call()
    const next = await call({ text: 'النص بعد التعديل' })
    expect(first.status).toBe(200)
    expect(next.status).toBe(200)
    const one = await first.json(), two = await next.json()
    expect(one).toEqual({ previewFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/), sendAuthorized: false })
    expect(two.previewFingerprint).not.toBe(one.previewFingerprint)
    expect(h.scope).toHaveBeenCalledWith(expect.anything(), {
      accountId: account, conversationId: conversation, contactId: contact, connectionId: connection,
    })
    expect(h.rpc.mock.calls).toEqual([
      ['review_queued_agent_task_v1', { p_account: account, p_actor: owner, p_task: task, p_digest: null }],
      ['agent_task_recipient_consent_status', scope],
      ['review_queued_agent_task_v1', { p_account: account, p_actor: owner, p_task: task, p_digest: null }],
      ['review_queued_agent_task_v1', { p_account: account, p_actor: owner, p_task: task, p_digest: null }],
      ['agent_task_recipient_consent_status', scope],
      ['review_queued_agent_task_v1', { p_account: account, p_actor: owner, p_task: task, p_digest: null }],
    ])
  })

  it('refuses viewers, unregistered projects and cross-origin callers before DB access', async () => {
    h.auth.mockResolvedValueOnce({ role: 'viewer' })
    expect((await call()).status).toBe(403)
    h.testProject.mockReturnValueOnce(false)
    expect((await call()).status).toBe(403)
    expect((await call({}, 'https://external.example.test')).status).toBe(403)
    expect(h.rpc).not.toHaveBeenCalled()
    expect(h.read).not.toHaveBeenCalled()
  })

  it('rejects caller-controlled actor or recipient identity and blank text', async () => {
    expect((await call({ contactId: id(9) })).status).toBe(400)
    expect((await call({ accountId: id(9) })).status).toBe(400)
    expect((await call({ text: ' ' })).status).toBe(400)
    expect(h.rpc).not.toHaveBeenCalled()
  })

  it('denies unverifiable recipient identity or missing current consent', async () => {
    h.scope.mockResolvedValueOnce('recipient_identity_unverified')
    expect(await (await call()).json()).toEqual({ code: 'recipient_identity_unverified', sendAuthorized: false })
    h.rpc.mockResolvedValueOnce({ data: { scopeDigest: 'a'.repeat(64) } })
    h.rpc.mockResolvedValueOnce({ data: { reason: 'recipient_consent_revoked' } })
    expect(await (await call()).json()).toEqual({ code: 'current_recipient_consent_required', sendAuthorized: false })
  })

  it('refuses a stale task snapshot after checking recipient and consent', async () => {
    h.rpc.mockResolvedValueOnce({ data: { scopeDigest: 'a'.repeat(64) } })
    h.rpc.mockResolvedValueOnce({ data: { reason: 'recipient_consent_evidence_current', revision: 1 } })
    h.rpc.mockResolvedValueOnce({ data: { scopeDigest: 'f'.repeat(64) } })
    const result = await call()
    expect(result.status).toBe(409)
    expect(await result.json()).toEqual({ code: 'review_changed', sendAuthorized: false })
  })
})
