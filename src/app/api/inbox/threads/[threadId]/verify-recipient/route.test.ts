import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  requireRole: vi.fn(), admin: vi.fn(), policy: vi.fn(), resolveClient: vi.fn(),
  resolveCredentials: vi.fn(), fingerprint: vi.fn(), rate: vi.fn(),
}))
vi.mock('@/lib/auth/account', () => ({
  requireRole: h.requireRole,
  UnauthorizedError: class UnauthorizedError extends Error {},
  ForbiddenError: class ForbiddenError extends Error {},
}))
vi.mock('@/lib/automations/admin-client', () => ({ supabaseAdmin: h.admin }))
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: h.rate,
  rateLimitResponse: vi.fn(() => new Response('rate limited', { status: 429 })),
}))
vi.mock('@/lib/inbox/provider-policy', () => ({ loadPolicyContext: h.policy }))
vi.mock('@/lib/whatsapp/transport/openwa/credentials', () => ({
  resolveOpenWAClient: h.resolveClient,
  resolveOpenWACredentials: h.resolveCredentials,
}))
vi.mock('@/lib/inbox/recipient-identity-proof', () => ({
  inboxRecipientPhoneFingerprint: h.fingerprint,
  INBOX_RECIPIENT_PROOF_FINGERPRINT_KEY_VERSION: 1,
}))
import { POST } from './route'
import { OpenWAReverseLookupError } from '@/lib/whatsapp/transport/openwa/client'

const ACCOUNT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const ACTOR = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const THREAD = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const CHANNEL = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
const CONNECTION = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
const MEMBERSHIP = 'ffffffff-ffff-4fff-8fff-ffffffffffff'
const CONTACT = '99999999-9999-4999-8999-999999999999'
const CONVERSATION = '88888888-8888-4888-8888-888888888888'
const PHONE = '967700000001'
const LID = '123456789012345@lid'
const context = { params: Promise.resolve({ threadId: THREAD }) }

function fixture(options: { inbound?: string | null; provenance?: boolean } = {}) {
  const calls: Array<{ table: string; filters: Record<string, unknown> }> = []
  const rows: Record<string, unknown> = {
    inbox_threads: { id: THREAD, conversation_id: CONVERSATION, channel_id: CHANNEL },
    conversations: { contact_id: CONTACT },
    contacts: { id: CONTACT, phone_normalized: PHONE },
    whatsapp_connections: { id: CONNECTION, status: 'ready', session_id: 'session-1', phone_identity: '+967700000001', instance_id: 'instance-1' },
    whatsapp_channel_memberships: { id: MEMBERSHIP, session_snapshot: 'session-1', instance_snapshot: 'instance-1', valid_until: null },
    whatsapp_channels: { id: CHANNEL, identity_key: 'e164:967700000001' },
    messages: options.inbound ? { id: 'message-1', provider_chat_id: options.inbound } : null,
    inbox_message_memberships: options.provenance ? { message_id: 'message-1' } : null,
  }
  type Query = {
    select: () => Query
    eq: (key: string, value: unknown) => Query
    is: (key: string, value: unknown) => Query
    order: () => Query
    limit: () => Query
    maybeSingle: () => Promise<{ data: unknown; error: null }>
  }
  const from = vi.fn((table: string) => {
    const filters: Record<string, unknown> = {}
    const q: Query = {
      select: () => q,
      eq: (key: string, value: unknown) => { filters[key] = value; return q },
      is: (key: string, value: unknown) => { filters[key] = value; return q },
      order: () => q,
      limit: () => q,
      maybeSingle: async () => {
        calls.push({ table, filters: { ...filters } })
        return { data: rows[table], error: null }
      },
    }
    return q
  })
  const db = { from, rpc: vi.fn(async () => ({ data: '77777777-7777-4777-8777-777777777777', error: null })) }
  return { db, calls, rows }
}

let currentFixture: ReturnType<typeof fixture>
beforeEach(() => {
  vi.clearAllMocks()
  currentFixture = fixture()
  h.requireRole.mockResolvedValue({ accountId: ACCOUNT, userId: ACTOR })
  h.admin.mockImplementation(() => currentFixture.db)
  h.policy.mockResolvedValue({
    provider: 'openwa', connection_id: CONNECTION, membership_id: MEMBERSHIP,
    conversation_id: CONVERSATION, ready: true, can_operate: true,
  })
  h.resolveClient.mockResolvedValue({
    credentials: { credentialVersion: 'cred-v1', baseUrl: 'https://gateway.test' },
    client: { lookupContactLid: vi.fn().mockResolvedValue({ number: PHONE, lid: LID }) },
  })
  h.resolveCredentials.mockResolvedValue({ credentialVersion: 'cred-v1', baseUrl: 'https://gateway.test' })
  h.fingerprint.mockReturnValue('ab'.repeat(32))
  h.rate.mockReturnValue({ success: true, remaining: 2, reset: Date.now() + 60000, limit: 3 })
})

