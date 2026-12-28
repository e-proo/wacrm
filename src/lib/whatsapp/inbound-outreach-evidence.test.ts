import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { captureVerifiedOutreachInbound } from './inbound-outreach-evidence'
import type { NormalizedInboundMessage } from './inbound-normalization'

const time = '1796110000'
const message: NormalizedInboundMessage = {
  id: 'native', provider: 'meta_cloud', connectionId: 'connection', providerMessageId: 'native',
  providerMessageIdentityKind: 'native', timestamp: time, originalInboundTimestamp: time,
  from: '12345678901', type: 'text', text: { body: 'private message' },
}
const input = { accountId: 'account', conversationId: 'conversation', messageId: 'message', message, verifiedSignedMeta: true }
const dbWith = () => {
  const rpc = vi.fn().mockResolvedValue({ data: true, error: null })
  return { rpc, db: { rpc } as unknown as SupabaseClient }
}
afterEach(() => vi.unstubAllEnvs())

describe('captureVerifiedOutreachInbound', () => {
  it('does nothing until explicitly enabled independently of its consumer', async () => {
    vi.stubEnv('WACRM_SOF115_CAPTURE_VERIFIED_INBOUND', undefined)
    const { db, rpc } = dbWith()
    expect(await captureVerifiedOutreachInbound(db, input)).toBe(false)
    expect(rpc).not.toHaveBeenCalled()
  })

  it('writes authenticated Meta proof without storing phone or content', async () => {
    vi.stubEnv('WACRM_SOF115_CAPTURE_VERIFIED_INBOUND', 'true')
    const { db, rpc } = dbWith()
    expect(await captureVerifiedOutreachInbound(db, input)).toBe(true)
    expect(rpc).toHaveBeenCalledWith('sof115_capture_verified_outreach_inbound', {
      p_account: 'account', p_conversation: 'conversation', p_message: 'message', p_provider: 'meta_cloud',
      p_connection: 'connection', p_native: 'native', p_at: new Date(Number(time) * 1000).toISOString(),
      p_original_event: null,
    })
  })

  it('requires the original signed OpenWA event and a confirmed evidence RPC', async () => {
    vi.stubEnv('WACRM_SOF115_CAPTURE_VERIFIED_INBOUND', 'true')
    const { db, rpc } = dbWith()
    const open = { ...input, verifiedSignedMeta: false, message: { ...message, provider: 'openwa' as const, providerEventId: 'event' } }
    const receipt = { eventId: 'event', token: 'token', sessionId: 'session', instanceId: null }
    expect(await captureVerifiedOutreachInbound(db, open)).toBe(false)
    expect(await captureVerifiedOutreachInbound(db, { ...open, canonicalReceipt: { ...receipt, eventId: 'wrong' } })).toBe(false)
    expect(rpc).not.toHaveBeenCalled()
    rpc.mockResolvedValueOnce({ data: false, error: null }).mockRejectedValueOnce(new Error('fault'))
    expect(await captureVerifiedOutreachInbound(db, { ...open, canonicalReceipt: receipt })).toBe(false)
    expect(await captureVerifiedOutreachInbound(db, { ...open, canonicalReceipt: receipt })).toBe(false)
    expect(await captureVerifiedOutreachInbound(db, { ...open, canonicalReceipt: receipt })).toBe(true)
    expect(rpc).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({ p_original_event: 'event' }))
  })

  it('does not turn display-time fallback, reaction, unsigned Meta or event-only identity into proof', async () => {
    vi.stubEnv('WACRM_SOF115_CAPTURE_VERIFIED_INBOUND', 'true')
    const { db, rpc } = dbWith()
    for (const changes of [
      { originalInboundTimestamp: undefined }, { originalInboundTimestamp: '1796109999' },
      { type: 'reaction' }, { providerMessageIdentityKind: 'event_fallback' as const },
    ]) expect(await captureVerifiedOutreachInbound(db, { ...input, message: { ...message, ...changes } })).toBe(false)
    expect(await captureVerifiedOutreachInbound(db, { ...input, verifiedSignedMeta: false })).toBe(false)
    expect(rpc).not.toHaveBeenCalled()
  })
})
