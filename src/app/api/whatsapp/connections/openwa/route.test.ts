import { beforeEach, describe, expect, it, vi } from 'vitest'
import { WhatsAppTransportError } from '@/lib/whatsapp/transport/types'

const h = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  resolveClient: vi.fn(),
  createSession: vi.fn(),
  startSession: vi.fn(),
  insertConnection: vi.fn(),
  insertCredentials: vi.fn(),
  updates: [] as Array<Record<string, unknown>>,
  deletes: [] as Array<string>,
}))

vi.mock('@/lib/whatsapp/transport/openwa/session-auth', () => ({
  requireOpenWASessionAdmin: h.requireAdmin,
}))
vi.mock('@/lib/whatsapp/encryption', () => ({ encrypt: vi.fn(() => 'encrypted-server-only') }))
vi.mock('@/lib/whatsapp/transport/openwa/credentials', () => ({
  resolveOpenWAClient: h.resolveClient,
}))

import { GET, POST } from './route'

function dbFixture() {
  const connection = {
    insert: h.insertConnection,
    update: vi.fn((value: Record<string, unknown>) => {
      h.updates.push(value)
      return update
    }),
    delete: vi.fn(() => {
      h.deletes.push('connection')
      return update
    }),
  }
  const update: Record<string, unknown> = {
    eq: vi.fn(() => update),
    then: (resolve: (value: { error: null }) => void) => resolve({ error: null }),
  }
  const creds = { insert: h.insertCredentials }
  return {
    from: vi.fn((table: string) => table === 'whatsapp_connections' ? connection : creds),
  }
}
function request() {
  return new Request('https://localhost/api/whatsapp/connections/openwa', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ base_url: 'https://gateway.example.com', api_key: 'do-not-expose', display_name: 'OpenWA TEST' }),
  })
}

describe('OpenWA session create outcome safety', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    h.updates.length = 0
    h.deletes.length = 0
    h.insertConnection.mockResolvedValue({ error: null })
    h.insertCredentials.mockResolvedValue({ error: null })
    h.requireAdmin.mockResolvedValue({ accountId: 'acct-1', adminDb: dbFixture() })
    h.resolveClient.mockResolvedValue({ client: {
      createSession: h.createSession,
      startSession: h.startSession,
    } })
    h.createSession.mockResolvedValue({ sessionId: 'gateway-session-1', status: 'created' })
    h.startSession.mockResolvedValue({ status: 'qr_ready' })
  })

  it('returns 201 and persists the remote session before start', async () => {
    const response = await POST(request())
    expect(response.status).toBe(201)
    const payload = await response.json()
    expect(payload.connection).toMatchObject({ has_session: true, status: 'waiting_qr', engine: null })
    expect(payload.connection).not.toHaveProperty('session_id')
    expect(JSON.stringify(payload)).not.toContain('gateway-session-1')
    expect(h.createSession).toHaveBeenCalledTimes(1)
    expect(h.startSession).toHaveBeenCalledWith('gateway-session-1', expect.any(String))
    expect(h.updates).toEqual([
      expect.objectContaining({ session_id: 'gateway-session-1' }),
      expect.objectContaining({ status: 'waiting_qr' }),
    ])
  })

  it('keeps uncertain gateway-create failures for reconciliation without leaking credentials', async () => {
    h.createSession.mockRejectedValue(new WhatsAppTransportError('ambiguous_outcome', 'OpenWA request timed out; outcome requires reconciliation'))
    const response = await POST(request())
    const payload = await response.json()
    expect(response.status).toBe(409)
    expect(payload).toMatchObject({ code: 'ambiguous_outcome', stage: 'gateway_create', reconciliation_required: true })
    expect(h.updates).toEqual([expect.objectContaining({
      status: 'failed', provider_metadata: {
        onboarding_stage: 'gateway_create', onboarding_failure_code: 'ambiguous_outcome',
        onboarding_reconciliation_required: true,
      },
    })])
    expect(h.deletes).toHaveLength(0)
    expect(JSON.stringify(payload)).not.toContain('do-not-expose')
    expect(h.createSession).toHaveBeenCalledTimes(1)
  })

  it('exposes only a safe gateway 400 reason and records its stage', async () => {
    h.createSession.mockRejectedValue(new WhatsAppTransportError('invalid_request', 'OpenWA request rejected (400; code=SESSION_LIMIT)'))
    const response = await POST(request())
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({
      code: 'invalid_request', stage: 'gateway_create', reconciliation_required: true,
    })
    expect(h.updates[0].provider_metadata).toMatchObject({
      onboarding_failure_code: 'invalid_request', onboarding_stage: 'gateway_create',
    })
    expect(h.deletes).toHaveLength(0)
  })

  it('retains a known gateway session when QR startup is rejected', async () => {
    h.startSession.mockRejectedValue(new WhatsAppTransportError('retryable_provider_failure', 'Gateway returned 502'))
    const response = await POST(request())
    expect(response.status).toBe(502)
    expect(await response.json()).toMatchObject({
      stage: 'gateway_start', code: 'retryable_provider_failure', reconciliation_required: true,
    })
    expect(h.updates[0].session_id).toBe('gateway-session-1')
    expect(h.updates[1].provider_metadata).toMatchObject({ onboarding_stage: 'gateway_start' })
    expect(h.deletes).toHaveLength(0)
  })
})

