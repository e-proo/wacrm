import { NextResponse } from 'next/server'
import { ForbiddenError, UnauthorizedError, requireRole } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { BroadcastError, deliverBroadcast, renderOpenWABroadcastText } from '@/lib/whatsapp/broadcast-core'
import { resolveTemplateRow } from '@/lib/whatsapp/template-body'
import {
  isOutboundPolicyReviewEnabled,
  reviewedOutboundPayloadDigest,
} from '@/lib/whatsapp/outbound-policy-review-mode'

export const runtime = 'nodejs'
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const digest = /^[a-f0-9]{64}$/
const reply = (body: Record<string, unknown>, status: number) => NextResponse.json(body, {
  status, headers: { 'Cache-Control': 'private, no-store', Vary: 'Cookie' },
})
const unavailable = () => reply({ code: 'campaign_not_eligible' }, 409)

/** Explicit one-recipient dispatch, never the campaign queue or batch worker. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  let enteredDelivery = false
  try {
    const actor = await requireRole('owner')
    if (actor.role !== 'owner') return reply({ code: 'owner_required' }, 403)
    if (!isOutboundPolicyReviewEnabled()) return reply({ code: 'review_unavailable' }, 403)
    if (request.headers.get('origin') !== new URL(request.url).origin ||
        request.headers.get('sec-fetch-site') === 'cross-site') return reply({ code: 'forbidden_origin' }, 403)
    const { id } = await params
    if (!uuid.test(id) || request.headers.get('content-type')?.split(';')[0] !== 'application/json' ||
        Number(request.headers.get('content-length') ?? 0) > 256) return reply({ code: 'invalid_request' }, 400)
    const rate = checkRateLimit('bounded-campaign-dispatch:' + actor.accountId + ':' + actor.userId, RATE_LIMITS.adminAction)
    if (!rate.success) return rateLimitResponse(rate)
    const raw = await request.text()
    if (raw.length > 256) return reply({ code: 'invalid_request' }, 400)
    let value: unknown
    try { value = JSON.parse(raw) } catch { return reply({ code: 'invalid_request' }, 400) }
    if (!value || typeof value !== 'object' || Object.keys(value).join(',') !== 'grantId' ||
        !('grantId' in value) || typeof value.grantId !== 'string' || !uuid.test(value.grantId)) {
      return reply({ code: 'invalid_request' }, 400)
    }
    const db = supabaseAdmin()
    const { data, error } = await db.rpc('inspect_owner_openwa_campaign_dispatch_v1', {
      p_account_id: actor.accountId, p_actor_id: actor.userId, p_broadcast_id: id, p_grant_id: value.grantId,
    })
    if (error) return reply({ code: 'review_unavailable' }, 503)
    if ((data?.path !== 'campaign' && data?.path !== 'broadcast') ||
        typeof data.recipientId !== 'string' || !uuid.test(data.recipientId) ||
        typeof data.recipient !== 'string' || !/^[1-9][0-9]{6,14}$/.test(data.recipient) ||
        typeof data.connectionId !== 'string' || !uuid.test(data.connectionId) ||
        typeof data.templateId !== 'string' || !uuid.test(data.templateId) ||
        typeof data.templateName !== 'string' || typeof data.templateLanguage !== 'string' ||
        typeof data.payloadDigest !== 'string' || !digest.test(data.payloadDigest)) return unavailable()
    const template = await resolveTemplateRow(db, actor.accountId, data.templateName, data.templateLanguage)
    if (template.malformed || !template.row || template.row.id !== data.templateId ||
        template.language !== data.templateLanguage || template.row.header_type != null ||
        !template.row.body_text || template.row.body_text.trim() !== template.row.body_text ||
        reviewedOutboundPayloadDigest({ content: {
          kind: 'text', text: renderOpenWABroadcastText(template.row, []),
        } }) !== data.payloadDigest) return unavailable()

    enteredDelivery = true
    const results = await deliverBroadcast(db, {
      accountId: actor.accountId, broadcastId: id, connectionId: data.connectionId, provider: 'openwa',
      templateName: data.templateName, templateLanguage: data.templateLanguage, templateRow: template.row, rejected: 0,
      planned: [{ recipientRowId: data.recipientId, phone: data.recipient, params: [], status: 'pending' }],
    }, { path: data.path, approvalId: value.grantId })
    const [result] = results
    if (result?.status === 'sent') return reply({ status: 'sent', providerMessageId: result.providerMessageId }, 200)
    if (result?.status === 'failed') return reply({ status: 'failed', code: result.error }, 409)
    return reply({ status: 'requires_reconciliation' }, 202)
  } catch (error) {
    if (error instanceof UnauthorizedError) return reply({ code: 'unauthorized' }, 401)
    if (error instanceof ForbiddenError) return reply({ code: 'owner_required' }, 403)
    if (error instanceof BroadcastError &&
        ['campaign_outbound_authority_unavailable', 'connection_changed', 'template_params_missing',
          'unsupported_capability'].includes(error.code)) return unavailable()
    // Once dispatch may have started, never invite automatic retry.
    return enteredDelivery
      ? reply({ status: 'requires_reconciliation' }, 202)
      : reply({ code: 'review_unavailable' }, 503)
  }
}
