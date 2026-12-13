import { beforeEach,describe,it,expect,vi } from 'vitest'
const m=vi.hoisted(()=>({auth:vi.fn(),rate:vi.fn(),rpc:vi.fn()}))
vi.mock('@/lib/auth/account',()=>({requireAgentCapability:m.auth,toErrorResponse:()=>new Response(null,{status:403})}))
vi.mock('@/lib/rate-limit',()=>({checkRateLimit:m.rate,rateLimitResponse:()=>new Response(null,{status:429}),RATE_LIMITS:{adminAction:{}}}))
vi.mock('@/lib/ai/admin-client',()=>({supabaseAdmin:()=>({rpc:m.rpc})}))
import { POST } from './route'
const body={contactId:'00000000-0000-4000-8000-000000000001',requestId:'00000000-0000-4000-8000-000000000002',state:'opted_out'}
const req=(value:unknown)=>new Request('http://localhost/api/agent-tasks/outreach-suppression',{method:'POST',body:JSON.stringify(value)})
describe('suppression recording only',()=>{
  beforeEach(()=>{
    vi.resetAllMocks()
    m.auth.mockResolvedValue({accountId:'account-a',userId:'actor-a'})
    m.rate.mockReturnValue({success:true})
    m.rpc.mockResolvedValue({data:{recorded:true,requestId:body.requestId,replayed:false,state:'opted_out',suppressedUntil:null},error:null})
  })
  it('records through trusted account and actor',async()=>{
    expect((await POST(req(body))).status).toBe(200)
    expect(m.auth).toHaveBeenCalledWith('agents.manage_outreach')
    expect(m.rpc).toHaveBeenCalledWith('record_agent_outreach_suppression_v1',{
      p_account:'account-a',p_actor:'actor-a',p_contact:body.contactId,p_request:body.requestId,p_state:'opted_out',p_until:null,
    })
  })
  it.each([{state:'granted'},{state:'release'},{accountId:'other'},{actorId:'other'},{suppressedUntil:'2030-01-01T00:00:00Z'},{contactId:'invalid'}])('rejects %j',async(patch)=>{
    expect((await POST(req({...body,...patch}))).status).toBe(400)
    expect(m.rpc).not.toHaveBeenCalled()
  })
  it('rejects a low-role actor',async()=>{
    m.auth.mockRejectedValue(new Error('Forbidden'))
    expect((await POST(req(body))).status).toBe(403)
    expect(m.rpc).not.toHaveBeenCalled()
  })
  it.each(['PGRST202','42883'])('fails closed when suppression migration is missing (%s)',async(code)=>{
    m.rpc.mockResolvedValue({data:null,error:{code,message:'private schema details'}})
    const result=await POST(req(body))
    expect(result.status).toBe(500)
    expect(await result.json()).toEqual({error:'Suppression recording unconfirmed'})
    expect(m.rpc).toHaveBeenCalledTimes(1)
  })
  it('never returns success for unknown RPC result',async()=>{
    m.rpc.mockResolvedValue({data:null,error:null})
    expect((await POST(req(body))).status).toBe(500)
  })
  it('maps cross-tenant denial',async()=>{
    m.rpc.mockResolvedValue({data:null,error:{code:'42501'}})
    expect((await POST(req(body))).status).toBe(403)
  })
})
