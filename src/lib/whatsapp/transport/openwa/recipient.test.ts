import { describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { isOpenWAOneToOneChatId, resolveOpenWAConversationRecipient } from './recipient'

const base = {
  accountId: 'acct-1', conversationId: 'conv-1', connectionId: 'conn-1',
  fallbackPhone: '967700000001',
}
const scoped = {
  ...base, channelId: 'channel-1', membershipId: 'membership-1', threadId: 'thread-1',
}
const LID = '63256345444412@lid'
const PHONE_JID = '967700000001@c.us'

function fixture(options: {
  inbound?: { id: string; provider_chat_id: unknown } | null
  provenance?: boolean
  proof?: string | null
  sibling?: boolean
  unscoped?: boolean
  errorTable?: string
  snapshotsMatch?: boolean
  instanceSnapshotMatch?: boolean
  contactPhone?: string
  channelIdentity?: string
  connectionPhoneIdentity?: string
  nullInstanceSnapshot?: boolean
  rpcError?: boolean
} = {}) {
  const rows: Record<string, unknown> = {
    conversations: { id: 'conv-1', contact_id: 'contact-1' },
    contacts: { id: 'contact-1', phone_normalized: options.contactPhone ?? '967700000001' },
    whatsapp_channel_memberships: {
      id: 'membership-1', channel_id: 'channel-1', session_snapshot: 'session-1',
      instance_snapshot: options.nullInstanceSnapshot ? null : 'instance-1', valid_until: null,
    },
    whatsapp_connections: {
      id: 'conn-1', status: 'ready', session_id: options.snapshotsMatch === false ? 'new-session' : 'session-1',
      instance_id: options.nullInstanceSnapshot ? null : options.instanceSnapshotMatch === false ? 'new-instance' : 'instance-1', phone_identity: options.connectionPhoneIdentity ?? '+967700000001', archived_at: null,
    },
    whatsapp_channels: { id: 'channel-1', identity_key: options.channelIdentity ?? 'e164:967700000001' },
    messages: options.inbound === undefined ? { id: 'message-1', provider_chat_id: LID } : options.inbound,
    inbox_message_memberships: options.provenance ? { message_id: options.inbound?.id ?? 'message-1' } : null,
  }
  const filtersByTable: Record<string, Record<string, unknown>[]> = {}
  const createFrom = () => vi.fn((table: string) => {
    const filters: Record<string, unknown> = {}
    const q = {
      select: vi.fn(() => q),
      eq: vi.fn((key: string, value: unknown) => { filters[key] = value; return q }),
      neq: vi.fn((key: string, value: unknown) => { filters[key + '!'] = value; return q }),
      is: vi.fn((key: string, value: unknown) => { filters[key + '?'] = value; return q }),
      order: vi.fn(() => q),
      limit: vi.fn(() => q),
      maybeSingle: vi.fn(async () => {
        ;(filtersByTable[table] ??= []).push({ ...filters })
        if (options.errorTable === table) return { data: null, error: { code: 'PGRST205' } }
        if (table === 'messages') {
          if (filters['connection_id!']) return { data: options.sibling ? { id: 'sibling-message' } : null, error: null }
          if (Object.prototype.hasOwnProperty.call(filters, 'provider?')) return { data: options.unscoped ? { id: 'legacy-message' } : null, error: null }
          return { data: options.inbound === undefined ? rows.messages : options.inbound, error: null }
        }
        if (table === 'inbox_message_memberships') return { data: rows.inbox_message_memberships, error: null }
        return { data: rows[table] ?? null, error: null }
      }),
    }
    return q
  })
  const from = createFrom()
  const privilegedFrom = createFrom()
  const rpc = vi.fn(async (_functionName: string, _args: Record<string, unknown>) => ({ data: options.proof === undefined ? LID : options.proof, error: options.rpcError ? { message: 'INBOX_RECIPIENT_PROOF_CONFLICT' } : null }))
  const privilegedRpc = vi.fn(async (_functionName: string, _args: Record<string, unknown>) => ({ data: options.proof === undefined ? LID : options.proof, error: options.rpcError ? { message: 'INBOX_RECIPIENT_PROOF_CONFLICT' } : null }))
  return {
    db: { from, rpc } as unknown as SupabaseClient,
    privilegedDb: { from: privilegedFrom, rpc: privilegedRpc } as unknown as SupabaseClient,
    from, privilegedFrom, rpc, privilegedRpc, filtersByTable,
  }
}

describe('account-, connection- and membership-scoped OpenWA recipient', () => {
  it('uses an inbound LID only when the exact current membership proves its provenance', async () => {
    const f = fixture({ provenance: true })
    await expect(resolveOpenWAConversationRecipient(f.db, scoped)).resolves.toBe(LID)
    expect(f.filtersByTable.inbox_message_memberships?.[0]).toMatchObject({
      account_id: 'acct-1', thread_id: 'thread-1', channel_id: 'channel-1',
      connection_id: 'conn-1', membership_id: 'membership-1',
    })
    expect(f.rpc).not.toHaveBeenCalled()
  })

  it('uses a current-provenance phone JID only when it matches the CRM phone', async () => {
    const f = fixture({ inbound: { id: 'message-1', provider_chat_id: PHONE_JID }, provenance: true })
    await expect(resolveOpenWAConversationRecipient(f.db, scoped)).resolves.toBe(PHONE_JID)
  })

  it('resolves a historical LID only from a matching current-session proof', async () => {
    const f = fixture({ proof: LID })
    await expect(resolveOpenWAConversationRecipient(f.db, scoped)).resolves.toBe(LID)
    expect(f.rpc).toHaveBeenCalledWith('inbox_resolve_recipient_identity_proof', expect.objectContaining({
      p_account: 'acct-1', p_contact: 'contact-1', p_channel: 'channel-1',
      p_connection: 'conn-1', p_membership: 'membership-1',
      p_session_snapshot: 'session-1', p_instance_snapshot: 'instance-1',
    }))
  })

  it('uses the privileged client for server-only channel and membership reads plus the proof RPC', async () => {
    const f = fixture({ proof: LID })

    await expect(resolveOpenWAConversationRecipient(f.db, scoped, f.privilegedDb)).resolves.toBe(LID)

    // Conversation, contact and message history remain on the caller-scoped client.
    expect(f.from).toHaveBeenCalledWith('conversations')
    expect(f.from).toHaveBeenCalledWith('contacts')
    expect(f.from).toHaveBeenCalledWith('messages')
    expect(f.from).not.toHaveBeenCalledWith('whatsapp_channel_memberships')
    expect(f.from).not.toHaveBeenCalledWith('whatsapp_channels')

    // These tables are intentionally service-role-only; all reads remain tenant/route scoped.
    expect(f.privilegedFrom).toHaveBeenCalledWith('whatsapp_channel_memberships')
    expect(f.privilegedFrom).toHaveBeenCalledWith('whatsapp_channels')
    expect(f.filtersByTable.whatsapp_channel_memberships?.[0]).toMatchObject({
      account_id: 'acct-1', provider: 'openwa', channel_id: 'channel-1',
      connection_id: 'conn-1', id: 'membership-1', 'valid_until?': null,
    })
    expect(f.filtersByTable.whatsapp_channels?.[0]).toMatchObject({
      account_id: 'acct-1', provider: 'openwa', id: 'channel-1',
    })

    expect(f.rpc).not.toHaveBeenCalled()
    expect(f.privilegedRpc).toHaveBeenCalledWith('inbox_resolve_recipient_identity_proof', expect.objectContaining({
      p_account: 'acct-1', p_contact: 'contact-1', p_channel: 'channel-1',
      p_connection: 'conn-1', p_membership: 'membership-1',
    }))
  })

  it('reads current-ingress provenance only through the privileged client', async () => {
    const f = fixture({ provenance: true })

    await expect(resolveOpenWAConversationRecipient(f.db, scoped, f.privilegedDb)).resolves.toBe(LID)

    // inbox_message_memberships is service-role-only; a caller-scoped read fails
    // with "permission denied" before any recipient can be resolved.
    expect(f.from).not.toHaveBeenCalledWith('inbox_message_memberships')
    expect(f.privilegedFrom).toHaveBeenCalledWith('inbox_message_memberships')
    // The privileged read keeps every tenant and route filter of the caller path.
    expect(f.filtersByTable.inbox_message_memberships?.[0]).toMatchObject({
      message_id: 'message-1', account_id: 'acct-1', conversation_id: 'conv-1',
      thread_id: 'thread-1', channel_id: 'channel-1', connection_id: 'conn-1',
      membership_id: 'membership-1', provider: 'openwa', evidence_kind: 'verified_current_ingress',
    })
  })

  it('never touches service-role-only tables through the caller-scoped client', async () => {
    const f = fixture({ provenance: true })

    await expect(resolveOpenWAConversationRecipient(f.db, scoped, f.privilegedDb)).resolves.toBe(LID)

    const callerTables = f.from.mock.calls.map(([table]) => table)
    expect(callerTables.filter((table) => ['whatsapp_channels', 'whatsapp_channel_memberships', 'inbox_message_memberships'].includes(table))).toEqual([])
  })

  it('fails closed when the current-session proof conflicts with the historical LID', async () => {
    const f = fixture({ proof: '999999999999999@lid' })
    await expect(resolveOpenWAConversationRecipient(f.db, scoped)).rejects.toMatchObject({ code: 'connection_restricted' })
  })

  it('fails closed when a historical inbound has no current proof', async () => {
    const f = fixture({ proof: null })
    await expect(resolveOpenWAConversationRecipient(f.db, scoped)).rejects.toMatchObject({ code: 'connection_restricted' })
  })

  it('does not transfer proof to a sibling connection or allow cold fallback with sibling history', async () => {
    const f = fixture({ inbound: null, proof: null, sibling: true })
    await expect(resolveOpenWAConversationRecipient(f.db, scoped)).rejects.toMatchObject({ code: 'connection_restricted' })
  })

  it('allows cold phone fallback only when no OpenWA or unscoped inbound history exists', async () => {
    const f = fixture({ inbound: null, proof: null })
    await expect(resolveOpenWAConversationRecipient(f.db, scoped)).resolves.toBe(base.fallbackPhone)
  })

  it('binds the proof to the current CRM phone fingerprint', async () => {
    const f = fixture({ proof: LID })
    await expect(resolveOpenWAConversationRecipient(f.db, scoped)).resolves.toBe(LID)
    const args = f.rpc.mock.calls[0]?.[1] as Record<string, unknown>
    expect(args.p_phone_fingerprint).toMatch(/^\\x[0-9a-f]{64}$/)
    expect(args.p_fingerprint_key_version).toBe(1)
  })

  it('invalidates proof after the CRM phone changes', async () => {
    const f = fixture({ contactPhone: '967700000002', proof: LID })
    await expect(resolveOpenWAConversationRecipient(f.db, scoped)).rejects.toMatchObject({ code: 'connection_restricted' })
    expect(f.rpc).not.toHaveBeenCalled()
  })

  it('invalidates proof after the channel own-number identity changes', async () => {
    const f = fixture({ channelIdentity: 'e164:967700000002', proof: LID })
    await expect(resolveOpenWAConversationRecipient(f.db, scoped)).rejects.toMatchObject({ code: 'connection_restricted' })
    expect(f.rpc).not.toHaveBeenCalled()
  })

  it('fails closed when the channel and connection own-number identities both change but the old proof no longer resolves', async () => {
    const f = fixture({
      channelIdentity: 'e164:967700000002',
      connectionPhoneIdentity: '+967700000002',
      proof: null,
    })
    await expect(resolveOpenWAConversationRecipient(f.db, scoped)).rejects.toMatchObject({ code: 'connection_restricted' })
    expect(f.rpc).toHaveBeenCalledWith('inbox_resolve_recipient_identity_proof', expect.objectContaining({
      p_channel: 'channel-1', p_connection: 'conn-1', p_membership: 'membership-1',
    }))
  })

  it('invalidates proof after the OpenWA instance epoch changes', async () => {
    const f = fixture({ instanceSnapshotMatch: false, proof: LID })
    await expect(resolveOpenWAConversationRecipient(f.db, scoped)).rejects.toMatchObject({ code: 'connection_restricted' })
    expect(f.rpc).not.toHaveBeenCalled()
  })

  it.each(['expired', 'revoked', 'superseded'])('fails closed when the proof is %s', async () => {
    const f = fixture({ proof: null })
    await expect(resolveOpenWAConversationRecipient(f.db, scoped)).rejects.toMatchObject({ code: 'connection_restricted' })
  })

  it('accepts a null instance snapshot only when both connection and membership snapshots are null', async () => {
    const f = fixture({ nullInstanceSnapshot: true })
    await expect(resolveOpenWAConversationRecipient(f.db, scoped)).resolves.toBe(LID)
    expect(f.rpc).toHaveBeenCalledWith('inbox_resolve_recipient_identity_proof', expect.objectContaining({
      p_session_snapshot: 'session-1', p_instance_snapshot: null,
    }))
  })

  it('fails closed on a duplicate native LID binding conflict', async () => {
    const f = fixture({ rpcError: true })
    await expect(resolveOpenWAConversationRecipient(f.db, scoped)).rejects.toMatchObject({ code: 'retryable_provider_failure' })
  })

  it('blocks cold phone fallback when legacy unscoped inbound history exists', async () => {
    const f = fixture({ inbound: null, proof: null, unscoped: true })
    await expect(resolveOpenWAConversationRecipient(f.db, scoped)).rejects.toMatchObject({ code: 'connection_restricted' })
  })

  it('blocks stale session snapshots even when the connection is otherwise ready', async () => {
    const f = fixture({ snapshotsMatch: false })
    await expect(resolveOpenWAConversationRecipient(f.db, scoped)).rejects.toMatchObject({ code: 'connection_restricted' })
  })

  it('keeps the existing non-Inbox path backwards compatible', async () => {
    const f = fixture()
    await expect(resolveOpenWAConversationRecipient(f.db, base)).resolves.toBe(LID)
  })

  it('accepts only strict one-to-one provider chat IDs', () => {
    expect(isOpenWAOneToOneChatId(LID)).toBe(true)
    expect(isOpenWAOneToOneChatId(PHONE_JID)).toBe(true)
    expect(isOpenWAOneToOneChatId('63256345444412@g.us')).toBe(false)
    expect(isOpenWAOneToOneChatId('63256345444412@lid@c.us')).toBe(false)
    expect(isOpenWAOneToOneChatId('')).toBe(false)
  })
})
