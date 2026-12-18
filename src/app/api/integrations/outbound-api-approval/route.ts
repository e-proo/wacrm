import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { isOutboundPolicyReviewEnabled, reviewedOutboundPayloadDigest } from '@/lib/whatsapp/outbound-policy-review-mode'

export const runtime = 'nodejs'

const noStore = { 'Cache-Control': 'private, no-store, max-age=0', Vary: 'Cookie' }
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const isId = (value: unknown): value is string => typeof value === 'string' && uuid.test(value)
const fail = (code: string, status: number) => NextResponse.json({ code }, { status, headers: noStore })
const fields = new Set(['apiKeyId', 'conversationId', 'connectionId', 'to', 'text', 'attemptKey', 'confirmed'])
const maxBodyBytes = 32_768

/** Session owner action for one reviewed API text. Public API keys cannot
 * create approval or consent, and this action never dispatches a message. */
export async function POST(request: Request) {
  try {
    const ctx = await requireRole('owner')
    if (!isOutboundPolicyReviewEnabled()) return fail('outbound_api_approval_disabled', 403)
    if (request.headers.get('sec-fetch-site') === 'cross-site' ||
        request.headers.get('origin') !== new URL(request.url).origin) return fail('forbidden_origin', 403)
    if (request.headers.get('content-type')?.split(';')[0] !== 'application/json' ||
        Number(request.headers.get('content-length') ?? 0) > maxBodyBytes) return fail('invalid_request', 400)
    const rate = checkRateLimit('reviewed-api-approval:' + ctx.accountId + ':' + ctx.userId, RATE_LIMITS.adminAction)
    if (!rate.success) return rateLimitResponse(rate)
    const raw = await request.text()
    if (Buffer.byteLength(raw) > maxBodyBytes) return fail('invalid_request', 400)
    let body: unknown
    try { body = JSON.parse(raw) } catch { return fail('invalid_request', 400) }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return fail('invalid_request', 400)
    const { apiKeyId, conversationId, connectionId, to, text, attemptKey, confirmed } = body as Record<string, unknown>
    if (Object.keys(body).some(k => !fields.has(k)) ||
        !isId(apiKeyId) || !isId(conversationId) || !isId(connectionId) || confirmed !== true ||
        typeof to !== 'string' || !/^\+[1-9][0-9]{7,14}$/.test(to) ||
        typeof attemptKey !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(attemptKey) ||
        typeof text !== 'string' || !text.trim() || text.length > 4096) return fail('invalid_request', 400)
    const { data, error } = await supabaseAdmin().rpc('approve_reviewed_api_text_v1', {
      p_account_id: ctx.accountId,
      p_owner_id: ctx.userId,
      p_key_id: apiKeyId,
      p_conversation_id: conversationId,
      p_connection_id: connectionId,
      p_e164: to,
      p_client_attempt_key: attemptKey,
      p_payload_digest: reviewedOutboundPayloadDigest({ content: { kind: 'text', text } }),
    })
    if (error) return fail('outbound_api_approval_unavailable', 503)
    if (data?.approved !== true || typeof data.expiresAt !== 'string') return fail('outbound_api_approval_rejected', 409)
    return NextResponse.json({ approved: true, expiresAt: data.expiresAt }, { headers: noStore })
  } catch (error) { return toErrorResponse(error) }
}
