import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  agentTaskRecipientConsentFingerprint as fingerprint,
  type AgentTaskRecipientConsentScope,
} from './recipient-consent-fingerprint'

const id = (n: number) => '00000000-0000-4000-8000-' + n.toString().padStart(12, '0')
const scope: AgentTaskRecipientConsentScope = {
  accountId: id(1), contactId: id(2), connectionId: id(3),
  channelId: id(4), membershipId: id(5),
  sessionSnapshot: 'session-a', instanceSnapshot: null,
  phone: '12025550101', recipient: '12025550101@c.us',
}

beforeEach(() => vi.stubEnv('ENCRYPTION_KEY', 'ab'.repeat(32)))
afterEach(() => vi.unstubAllEnvs())

describe('independent Agent Task recipient consent fingerprint', () => {
  it('binds exact identity and normalizes only the matching cold phone', () => {
    expect(fingerprint(scope)).toMatch(/^[a-f0-9]{64}$/)
    expect(fingerprint({ ...scope, recipient: scope.phone })).toBe(fingerprint(scope))
    expect(fingerprint({ ...scope, recipient: '123456789@lid' })).not.toBe(fingerprint(scope))
  })

  it.each([
    { accountId: id(6) }, { contactId: id(6) }, { connectionId: id(6) },
    { channelId: id(6) }, { membershipId: id(6) },
    { sessionSnapshot: 'session-b' }, { instanceSnapshot: 'instance-b' },
    { phone: '12025550102', recipient: '12025550102@c.us' },
  ])('invalidates consent when scope changes: %j', patch => {
    expect(fingerprint({ ...scope, ...patch })).not.toBe(fingerprint(scope))
  })

  it.each([
    { recipient: '12025550102@c.us' },
    { recipient: '12025550102' },
    { recipient: '12025550101@g.us' },
    { recipient: '12025550101@lid.extra' },
    { phone: '+12025550101' },
    { accountId: '' },
    { membershipId: 'not-a-uuid' },
    { sessionSnapshot: '' },
    { instanceSnapshot: '' },
  ])('rejects invalid or conflicting identity: %j', patch => {
    expect(() => fingerprint({ ...scope, ...patch })).toThrow()
  })

  it('invalidates outstanding evidence after key rotation and fails closed without key', () => {
    const previous = fingerprint(scope)
    vi.stubEnv('ENCRYPTION_KEY', 'cd'.repeat(32))
    expect(fingerprint(scope)).not.toBe(previous)
    vi.stubEnv('ENCRYPTION_KEY', '')
    expect(() => fingerprint(scope)).toThrow('Consent fingerprint key is not configured')
  })
})
