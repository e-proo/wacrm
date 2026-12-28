import { createHmac } from 'node:crypto'

/**
 * SOF-103: immutable, domain-separated binding of recipient consent evidence
 * to the exact CRM contact and current OpenWA route. This is NOT consent,
 * proof of identity, or authorization to send. Call only with trusted,
 * server-resolved canonical identity, never raw HTTP input.
 *
 * Key rotation invalidates old fingerprints. No phone/JID is persisted by
 * this helper. The existing Inbox proof fingerprint domain remains unchanged.
 */
export const AGENT_TASK_CONSENT_FINGERPRINT_VERSION = 1

export interface AgentTaskRecipientConsentScope {
  accountId: string
  contactId: string
  connectionId: string
  channelId: string
  membershipId: string
  sessionSnapshot: string
  instanceSnapshot: string | null
  /** The normalized current CRM phone, not an inferred phone from a LID. */
  phone: string
  /** Exact native identity returned by the canonical scoped resolver. */
  recipient: string
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const phone = /^[1-9][0-9]{6,14}$/
const lid = /^[0-9]{5,20}@lid$/

function canonicalUuid(value: string): string {
  if (typeof value !== 'string' || !uuid.test(value)) {
    throw new Error('Invalid consent scope')
  }
  return value.toLowerCase()
}

function validSnapshot(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 512 &&
    value.trim() === value && !/[\u0000-\u001f\u007f]/.test(value)
}

export function agentTaskRecipientConsentFingerprint(
  scope: AgentTaskRecipientConsentScope,
): string {
  const root = process.env.ENCRYPTION_KEY
  if (!root || !/^[0-9a-f]{64}$/i.test(root)) {
    throw new Error('Consent fingerprint key is not configured')
  }
  if (!validSnapshot(scope.sessionSnapshot) ||
      (scope.instanceSnapshot !== null && !validSnapshot(scope.instanceSnapshot)) ||
      typeof scope.phone !== 'string' || !phone.test(scope.phone) ||
      typeof scope.recipient !== 'string') {
    throw new Error('Invalid consent identity')
  }
  // The existing cold-phone resolver returns a bare normalized phone.
  // Normalize only that exact phone to c.us; a LID is never converted to phone.
  const recipient = scope.recipient === scope.phone
    ? scope.phone + '@c.us'
    : scope.recipient
  if (recipient !== scope.phone + '@c.us' && !lid.test(recipient)) {
    throw new Error('Invalid consent identity')
  }
  const bound = JSON.stringify([
    'openwa', 'agent', 'agent_task_explicit',
    canonicalUuid(scope.accountId), canonicalUuid(scope.contactId),
    canonicalUuid(scope.connectionId), canonicalUuid(scope.channelId),
    canonicalUuid(scope.membershipId), scope.sessionSnapshot,
    scope.instanceSnapshot, scope.phone, recipient,
  ])
  const key = createHmac('sha256', Buffer.from(root, 'hex'))
    .update('wacrm:agent-task-recipient-consent:fingerprint-key:v1')
    .digest()
  return createHmac('sha256', key).update(bound).digest('hex')
}
