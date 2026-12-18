import { NextResponse } from 'next/server'
import { ForbiddenError, UnauthorizedError, requireRole } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import {
  isOutboundPolicyReviewEnabled,
  reviewedOutboundPayloadDigest,
} from '@/lib/whatsapp/outbound-policy-review-mode'

export const runtime = 'nodejs'
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const digest = /^[a-f0-9]{64}$/
const reply = (body: Record<string, unknown>, status: number) => NextResponse.json({
  ...body, dispatchAttempted: false,
}, { status, headers: { 'Cache-Control': 'private, no-store', Vary: 'Cookie' } })

/** Owner reviews and confirms one existing fresh OpenWA draft. Never queues or sends. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const actor = await requireRole('owner')
    if (actor.role !== 'owner') return reply({ code: 'owner_required' }, 403)
    if (!isOutboundPolicyReviewEnabled()) return reply({ code: 'review_unavailable' }, 403)
    if (request.headers.get('origin') !== new URL(request.url).origin ||
        request.headers.get('sec-fetch-site') === 'cross-site') return reply({ code: 'forbidden_origin' }, 403)
    const { id } = await params
    if (!uuid.test(id) || request.headers.get('content-type')?.split(';')[0] !== 'application/json' ||
        Number(request.headers.get('content-length') ?? 0) > 1024) return reply({ code: 'invalid_request' }, 400)
    const rate = checkRateLimit('bounded-campaign-review:' + actor.accountId + ':' + actor.userId, RATE_LIMITS.adminAction)
    if (!rate.success) return rateLimitResponse(rate)

    const raw = await request.text()
    if (raw.length > 1024) return reply({ code: 'invalid_request' }, 400)
    let value: unknown
    try { value = JSON.parse(raw) } catch { return reply({ code: 'invalid_request' }, 400) }
    if (!value || typeof value !== 'object' || Array.isArray(value) ||
        !['path', 'confirmFingerprint,path'].includes(Object.keys(value).sort().join(','))) {
      return reply({ code: 'invalid_request' }, 400)
    }
    const { path, confirmFingerprint } = value as Record<string, unknown>
    if ((path !== 'campaign' && path !== 'broadcast') ||
        ('confirmFingerprint' in value && (typeof confirmFingerprint !== 'string' || !digest.test(confirmFingerprint)))) {
      return reply({ code: 'invalid_request' }, 400)
    }

    const { data, error } = await supabaseAdmin().rpc('review_bounded_openwa_campaign_v1', {
      p_account_id: actor.accountId, p_actor_id: actor.userId, p_broadcast_id: id,
      p_path: path, p_expected_preview: confirmFingerprint ?? null,
    })
    if (error) return reply({ code: 'review_unavailable' }, 503)
    if (data?.code === 'owner_required') return reply({ code: 'owner_required' }, 403)
    if (data?.code === 'campaign_not_eligible' || data?.code === 'review_changed') {
      return reply({ code: data.code }, 409)
    }
    if (confirmFingerprint && data?.recorded === true && typeof data.grantId === 'string' &&
        uuid.test(data.grantId) && typeof data.expiresAt === 'string') {
      return reply({ recorded: true, grantId: data.grantId, expiresAt: data.expiresAt }, 200)
    }
    if (!confirmFingerprint && typeof data?.previewFingerprint === 'string' && digest.test(data.previewFingerprint) &&
        typeof data.bodyText === 'string' && data.bodyText && data.bodyText.trim() === data.bodyText &&
        !/\{\{[0-9]+\}\}/.test(data.bodyText) &&
        reviewedOutboundPayloadDigest({ content: { kind: 'text', text: data.bodyText } }) === data.payloadDigest &&
        typeof data.recipient === 'string' && /^[1-9][0-9]{6,14}$/.test(data.recipient) &&
        typeof data.campaignName === 'string' &&
        typeof data.connectionId === 'string' && uuid.test(data.connectionId)) {
      return reply({
        previewFingerprint: data.previewFingerprint, campaignName: data.campaignName, recipient: data.recipient,
        bodyText: data.bodyText, connectionId: data.connectionId,
      }, 200)
    }
    return reply({ code: 'review_unavailable' }, 503)
  } catch (error) {
    if (error instanceof UnauthorizedError) return reply({ code: 'unauthorized' }, 401)
    if (error instanceof ForbiddenError) return reply({ code: 'owner_required' }, 403)
    return reply({ code: 'review_unavailable' }, 503)
  }
}
