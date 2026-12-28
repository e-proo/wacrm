import { createHash } from 'node:crypto'
import { NextResponse } from 'next/server'
import { ForbiddenError, UnauthorizedError, requireRole } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import { boundedTextReviewFingerprint, isBoundedReviewText } from '@/lib/ai/tasks/bounded-text-review'
import { resolveFrozenTaskConsentScope } from '@/lib/ai/tasks/recipient-consent-evidence'
import { parseExplicitCoverageContactIds } from '@/lib/services/coverage/selected-targets'
import { isOpenWATestProject } from '@/lib/whatsapp/transport/openwa/environment'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'

export const runtime = 'nodejs'
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const digest = /^[0-9a-f]{64}$/
type Context = { params: Promise<{ taskId: string }> }
const reply = (body: Record<string, unknown>, status: number) => NextResponse.json({
  ...body, sendAuthorized: false,
}, { status, headers: { 'Cache-Control': 'private, no-store', Vary: 'Cookie' } })

/** Previews and explicitly confirms exact TEST text; neither operation dispatches. */
export async function POST(request: Request, context: Context) {
  try {
    const actor = await requireRole('owner')
    if (actor.role !== 'owner') return reply({ code: 'owner_required' }, 403)
    if (!isOpenWATestProject()) return reply({ code: 'preview_unavailable' }, 403)
    if (request.headers.get('origin') !== new URL(request.url).origin ||
        request.headers.get('sec-fetch-site') === 'cross-site') return reply({ code: 'forbidden_origin' }, 403)
    const { taskId } = await context.params
    if (!uuid.test(taskId) ||
        request.headers.get('content-type')?.split(';')[0] !== 'application/json' ||
        Number(request.headers.get('content-length') ?? 0) > 25000) return reply({ code: 'invalid_request' }, 400)
    const rate = checkRateLimit('prepared-task-text:' + actor.accountId + ':' + actor.userId, RATE_LIMITS.adminAction)
    if (!rate.success) return rateLimitResponse(rate)

    let body: { conversationId: string; text: string; confirmFingerprint?: string }
    try {
      const raw = await request.text()
      if (raw.length > 25000) return reply({ code: 'invalid_request' }, 400)
      const value: unknown = JSON.parse(raw)
      if (!value || typeof value !== 'object' || Array.isArray(value) ||
          !['conversationId,text', 'confirmFingerprint,conversationId,text'].includes(Object.keys(value).sort().join(','))) return reply({ code: 'invalid_request' }, 400)
      const checked = value as Record<string, unknown>
      if (typeof checked.conversationId !== 'string' || !uuid.test(checked.conversationId) ||
          !isBoundedReviewText(checked.text)) return reply({ code: 'invalid_request' }, 400)
      if ('confirmFingerprint' in checked &&
          (typeof checked.confirmFingerprint !== 'string' || !digest.test(checked.confirmFingerprint))) {
        return reply({ code: 'invalid_request' }, 400)
      }
      body = { conversationId: checked.conversationId, text: checked.text,
        confirmFingerprint: checked.confirmFingerprint as string | undefined }
    } catch { return reply({ code: 'invalid_request' }, 400) }

    const db = supabaseAdmin()
    const preview = () => db.rpc('review_queued_agent_task_v1', {
      p_account: actor.accountId, p_actor: actor.userId, p_task: taskId, p_digest: null,
    })
    const initial = await preview()
    if (initial.error) return reply({ code: 'preview_unavailable' }, 503)
    if (initial.data?.code === 'owner_required') return reply({ code: 'owner_required' }, 403)
    if (initial.data?.code === 'task_not_found') return reply({ code: 'task_not_found' }, 404)
    if (typeof initial.data?.scopeDigest !== 'string' || !digest.test(initial.data.scopeDigest)) {
      return reply({ code: 'task_not_bounded' }, 409)
    }

    const [task, policy] = await Promise.all([
      db.from('ai_agent_tasks').select('target_policy').eq('account_id', actor.accountId).eq('id', taskId).maybeSingle(),
      db.from('whatsapp_openwa_policy_versions').select('digest').eq('is_current', true).maybeSingle(),
    ])
    if (task.error || policy.error) return reply({ code: 'preview_unavailable' }, 503)
    const connectionId = task.data?.target_policy?.whatsappConnectionId
    let contacts: readonly string[] | null
    try { contacts = parseExplicitCoverageContactIds(task.data?.target_policy ?? {}) }
    catch { return reply({ code: 'task_not_bounded' }, 409) }
    if (contacts?.length !== 1 || typeof connectionId !== 'string' || !uuid.test(connectionId)) {
      return reply({ code: 'task_not_bounded' }, 409)
    }
    if (typeof policy.data?.digest !== 'string' || !digest.test(policy.data.digest)) {
      return reply({ code: 'current_policy_unavailable' }, 409)
    }
    const evidence = await resolveFrozenTaskConsentScope(db, {
      accountId: actor.accountId, contactId: contacts[0], conversationId: body.conversationId, connectionId,
    })
    if (typeof evidence === 'string') return reply({ code: evidence }, 409)
    if (!/^\\x[0-9a-f]{64}$/.test(evidence.p_identity_fingerprint)) {
      return reply({ code: 'recipient_identity_unverified' }, 409)
    }
    const consent = await db.rpc('agent_task_recipient_consent_status', evidence)
    if (consent.error) return reply({ code: 'recipient_consent_unavailable' }, 503)
    if (consent.data?.reason !== 'recipient_consent_evidence_current' ||
        !Number.isSafeInteger(consent.data.revision) || consent.data.revision < 1) {
      return reply({ code: 'current_recipient_consent_required' }, 409)
    }

    const final = await preview()
    if (final.error) return reply({ code: 'preview_unavailable' }, 503)
    if (final.data?.scopeDigest !== initial.data.scopeDigest) return reply({ code: 'review_changed' }, 409)
    const fingerprint = boundedTextReviewFingerprint({
      accountId: actor.accountId, taskId, taskRevisionDigest: initial.data.scopeDigest,
      contactId: contacts[0], connectionId, conversationId: body.conversationId, provider: 'openwa',
      policyDigest: policy.data.digest, recipientConsentRevision: consent.data.revision,
      recipientIdentityFingerprint: evidence.p_identity_fingerprint.slice(2), text: body.text,
    })
    if (!fingerprint) return reply({ code: 'preview_unavailable' }, 503)
    if (body.confirmFingerprint && body.confirmFingerprint !== fingerprint) {
      return reply({ code: 'review_changed' }, 409)
    }
    // PostgreSQL btrim(text) strips ASCII space at both ends at reservation
    // time. Ask for explicit corrected text, never silently review different bytes.
    if (body.text.startsWith(' ') || body.text.endsWith(' ')) {
      return reply({ code: 'review_text_changes_on_reservation' }, 409)
    }
    if (!body.confirmFingerprint) return reply({ previewFingerprint: fingerprint }, 200)

    const confirmation = await db.rpc('record_bounded_task_text_review_v1', {
      ...evidence, p_actor: actor.userId, p_task: taskId, p_task_digest: initial.data.scopeDigest,
      p_preview_digest: fingerprint, p_text_digest: createHash('sha256').update(body.text, 'utf8').digest('hex'),
      p_conversation: body.conversationId, p_policy_digest: policy.data.digest,
      p_consent_revision: consent.data.revision,
    })
    if (confirmation.error) return reply({ code: 'confirmation_unavailable' }, 503)
    if (confirmation.data?.recorded === true && typeof confirmation.data.recordedAt === 'string' &&
        typeof confirmation.data.expiresAt === 'string') {
      return reply({ recorded: true, recordedAt: confirmation.data.recordedAt, expiresAt: confirmation.data.expiresAt }, 200)
    }
    const code = confirmation.data?.code
    if (['review_changed', 'review_expired', 'recipient_consent_changed', 'policy_changed'].includes(code)) {
      return reply({ code }, 409)
    }
    return reply({ code: 'confirmation_unavailable' }, 503)
  } catch (error) {
    if (error instanceof UnauthorizedError) return reply({ code: 'unauthorized' }, 401)
    if (error instanceof ForbiddenError) return reply({ code: 'owner_required' }, 403)
    return reply({ code: 'preview_unavailable' }, 503)
  }
}
