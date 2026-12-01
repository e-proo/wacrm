import { afterEach, describe, expect, it, vi } from 'vitest'
import { inboxRecipientPhoneFingerprint } from './recipient-identity-proof'

afterEach(() => vi.unstubAllEnvs())

describe('Inbox recipient phone fingerprint', () => {
  it('uses a stable, keyed and scope-separated HMAC fingerprint', () => {
    vi.stubEnv('ENCRYPTION_KEY', 'ab'.repeat(32))
    const first = inboxRecipientPhoneFingerprint('account-a', 'contact-a', '967700000001')
    expect(first).toMatch(/^[0-9a-f]{64}$/)
    expect(inboxRecipientPhoneFingerprint('account-a', 'contact-a', '967700000001')).toBe(first)
    expect(inboxRecipientPhoneFingerprint('account-b', 'contact-a', '967700000001')).not.toBe(first)
    expect(inboxRecipientPhoneFingerprint('account-a', 'contact-b', '967700000001')).not.toBe(first)
    expect(inboxRecipientPhoneFingerprint('account-a', 'contact-a', '967700000002')).not.toBe(first)
  })

  it('fails closed when the server encryption root is absent or malformed', () => {
    vi.stubEnv('ENCRYPTION_KEY', '')
    expect(() => inboxRecipientPhoneFingerprint('account-a', 'contact-a', '967700000001')).toThrow()
    vi.stubEnv('ENCRYPTION_KEY', 'not-a-key')
    expect(() => inboxRecipientPhoneFingerprint('account-a', 'contact-a', '967700000001')).toThrow()
  })
})
