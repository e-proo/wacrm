import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reviewedOutboundPayloadDigest } from '@/lib/whatsapp/outbound-policy-review-mode'
import { ForbiddenError } from '@/lib/auth/account'
import { OpenWAPreDispatchDenied } from '@/lib/whatsapp/transport/openwa/pre-dispatch-denied'
import { POST } from './route'

const mock = vi.hoisted(() => ({ rpc: vi.fn(), send: vi.fn(), role: vi.fn() }))
vi.mock('@/lib/automations/admin-client', () => ({ supabaseAdmin: () => ({ rpc: mock.rpc }) }))
vi.mock('@/lib/whatsapp/send-message', () => ({ sendMessageToConversation: mock.send }))
vi.mock('@/lib/auth/account', async actual => ({
  ...(await actual<typeof import('@/lib/auth/account')>()), requireRole: mock.role,
}))

const makeId = (suffix: number) => '01000000-0000-4000-8000-' + suffix.toString().padStart(12, '0')
const [accountId, userId, logId, approvalId, contactId, conversationId, connectionId, stepId, messageId] =
  Array.from({ length: 9 }, (_, i) => makeId(i + 1))
const text = 'نص اصطناعي'
const data = { approvalId, contactId, conversationId, connectionId, stepId, text,
  payloadDigest: reviewedOutboundPayloadDigest({ content: { kind: 'text', text } }) }
const url = 'http://localhost/api/automations/reviewed-text'
const post = (body: object = { log_id: logId }, origin = 'http://localhost') =>
  POST(new Request(url, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify(body) }))

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://lsfrjqeqranzicjdupxt.supabase.co')
  vi.stubEnv('WACRM_TEST_SUPABASE_URLS', '')
  vi.stubEnv('WACRM_OUTBOUND_POLICY_REVIEW', 'true')
  vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'http://localhost')
  mock.role.mockResolvedValue({ accountId, userId })
  mock.rpc.mockImplementation(async (name: string) => ({ data: name.startsWith('load_') ? data : true, error: null }))
  mock.send.mockResolvedValue({ whatsappMessageId: 'simulated', messageId })
})
afterEach(() => vi.unstubAllEnvs())

describe('parked original automation text', () => {
  it('uses the exact approved original log and finishes only after a send receipt', async () => {
    const response = await post()
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ status: 'sent' })
    expect(mock.role).toHaveBeenCalledExactlyOnceWith('owner')
    expect(mock.rpc).toHaveBeenNthCalledWith(1, 'load_reviewed_automation_text_resume_v1', {
      p_account_id: accountId, p_owner_id: userId, p_log_id: logId,
    })
    expect(mock.send).toHaveBeenCalledExactlyOnceWith(expect.anything(), accountId, {
      conversationId, connectionId, expectedContactId: contactId, messageType: 'text', contentText: text,
      idempotencyKey: `automation:${logId}:${stepId}`, engineIdempotencyKey: `automation:${logId}:${stepId}`,
      workload: 'automation', senderType: 'bot', pauseActiveFlows: false, preservePreDispatchError: true,
      reviewedOutbound: { path: 'automation', approvalId },
    })
    expect(mock.rpc).toHaveBeenNthCalledWith(2, 'finish_reviewed_automation_text_resume_v1', {
      p_account_id: accountId, p_owner_id: userId, p_log_id: logId, p_approval_id: approvalId, p_message_id: messageId,
    })
  })

  it('refuses other origins, client-supplied scope, and nonowners without database calls', async () => {
    expect((await post(undefined, 'https://other.invalid')).status).toBe(403)
    expect((await post({ log_id: logId, approval_id: approvalId })).status).toBe(400)
    mock.role.mockRejectedValue(new ForbiddenError())
    expect((await post()).status).toBe(403)
    expect(mock.rpc).not.toHaveBeenCalled()
    expect(mock.send).not.toHaveBeenCalled()
  })

  it('rejects missing authority and changed approved bytes without provider calls', async () => {
    mock.rpc.mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValueOnce({ data: { ...data, text: 'changed' }, error: null })
    expect((await post()).status).toBe(409)
    expect((await post()).status).toBe(409)
    expect(mock.send).not.toHaveBeenCalled()
  })

  it('does not treat a provider timeout as a known refusal or retry it', async () => {
    mock.send.mockRejectedValue(new Error('simulated timeout'))
    const response = await post()
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: 'automation_outbound_reconciliation_required' })
    expect(mock.send).toHaveBeenCalledTimes(1)
    expect(mock.rpc).toHaveBeenCalledTimes(1)
  })

  it('does not treat a final gate refusal as a send receipt', async () => {
    mock.send.mockRejectedValue(new OpenWAPreDispatchDenied('denied', 'outbound_policy_review_unverified_route'))
    const response = await post()
    expect(await response.json()).toEqual({ error: 'automation_outbound_not_approved' })
    expect(mock.rpc).toHaveBeenCalledTimes(1)
  })

  it('requires review mode on a verified test environment', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://unregistered.invalid')
    expect((await post()).status).toBe(404)
    expect(mock.role).not.toHaveBeenCalled()
  })
})
