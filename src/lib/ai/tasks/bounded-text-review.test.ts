import { describe, expect, it } from 'vitest'
import { boundedTextReviewFingerprint } from './bounded-text-review'

const sample = {
  accountId: '00000000-0000-0000-0000-000000000001',
  taskId: '00000000-0000-0000-0000-000000000002',
  connectionId: '00000000-0000-0000-0000-000000000003',
  contactId: '00000000-0000-0000-0000-000000000004',
  conversationId: '00000000-0000-0000-0000-000000000005',
  provider: 'openwa' as const,
  recipientConsentRevision: 1,
  taskRevisionDigest: 'a'.repeat(64),
  policyDigest: 'b'.repeat(64),
  recipientIdentityFingerprint: 'e'.repeat(64),
  text: 'نص تجريبي',
}
const otherId = '00000000-0000-0000-0000-000000000099'

describe('one-task exact text review preview (non-authorizing)', () => {
  it('is stable and returns a digest only, not raw evidence or an approval', () => {
    const fp = boundedTextReviewFingerprint(sample)
    expect(fp).toMatch(/^[0-9a-f]{64}$/)
    expect(boundedTextReviewFingerprint({ ...sample })).toBe(fp)
  })

  it.each([
    { accountId: otherId }, { taskId: otherId }, { connectionId: otherId },
    { contactId: otherId }, { conversationId: otherId }, { provider: 'meta_cloud' as const },
    { recipientConsentRevision: 2 }, { taskRevisionDigest: 'c'.repeat(64) },
    { policyDigest: 'c'.repeat(64) }, { recipientIdentityFingerprint: 'f'.repeat(64) }, { text: sample.text + ' ' },
    { text: 'نص تجريبي جديد' },
  ])('does not reuse a digest when scope changes: %j', (patch) => {
    const next = boundedTextReviewFingerprint({ ...sample, ...patch })
    expect(next).toMatch(/^[0-9a-f]{64}$/)
    expect(next).not.toBe(boundedTextReviewFingerprint(sample))
  })

  it.each([
    { text: ' ' }, { text: 'a'.repeat(4097) }, { text: String.fromCharCode(0xd800) },
    { text: String.fromCharCode(0) }, { contactId: 'unverified' },
    { recipientConsentRevision: 0 }, { taskRevisionDigest: 'z'.repeat(64) },
  ])('rejects incomplete scope: %j', (patch) => {
    expect(boundedTextReviewFingerprint({ ...sample, ...patch })).toBeNull()
  })
})
