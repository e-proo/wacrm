import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { resumeReviewedAutomationText } from '@/lib/automations/reviewed-text'
import { isOutboundPolicyReviewEnabled } from '@/lib/whatsapp/outbound-policy-review-mode'
import { isOpenWAControlSameOrigin } from '@/lib/whatsapp/transport/openwa/operational-control-api'

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

function reply(body: object, status: number) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
}

/** Resume one explicitly approved, already parked original occurrence, never a trigger replay. */
export async function POST(request: Request) {
  if (!isOutboundPolicyReviewEnabled()) return reply({ error: 'not_found' }, 404)
  if (!isOpenWAControlSameOrigin(request)) return reply({ error: 'same_origin_json_required' }, 403)
  let actor
  try {
    actor = await requireRole('owner')
  } catch (error) {
    return toErrorResponse(error)
  }

  const body = await request.json().catch(() => null)
  if (!body || typeof body !== 'object' || Object.keys(body).length !== 1 ||
      typeof body.log_id !== 'string' || !uuid.test(body.log_id)) {
    return reply({ error: 'exact_original_log_id_required' }, 400)
  }

  const result = await resumeReviewedAutomationText(actor.accountId, actor.userId, body.log_id)
  if (result === 'sent') return reply({ status: 'sent' }, 200)
  return reply({ error: result }, 409)
}