describe('OW-13 admin-only emergency stop visibility', () => {
  it('returns only account-scoped paused and Pilot states without private guardrail details', async () => {
    vi.clearAllMocks()
    const connectionFilters: Array<[string, unknown]> = []
    const guardrailFilters: Array<[string, unknown]> = []
    const gatewayFilters: Array<[string, unknown]> = []
    const connQuery: Record<string, unknown> = {
      select: () => connQuery,
      eq: (field: string, value: unknown) => { connectionFilters.push([field, value]); return connQuery },
      is: () => connQuery,
      order: async () => ({ data: [
        { id: 'conn-1', status: 'ready', provider: 'openwa', display_name: 'Primary', phone_identity: '15550000111', session_id: 'private-session-id', instance_id: 'private-instance-id', engine: 'whatsapp-web.js', provider_metadata: { onboarding_reconciliation_required: true, onboarding_stage: 'gateway_start', onboarding_failure_code: 'retryable_provider_failure', session_id: 'nested-session-id', native_jid: '123456789012345@lid', api_key: 'must-not-leak' } },
        { id: 'conn-2', status: 'ready', provider: 'openwa', session_id: null },
        { id: 'conn-3', status: 'ready', provider: 'openwa', session_id: null },
      ], error: null }),
    }
    const guardrailQuery: Record<string, unknown> = {
      select: () => guardrailQuery,
      eq: (field: string, value: unknown) => { guardrailFilters.push([field, value]); return guardrailQuery },
      then: (resolve: (result: unknown) => unknown) => resolve({ data: [{ connection_id: 'conn-1', manual_paused: true, pilot_enabled: false }], error: null }),
    }
    const gatewayQuery: Record<string, unknown> = {
      select: () => gatewayQuery,
      eq: (field: string, value: unknown) => { gatewayFilters.push([field, value]); return gatewayQuery },
      then: (resolve: (result: unknown) => unknown) => resolve({ data: [
        { connection_id: 'conn-1', base_url: 'https://gateway.example.com', webhook_url: 'https://crm.example.com/api/whatsapp/openwa/webhook' },
      ], error: null }),
    }
    const userFrom = vi.fn(() => connQuery)
    const adminFrom = vi.fn((table: string) => table === 'whatsapp_connection_credentials' ? gatewayQuery : guardrailQuery)
    const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
      if (name !== 'list_openwa_outbound_review_counts' || args.p_account_id !== 'acct-1') {
        return { data: null, error: { code: 'invalid_scope' } }
      }
      return { data: [
        { connection_id: 'conn-1', unreviewed_count: 2, reviewed_uncertain_count: 1 },
        { connection_id: 'conn-2', unreviewed_count: 0, reviewed_uncertain_count: 0 },
        { connection_id: 'conn-3', unreviewed_count: 0, reviewed_uncertain_count: 0 },
      ], error: null }
    })
    h.requireAdmin.mockResolvedValue({ accountId: 'acct-1', userDb: { from: userFrom },
      adminDb: { from: adminFrom, rpc } })
    const response = await GET()
    expect(response.status).toBe(200)
    const payload = await response.json()
    expect(payload).toEqual({
      connections: [
        { id: 'conn-1', provider: 'openwa', display_name: 'Primary', phone_identity: '15550000111', status: 'ready', has_session: true, engine: 'whatsapp-web.js', provider_metadata: { onboarding_reconciliation_required: true, onboarding_stage: 'gateway_start', onboarding_failure_code: 'retryable_provider_failure' }, gateway_base_url: 'https://gateway.example.com', webhook_url: 'https://crm.example.com/api/whatsapp/openwa/webhook', outbound_review: { unreviewed_count: 2, reviewed_uncertain_count: 1 }, guardrail: { manual_paused: true, pilot_enabled: false } },
        { id: 'conn-2', provider: 'openwa', display_name: null, phone_identity: null, status: 'ready', has_session: false, engine: null, gateway_base_url: null, webhook_url: null, outbound_review: { unreviewed_count: 0, reviewed_uncertain_count: 0 }, guardrail: { manual_paused: true, pilot_enabled: true } },
        { id: 'conn-3', provider: 'openwa', display_name: null, phone_identity: null, status: 'ready', has_session: false, engine: null, gateway_base_url: null, webhook_url: null, outbound_review: { unreviewed_count: 0, reviewed_uncertain_count: 0 }, guardrail: { manual_paused: true, pilot_enabled: true } },
      ],
      gateway_settings: {
        rotation_allowed: process.env.NEXT_PUBLIC_SUPABASE_URL === 'https://pqirsnfupofhulmewakq.supabase.co',
        custom_webhook_allowed: process.env.NEXT_PUBLIC_SUPABASE_URL === 'https://pqirsnfupofhulmewakq.supabase.co',
      },
      pilot: { enforced: process.env.OPENWA_PILOT_MODE === 'enforce' ||
          process.env.NEXT_PUBLIC_SUPABASE_URL === 'https://pqirsnfupofhulmewakq.supabase.co',
        devMode: process.env.NEXT_PUBLIC_SUPABASE_URL === 'https://pqirsnfupofhulmewakq.supabase.co',
        automaticallyEnforced: process.env.NEXT_PUBLIC_SUPABASE_URL === 'https://pqirsnfupofhulmewakq.supabase.co' },
    })
    expect(connectionFilters).toContainEqual(['account_id', 'acct-1'])
    expect(connectionFilters).toContainEqual(['provider', 'openwa'])
    expect(guardrailFilters).toContainEqual(['account_id', 'acct-1'])
    expect(adminFrom).toHaveBeenCalledWith('whatsapp_connection_guardrails')
    expect(adminFrom).toHaveBeenCalledWith('whatsapp_connection_credentials')
    expect(rpc).toHaveBeenCalledTimes(1)
    expect(rpc).toHaveBeenCalledWith('list_openwa_outbound_review_counts', { p_account_id: 'acct-1' })
    expect(gatewayFilters).toContainEqual(['account_id', 'acct-1'])
    expect(gatewayFilters).toContainEqual(['provider', 'openwa'])
    expect(JSON.stringify(payload)).not.toContain('api_key')
    expect(JSON.stringify(payload)).not.toContain('private-session-id')
    expect(JSON.stringify(payload)).not.toContain('private-instance-id')
    expect(JSON.stringify(payload)).not.toContain('nested-session-id')
    expect(JSON.stringify(payload)).not.toContain('123456789012345@lid')
    expect(JSON.stringify(payload)).not.toContain('must-not-leak')
    expect(response.headers.get('cache-control')).toContain('no-store')
  })

  it('fails closed instead of pretending no sessions are paused when the protected lookup fails', async () => {
    vi.clearAllMocks()
    const connQuery: Record<string, unknown> = {
      select: () => connQuery,
      eq: () => connQuery,
      is: () => connQuery,
      order: async () => ({ data: [{ id: 'conn-1' }], error: null }),
    }
    const guardrailQuery: Record<string, unknown> = {
      select: () => guardrailQuery,
      eq: () => guardrailQuery,
      then: (resolve: (result: unknown) => unknown) => resolve({ data: null, error: { code: 'PGRST202' } }),
    }
    h.requireAdmin.mockResolvedValue({
      accountId: 'acct-1',
      userDb: { from: () => connQuery },
      adminDb: { from: () => guardrailQuery, rpc: vi.fn() },
    })
    const response = await GET()
    expect(response.status).toBe(502)
    expect((await response.json()).code).toBe('retryable_provider_failure')
  })
})
