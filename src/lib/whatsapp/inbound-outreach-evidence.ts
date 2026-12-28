import type { SupabaseClient } from '@supabase/supabase-js'
import type { CanonicalReceipt } from '@/lib/inbox/canonical-ingress'
import type { NormalizedInboundMessage } from './inbound-normalization'

/** Never let an uninstalled review-only candidate change existing inbox behavior. */
export function outreachIngressEvidenceEnabled(): boolean {
  return process.env.WACRM_SOF115_CAPTURE_VERIFIED_INBOUND === 'true'
}

type Input = {
  accountId: string
  conversationId: string
  messageId: string
  message: NormalizedInboundMessage
  verifiedSignedMeta: boolean
  canonicalReceipt?: CanonicalReceipt
}

/** The DB rechecks admitted current ingress and persisted source scope. No message
 * text or recipient phone crosses this call, and failure cannot grant eligibility. */
export async function captureVerifiedOutreachInbound(db: SupabaseClient, input: Input): Promise<boolean> {
  const { accountId, conversationId, messageId, message, canonicalReceipt } = input
  const original = message.originalInboundTimestamp
  if (!outreachIngressEvidenceEnabled() || !original || !/^\d{10}$/.test(original) ||
      original !== message.timestamp || message.providerMessageIdentityKind !== 'native' ||
      message.type === 'reaction') return false
  if (message.provider === 'meta_cloud' ? !input.verifiedSignedMeta :
    !canonicalReceipt || canonicalReceipt.eventId !== message.providerEventId) return false
  try {
    const { data, error } = await db.rpc('sof115_capture_verified_outreach_inbound', {
      p_account: accountId,
      p_conversation: conversationId,
      p_message: messageId,
      p_provider: message.provider,
      p_connection: message.connectionId,
      p_native: message.providerMessageId,
      p_at: new Date(Number(original) * 1000).toISOString(),
      p_original_event: message.provider === 'openwa' ? canonicalReceipt?.eventId ?? null : null,
    })
    return !error && data === true
  } catch {
    return false
  }
}
