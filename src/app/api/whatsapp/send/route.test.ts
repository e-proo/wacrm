import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const conversationInserts: Array<Record<string, unknown>> = []
const messageInserts: Array<Record<string, unknown>> = []
const messageUpdates: Array<Record<string, unknown>> = []
let existingConversation: Record<string, unknown> | null = null
let contactRow: Record<string, unknown> | null = null
let callerRole = 'admin'
let approvedTemplate = false
let outreachAllowed = true
let guardCalls: Array<Record<string, unknown>> = []
let dbFailure: Error | null = null
let createdConversation: Record<string, unknown> | null = null
const CONTACT = { id: 'b61043aa-1563-4e90-a13a-0c3217023d4a', account_id: '27c3bd86-c986-4cd0-bd55-fe63c8183a34', phone: '+15551234567' }

function makeSupabaseMock() {
  function builder(table: string) {
    if (dbFailure) throw dbFailure
    let didInsert = false
    let didUpdate = false
    const selectResult = () => {
      if (table === 'profiles') return { data: { account_id: '27c3bd86-c986-4cd0-bd55-fe63c8183a34', account_role: callerRole }, error: null }
      if (table === 'accounts') return { data: { id: '27c3bd86-c986-4cd0-bd55-fe63c8183a34', name: 'Acme' }, error: null }
      if (table === 'contacts') return { data: contactRow, error: null }
      if (table === 'conversations') return { data: createdConversation ?? existingConversation, error: null }
      if (table === 'whatsapp_connections') return { data: { id: 'conn-meta-1', account_id: '27c3bd86-c986-4cd0-bd55-fe63c8183a34', provider: 'meta_cloud', provider_external_id: 'PNID-1' }, error: null }
      if (table === 'whatsapp_config') return { data: { id: 'cfg-1', account_id: '27c3bd86-c986-4cd0-bd55-fe63c8183a34', phone_number_id: 'PNID-1', access_token: 'enc-token' }, error: null }
      if (table === 'message_templates') return { data: approvedTemplate ? [{ id: 'template-1', user_id: 'user-1', name: 'order_update', language: 'en_US', body_text: '{{1}} {{2}}', status: 'APPROVED', components: [] }] : null, error: null }
      if (table === 'messages' && didUpdate) return { data: { id: 'msg-1' }, error: null }
      return { data: null, error: null }
    }
    const insertResult = () => {
      if (table === 'conversations') return { data: { id: 'conv-new', account_id: '27c3bd86-c986-4cd0-bd55-fe63c8183a34', contact_id: 'b61043aa-1563-4e90-a13a-0c3217023d4a', contact: CONTACT }, error: null }
      if (table === 'messages') return { data: { id: 'msg-1', status: 'sending', created_at: '2026-12-14T00:00:00.000101Z' }, error: null }
      return { data: null, error: null }
    }
    const terminal = () => Promise.resolve(didInsert ? insertResult() : selectResult())
    const b: Record<string, unknown> = {}; const chain = () => b
    for (const m of ['select', 'eq', 'in', 'order', 'limit', 'delete']) b[m] = vi.fn(chain)
    b.insert = vi.fn((payload: Record<string, unknown>) => {
      didInsert = true
      if (table === 'conversations') { conversationInserts.push(payload); createdConversation = { id: 'conv-new', account_id: '27c3bd86-c986-4cd0-bd55-fe63c8183a34', contact_id: 'b61043aa-1563-4e90-a13a-0c3217023d4a', contact: CONTACT } }
      if (table === 'messages') messageInserts.push(payload)
      return b
    })
    b.update = vi.fn((payload: Record<string, unknown>) => { didUpdate = true; if (table === 'messages') messageUpdates.push(payload); return b })
    b.single = vi.fn(terminal); b.maybeSingle = vi.fn(terminal)
    b.then = (resolve: (v: unknown) => unknown) => resolve(didInsert ? insertResult() : selectResult())
    return b
  }
  return { auth: { getUser: vi.fn(async () => ({ data: { user: { id: 'user-1' } }, error: null })) }, from: vi.fn((table: string) => builder(table)) }
}

let supabaseMock = makeSupabaseMock()
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn(async () => supabaseMock) }))
vi.mock('@/lib/flows/admin-client', () => ({ supabaseAdmin: () => ({ from: supabaseMock.from, rpc: vi.fn(async (_name: string, identity: Record<string, unknown>) => { guardCalls.push(identity); return { data: outreachAllowed, error: null } }) }) }))
vi.mock('@/lib/whatsapp/encryption', () => ({ decrypt: vi.fn(() => 'plaintext-token'), encrypt: vi.fn(() => 'enc-token'), isLegacyFormat: vi.fn(() => false) }))
const { sendTemplateMessage } = vi.hoisted(() => ({ sendTemplateMessage: vi.fn(async () => ({ messageId: 'wamid-1' })) }))
vi.mock('@/lib/whatsapp/meta-api', () => ({ sendTemplateMessage, sendTextMessage: vi.fn(), sendMediaMessage: vi.fn(), sendInteractiveButtons: vi.fn(), sendInteractiveList: vi.fn() }))

import { POST } from './route'
function postContactTemplate(overrides: Record<string, unknown> = {}) {
  return POST(new Request('http://localhost/api/whatsapp/send', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'f66b0922-e812-407a-bcca-a8256819e850' }, body: JSON.stringify({ contact_id: 'b61043aa-1563-4e90-a13a-0c3217023d4a', message_type: 'template', template_name: 'order_update', template_language: 'en_US', template_message_params: { body: ['Acme', '#1234'] }, template_params: ['Acme', '#1234'], ...overrides }) }))
}

