import { supabaseAdmin } from './admin-client'
import { isOutboundPolicyReviewEnabled, reviewedOutboundPayloadDigest } from '@/lib/whatsapp/outbound-policy-review-mode'
import { sendMessageToConversation } from '@/lib/whatsapp/send-message'
import { OpenWAPreDispatchDenied } from '@/lib/whatsapp/transport/openwa/pre-dispatch-denied'

type ResumeResult = 'sent' | 'automation_outbound_not_approved' | 'automation_outbound_reconciliation_required'
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const isUuid = (id: unknown): id is string => typeof id === 'string' && uuid.test(id)
const refusal = 'automation_outbound_not_approved' as const

export async function resumeReviewedAutomationText(
  accountId: string,
  ownerId: string,
  logId: string,
): Promise<ResumeResult> {
  if (!isOutboundPolicyReviewEnabled() || ![accountId, ownerId, logId].every(isUuid)) return refusal

  const db = supabaseAdmin()
  let authority
  try {
    authority = await db.rpc('load_reviewed_automation_text_resume_v1', {
      p_account_id: accountId, p_owner_id: ownerId, p_log_id: logId,
    })
  } catch {
    return refusal
  }
  const row: unknown = authority.data
  if (authority.error || !row || typeof row !== 'object' || Array.isArray(row)) return refusal
  const { approvalId, contactId, conversationId, connectionId, stepId, text, payloadDigest } = row as Record<string, unknown>
  if (!isUuid(approvalId) || !isUuid(contactId) || !isUuid(conversationId) ||
      !isUuid(connectionId) || !isUuid(stepId) || typeof text !== 'string' || !text.trim() || text.length > 4096 ||
      payloadDigest !== reviewedOutboundPayloadDigest({ content: { kind: 'text', text } })) return refusal

  // Never derive text from a new trigger, append steps, or touch the old queue.
  // The shared final boundary atomically consumes the exact persisted grant.
  const attemptKey = 'automation:' + logId + ':' + stepId
  try {
    const result = await sendMessageToConversation(db, accountId, {
      conversationId, connectionId, expectedContactId: contactId, messageType: 'text',
      contentText: text, idempotencyKey: attemptKey, engineIdempotencyKey: attemptKey,
      workload: 'automation', senderType: 'bot', pauseActiveFlows: false, preservePreDispatchError: true,
      reviewedOutbound: { path: 'automation', approvalId },
    })
    if (!result.whatsappMessageId || !isUuid(result.messageId)) return 'automation_outbound_reconciliation_required'
    const outcome = await db.rpc('finish_reviewed_automation_text_resume_v1', {
      p_account_id: accountId, p_owner_id: ownerId, p_log_id: logId,
      p_approval_id: approvalId, p_message_id: result.messageId,
    })
    return !outcome.error && outcome.data === true ? 'sent' : 'automation_outbound_reconciliation_required'
  } catch (error) {
    return error instanceof OpenWAPreDispatchDenied ? refusal : 'automation_outbound_reconciliation_required'
  }
}
