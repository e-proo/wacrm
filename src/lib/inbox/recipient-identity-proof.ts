import { createHmac } from 'node:crypto'

export const INBOX_RECIPIENT_PROOF_FINGERPRINT_KEY_VERSION = 1

/**
 * Derive a domain-separated HMAC subkey from the server-only AES master key.
 * The phone itself is never persisted; changing ENCRYPTION_KEY invalidates
 * outstanding proofs, which are already capped at 24 hours.
 */
export function inboxRecipientPhoneFingerprint(accountId: string, contactId: string, phone: string): string {
  const root = process.env.ENCRYPTION_KEY
  if (!root || !/^[0-9a-f]{64}$/i.test(root)) {
    throw new Error('Inbox recipient proof fingerprint key is not configured')
  }
  if (!accountId || !contactId || !/^[1-9][0-9]{6,14}$/.test(phone)) {
    throw new Error('Inbox recipient proof fingerprint input is invalid')
  }
  const master = Buffer.from(root, 'hex')
  const derived = createHmac('sha256', master)
    .update('wacrm:inbox-recipient-identity-proof:fingerprint-key:v1')
    .digest()
  return createHmac('sha256', derived)
    .update(accountId + '\0' + contactId + '\0' + phone)
    .digest('hex')
}
