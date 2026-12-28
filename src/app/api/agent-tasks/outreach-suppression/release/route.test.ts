import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
const m = vi.hoisted(() => ({ auth: vi.fn(), rpc: vi.fn(), limit: vi.fn() }))
vi.mock('@/lib/auth/account', () => ({
  requireAgentCapability: m.auth,
  toErrorResponse: (e: { status?: number }) => new Response(null, { status: e.status ?? 500 }),
}))
vi.mock('@/lib/ai/admin-client', () => ({ supabaseAdmin: () => ({ rpc: m.rpc }) }))
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: m.limit, RATE_LIMITS: { adminAction: {} },
  rateLimitResponse: () => new Response(null, { status: 429 }),
}))
import { GET, POST } from './route'

const actor = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const accountId = 'aaaaaaaa-bbbb-4aaa-8aaa-aaaaaaaaaaaa'
const contactId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const requestId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const version = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
const base = 'http://localhost/api/agent-tasks/outreach-suppression/release'
const body = { contactId, requestId, version }
const get = (id = contactId) => new Request(base + '?contactId=' + id)
const post = (value: unknown = body, origin = 'http://localhost') => new Request(base, {
  method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(value),
})

beforeEach(() => {
  vi.stubEnv('WACRM_OUTREACH_RELEASE_REVIEW', 'true')
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://127.0.0.1:54321')
  m.auth.mockReset().mockResolvedValue({ accountId, userId: actor })
  m.rpc.mockReset()
  m.limit.mockReset().mockReturnValue({ success: true })
})
afterEach(() => vi.unstubAllEnvs())

describe('candidate release route', () => {
  it.each(['false', ''])('fails closed with review flag %s', async flag => {
    vi.stubEnv('WACRM_OUTREACH_RELEASE_REVIEW', flag)
    expect((await GET(get())).status).toBe(503)
    expect((await POST(post())).status).toBe(503)
    expect(m.rpc).not.toHaveBeenCalled()
  })
  it.each(['https://pqirsnfupofhulmewakq.supabase.co','https://another.supabase.co','http://localhost@outside.example'])(
    'never opens the hosted route for %s', async url => {
      vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', url)
      expect((await POST(post())).status).toBe(503)
      expect(m.rpc).not.toHaveBeenCalled()
    })
  it('authenticates and does not make calls for unauthorized users', async () => {
    m.auth.mockRejectedValue({ status: 403 })
    expect((await GET(get())).status).toBe(403)
    expect(m.auth).toHaveBeenCalledWith('agents.manage_outreach')
    expect(m.rpc).not.toHaveBeenCalled()
  })
  it('returns a version only for a valid eligible result, never a message id', async () => {
    m.rpc.mockResolvedValue({ data: { state: 'eligible', version, inboundMessageId: 'internal' } })
    expect(await (await GET(get())).json()).toEqual({ state: 'eligible', version })
    expect(m.rpc).toHaveBeenCalledWith('inspect_whatsapp_outreach_release_v1', {
      p_account: accountId, p_actor: actor, p_contact: contactId,
    })
  })
  it('does not trust invalid or fabricated eligibility', async () => {
    m.rpc.mockResolvedValue({ data: { state: 'eligible', version: 'not-a-uuid' } })
    expect((await GET(get())).status).toBe(503)
  })
  it('rejects caller scope, forged proof or external origin before RPC', async () => {
    expect((await POST(post({ ...body, accountId }))).status).toBe(400)
    expect((await POST(post({ ...body, inboundMessageId: contactId }))).status).toBe(400)
    expect((await POST(post(body, 'https://outside.example'))).status).toBe(403)
    expect(m.rpc).not.toHaveBeenCalled()
  })
  it('calls only the release RPC and never acts as a sending or worker API', async () => {
    m.rpc.mockResolvedValue({ data: { released: true, replayed: false } })
    expect(await (await POST(post())).json()).toEqual({ released: true, replayed: false })
    expect(m.rpc).toHaveBeenCalledExactlyOnceWith('release_whatsapp_outreach_v1', {
      p_account: accountId, p_actor: actor, p_contact: contactId, p_request: requestId, p_version: version,
    })
  })
  it('returns stable replay, stale conflict and foreign denial', async () => {
    m.rpc.mockResolvedValueOnce({ data: { released: true, replayed: true } })
      .mockResolvedValueOnce({ data: { released: false, state: 'stale' } })
      .mockResolvedValueOnce({ error: { code: '42501' } })
    expect(await (await POST(post())).json()).toEqual({ released: true, replayed: true })
    expect((await POST(post())).status).toBe(409)
    expect((await POST(post())).status).toBe(403)
  })
  it('enforces rate limit and fails closed on backend errors', async () => {
    m.limit.mockReturnValueOnce({ success: false })
    expect((await POST(post())).status).toBe(429)
    expect(m.rpc).not.toHaveBeenCalled()
    m.rpc.mockResolvedValueOnce({ error: { code: '42883' } })
    expect((await POST(post())).status).toBe(503)
  })
})
