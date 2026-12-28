import { NextResponse } from 'next/server'
import { requireAgentCapability, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const noStore = { 'Cache-Control': 'private, no-store, max-age=0' }
const reply = (body: object, status: number) => NextResponse.json(body,{status,headers:noStore})

// Review-only API: record a stricter restriction. Never grant consent or resume delivery.
export async function POST(request: Request) {
  try {
    const ctx = await requireAgentCapability('agents.manage_outreach')
    const limit = checkRateLimit(`admin:outreachSuppression:${ctx.userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)
    const body: unknown = await request.json().catch(() => null)
    if (!body || typeof body !== 'object' || Array.isArray(body)) return reply({error:'Invalid request'},400)
    const b = body as Record<string, unknown>
    if (Object.keys(b).some(k => !['contactId','requestId','state','suppressedUntil'].includes(k)) ||
        typeof b.contactId !== 'string' || !uuid.test(b.contactId) ||
        typeof b.requestId !== 'string' || !uuid.test(b.requestId) ||
        (b.state !== 'opted_out' && b.state !== 'blocked')) return reply({error:'Invalid request'},400)
    const until = b.suppressedUntil ?? null
    if ((b.state === 'opted_out' && until !== null) ||
        (until !== null && (typeof until !== 'string' ||
          !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(until) ||
          !Number.isFinite(Date.parse(until))))) return reply({error:'Invalid expiry'},400)
    const { data,error } = await supabaseAdmin().rpc('record_agent_outreach_suppression_v1',{
      p_account:ctx.accountId,p_actor:ctx.userId,p_contact:b.contactId,p_request:b.requestId,
      p_state:b.state,p_until:until,
    })
    if (error) {
      if (error.code === '42501') return reply({error:'Forbidden'},403)
      if (error.code === '22023') return reply({error:'Invalid or conflicting suppression request'},400)
      return reply({error:'Suppression recording unconfirmed'},500)
    }
    if (!data || data.recorded !== true || data.requestId !== b.requestId ||
        (data.state !== 'opted_out' && data.state !== 'blocked') ||
        typeof data.replayed !== 'boolean' ||
        (data.suppressedUntil !== null && typeof data.suppressedUntil !== 'string')) {
      return reply({error:'Suppression recording unconfirmed'},500)
    }
    return reply({recorded:true,requestId:data.requestId,replayed:data.replayed,
      state:data.state,suppressedUntil:data.suppressedUntil},200)
  } catch (error) { return toErrorResponse(error) }
}
