import {beforeEach,afterEach,describe,it,expect,vi} from 'vitest'
const h=vi.hoisted(()=>({role:vi.fn(),test:vi.fn(),from:vi.fn(),rpc:vi.fn(),scope:vi.fn(),catalog:vi.fn(),rate:vi.fn()}))
vi.mock('@/lib/auth/account',()=>({requireRole:h.role,ForbiddenError:class ForbiddenError extends Error{},UnauthorizedError:class UnauthorizedError extends Error{}}))
vi.mock('@/lib/ai/admin-client',()=>({supabaseAdmin:()=>({from:h.from,rpc:h.rpc})}))
vi.mock('@/lib/whatsapp/transport/openwa/environment',()=>({isOpenWATestProject:h.test}))
vi.mock('@/lib/whatsapp/transport/openwa/approved-policy-catalog',()=>({getApprovedOpenWATerms:h.catalog}))
vi.mock('@/lib/ai/tasks/recipient-consent-evidence',()=>({resolveFrozenTaskConsentScope:h.scope}))
vi.mock('@/lib/rate-limit',()=>({checkRateLimit:h.rate,rateLimitResponse:()=>new Response(null,{status:429}),RATE_LIMITS:{adminAction:{limit:30,windowMs:60000}}}))
import {GET,POST} from './route'
const id=(n:number)=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0')
const accountId=id(1),userId=id(2),taskId=id(3),contactId=id(4),connectionId=id(5),targetId=id(6),conversationId=id(7),event=id(8)
const ctx={params:Promise.resolve({taskId})}
const url='http://localhost/api/agent-tasks/'+taskId+'/owner-scope'
const scope={p_account:accountId,p_contact:contactId,p_connection:connectionId,p_channel:id(9),p_membership:id(10),p_identity_fingerprint:'\\x'+'aa'.repeat(32)}
const rows:Record<string,unknown>={
 ai_agent_tasks:{id:taskId,status:'paused',task_type:'coverage.sourcing',task_type_version:2,trigger_type:'manual',channel:'whatsapp',max_targets:1,max_attempts_per_target:1,target_policy:{whatsappConnectionId:connectionId,selectedContactIds:[contactId]}},
 contacts:{id:contactId,name:'Synthetic',phone:'+12025550100'},
 whatsapp_connections:{id:connectionId,display_name:'Synthetic session',provider:'openwa',status:'ready',archived_at:null},
 ai_agent_task_targets:{id:targetId,conversation_id:conversationId,status:'in_progress',attempt_count:1},
 whatsapp_openwa_policy_versions:{version:'v1',digest:'a'.repeat(64)},
 whatsapp_openwa_consent_state:{status:'accepted',policy_version:'v1',policy_digest:'a'.repeat(64),accepted_event_id:event},
 whatsapp_openwa_activation_state:{status:'enabled',consent_event_id:event,revision:1},
 ai_runtime_policies:{task_worker_enabled:false,kill_switch:false},
 whatsapp_connection_guardrails:{pilot_enabled:false,manual_paused:false,circuit_open_until:null},
}
function get(){return new Request(url+'?contactId='+contactId)}
function post(token:string,patch:Record<string,unknown>={},origin='http://localhost'){
 return new Request(url,{method:'POST',headers:{'content-type':'application/json',origin},body:JSON.stringify({contactId,requestId:id(11),reviewToken:token,confirmed:true,...patch})})
}
beforeEach(()=>{
 vi.resetAllMocks();vi.stubEnv('WACRM_TEST_NORMAL_OWNER_REVIEW','true')
 h.role.mockResolvedValue({accountId,userId,role:'owner'});h.test.mockReturnValue(true);h.rate.mockReturnValue({success:true})
 h.catalog.mockReturnValue({version:'v1'});h.scope.mockResolvedValue(scope)
 h.rpc.mockImplementation(async(name:string)=>({data:name==='agent_task_recipient_consent_status'?{reason:'recipient_consent_evidence_current',revision:1}:{recorded:true,expiresAt:'2030-01-01T00:00:00Z'},error:null}))
 h.from.mockImplementation((table:string)=>{
   let queued=false
   const q={select:vi.fn(),eq:vi.fn(),in:vi.fn(),limit:vi.fn(),maybeSingle:vi.fn()}
   q.select.mockReturnValue(q);q.eq.mockImplementation((column:string,value:unknown)=>{if(column==='status'&&value==='queued')queued=true;return q})
   q.in.mockReturnValue(q);q.limit.mockImplementation(async()=>({data:table==='ai_agent_runs'&&queued?[{id:id(12)}]:[],error:null}))
   q.maybeSingle.mockResolvedValue({data:rows[table]??null,error:null});return q
 })
})
afterEach(()=>vi.unstubAllEnvs())
describe('owner-only scope review (non-authorizing)',()=>{
 it('rejects non-owner or non-TEST before DB access',async()=>{
  h.role.mockResolvedValueOnce({accountId,userId,role:'admin'})
  expect((await GET(get(),ctx)).status).toBe(403)
  h.test.mockReturnValue(false)
  expect((await GET(get(),ctx)).status).toBe(403)
  expect(h.from).not.toHaveBeenCalled()
 })
 it('rejects disabled writes, forged IDs and cross-origin requests',async()=>{
  vi.stubEnv('WACRM_TEST_NORMAL_OWNER_REVIEW','')
  expect((await POST(post('a'.repeat(64)),ctx)).status).toBe(403)
  vi.stubEnv('WACRM_TEST_NORMAL_OWNER_REVIEW','true')
  expect((await POST(post('a'.repeat(64),{accountId:id(99)}),ctx)).status).toBe(400)
  expect((await POST(post('a'.repeat(64),{},'https://foreign.test'),ctx)).status).toBe(403)
  expect(h.from).not.toHaveBeenCalled()
 })
 it('reports missing approved policy, never supplies a review token',async()=>{
  h.catalog.mockReturnValue(null)
  const res=await GET(get(),ctx),data=await res.json()
  expect(data.blockers).toContain('w07_policy_not_approved')
  expect(data.reviewToken).toBeNull()
  expect(data.sendAuthorized).toBe(false)
  expect(h.rpc.mock.calls.some(x=>x[0]==='record_agent_task_normal_owner_review')).toBe(false)
 })
 it('records only the exact server-rederived review and returns no authorization',async()=>{
  const res=await GET(get(),ctx),data=await res.json()
  expect(data.blockers).toEqual([])
  expect(data.reviewToken).toMatch(/^[0-9a-f]{64}$/)
  expect(JSON.stringify(data)).not.toContain(scope.p_identity_fingerprint)
  const written=await POST(post(data.reviewToken),ctx)
  expect(await written.json()).toMatchObject({recorded:true,sendAuthorized:false})
  expect(h.rpc).toHaveBeenLastCalledWith('record_agent_task_normal_owner_review',{...scope,p_actor:userId,p_task:taskId,p_target:targetId,p_conversation:conversationId,p_recipient_revision:1,p_w07_event:event,p_w07_activation_revision:1,p_request:id(11)})
 })
 it('rejects review after evidence changes',async()=>{
  const data=await (await GET(get(),ctx)).json()
  h.rpc.mockResolvedValueOnce({data:{reason:'recipient_consent_evidence_current',revision:2},error:null})
  expect((await POST(post(data.reviewToken),ctx)).status).toBe(409)
  expect(h.rpc.mock.calls.some(x=>x[0]==='record_agent_task_normal_owner_review')).toBe(false)
 })
})
