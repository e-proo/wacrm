import { describe, expect, it, vi } from 'vitest'
import { assertWhatsAppOutreachDispatchAllowed } from './outreach-dispatch-guard'

const context = {
  accountId: '10000000-0000-4000-8000-000000000001',
  contactId: '20000000-0000-4000-8000-000000000001',
  workCreatedAt: '2026-12-14T12:34:56.123456+00:00',
}

describe('WhatsApp outreach last-boundary contract', () => {
  it('passes exact account, contact and durable work timestamp to the approved guard', async () => {
    const rpc = vi.fn(async () => ({ data: true, error: null }))
    const provider = vi.fn()
    await assertWhatsAppOutreachDispatchAllowed({ rpc }, context).then(provider)
    expect(rpc).toHaveBeenCalledOnce()
    expect(rpc).toHaveBeenCalledWith('check_whatsapp_outreach_dispatch_v1', {
      p_account: context.accountId,
      p_contact: context.contactId,
      p_work_created_at: context.workCreatedAt,
    })
    expect(provider).toHaveBeenCalledOnce()
  })

  it('does not call the provider on a known permanent policy denial', async () => {
    const rpc = vi.fn(async () => ({ data: false, error: null }))
    const provider = vi.fn()
    await expect(assertWhatsAppOutreachDispatchAllowed({ rpc }, context).then(provider))
      .rejects.toMatchObject({ code: 'OUTREACH_SUPPRESSED_OR_OLD_WORK' })
    expect(provider).not.toHaveBeenCalled()
  })

  it.each([
    { data: true, error: { message: 'request failed' } },
    { data: 'true', error: null },
    { data: null, error: null },
    { data: { allowed: true }, error: null },
  ])('fails closed on an invalid or failed RPC response: %j', async (result) => {
    const rpc = vi.fn(async () => result)
    await expect(assertWhatsAppOutreachDispatchAllowed({ rpc }, context))
      .rejects.toMatchObject({ code: 'OUTREACH_GUARD_UNAVAILABLE' })
  })

  it('fails closed on transport failure without leaking its message', async () => {
    const rpc = vi.fn(async () => { throw new Error('internal service detail') })
    await expect(assertWhatsAppOutreachDispatchAllowed({ rpc }, context))
      .rejects.toMatchObject({ code: 'OUTREACH_GUARD_UNAVAILABLE', message: 'OUTREACH_GUARD_UNAVAILABLE' })
  })

  it.each([
    null,
    undefined,
    '2026-12-14T12:34:56',
    '2026-02-30T00:00:00Z',
    '2026-12-14T24:00:00Z',
    '2026-12-14T13:59:60Z',
    '2026-02-01T01:00:00.1234567Z',
  ])('rejects incomplete or invalid original time: %s', async (workCreatedAt) => {
    const rpc = vi.fn()
    await expect(assertWhatsAppOutreachDispatchAllowed({ rpc }, { ...context, workCreatedAt }))
      .rejects.toMatchObject({ code: 'OUTREACH_WORK_UNVERIFIED' })
    expect(rpc).not.toHaveBeenCalled()
  })

  it('rejects missing durable contact identity before any RPC', async () => {
    const rpc = vi.fn()
    await expect(assertWhatsAppOutreachDispatchAllowed({ rpc }, { ...context, contactId: '' }))
      .rejects.toMatchObject({ code: 'OUTREACH_WORK_UNVERIFIED' })
    expect(rpc).not.toHaveBeenCalled()
  })
})
