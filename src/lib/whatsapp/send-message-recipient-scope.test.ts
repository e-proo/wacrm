import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

const { resolveRecipient } = vi.hoisted(() => ({ resolveRecipient: vi.fn() }))
vi.mock('@/lib/whatsapp/transport/openwa/recipient', () => ({
  resolveOpenWAConversationRecipient: resolveRecipient,
}))

import { resolveOpenWARecipientForDispatch } from './send-message'

const db = {} as SupabaseClient

describe('final OpenWA dispatch recipient scope', () => {
  beforeEach(() => resolveRecipient.mockReset())

  it('passes the exact thread, channel and membership to the shared resolver', async () => {
    resolveRecipient.mockResolvedValue('63256345444412@lid')
    const scope = {
      userId: 'user-1', threadId: 'thread-1', channelId: 'channel-1',
      membershipId: 'membership-1', intentId: 'intent-1', provider: 'openwa' as const,
      recipient: '63256345444412@lid',
    }
    await expect(resolveOpenWARecipientForDispatch(
      db, 'account-1', 'conversation-1', 'connection-1', '967700000001', scope,
    )).resolves.toBe('63256345444412@lid')
    expect(resolveRecipient).toHaveBeenCalledWith(db, {
      accountId: 'account-1', conversationId: 'conversation-1', connectionId: 'connection-1',
      fallbackPhone: '967700000001', channelId: 'channel-1',
      membershipId: 'membership-1', threadId: 'thread-1',
    })
  })

  it('does not invent an Inbox membership scope for non-Inbox dispatch', async () => {
    resolveRecipient.mockResolvedValue('967700000001')
    await resolveOpenWARecipientForDispatch(db, 'account-1', 'conversation-1', 'connection-1', '967700000001')
    expect(resolveRecipient).toHaveBeenCalledWith(db, {
      accountId: 'account-1', conversationId: 'conversation-1',
      connectionId: 'connection-1', fallbackPhone: '967700000001',
    })
  })
})
