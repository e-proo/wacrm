import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WhatsAppTransportError } from '@/lib/whatsapp/transport/types'

const h = vi.hoisted(() => ({
  auth: vi.fn(),
  status: vi.fn(),
  encrypt: vi.fn((key: string) => 'encrypted:' + key),
  updates: [] as Record<string, unknown>[],
  nameUpdates: [] as Record<string, unknown>[],
  lookups: [] as Array<[string, unknown]>,
  connection: { session_id: 'gateway-session-1' } as { session_id: string } | null,
}))

vi.mock('@/lib/whatsapp/transport/openwa/session-auth', () => ({
  requireOpenWASessionAdmin: h.auth,
}))
vi.mock('@/lib/whatsapp/transport/openwa/session-lifecycle', () => ({
  logoutOpenWAConnection: vi.fn(),
  reconnectOpenWAConnection: vi.fn(),
  refreshOpenWAConnectionStatus: vi.fn(),
}))
vi.mock('@/lib/whatsapp/transport/openwa/credentials', () => ({
  resolveOpenWAClient: vi.fn(),
}))
vi.mock('@/lib/whatsapp/encryption', () => ({ encrypt: h.encrypt }))
vi.mock('@/lib/whatsapp/transport/openwa/client', async (original) => {
  const actual = await original<typeof import('@/lib/whatsapp/transport/openwa/client')>()
  return {
    ...actual,
    // Use a constructible class: the runtime calls `new OpenWAClient()`.
    OpenWAClient: class {
      getSessionStatus = h.status
    },
  }
})

import { POST } from './route'

const CONNECTION = '11111111-2222-4333-8444-555555555555'
const ACCOUNT = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const URL = 'https://pqirsnfupofhulmewakq.supabase.co'
const OLD_URL = process.env.NEXT_PUBLIC_SUPABASE_URL
const OPT_IN = 'WACRM_TEST1_OPENWA_GATEWAY_EDIT'
const OLD_OPT_IN = process.env[OPT_IN]

function context() { return { params: Promise.resolve({ connectionId: CONNECTION }) } }
function request() {
  return new Request('https://localhost/api/whatsapp/connections/openwa/' + CONNECTION, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      action: 'update_gateway', base_url: 'https://new-quick-tunnel.trycloudflare.com',
      api_key: 'private-test-key',
    }),
  })
}

function db() {
  return {
    from: vi.fn((table: string) => {
      const filters: Record<string, unknown> = {}
      let update: Record<string, unknown> | null = null
      const query = {
        select: () => query,
        eq: (key: string, value: unknown) => {
          h.lookups.push([key, value])
          filters[key] = value
          return query
        },
        is: () => query,
        update: (value: Record<string, unknown>) => {
          update = value
          return query
        },
        maybeSingle: async () => {
          if (table === 'whatsapp_connections') {
            if (update) {
              if (filters.account_id === ACCOUNT && filters.id === CONNECTION && h.connection) {
                h.nameUpdates.push(update)
                return { data: { id: CONNECTION }, error: null }
              }
              return { data: null, error: null }
            }
            return { data: filters.account_id === ACCOUNT && filters.id === CONNECTION
              ? h.connection : null, error: null }
          }
          if (table === 'whatsapp_connection_credentials' && update) {
            h.updates.push(update)
            return { data: { connection_id: CONNECTION }, error: null }
          }
          return { data: null, error: null }
        },
      }
      return query
    }),
  }
}

