import { createHash } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { isBoundedReviewText } from './bounded-text-review'
import { normalTestExecutionEnabled } from './normal-test-execution'
import { resolveFrozenTaskConsentScope, type FrozenTaskRecipient } from './recipient-consent-evidence'
import { OpenWAPreDispatchDenied } from '@/lib/whatsapp/transport/openwa/pre-dispatch-denied'
import type { OpenWAFinalTextPayload } from '@/lib/whatsapp/transport/types'

type FrozenReview = FrozenTaskRecipient & {
  runId: string
  reservationId: string
  workerId: string
  previewDigest: string
  idempotencyKey: string
}

const knownUnsent = new Set([
  'bounded_text_review_required', 'bounded_text_review_mismatch_or_used',
  'normal_test_stage_invalid', 'normal_test_policy_not_enabled', 'normal_test_session_restricted',
  'normal_test_account_restricted', 'recipient_consent_required', 'recipient_consent_expired',
  'recipient_consent_revoked', 'recipient_identity_unverified', 'recipient_consent_unavailable', 'suppressed',
  'w07_owner_consent_required', 'w07_policy_not_current', 'w07_session_not_enabled',
  'w07_session_not_ready', 'account_outbound_disabled',
])

const deny = (reason: string): never => { throw new OpenWAPreDispatchDenied(reason, reason) }

/** Code-only candidate for the bounded path; not registered with a worker or
 * admitted by the all-path review guard. It cannot select or claim a task. */
export function createBoundedReviewedTextFence(db: SupabaseClient, input: FrozenReview) {
  const scope = Object.freeze({ ...input })
  let attempted = false
  return async (wire?: OpenWAFinalTextPayload): Promise<void> => {
    if (!normalTestExecutionEnabled()) return deny('normal_test_policy_not_enabled')
    if (!wire?.recipient || wire.accountId !== scope.accountId || wire.connectionId !== scope.connectionId ||
        wire.idempotencyKey !== scope.idempotencyKey || !wire.idempotencyKey ||
        wire.replyToProviderMessageId != null || !isBoundedReviewText(wire.text) || !/^[0-9a-f]{64}$/.test(scope.previewDigest)) {
      return deny('bounded_text_review_required')
    }
    if (attempted) throw new Error('bounded_text_dispatch_state_unconfirmed')
    attempted = true
    // Hash synchronously before lookups; no trimming or re-rendering.
    const wireDigest = createHash('sha256').update(wire.text, 'utf8').digest('hex')
    const identity = await resolveFrozenTaskConsentScope(db, { ...scope, actualRecipient: wire.recipient })
    if (typeof identity === 'string') return deny(identity)
    const { data, error } = await db.rpc('begin_bounded_reviewed_task_text_dispatch_v1', {
      ...identity, p_run: scope.runId, p_reservation: scope.reservationId,
      p_worker: scope.workerId, p_conversation: scope.conversationId,
      p_preview_digest: scope.previewDigest, p_wire_digest: wireDigest,
    })
    if (!error && data === 'normal_test_dispatch_started') return
    if (!error && typeof data === 'string' && knownUnsent.has(data)) return deny(data)
    // No retry or fallback when the atomic transaction outcome is unknown.
    throw new Error('bounded_text_dispatch_state_unconfirmed')
  }
}
