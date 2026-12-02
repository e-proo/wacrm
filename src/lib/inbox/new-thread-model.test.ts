import { describe, expect, it } from 'vitest'
import { buildNewThreadPayload, newThreadErrorMessageKey } from './new-thread-model'

const channelId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const connectionId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const contactId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'

describe('New Conversation recipient model', () => {
  it('builds the exact existing-contact discriminated request', () => {
    expect(buildNewThreadPayload({ mode: 'contact', contactId, phone: '', name: '', channelId, connectionId }))
      .toEqual({ recipient: { type: 'contact', contactId }, channelId, connectionId })
  })
  it('builds an international phone request with an optional trimmed name', () => {
    expect(buildNewThreadPayload({ mode: 'phone', contactId: '', phone: '+967777123456', name: '  New customer  ', channelId, connectionId }))
      .toEqual({ recipient: { type: 'phone', phone: '+967777123456', name: 'New customer' }, channelId, connectionId })
  })
  it('does not submit ambiguous local digits or malformed scope', () => {
    expect(buildNewThreadPayload({ mode: 'phone', contactId: '', phone: '0777123456', name: '', channelId, connectionId })).toBeNull()
    expect(buildNewThreadPayload({ mode: 'phone', contactId: '', phone: '+967777123456', name: '', channelId: 'not-a-uuid', connectionId })).toBeNull()
  })
  it('rejects control characters and overlong contact names', () => {
    expect(buildNewThreadPayload({ mode: 'phone', contactId: '', phone: '+967777123456', name: 'bad\\nname', channelId, connectionId })).toBeNull()
    expect(buildNewThreadPayload({ mode: 'phone', contactId: '', phone: '+967777123456', name: 'x'.repeat(121), channelId, connectionId })).toBeNull()
  })
  it('maps API failures to safe localized message keys', () => {
    expect(newThreadErrorMessageKey('invalid_phone', 400)).toBe('actionNewThreadErrorInvalidPhone')
    expect(newThreadErrorMessageKey('membership_changed', 409)).toBe('actionNewThreadErrorMembershipChanged')
    expect(newThreadErrorMessageKey(undefined, 429)).toBe('actionNewThreadErrorRateLimited')
    expect(newThreadErrorMessageKey('secret provider response', 503)).toBe('actionNewThreadFailed')
  })
})