function reset() {
  conversationInserts.length = 0; messageInserts.length = 0; messageUpdates.length = 0
  existingConversation = null; createdConversation = null; contactRow = CONTACT; callerRole = 'admin'; dbFailure = null; supabaseMock = makeSupabaseMock(); sendTemplateMessage.mockClear()
}

describe('POST /api/whatsapp/send — contact_id template path', () => {
  beforeEach(reset); afterEach(() => vi.clearAllMocks())
  it('creates a conversation, reserves the outbound identity before Meta, then finalizes provider identity', async () => {
    const res = await postContactTemplate(); const json = await res.json()
    expect(res.status).toBe(200); expect(json.success).toBe(true); expect(json.whatsapp_message_id).toBe('wamid-1')
    expect(conversationInserts).toHaveLength(1); expect(sendTemplateMessage).toHaveBeenCalledTimes(1)
    expect(messageInserts[0]).toMatchObject({ conversation_id: 'conv-new', content_type: 'template', template_name: 'order_update', sender_type: 'agent', provider: 'meta_cloud', connection_id: 'conn-meta-1', status: 'sending' })
    expect(messageInserts[0].outbound_idempotency_key).toEqual(expect.any(String))
    expect(messageUpdates).toContainEqual(expect.objectContaining({ message_id: 'wamid-1', provider: 'meta_cloud', connection_id: 'conn-meta-1', provider_message_id: 'wamid-1', status: 'sent' }))
  })
  it('reuses an existing conversation instead of creating a duplicate', async () => {
    existingConversation = { id: 'conv-existing', account_id: '27c3bd86-c986-4cd0-bd55-fe63c8183a34', contact_id: 'b61043aa-1563-4e90-a13a-0c3217023d4a', contact: CONTACT }
    const res = await postContactTemplate(); expect(res.status).toBe(200); expect(conversationInserts).toHaveLength(0); expect(messageInserts[0]).toMatchObject({ conversation_id: 'conv-existing' })
  })
  it('404s when the contact is not in the caller account', async () => { contactRow = null; const res = await postContactTemplate(); expect(res.status).toBe(404); expect(sendTemplateMessage).not.toHaveBeenCalled() })
  it('400s when neither conversation_id nor contact_id is provided', async () => { const res = await POST(new Request('http://localhost/api/whatsapp/send', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message_type: 'template', template_name: 'x' }) })); expect(res.status).toBe(400) })
})

describe('POST /api/whatsapp/send — role enforcement', () => {
  beforeEach(() => { reset(); existingConversation = { id: 'conv-existing', account_id: '27c3bd86-c986-4cd0-bd55-fe63c8183a34', contact_id: 'b61043aa-1563-4e90-a13a-0c3217023d4a', contact: CONTACT } }); afterEach(() => vi.clearAllMocks())
  it('refuses a viewer with 403 and never reaches Meta', async () => { callerRole = 'viewer'; const res = await postContactTemplate(); expect(res.status).toBe(403); expect(sendTemplateMessage).not.toHaveBeenCalled(); expect(messageInserts).toHaveLength(0) })
  it('allows an agent through', async () => { callerRole = 'agent'; const res = await postContactTemplate(); expect(res.status).toBe(200); expect(sendTemplateMessage).toHaveBeenCalledTimes(1) })
  it('logs only a safe category when a database lookup error contains private provider identifiers', async () => {
    dbFailure = new Error('private-session-id native_jid=123456789012345@lid api_key=secret')
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const res = await postContactTemplate()
      expect(res.status).toBe(500)
      expect(log).toHaveBeenCalledWith('Error in WhatsApp send POST:', { code: 'internal_error' })
      const logged = JSON.stringify(log.mock.calls)
      expect(logged).not.toContain('private-session-id')
      expect(logged).not.toContain('123456789012345@lid')
      expect(logged).not.toContain('api_key=secret')
    } finally { log.mockRestore() }
  })
})

describe('POST /api/whatsapp/send — review-mode direct Meta template', () => {
  beforeEach(() => { reset(); approvedTemplate = true; outreachAllowed = true; guardCalls = []; vi.stubEnv('WACRM_OUTBOUND_POLICY_REVIEW', 'true'); vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://pqirsnfupofhulmewakq.supabase.co') })
  afterEach(() => { approvedTemplate = false; vi.unstubAllEnvs() })
  it('allows exactly one provider call for an approved template and the resolved recipient', async () => {
    expect((await postContactTemplate()).status).toBe(200)
    expect(guardCalls).toEqual([{ p_account: '27c3bd86-c986-4cd0-bd55-fe63c8183a34', p_contact: CONTACT.id, p_work_created_at: '2026-12-14T00:00:00.000101Z' }])
    expect(sendTemplateMessage).toHaveBeenCalledTimes(1)
  })
  it('never calls the provider for an unapproved template or a late suppression denial', async () => {
    approvedTemplate = false
    expect((await postContactTemplate()).status).toBe(400)
    expect(sendTemplateMessage).not.toHaveBeenCalled()
    approvedTemplate = true
    outreachAllowed = false
    expect((await postContactTemplate()).status).toBe(409)
    expect(sendTemplateMessage).not.toHaveBeenCalled()
    expect(messageUpdates).toContainEqual({ status: 'failed' })
  })
})
