import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { sendMessageToConversation, type SendMessageParams } from './send-message'
import {
  engineSendInteractiveButtons, engineSendInteractiveList, engineSendMedia, engineSendText,
} from '@/lib/flows/meta-send'

const { from, rpc } = vi.hoisted(() => ({
  from: vi.fn(() => { throw new Error('unexpected database access') }),
  rpc: vi.fn(() => { throw new Error('unexpected database access') }),
}))
vi.mock('@/lib/flows/admin-client', () => ({ supabaseAdmin: () => ({ from, rpc }) }))

const db = { from, rpc } as unknown as SupabaseClient
const flow = {
  accountId: 'demo-account',
  userId: 'demo-owner',
  conversationId: 'demo-conversation',
  contactId: 'demo-contact',
  engineIdempotencyKey: 'flow:demo-run:demo-node',
}
const manual: SendMessageParams = { conversationId: flow.conversationId, messageType: 'text', contentText: 'synthetic text' }
const denial = { status: 409, code: 'outbound_policy_review_unverified_route' }

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('WACRM_OUTBOUND_POLICY_REVIEW', 'true')
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://lsfrjqeqranzicjdupxt.supabase.co')
  vi.stubEnv('WACRM_TEST_SUPABASE_URLS', '')
})
afterEach(() => vi.unstubAllEnvs())

describe('review mode at the shared conversation entrypoint', () => {
  it.each([
    ['text', () => engineSendText({ ...flow, text: 'synthetic' })],
    ['media', () => engineSendMedia({ ...flow, kind: 'image', link: 'https://example.invalid/demo' })],
    ['buttons', () => engineSendInteractiveButtons({ ...flow, bodyText: 'Sample', buttons: [{ id: '1', title: 'Demo' }] })],
    ['list reprompt', () => engineSendInteractiveList({
      ...flow, engineIdempotencyKey: 'flow:demo-run:demo-node:reprompt:event', bodyText: 'Sample',
      buttonLabel: 'List', sections: [{ title: 'Demo', rows: [{ id: '1', title: 'Item' }] }],
    })],
  ] as const)('denies an unapproved Flow %s before reservation', async (_kind, send) => {
    await expect(send()).rejects.toMatchObject(denial)
    expect(from).not.toHaveBeenCalled()
    expect(rpc).not.toHaveBeenCalled()
  })

  it.each(['agent', 'automation', 'broadcast', 'api'] as const)('does not treat a manual actor field as approval for %s', async workload => {
    await expect(sendMessageToConversation(db, flow.accountId, {
      ...manual, manualActorId: flow.userId, workload,
    })).rejects.toMatchObject(denial)
    expect(from).not.toHaveBeenCalled()
  })

  it('requires a server-resolved actor for both explicit and default manual workload', async () => {
    await expect(sendMessageToConversation(db, flow.accountId, manual)).rejects.toMatchObject(denial)
    await expect(sendMessageToConversation(db, flow.accountId, { ...manual, workload: 'manual', senderType: 'bot', manualActorId: flow.userId }))
      .rejects.toMatchObject(denial)
    expect(from).not.toHaveBeenCalled()
  })

  it('keeps a known-unsent result for callers with explicit pre-dispatch error handling', async () => {
    await expect(sendMessageToConversation(db, flow.accountId, { ...manual, workload: 'agent', preservePreDispatchError: true }))
      .rejects.toMatchObject({ providerDispatchAttempted: false, denialReason: denial.code })
    expect(from).not.toHaveBeenCalled()
  })

  it('does not preempt the existing manual policy checks for a signed-in human send', async () => {
    await expect(sendMessageToConversation(db, flow.accountId, { ...manual, manualActorId: flow.userId }))
      .rejects.toThrow('unexpected database access')
    expect(from).toHaveBeenCalledExactlyOnceWith('conversations')
  })

  it('does not change legacy Flow behavior outside review mode', async () => {
    vi.stubEnv('WACRM_OUTBOUND_POLICY_REVIEW', 'false')
    await expect(engineSendText({ ...flow, text: 'synthetic' })).rejects.toThrow('unexpected database access')
    expect(from).toHaveBeenCalledExactlyOnceWith('conversations')
  })
})
