import { beforeEach, describe, expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({ role: vi.fn(), rpc: vi.fn(), load: vi.fn(), rate: vi.fn(), from: vi.fn() }))
vi.mock('@/lib/auth/account', () => ({ requireRole: mocks.role, toErrorResponse: () => new Response(null, {status:403}) }))
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: mocks.rate, rateLimitResponse: () => new Response(null,{status:429}), RATE_LIMITS:{adminAction:{}} }))
vi.mock('@/lib/ai/runtime/runtime-policy', () => ({loadAccountRuntimePolicy:mocks.load}))
vi.mock('@/lib/ai/admin-client', () => ({supabaseAdmin:()=>({rpc:mocks.rpc})}))
import { PUT } from './route'
const req = (body:unknown) => new Request('http://localhost/api/ai/runtime-policy',{method:'PUT',body:JSON.stringify(body),headers:{'content-type':'application/json'}})
describe('controlled runtime settings route',()=>{
  beforeEach(()=>{
    vi.resetAllMocks()
    mocks.role.mockResolvedValue({accountId:'account-a',userId:'actor-a',supabase:{from:mocks.from}})
    mocks.rate.mockReturnValue({success:true})
    mocks.rpc.mockResolvedValue({data:true,error:null})
    mocks.load.mockResolvedValue({multiAgentEnabled:false})
  })
  it('uses trusted account and actor and only parsed settings',async()=>{
    expect((await PUT(req({multiAgentEnabled:false}))).status).toBe(200)
    expect(mocks.role).toHaveBeenCalledWith('admin')
    expect(mocks.rpc).toHaveBeenCalledWith('update_account_runtime_settings_v1',expect.objectContaining({p_account_id:'account-a',p_actor_id:'actor-a',p_patch:{multi_agent_enabled:false}}))
    expect(mocks.from).not.toHaveBeenCalled()
  })
  it.each([{taskWorkerEnabled:true},{accountId:'account-b'},{outbound_task_delivery_enabled:true}])('rejects unauthorized patch %j',async(body)=>{
    expect((await PUT(req(body))).status).toBe(400)
    expect(mocks.rpc).not.toHaveBeenCalled()
  })
  it('denies non-admin without calling service RPC',async()=>{
    mocks.role.mockRejectedValue(new Error('Forbidden'))
    expect((await PUT(req({multiAgentEnabled:true}))).status).toBe(403)
    expect(mocks.rpc).not.toHaveBeenCalled()
  })
  it('maps database membership failure without exposing details',async()=>{
    mocks.rpc.mockResolvedValue({data:null,error:{code:'42501',message:'internal'}})
    const result=await PUT(req({multiAgentEnabled:false}))
    expect(result.status).toBe(403)
    expect(await result.json()).toEqual({error:'Forbidden'})
  })
  it.each(['PGRST202','42883'])('fails closed when paired runtime migration is missing (%s)',async(code)=>{
    mocks.rpc.mockResolvedValue({data:null,error:{code,message:'private schema details'}})
    const result=await PUT(req({multiAgentEnabled:false}))
    expect(result.status).toBe(500)
    expect(await result.json()).toEqual({error:'Runtime settings update failed'})
    expect(mocks.rpc).toHaveBeenCalledTimes(1)
    expect(mocks.from).not.toHaveBeenCalled()
    expect(mocks.load).not.toHaveBeenCalled()
  })
  it('does not claim success for unknown RPC outcome',async()=>{
    mocks.rpc.mockResolvedValue({data:null,error:null})
    expect((await PUT(req({multiAgentEnabled:false}))).status).toBe(500)
    expect(mocks.load).not.toHaveBeenCalled()
  })
})
