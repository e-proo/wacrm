import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest'
const stubs=vi.hoisted(()=>({
  role:vi.fn(),cap:vi.fn(),from:vi.fn(),rpc:vi.fn(),scope:vi.fn(),test:vi.fn(),
  rate:vi.fn(),error:vi.fn(),inbox:vi.fn(),
}))
vi.mock('@/lib/auth/account',()=>({requireRole:stubs.role,assertAgentCapability:stubs.cap,toErrorResponse:stubs.error}))
vi.mock('@/lib/ai/admin-client',()=>({supabaseAdmin:()=>({from:stubs.from,rpc:stubs.rpc})}))
vi.mock('@/lib/whatsapp/transport/guardrails',()=>({isOpenWATestProject:stubs.test}))
vi.mock('@/lib/ai/tasks/recipient-consent-evidence',()=>({resolveFrozenTaskConsentScope:stubs.scope}))
vi.mock('@/lib/rate-limit',()=>({checkRateLimit:stubs.rate,rateLimitResponse:()=>new Response(null,{status:429}),RATE_LIMITS:{adminAction:{limit:30,windowMs:60000}}}))
vi.mock('@/lib/inbox/scoped-ui-gate',()=>({scopedInboxActionsEnabled:stubs.inbox}))
import {GET,POST} from './route'
const id=(n:number)=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0')
const accountId=id(1),userId=id(2),contactId=id(3),connectionId=id(4),conversationId=id(5)
const scope={p_account:accountId,p_contact:contactId,p_connection:connectionId,p_channel:id(6),p_membership:id(7),p_identity_fingerprint:'\\x'+'ab'.repeat(32)}
function post(patch:Record<string,unknown>={},headers:Record<string,string>={}){
  return new Request('http://localhost/api/agent-tasks/recipient-consent',{
    method:'POST',headers:{'content-type':'application/json',...headers},
    body:JSON.stringify({contactId,connectionId,action:'grant',confirmed:true,requestId:id(8),
      expectedRevision:0,attestedAt:new Date(Date.now()-1000).toISOString(),...patch}),
  })
}
function get(){return new Request('http://localhost/api/agent-tasks/recipient-consent?contactId='+contactId+'&connectionId='+connectionId)}
beforeEach(()=>{
  vi.resetAllMocks()
  vi.stubEnv('WACRM_TEST_RECIPIENT_CONSENT_EDITOR','true')
  stubs.role.mockResolvedValue({accountId,userId,role:'admin'})
  stubs.test.mockReturnValue(true);stubs.rate.mockReturnValue({success:true});stubs.inbox.mockReturnValue(true)
  stubs.scope.mockResolvedValue(scope)
  stubs.rpc.mockResolvedValue({data:{updated:true},error:null})
  stubs.from.mockImplementation(()=>{
    const q={select:vi.fn(),eq:vi.fn(),limit:vi.fn()}
    q.select.mockReturnValue(q);q.eq.mockReturnValue(q)
    q.limit.mockResolvedValue({data:[{id:conversationId}],error:null})
    return q
  })
  stubs.error.mockImplementation(()=>new Response(null,{status:403}))
})
afterEach(()=>vi.unstubAllEnvs())
describe('SOF-103 scoped evidence editor (no sending)',()=>{
  it('defaults off and never queries on another deployment',async()=>{
    vi.stubEnv('WACRM_TEST_RECIPIENT_CONSENT_EDITOR','')
    expect((await POST(post())).status).toBe(403)
    vi.stubEnv('WACRM_TEST_RECIPIENT_CONSENT_EDITOR','true')
    stubs.test.mockReturnValue(false)
    expect((await GET(get())).status).toBe(403)
    expect(stubs.from).not.toHaveBeenCalled()
  })
  it('requires admin and capability before accessing any database row',async()=>{
    stubs.role.mockRejectedValueOnce(Error('forbidden'))
    expect((await POST(post())).status).toBe(403)
    expect(stubs.role).toHaveBeenCalledWith('admin')
    expect(stubs.from).not.toHaveBeenCalled()
    stubs.cap.mockImplementationOnce(()=>{throw Error('forbidden')})
    expect((await GET(get())).status).toBe(403)
    expect(stubs.cap).toHaveBeenCalledWith(expect.anything(),'agents.manage_tasks')
    expect(stubs.from).not.toHaveBeenCalled()
  })
  it.each([{confirmed:false},{accountId:id(9)},{fingerprint:'forged'},{expectedRevision:-1},
    {attestedAt:'2020-01-01T00:00:00Z'},{action:'send'}])('rejects untrusted input %j',async patch=>{
    expect((await POST(post(patch))).status).toBe(400)
    expect(stubs.from).not.toHaveBeenCalled()
  })
  it('rejects cross-origin write',async()=>{
    expect((await POST(post({}, {origin:'https://foreign.example'}))).status).toBe(403)
    expect(stubs.from).not.toHaveBeenCalled()
  })
  it('returns only reason/revision, not raw phone or fingerprint',async()=>{
    stubs.rpc.mockResolvedValue({data:{reason:'recipient_consent_required',revision:0,fingerprint:'secret'},error:null})
    const result=await GET(get())
    expect(result.status).toBe(200)
    expect(await result.json()).toEqual({reason:'recipient_consent_required',revision:0})
    expect(stubs.rpc).toHaveBeenCalledWith('agent_task_recipient_consent_status',scope)
  })
  it('derives actor and scope on the server and never invokes any send RPC',async()=>{
    const result=await POST(post())
    expect(result.status).toBe(200)
    expect(await result.json()).toEqual({recorded:true})
    expect(stubs.from.mock.results[0].value.eq).toHaveBeenCalledWith('account_id',accountId)
    expect(stubs.scope).toHaveBeenCalledWith(expect.anything(),{accountId,contactId,conversationId,connectionId})
    expect(stubs.rpc).toHaveBeenCalledTimes(1)
    expect(stubs.rpc).toHaveBeenCalledWith('record_agent_task_recipient_consent',expect.objectContaining({
      ...scope,p_actor:userId,p_action:'grant',p_expected_revision:0,
    }))
    const args=stubs.rpc.mock.calls[0][1]
    expect(Date.parse(args.p_expires_at)-Date.parse(args.p_attested_at)).toBe(86400000)
  })
  it('does not create a thread or record evidence if identity is unavailable',async()=>{
    stubs.scope.mockResolvedValue('recipient_identity_unverified')
    expect((await POST(post())).status).toBe(409)
    expect(stubs.rpc).not.toHaveBeenCalled()
  })
  it('revokes with the current expected revision and no fingerprint or time',async()=>{
    const result=await POST(post({action:'revoke',expectedRevision:1,attestedAt:null}))
    expect(result.status).toBe(200)
    expect(stubs.rpc).toHaveBeenCalledWith('record_agent_task_recipient_consent',expect.objectContaining({
      p_action:'revoke',p_expected_revision:1,p_identity_fingerprint:null,p_attested_at:null,p_expires_at:null,
    }))
  })
  it('returns conflict for concurrent revision change without blind retry',async()=>{
    stubs.rpc.mockResolvedValue({data:{updated:false,reason:'revision_conflict'},error:null})
    expect((await POST(post())).status).toBe(409)
    expect(stubs.rpc).toHaveBeenCalledTimes(1)
  })
})