function makeRequest(body: unknown = { connectionId: CONNECTION }) {
  return new Request('https://wacrm.test/api/inbox/threads/' + THREAD + '/verify-recipient', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: 'https://wacrm.test',
      'x-wacrm-inbox-account': ACCOUNT,
      'x-wacrm-inbox-actor': ACTOR,
    },
    body: JSON.stringify(body),
  })
}

describe('Inbox current-session reverse LID verification', () => {
  it('scopes message history through the already account-scoped conversation id', async () => {
    const response = await POST(makeRequest(), context)
    expect(response.status).toBe(200)
    const messageQuery = currentFixture.calls.find(call => call.table === 'messages')
    expect(messageQuery?.filters).toMatchObject({ conversation_id: CONVERSATION, provider: 'openwa', connection_id: CONNECTION, sender_type: 'customer' })
    expect(messageQuery?.filters).not.toHaveProperty('account_id')
  })

  it('derives the phone from CRM and stores only a keyed fingerprint', async () => {
    const response = await POST(makeRequest(), context)
    expect(response.status).toBe(200)
    const result = await response.json()
    expect(result).toEqual({ verified: true, code: 'identity_verified', expires_in_seconds: 86400 })
    expect(h.resolveClient).toHaveBeenCalledWith(currentFixture.db, ACCOUNT, CONNECTION, { timeoutMs: 7000 })
    expect(currentFixture.db.rpc).toHaveBeenCalledWith('inbox_record_recipient_identity_proof_v3', expect.objectContaining({
      p_account: ACCOUNT, p_actor: ACTOR, p_contact: CONTACT, p_channel: CHANNEL,
      p_connection: CONNECTION, p_membership: MEMBERSHIP, p_native_lid: LID,
      p_phone_fingerprint: '\\x' + 'ab'.repeat(32), p_fingerprint_key_version: 1,
      p_session_snapshot: 'session-1', p_instance_snapshot: 'instance-1',
      p_channel_identity_snapshot: 'e164:967700000001',
    }))
    expect(currentFixture.calls.some(call => call.table === 'messages')).toBe(true)
    expect(JSON.stringify(result)).not.toContain(LID)
  })

  it('accepts an exact null instance snapshot when the OpenWA connection does not expose an instance id', async () => {
    const connection = currentFixture.rows.whatsapp_connections as { instance_id: string | null }
    const membership = currentFixture.rows.whatsapp_channel_memberships as { instance_snapshot: string | null }
    connection.instance_id = null
    membership.instance_snapshot = null
    const response = await POST(makeRequest(), context)
    expect(response.status).toBe(200)
    expect(currentFixture.db.rpc).toHaveBeenCalledWith('inbox_record_recipient_identity_proof_v3', expect.objectContaining({
      p_session_snapshot: 'session-1',
      p_instance_snapshot: null,
      p_channel_identity_snapshot: 'e164:967700000001',
    }))
  })

  it('rejects browser-supplied phone fields and performs no provider lookup', async () => {
    const response = await POST(makeRequest({ connectionId: CONNECTION, phone: PHONE }), context)
    expect(response.status).toBe(400)
    expect(h.resolveClient).not.toHaveBeenCalled()
  })

  it('returns a distinct no-mapping result and stores no proof', async () => {
    h.resolveClient.mockResolvedValue({
      credentials: { credentialVersion: 'cred-v1', baseUrl: 'https://gateway.test' },
      client: { lookupContactLid: vi.fn().mockResolvedValue({ number: PHONE, lid: null }) },
    })
    const response = await POST(makeRequest(), context)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ verified: false, code: 'identity_no_mapping' })
    expect(currentFixture.db.rpc).not.toHaveBeenCalled()
  })

  it('revalidates membership after a null reverse-LID result before returning no-mapping', async () => {
    h.policy.mockResolvedValueOnce({
      provider: 'openwa', connection_id: CONNECTION, membership_id: MEMBERSHIP,
      conversation_id: CONVERSATION, ready: true, can_operate: true,
    }).mockResolvedValueOnce({
      provider: 'openwa', connection_id: CONNECTION, membership_id: '77777777-7777-4777-8777-777777777777',
      conversation_id: CONVERSATION, ready: true, can_operate: true,
    })
    h.resolveClient.mockResolvedValue({
      credentials: { credentialVersion: 'cred-v1', baseUrl: 'https://gateway.test' },
      client: { lookupContactLid: vi.fn().mockResolvedValue({ number: PHONE, lid: null }) },
    })
    const response = await POST(makeRequest(), context)
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: 'membership_changed' })
    expect(currentFixture.db.rpc).not.toHaveBeenCalled()
  })

  it('revalidates the credential epoch after a null reverse-LID result', async () => {
    h.resolveClient.mockResolvedValue({
      credentials: { credentialVersion: 'cred-v1', baseUrl: 'https://gateway.test' },
      client: { lookupContactLid: vi.fn().mockResolvedValue({ number: PHONE, lid: null }) },
    })
    h.resolveCredentials.mockResolvedValueOnce({ credentialVersion: 'cred-v2', baseUrl: 'https://gateway.test' })
    const response = await POST(makeRequest(), context)
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: 'connection_credentials_changed' })
    expect(currentFixture.db.rpc).not.toHaveBeenCalled()
  })

  it('treats a phone JID as already resolved only with current membership provenance', async () => {
    currentFixture = fixture({ inbound: '967700000001@c.us', provenance: true })
    h.admin.mockImplementation(() => currentFixture.db)
    const response = await POST(makeRequest(), context)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ verified: true, code: 'identity_already_resolved' })
    expect(h.resolveClient).not.toHaveBeenCalled()
    expect(currentFixture.db.rpc).not.toHaveBeenCalled()
  })

  it('requires the returned LID to match the current connection inbound identity', async () => {
    currentFixture = fixture({ inbound: '999999999999999@lid' })
    h.admin.mockImplementation(() => currentFixture.db)
    const response = await POST(makeRequest(), context)
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: 'identity_mismatch' })
    expect(currentFixture.db.rpc).not.toHaveBeenCalled()
  })

  it('does not persist if membership changes during provider lookup', async () => {
    h.policy.mockResolvedValueOnce({
      provider: 'openwa', connection_id: CONNECTION, membership_id: MEMBERSHIP,
      conversation_id: CONVERSATION, ready: true, can_operate: true,
    }).mockResolvedValueOnce({
      provider: 'openwa', connection_id: CONNECTION, membership_id: '77777777-7777-4777-8777-777777777777',
      conversation_id: CONVERSATION, ready: true, can_operate: true,
    })
    const response = await POST(makeRequest(), context)
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: 'membership_changed' })
    expect(currentFixture.db.rpc).not.toHaveBeenCalled()
  })

  it.each([
    ['timeout', 504, 'identity_lookup_timeout'],
    ['permission_denied', 403, 'identity_lookup_forbidden'],
    ['unsupported_route', 501, 'identity_lookup_unsupported'],
    ['engine_unavailable', 503, 'identity_lookup_unavailable'],
    ['gateway_not_ready', 503, 'identity_gateway_not_ready'],
  ] as const)('maps %s without writing a proof', async (reason, status, code) => {
    h.resolveClient.mockResolvedValue({
      credentials: { credentialVersion: 'cred-v1', baseUrl: 'https://gateway.test' },
      client: { lookupContactLid: vi.fn().mockRejectedValue(new OpenWAReverseLookupError(reason)) },
    })
    const response = await POST(makeRequest(), context)
    expect(response.status).toBe(status)
    expect(await response.json()).toEqual({ error: code })
    expect(currentFixture.db.rpc).not.toHaveBeenCalled()
  })

  it('rejects a stale session epoch after the provider lookup', async () => {
    h.resolveClient.mockResolvedValue({
      credentials: { credentialVersion: 'cred-v1', baseUrl: 'https://gateway.test' },
      client: { lookupContactLid: vi.fn(async () => {
        const connection = currentFixture.rows.whatsapp_connections as { session_id: string }
        connection.session_id = 'session-rotated'
        return { number: PHONE, lid: LID }
      }) },
    })
    const response = await POST(makeRequest(), context)
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: 'membership_changed' })
    expect(currentFixture.db.rpc).not.toHaveBeenCalled()
  })

  it('does not persist when the channel own-number identity changes during provider lookup', async () => {
    h.resolveClient.mockResolvedValue({
      credentials: { credentialVersion: 'cred-v1', baseUrl: 'https://gateway.test' },
      client: { lookupContactLid: vi.fn(async () => {
        const channel = currentFixture.rows.whatsapp_channels as { identity_key: string }
        const connection = currentFixture.rows.whatsapp_connections as { phone_identity: string }
        channel.identity_key = 'e164:967700000002'
        connection.phone_identity = '+967700000002'
        return { number: PHONE, lid: LID }
      }) },
    })
    const response = await POST(makeRequest(), context)
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: 'membership_changed' })
    expect(currentFixture.db.rpc).not.toHaveBeenCalled()
  })

  it('does not query OpenWA when the scoped verification rate limit is exhausted', async () => {
    h.rate.mockReturnValueOnce({ success: false, remaining: 0, reset: Date.now() + 60000, limit: 3 })
    const response = await POST(makeRequest(), context)
    expect(response.status).toBe(429)
    expect(h.resolveClient).not.toHaveBeenCalled()
    expect(currentFixture.db.rpc).not.toHaveBeenCalled()
  })

  it('does not persist when the credential version changes during lookup', async () => {
    h.resolveCredentials.mockResolvedValue({ credentialVersion: 'cred-v2', baseUrl: 'https://gateway.test' })
    const response = await POST(makeRequest(), context)
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: 'connection_credentials_changed' })
    expect(currentFixture.db.rpc).not.toHaveBeenCalled()
  })

})
