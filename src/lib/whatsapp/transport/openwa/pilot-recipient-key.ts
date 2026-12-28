import { createHash } from 'node:crypto'

/**
 * Pilot admission uses one canonical provider-native identity. Never convert
 * a verified @lid chat into a phone number or treat alternate JID spellings
 * as separate allowlist entries.
 */
export function canonicalOpenWAPilotRecipient(value: string): string | null {
  if (/^[1-9][0-9]{6,14}$/.test(value)) return `${value}@c.us`
  if (/^[0-9]{5,20}@(c\.us|lid)$/.test(value)) return value
  return null
}

/** Opaque, scoped admission identity; no phone number/JID enters the pilot ledger. */
export function openWAPilotRecipientHash(accountId: string, connectionId: string, recipient: string): string | null {
  const canonical = canonicalOpenWAPilotRecipient(recipient)
  if (!canonical) return null
  return createHash('sha256').update(`openwa-pilot:v1:${accountId}:${connectionId}:${canonical}`).digest('hex')
}
