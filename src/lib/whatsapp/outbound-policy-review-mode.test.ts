import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WhatsAppTransportSendRequest } from './transport/types'
import { assertOutboundPolicyReviewProviderScope, bindReviewedManualOutboundFence, isOutboundPolicyReviewEnabled } from './outbound-policy-review-mode'

const request: WhatsAppTransportSendRequest = {
  accountId: 'account', connectionId: 'connection', recipient: 'recipient',
  workload: 'manual', idempotencyKey: 'durable-attempt', content: {kind: 'text', text: 'synthetic'},
}
beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://lsfrjqeqranzicjdupxt.supabase.co')
  vi.stubEnv('WACRM_TEST_SUPABASE_URLS', '')
  vi.stubEnv('WACRM_OUTBOUND_POLICY_REVIEW', 'true')
})
afterEach(() => vi.unstubAllEnvs())

describe('isolated deployment review binding', () => {
  it('does not change current behavior when not configured on a known TEST deployment', () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://not-test.example.test')
    expect(isOutboundPolicyReviewEnabled()).toBe(false)
    expect(() => assertOutboundPolicyReviewProviderScope('meta_cloud', request)).not.toThrow()
  })
  it('rejects unbound callbacks', () => {
    expect(() => assertOutboundPolicyReviewProviderScope('meta_cloud', {...request, beforeProviderDispatch: async () => {}}))
      .toThrow(expect.objectContaining({providerDispatchAttempted: false, denialReason: 'outbound_policy_review_unverified_route'}))
  })
  it('checks exact scope/content and executes the route verifier once per bound callback', async () => {
    const verify = vi.fn(async () => {})
    const callback = bindReviewedManualOutboundFence('meta_cloud', request, verify)
    expect(() => assertOutboundPolicyReviewProviderScope('meta_cloud', {...request, beforeProviderDispatch:callback})).not.toThrow()
    for (const change of [
      { accountId:'other' }, {connectionId:'other'}, {recipient:'other'}, {idempotencyKey:'another'},
      {workload:'agent'} as const, {content:{kind:'text',text:'changed'}} as const,
    ]) {
      expect(() => assertOutboundPolicyReviewProviderScope('meta_cloud', {...request,...change,beforeProviderDispatch:callback})).toThrow()
    }
    await callback()
    await expect(callback()).rejects.toMatchObject({ providerDispatchAttempted:false })
    expect(verify).toHaveBeenCalledTimes(1)
  })
})
