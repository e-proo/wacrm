import { NextResponse } from 'next/server'
import { requireAgentCapability, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { isOpenWATestProject } from '@/lib/whatsapp/transport/openwa/environment'

const uuid = (v: unknown): v is string => typeof v === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v)
const reply = (body: object, status = 200) => NextResponse.json(body, {
  status, headers: { 'Cache-Control': 'private, no-store, max-age=0', Vary: 'Cookie' },
})
function enabled() {
  // This Draft is not a deployable release: no partial enablement on a hosted DB.
  // Only an explicitly opted-in loopback Supabase can exercise the route.
  if (process.env.WACRM_OUTREACH_RELEASE_REVIEW !== 'true' || isOpenWATestProject()) return false
  try {
    const target = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? '')
    return ['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname) &&
      ['https:', 'http:'].includes(target.protocol) && target.username === '' && target.password === ''
  } catch { return false }
}
function rpcFailure(code: string | undefined) {
  if (code === '42501') return reply({ code: 'forbidden' }, 403)
  if (code === '22023') return reply({ code: 'invalid_request' }, 400)
  return reply({ code: 'unavailable' }, 503)
}

export async function GET(request: Request) {
  try {
    const ctx = await requireAgentCapability('agents.manage_outreach')
    if (!enabled()) return reply({ state: 'unavailable' }, 503)
    const contactId = new URL(request.url).searchParams.get('contactId')
    if (!uuid(contactId)) return reply({ code: 'invalid_request' }, 400)
    const limit = checkRateLimit(`admin:outreach-release:read:${ctx.accountId}:${ctx.userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)
    const { data, error } = await supabaseAdmin().rpc('inspect_whatsapp_outreach_release_v1', {
      p_account: ctx.accountId, p_actor: ctx.userId, p_contact: contactId,
    })
    if (error) return rpcFailure(error.code)
    if (data?.state === 'eligible' && uuid(data.version)) return reply({ state: data.state, version: data.version })
    if (['waiting', 'not_suppressed', 'admin_blocked', 'unavailable'].includes(data?.state)) {
      return reply({ state: data.state })
    }
    return reply({ state: 'unavailable' }, 503)
  } catch (error) { return toErrorResponse(error) }
}

export async function POST(request: Request) {
  try {
    const ctx = await requireAgentCapability('agents.manage_outreach')
    if (!enabled()) return reply({ code: 'unavailable' }, 503)
    if (request.headers.get('origin') !== new URL(request.url).origin ||
        request.headers.get('sec-fetch-site') === 'cross-site') return reply({ code: 'forbidden_origin' }, 403)
    if (request.headers.get('content-type')?.split(';')[0] !== 'application/json' ||
        Number(request.headers.get('content-length') ?? 0) > 1024) return reply({ code: 'invalid_request' }, 400)
    const bytes = await request.text()
    if (bytes.length > 1024) return reply({ code: 'invalid_request' }, 400)
    let input: unknown
    try { input = JSON.parse(bytes) } catch { return reply({ code: 'invalid_request' }, 400) }
    if (!input || typeof input !== 'object' || Array.isArray(input)) return reply({ code: 'invalid_request' }, 400)
    const { contactId, requestId, version, ...extra } = input as Record<string, unknown>
    if (Object.keys(extra).length || !uuid(contactId) || !uuid(requestId) || !uuid(version)) {
      return reply({ code: 'invalid_request' }, 400)
    }
    const limit = checkRateLimit(`admin:outreach-release:write:${ctx.accountId}:${ctx.userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)
    const { data, error } = await supabaseAdmin().rpc('release_whatsapp_outreach_v1', {
      p_account: ctx.accountId, p_actor: ctx.userId, p_contact: contactId, p_request: requestId, p_version: version,
    })
    if (error) return rpcFailure(error.code)
    if (data?.released === true && typeof data.replayed === 'boolean') {
      return reply({ released: true, replayed: data.replayed })
    }
    if (data?.released === false && data.state === 'stale') return reply({ code: 'stale' }, 409)
    return reply({ code: 'unavailable' }, 503)
  } catch (error) { return toErrorResponse(error) }
}
