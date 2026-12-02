export type NewThreadMode = 'contact' | 'phone'
export type NewThreadResolution = 'created' | 'reused'
export type NewThreadErrorKey =
  | 'actionNewThreadErrorInvalidPhone'
  | 'actionNewThreadErrorInvalidRecipient'
  | 'actionNewThreadErrorContactNotFound'
  | 'actionNewThreadErrorChannelInactive'
  | 'actionNewThreadErrorConnectionNotReady'
  | 'actionNewThreadErrorMembershipChanged'
  | 'actionNewThreadErrorContactConflict'
  | 'actionNewThreadErrorForbidden'
  | 'actionNewThreadErrorRateLimited'
  | 'actionNewThreadErrorProviderMismatch'
  | 'actionNewThreadFailed'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const E164 = /^\\+[1-9][0-9]{6,14}$/

export type NewThreadRequestPayload = {
  recipient: { type: 'contact'; contactId: string } | { type: 'phone'; phone: string; name?: string }
  channelId: string
  connectionId: string
}

export function buildNewThreadPayload(input: {
  mode: NewThreadMode
  contactId: string
  phone: string
  name: string
  channelId: string
  connectionId: string
}): NewThreadRequestPayload | null {
  if (!UUID.test(input.channelId) || !UUID.test(input.connectionId)) return null
  if (input.mode === 'contact') {
    if (!UUID.test(input.contactId)) return null
    return { recipient: { type: 'contact', contactId: input.contactId }, channelId: input.channelId, connectionId: input.connectionId }
  }
  if (!E164.test(input.phone)) return null
  const name = input.name.trim()
  if (name.length > 120 || /[\\u0000-\\u001f\\u007f]/.test(name)) return null
  return { recipient: { type: 'phone', phone: input.phone, ...(name ? { name } : {}) }, channelId: input.channelId, connectionId: input.connectionId }
}

export function newThreadErrorMessageKey(code: unknown, status: number): NewThreadErrorKey {
  if (status === 429 || code === 'rate_limited') return 'actionNewThreadErrorRateLimited'
  switch (code) {
    case 'invalid_phone': return 'actionNewThreadErrorInvalidPhone'
    case 'invalid_recipient': return 'actionNewThreadErrorInvalidRecipient'
    case 'contact_not_found': return 'actionNewThreadErrorContactNotFound'
    case 'channel_not_active': return 'actionNewThreadErrorChannelInactive'
    case 'connection_not_ready': return 'actionNewThreadErrorConnectionNotReady'
    case 'membership_changed': return 'actionNewThreadErrorMembershipChanged'
    case 'contact_conflict': return 'actionNewThreadErrorContactConflict'
    case 'forbidden':
    case 'unauthorized':
    case 'context_changed':
    case 'forbidden_origin': return 'actionNewThreadErrorForbidden'
    case 'provider_mismatch': return 'actionNewThreadErrorProviderMismatch'
    default: return 'actionNewThreadFailed'
  }
}
