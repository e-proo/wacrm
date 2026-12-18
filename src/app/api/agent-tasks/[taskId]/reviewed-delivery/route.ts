import { randomUUID } from 'node:crypto'
import { NextResponse } from 'next/server'
import { ForbiddenError, UnauthorizedError, requireRole } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import { deliverAgentTaskOutboundReservation } from '@/lib/ai/tasks/outbound-delivery'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { isOutboundPolicyReviewEnabled } from '@/lib/whatsapp/outbound-policy-review-mode'

export const runtime = 'nodejs'
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const digest = /^[0-9a-f]{64}$/
type Context = { params: Promise<{ taskId: string }> }
const reply = (body: Record<string, unknown>, status: number) => NextResponse.json(body, {
  status, headers: { 'Cache-Control': 'private, no-store', Vary: 'Cookie' },
})

/** Execute exactly one already-reviewed reservation. Never starts a worker,
 * creates an approval, or promotes a pending historical task. */
export async function POST(request: Request, context: Context) {
  let deliveryStarted = false
  try {
    const actor = await requireRole('owner')
    if (actor.role !== 'owner') return reply({ code: 'owner_required' }, 403)
    if (!isOutboundPolicyReviewEnabled()) return reply({ code: 'review_unavailable' }, 403)
    if (request.headers.get('origin') !== new URL(request.url).origin ||
      request.headers.get('sec-fetch-site') === 'cross-site') return reply({ code: 'forbidden_origin' }, 403)
    const { taskId } = await context.params
    if (!uuid.test(taskId) || request.headers.get('content-type')?.split(';')[0] !== 'application/json' ||
      Number(request.headers.get('content-length') ?? 0) > 512) return reply({ code: 'invalid_request' }, 400)
    const limit = checkRateLimit('reviewed-task-delivery:' + actor.accountId + ':' + actor.userId, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)
    let raw: unknown
    try {
      const body = await request.text()
      if (body.length > 512) return reply({ code: 'invalid_request' }, 400)
      raw = JSON.parse(body)
    } catch { return reply({ code: 'invalid_request' }, 400) }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) ||
      Object.keys(raw).sort().join(',') !== 'confirmed,payloadDigest,reservationId') {
      return reply({ code: 'invalid_request' }, 400)
    }
    const { confirmed, payloadDigest, reservationId } = raw as Record<string, unknown>
    if (confirmed !== true || typeof payloadDigest !== 'string' || !digest.test(payloadDigest) ||
      typeof reservationId !== 'string' || !uuid.test(reservationId)) return reply({ code: 'invalid_request' }, 400)

    const { data, error } = await supabaseAdmin().rpc('inspect_reviewed_task_delivery_v1', {
      p_account: actor.accountId, p_actor: actor.userId, p_task: taskId,
      p_reservation: reservationId, p_payload_digest: payloadDigest,
    })
    if (error) return reply({ code: 'review_unavailable' }, 503)
    if (!data || typeof data.approvalId !== 'string' || !uuid.test(data.approvalId) ||
      typeof data.runId !== 'string' || !uuid.test(data.runId)) return reply({ code: 'current_review_required' }, 409)
    const common = { accountId: actor.accountId, taskId, approvalId: data.approvalId as string, runId: data.runId as string }
    const reviewed = data.path === 'agent' && data.occurrenceId === null
      ? { ...common, path: 'agent' as const }
      : data.path === 'scheduled' && typeof data.occurrenceId === 'string' && uuid.test(data.occurrenceId)
        ? { ...common, path: 'scheduled' as const, occurrenceId: data.occurrenceId as string }
        : null
    if (!reviewed) return reply({ code: 'current_review_required' }, 409)
    deliveryStarted = true
    const result = await deliverAgentTaskOutboundReservation({
      reservationId, workerId: 'reviewed-task:' + randomUUID(), reviewed,
    })
    if (result.status === 'sent' || result.status === 'already_sent') {
      return reply({ status: result.status, reservationId: result.reservationId }, 200)
    }
    if (result.status === 'requires_reconciliation') return reply({ code: 'requires_reconciliation' }, 409)
    return reply({ code: 'current_review_required' }, 409)
  } catch (error) {
    if (deliveryStarted) return reply({ code: 'requires_reconciliation' }, 409)
    if (error instanceof UnauthorizedError) return reply({ code: 'unauthorized' }, 401)
    if (error instanceof ForbiddenError) return reply({ code: 'owner_required' }, 403)
    return reply({ code: 'review_unavailable' }, 503)
  }
}
