import { createHash } from 'node:crypto'

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
const digest = /^[0-9a-f]{64}$/

export function isBoundedReviewText(text: unknown): text is string {
  return typeof text === 'string' && Boolean(text.trim()) && text.length <= 4096 && !/\p{Surrogate}|\u0000/u.test(text)
}

type BoundedTextReviewInput = {
  accountId: string
  taskId: string
  taskRevisionDigest: string
  connectionId: string
  contactId: string
  conversationId: string
  provider: 'openwa' | 'meta_cloud'
  policyDigest: string
  recipientConsentRevision: number
  recipientIdentityFingerprint: string
  /** Exact rendered payload. Do not trim or normalize it after review. */
  text: string
}

/**
 * Builds a preview fingerprint, not an approval or a transport permit.
 * No worker, reservation, or provider call belongs in this function.
 * Consume an approval only in an independently fenced DB transaction.
 */
export function boundedTextReviewFingerprint(input: BoundedTextReviewInput): string | null {
  const { accountId, taskId, taskRevisionDigest, connectionId, contactId, conversationId,
    provider, policyDigest, recipientConsentRevision, recipientIdentityFingerprint, text } = input
  if (![accountId, taskId, connectionId, contactId, conversationId].every(id => uuid.test(id)) ||
      !digest.test(taskRevisionDigest) || !digest.test(policyDigest) || !digest.test(recipientIdentityFingerprint) ||
      (provider !== 'openwa' && provider !== 'meta_cloud') ||
      !Number.isSafeInteger(recipientConsentRevision) || recipientConsentRevision < 1 ||
      !isBoundedReviewText(text)) {
    return null
  }
  const scope = [
    'wacrm:bounded-agent-task-text-preview:v1', accountId, taskId, taskRevisionDigest,
    provider, connectionId, contactId, conversationId, policyDigest, recipientConsentRevision, recipientIdentityFingerprint,
    1, // only the first attempt
    text,
  ]
  return createHash('sha256').update(JSON.stringify(scope), 'utf8').digest('hex')
}
