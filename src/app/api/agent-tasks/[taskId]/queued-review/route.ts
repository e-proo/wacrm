import { NextResponse } from 'next/server'
import { ForbiddenError, UnauthorizedError, requireRole } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import { isOpenWATestProject } from '@/lib/whatsapp/transport/openwa/environment'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'

export const runtime = 'nodejs'
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const digest = /^[0-9a-f]{64}$/
const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie' }
type Context = { params: Promise<{ taskId: string }> }

function json(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, { status, headers })
}

async function handle(request: Request, context: Context, write: boolean) {
  try {
    const actor = await requireRole('owner')
    if (actor.role !== 'owner') return json({ code: 'owner_required' }, 403)
    if (!isOpenWATestProject()) return json({ code: 'review_unavailable' }, 403)
    const { taskId } = await context.params
    if (!uuid.test(taskId)) return json({ code: 'invalid_request' }, 400)
    const rate = checkRateLimit('queued-task-review:' + actor.accountId + ':' + actor.userId, RATE_LIMITS.adminAction)
    if (!rate.success) return rateLimitResponse(rate)

    let scopeDigest: string | null = null
    if (write) {
      if (request.headers.get('origin') !== new URL(request.url).origin || request.headers.get('sec-fetch-site') === 'cross-site') {
        return json({ code: 'forbidden_origin' }, 403)
      }
      if (request.headers.get('content-type')?.split(';')[0] !== 'application/json' || Number(request.headers.get('content-length') ?? 0) > 1024) {
        return json({ code: 'invalid_request' }, 400)
      }
      try {
        const raw = await request.text()
        if (raw.length > 1024) return json({ code: 'invalid_request' }, 400)
        const body = JSON.parse(raw)
        if (!body || typeof body !== 'object' || Array.isArray(body) ||
            Object.keys(body).sort().join(',') !== 'confirmed,scopeDigest' ||
            body.confirmed !== true || typeof body.scopeDigest !== 'string' || !digest.test(body.scopeDigest)) {
          return json({ code: 'invalid_request' }, 400)
        }
        scopeDigest = body.scopeDigest
      } catch { return json({ code: 'invalid_request' }, 400) }
    }

    const { data, error } = await supabaseAdmin().rpc('review_queued_agent_task_v1', {
      p_account: actor.accountId, p_actor: actor.userId, p_task: taskId, p_digest: scopeDigest,
    })
    if (error || !data || typeof data !== 'object') return json({ code: 'review_unavailable' }, 503)
    if (data.code === 'owner_required') return json({ code: data.code }, 403)
    if (data.code === 'task_not_found') return json({ code: data.code }, 404)
    if (data.code === 'task_not_bounded' || data.code === 'review_changed') return json({ code: data.code }, 409)
    if (write && data.recorded === true && typeof data.recordedAt === 'string') {
      return json({ recorded: true, recordedAt: data.recordedAt, sendAuthorized: false })
    }
    if (!write && typeof data.scopeDigest === 'string' && digest.test(data.scopeDigest)) {
      return json({ scopeDigest: data.scopeDigest, sendAuthorized: false })
    }
    return json({ code: 'review_unavailable' }, 503)
  } catch (error) {
    if (error instanceof UnauthorizedError) return json({ code: 'unauthorized' }, 401)
    if (error instanceof ForbiddenError) return json({ code: 'owner_required' }, 403)
    return json({ code: 'review_unavailable' }, 503)
  }
}

export function GET(request: Request, context: Context) { return handle(request, context, false) }
export function POST(request: Request, context: Context) { return handle(request, context, true) }
