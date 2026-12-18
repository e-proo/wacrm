import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createBoundedReviewedTextFence } from '@/lib/ai/tasks/bounded-reviewed-text-dispatch'
import { resolveOpenWATransport } from './adapter'

const h = vi.hoisted(() => ({ wire: vi.fn(), db: vi.fn(), resolver: vi.fn(), w07: vi.fn() }))
vi.mock('./credentials', () => ({ resolveOpenWAClient: async () => ({ client: { sendText: h.wire } }) }))
vi.mock('./operational-consent-gate', () => ({ assertOpenWAOperationalSendAllowed: h.w07 }))
vi.mock('@/lib/ai/tasks/normal-test-execution', () => ({ normalTestExecutionEnabled: () => true }))
vi.mock('@/lib/ai/tasks/recipient-consent-evidence', () => ({ resolveFrozenTaskConsentScope: h.resolver }))

const scope = { accountId: 'acct', connectionId: 'conn', contactId: 'contact', conversationId: 'conversation',
  runId: 'run', reservationId: 'reservation', workerId: 'isolated-worker', idempotencyKey: 'bounded-key',
  previewDigest: 'a'.repeat(64) }
const text = 'النص المعتمد'
const sha = (s: string) => createHash('sha256').update(s).digest('hex')
const row = { id: scope.connectionId, account_id: scope.accountId, provider: 'openwa', status: 'ready', session_id: 'test-session' }

function db() {
  const read = { select: () => read, eq: () => read, is: () => read, maybeSingle: async () => ({ data: row, error: null }) }
  return { rpc: h.db, from: () => read } as unknown as SupabaseClient
}

function input(client: SupabaseClient, payload = text) {
  return { accountId: scope.accountId, connectionId: scope.connectionId, recipient: '15550000001@c.us',
    content: { kind: 'text' as const, text: payload }, idempotencyKey: scope.idempotencyKey,
    workload: 'agent' as const, beforeProviderDispatch: createBoundedReviewedTextFence(client, scope) }
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubEnv('WACRM_OUTBOUND_POLICY_REVIEW', 'false')
  h.w07.mockResolvedValue(undefined)
  h.wire.mockResolvedValue({ providerMessageId: 'synthetic' })
  h.resolver.mockResolvedValue({ p_account: scope.accountId, p_contact: scope.contactId,
    p_connection: scope.connectionId, p_channel: 'channel', p_membership: 'membership', p_identity_fingerprint: 'test' })
})

afterEach(() => vi.unstubAllEnvs())

describe('isolated OpenWA adapter path with real reviewed text fence and fake RPC/provider', () => {
  it('sends only the approved bytes once; a different callback cannot bypass durable replay denial', async () => {
    let consumed = false
    h.db.mockImplementation(async (_fn: string, p: {p_wire_digest: string}) => {
      if (p.p_wire_digest !== sha(text) || consumed) return { data: 'bounded_text_review_mismatch_or_used' }
      consumed = true
      return { data: 'normal_test_dispatch_started' }
    })
    const client = db()
    const { transport } = await resolveOpenWATransport(client, scope.accountId, scope.connectionId)
    await expect(transport.send(input(client, text + ' '))).rejects.toMatchObject({ providerDispatchAttempted: false })
    expect(h.wire).not.toHaveBeenCalled()
    await transport.send(input(client))
    await expect(transport.send(input(client))).rejects.toMatchObject({ providerDispatchAttempted: false })
    expect(h.wire).toHaveBeenCalledTimes(1)
    expect(h.wire.mock.calls[0][0]).toMatchObject({ text, to: '15550000001@c.us', idempotencyKey: scope.idempotencyKey })
    expect(h.db).toHaveBeenNthCalledWith(2, 'begin_bounded_reviewed_task_text_dispatch_v1', expect.objectContaining({
      p_preview_digest: scope.previewDigest, p_wire_digest: sha(text), p_reservation: scope.reservationId,
    }))
  })

  it('does not let mutation during the async fence change what goes to the provider', async () => {
    const client = db()
    const request = input(client)
    h.db.mockImplementation(async () => {
      request.content.text = 'unapproved'
      request.recipient = '15550000002@c.us'
      return { data: 'normal_test_dispatch_started' }
    })
    const { transport } = await resolveOpenWATransport(client, scope.accountId, scope.connectionId)
    await transport.send(request)
    expect(h.wire.mock.calls[0][0]).toMatchObject({ text, to: '15550000001@c.us' })
  })

  it('keeps unregistered task callbacks closed in all-path review mode', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://isolated-project.supabase.co')
    vi.stubEnv('WACRM_TEST_SUPABASE_URLS', 'https://isolated-project.supabase.co')
    vi.stubEnv('WACRM_OUTBOUND_POLICY_REVIEW', 'true')
    const client = db()
    const { transport } = await resolveOpenWATransport(client, scope.accountId, scope.connectionId)
    await expect(transport.send(input(client))).rejects.toMatchObject({
      denialReason: 'outbound_policy_review_unverified_route',
    })
    expect(h.db).not.toHaveBeenCalled()
    expect(h.wire).not.toHaveBeenCalled()
  })

  it('does not fallback when the atomic database outcome is unknown', async () => {
    const client = db()
    const request = input(client)
    h.db.mockResolvedValue({ data: null, error: { code: 'timeout' } })
    const { transport } = await resolveOpenWATransport(client, scope.accountId, scope.connectionId)
    await expect(transport.send(request)).rejects.toThrow('bounded_text_dispatch_state_unconfirmed')
    await expect(transport.send(request)).rejects.toThrow('bounded_text_dispatch_state_unconfirmed')
    expect(h.db).toHaveBeenCalledTimes(1)
    expect(h.wire).not.toHaveBeenCalled()
  })
})
