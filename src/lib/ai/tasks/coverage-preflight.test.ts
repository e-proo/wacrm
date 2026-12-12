import {beforeEach,describe,it,expect,vi} from 'vitest'
import type {SupabaseClient} from '@supabase/supabase-js'
const m=vi.hoisted(()=>({policy:vi.fn(),test:vi.fn(),mode:vi.fn(),owner:vi.fn(),pilot:vi.fn(),evidence:vi.fn()}))
vi.mock('@/lib/ai/runtime/runtime-policy',()=>({loadAccountRuntimePolicy:m.policy}))
vi.mock('@/lib/whatsapp/transport/guardrails',()=>({isOpenWATestProject:m.test}))
vi.mock('@/lib/whatsapp/transport/openwa/operational-consent-gate',()=>({openWAOperationalGateMode:m.mode,assertOpenWAOperationalSendAllowed:m.owner}))
vi.mock('./test-openwa-task-admission',()=>({deferredTestOpenWATaskReason:m.pilot}))
vi.mock('./recipient-consent-evidence',()=>({inspectFrozenTaskRecipientConsent:m.evidence}))
import {inspectCoveragePreflight} from './coverage-preflight'
const account='account-a',input={coverageRequestId:'request-a',connectionId:'connection-a',contactIds:['contact-a','contact-b','foreign']}
const enabled={multiAgentEnabled:true,recoveryWorkerEnabled:true,nativeToolsEnabled:true,proposalToolsEnabled:true,outboundTaskDeliveryEnabled:true,killSwitch:false}
function fake(overrides:Record<string,unknown>={}){
  const rows:Record<string,unknown>={contacts:[{id:'contact-a',name:'A'},{id:'contact-b',name:'B'}],
    coverage_requests:{id:'request-a',status:'active',requester_contact_id:'contact-b'},
    ai_outreach_contact_controls:[{contact_id:'contact-a',state:'opted_out',suppressed_until:null}],
    whatsapp_connections:{id:'connection-a',provider:'meta_cloud',status:'ready',archived_at:null},
    ...overrides}
  const filters:Record<string,Record<string,unknown>>={}
  const from=vi.fn((table:string)=>{
    filters[table]={}
    return {select(){return this},eq(k:string,v:unknown){filters[table][k]=v;return this},in(k:string,v:unknown){filters[table][k]=v;return this},
      limit:async()=>({data:rows[table],error:null}),maybeSingle:async()=>({data:rows[table],error:null})}
  })
  return {db:{from} as unknown as SupabaseClient,filters,from}
}
beforeEach(()=>{vi.resetAllMocks();m.policy.mockResolvedValue(enabled);m.test.mockReturnValue(true);m.mode.mockReturnValue('enforce_test');m.pilot.mockResolvedValue('pilot_recipient_not_approved')})
describe('read-only task preflight service',()=>{
  it('keeps all targets, masks foreign contact and scopes each base query',async()=>{
    const {db,filters}=fake();const result=await inspectCoveragePreflight(db,account,input)
    expect(result.route).toBe('meta')
    expect(result.recipients.map(r=>[r.contactId,r.selection,r.suppression,r.name])).toEqual([
      ['contact-a','present','active','A'],['contact-b','requester','none_observed','B'],['foreign','missing','unknown',null]])
    expect(Object.values(filters).every(f=>f.account_id===account)).toBe(true)
    expect(filters.ai_outreach_contact_controls).toMatchObject({channel:'whatsapp',contact_id:input.contactIds})
    expect(m.policy).toHaveBeenCalledWith(db,account)
    expect(m.owner).not.toHaveBeenCalled();expect(m.pilot).not.toHaveBeenCalled()
  })
  it('does not treat latest inbound as a resolved connection or consent',async()=>{
    const {db,from}=fake();const result=await inspectCoveragePreflight(db,account,{...input,connectionId:null})
    expect(result.route).toBe('latest_unresolved');expect(from).not.toHaveBeenCalledWith('whatsapp_connections')
    expect(result.recipients.every(r=>r.evidence==='not_checked')).toBe(true)
  })
  it('reuses the Pilot cohort and W07 checks for scoped TEST OpenWA',async()=>{
    const {db}=fake({whatsapp_connections:{id:'connection-a',provider:'openwa',status:'ready',archived_at:null,session_id:'session'},whatsapp_connection_guardrails:{pilot_enabled:true}})
    const result=await inspectCoveragePreflight(db,account,{...input,contactIds:['contact-a']})
    expect(m.owner).toHaveBeenCalledWith(db,account,'connection-a')
    expect(m.pilot).toHaveBeenCalledWith({db,accountId:account,connectionId:'connection-a',contactIds:['contact-a']})
    expect(result.pilot).toBe('on');expect(result.pilotReview).toBe('deferred');expect(result.ownerReview).toBe('no_denial_observed')
    expect(result.recipients[0].suppression).toBe('active')
  })
})
