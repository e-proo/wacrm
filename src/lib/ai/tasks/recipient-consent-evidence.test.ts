import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { inspectFrozenTaskRecipientConsent } from './recipient-consent-evidence'

const stubs = vi.hoisted(() => ({ testProject:vi.fn(), resolve:vi.fn() }))
vi.mock('@/lib/whatsapp/transport/guardrails', () => ({ isOpenWATestProject:stubs.testProject }))
vi.mock('@/lib/whatsapp/transport/openwa/recipient', () => ({ resolveOpenWAConversationRecipient:stubs.resolve }))

const id = (n:number) => '00000000-0000-4000-8000-'+String(n).padStart(12,'0')
const input = {accountId:id(1),contactId:id(2),conversationId:id(3),connectionId:id(4)}
const member = {id:id(5),channel_id:id(6),session_snapshot:'session',instance_snapshot:null}
const threadId = id(7)
const phone = '12025550101'
function fake(overrides:Record<string,unknown> = {}, result:unknown = 'recipient_consent_evidence_current') {
  const rows:Record<string,unknown> = {
    conversations:{id:input.conversationId,contact_id:input.contactId},
    contacts:{id:input.contactId,phone_normalized:phone},
    whatsapp_channel_memberships:member,inbox_threads:{id:threadId},...overrides,
  }
  const filters:Record<string,Record<string,unknown>> = {}
  const rpc = vi.fn(async () => ({data:result,error:null}))
  const from = vi.fn((table:string) => {
    filters[table] = {}
    return {
      select() {return this},
      eq(key:string,value:unknown) {filters[table][key]=value;return this},
      is(key:string,value:unknown) {filters[table][key]=value;return this},
      maybeSingle:async () => ({data:rows[table],error:null}),
    }
  })
  return {db:{from,rpc} as unknown as SupabaseClient,from,rpc,filters}
}
beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('ENCRYPTION_KEY','ab'.repeat(32))
  stubs.testProject.mockReturnValue(true)
  stubs.resolve.mockResolvedValue(phone+'@c.us')
})
afterEach(() => vi.unstubAllEnvs())

describe('SOF-103 frozen recipient evidence adapter (no authorization)', () => {
  it('reuses current scoped Inbox identity and only transmits the fingerprint to SQL',async () => {
    const {db,rpc,filters} = fake()
    expect(await inspectFrozenTaskRecipientConsent(db,input)).toBe('recipient_consent_evidence_current')
    expect(filters.conversations).toEqual({account_id:input.accountId,id:input.conversationId,contact_id:input.contactId})
    expect(filters.whatsapp_channel_memberships).toEqual({account_id:input.accountId,provider:'openwa',connection_id:input.connectionId,valid_until:null})
    expect(filters.inbox_threads).toEqual({account_id:input.accountId,conversation_id:input.conversationId,channel_id:member.channel_id})
    expect(stubs.resolve).toHaveBeenCalledWith(db,{accountId:input.accountId,conversationId:input.conversationId,connectionId:input.connectionId,
      fallbackPhone:phone,channelId:member.channel_id,membershipId:member.id,threadId})
    expect(rpc).toHaveBeenCalledWith('inspect_agent_task_recipient_consent',{
      p_account:input.accountId,p_contact:input.contactId,p_connection:input.connectionId,p_channel:member.channel_id,
      p_membership:member.id,p_identity_fingerprint:expect.stringMatching(/^\\x[a-f0-9]{64}$/),
    })
    expect(JSON.stringify(rpc.mock.calls)).not.toContain(phone)
  })
  it.each(['recipient_consent_required','recipient_consent_revoked','recipient_consent_expired'])('preserves %s',async reason => {
    expect(await inspectFrozenTaskRecipientConsent(fake({},reason).db,input)).toBe(reason)
  })
  it.each(['conversations','contacts','whatsapp_channel_memberships','inbox_threads'])('fails closed for absent %s',async table => {
    const {db,rpc}=fake({[table]:null})
    expect(await inspectFrozenTaskRecipientConsent(db,input)).toBe('recipient_identity_unverified')
    expect(rpc).not.toHaveBeenCalled()
  })
  it('rejects unknown response and never assumes consent on read failures',async () => {
    expect(await inspectFrozenTaskRecipientConsent(fake({},true).db,input)).toBe('recipient_consent_unavailable')
    stubs.resolve.mockRejectedValueOnce(new Error('unavailable'))
    expect(await inspectFrozenTaskRecipientConsent(fake().db,input)).toBe('recipient_consent_unavailable')
  })
  it('never reads evidence on non-TEST',async () => {
    const {db,from}=fake()
    stubs.testProject.mockReturnValue(false)
    expect(await inspectFrozenTaskRecipientConsent(db,input)).toBe('normal_test_policy_not_enabled')
    expect(from).not.toHaveBeenCalled()
  })
})