describe('OpenWA TEST tunnel URL rotation for an existing session', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    h.updates.length = 0
    h.nameUpdates.length = 0
    h.lookups.length = 0
    h.connection = { session_id: 'gateway-session-1' }
    h.status.mockResolvedValue({ sessionId: 'gateway-session-1', status: 'ready' })
    h.auth.mockResolvedValue({ accountId: ACCOUNT, adminDb: db(), user: { id: 'actor-1' } })
    process.env.NEXT_PUBLIC_SUPABASE_URL = URL
    delete process.env[OPT_IN]
  })
  afterEach(() => {
    if (OLD_URL === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL
    else process.env.NEXT_PUBLIC_SUPABASE_URL = OLD_URL
    if (OLD_OPT_IN === undefined) delete process.env[OPT_IN]
    else process.env[OPT_IN] = OLD_OPT_IN
  })

  it('rejects any attempt to update a gateway outside TEST', async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://production.supabase.co'
    const response = await POST(request(), context())
    expect(response.status).toBe(409)
    expect(h.status).not.toHaveBeenCalled()
    expect(h.updates).toHaveLength(0)
  })
  it('rotates an existing TEST1 gateway only when opted in, without enabling webhook editing', async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://lsfrjqeqranzicjdupxt.supabase.co'
    expect((await POST(request(), context())).status).toBe(409)
    expect(h.status).not.toHaveBeenCalled()
    process.env[OPT_IN] = 'on'
    expect((await POST(request(), context())).status).toBe(200)
    expect(h.status).toHaveBeenCalledOnce()
    expect(h.updates).toHaveLength(1)
    const webhook = new Request('https://localhost/', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'configure_webhook', webhook_url: 'https://test.example/api/whatsapp/openwa/webhook' }),
    })
    expect((await POST(webhook, context())).status).toBe(409)
    expect(h.status).toHaveBeenCalledOnce()
    expect(h.updates).toHaveLength(1)
  })
  it('requires authenticated admin and does not verify or save a gateway on denial', async () => {
    h.auth.mockRejectedValue(new WhatsAppTransportError('authentication_or_configuration', 'not admin'))
    expect((await POST(request(), context())).status).toBe(403)
    expect(h.status).not.toHaveBeenCalled()
    expect(h.updates).toHaveLength(0)
  })
  it('refuses to rotate an absent or cross-tenant connection', async () => {
    h.auth.mockResolvedValue({ accountId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      adminDb: db(), user: { id: 'actor-1' } })
    expect((await POST(request(), context())).status).toBe(409)
    expect(h.status).not.toHaveBeenCalled()
    expect(h.updates).toHaveLength(0)
  })
  it('refuses to save credentials if the new endpoint does not confirm the exact session', async () => {
    h.status.mockResolvedValue({ sessionId: 'wrong-session', status: 'ready' })
    const response = await POST(request(), context())
    expect(response.status, JSON.stringify(await response.clone().json())).toBe(409)
    expect(h.updates).toHaveLength(0)
  })
  it('renames an existing scoped connection independently of Pilot and TEST gateway restrictions', async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://production.supabase.co'
    const response = await POST(new Request('https://localhost/', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'update_settings', display_name: 'Sales WhatsApp' }),
    }), context())
    expect(response.status, JSON.stringify(await response.clone().json())).toBe(200)
    expect(h.nameUpdates).toEqual([{ display_name: 'Sales WhatsApp' }])
    expect(h.status).not.toHaveBeenCalled()
    expect(h.updates).toHaveLength(0)
  })
  it('blocks renaming another account session without modifying any data', async () => {
    h.auth.mockResolvedValue({ accountId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      adminDb: db(), user: { id: 'actor-1' } })
    const response = await POST(new Request('https://localhost/', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'update_settings', display_name: 'Wrong tenant' }),
    }), context())
    expect(response.status).toBe(409)
    expect(h.nameUpdates).toHaveLength(0)
    expect(h.updates).toHaveLength(0)
  })
  it('rejects empty session names before making any writes', async () => {
    const response = await POST(new Request('https://localhost/', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'update_settings', display_name: '   ' }),
    }), context())
    expect(response.status).toBe(400)
    expect(h.nameUpdates).toHaveLength(0)
    expect(h.updates).toHaveLength(0)
  })
  it('can update name and gateway together only after the exact session is verified', async () => {
    const response = await POST(new Request('https://localhost/', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'update_settings', display_name: 'New Name',
        base_url: 'https://new-quick-tunnel.trycloudflare.com', api_key: 'new-private-key',
      }),
    }), context())
    expect(response.status, JSON.stringify(await response.clone().json())).toBe(200)
    expect(h.status).toHaveBeenCalledWith('gateway-session-1', CONNECTION)
    expect(h.nameUpdates).toEqual([{ display_name: 'New Name' }])
    expect(h.updates).toEqual([expect.objectContaining({ api_key_encrypted: 'encrypted:new-private-key' })])
    expect(JSON.stringify(await response.json())).not.toContain('new-private-key')
  })
  it('updates only scoped encrypted credentials on verified existing session without creating one', async () => {
    const response = await POST(request(), context())
    const data = await response.json()
    expect(response.status, JSON.stringify(data)).toBe(200)
    expect(data).toEqual({ updated: true })
    expect(data).not.toHaveProperty('sessionId')
    expect(h.status).toHaveBeenCalledWith('gateway-session-1', CONNECTION)
    expect(h.updates).toEqual([expect.objectContaining({
      base_url: 'https://new-quick-tunnel.trycloudflare.com',
      api_key_encrypted: 'encrypted:private-test-key',
    })])
    expect(h.lookups).toContainEqual(['account_id', ACCOUNT])
    expect(JSON.stringify(data)).not.toContain('private-test-key')
    expect(h.updates[0]).not.toHaveProperty('webhook_secret_encrypted')
  })
})