describe('SOF-103 explicit cold contact preparation',()=>{
  const request=(patch:Record<string,unknown>={})=>new Request('http://localhost/api/agent-tasks/recipient-consent',{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'prepare',contactId,connectionId,...patch}),
  })
  it('requires existing scoped Inbox action gate and rejects extra identity input',async()=>{
    stubs.inbox.mockReturnValue(false)
    expect((await POST(request())).status).toBe(403)
    expect(stubs.from).not.toHaveBeenCalled()
    stubs.inbox.mockReturnValue(true)
    expect((await POST(request({phone:'forged'}))).status).toBe(400)
    expect(stubs.from).not.toHaveBeenCalled()
  })
  it('reuses the canonical Inbox opening RPC, no message or consent write',async()=>{
    const q={select:vi.fn(),eq:vi.fn(),is:vi.fn(),maybeSingle:vi.fn()}
    q.select.mockReturnValue(q);q.eq.mockReturnValue(q);q.is.mockReturnValue(q)
    q.maybeSingle.mockResolvedValue({data:{id:scope.p_membership,channel_id:scope.p_channel},error:null})
    stubs.from.mockReturnValue(q)
    stubs.rpc.mockResolvedValue({data:{contact_id:contactId,conversation_id:conversationId,thread_id:id(10)},error:null})
    const result=await POST(request())
    expect(result.status).toBe(200)
    expect(await result.json()).toEqual({prepared:true,identityReady:true})
    expect(q.eq).toHaveBeenCalledWith('account_id',accountId)
    expect(stubs.rpc).toHaveBeenCalledExactlyOnceWith('inbox_open_thread_for_recipient_result',{
      p_account:accountId,p_actor:userId,p_contact:contactId,p_phone:null,p_name:null,
      p_channel:scope.p_channel,p_connection:connectionId,p_membership:scope.p_membership,
    })
    expect(stubs.scope).toHaveBeenCalledWith(expect.anything(),{accountId,contactId,connectionId,conversationId})
  })
})
