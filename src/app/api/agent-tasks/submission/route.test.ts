import {beforeEach,describe,it,expect,vi} from 'vitest'
const m=vi.hoisted(()=>({auth:vi.fn(),rate:vi.fn(),from:vi.fn(),eq:vi.fn(),one:vi.fn()}))
vi.mock('@/lib/auth/account',()=>({requireAgentCapability:m.auth,toErrorResponse:()=>new Response(null,{status:403})}))
vi.mock('@/lib/ai/admin-client',()=>({supabaseAdmin:()=>({from:m.from})}))
vi.mock('@/lib/rate-limit',()=>({checkRateLimit:m.rate,rateLimitResponse:()=>new Response(null,{status:429}),RATE_LIMITS:{adminAction:{}}}))
import {GET} from './route'
const id=(n:number)=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0')
const url='http://localhost/api/agent-tasks/submission?'+new URLSearchParams({submissionId:id(1),revisionId:id(2),agentId:id(3),coverageRequestId:id(4)})
beforeEach(()=>{vi.resetAllMocks();m.auth.mockResolvedValue({accountId:id(5),userId:id(6)});m.rate.mockReturnValue({success:true})
  const q={select:()=>q,eq:m.eq,maybeSingle:m.one};m.eq.mockReturnValue(q);m.from.mockReturnValue(q);m.one.mockResolvedValue({data:{id:id(7)},error:null})})
describe('manual Task receipt lookup',()=>{
  it('uses exact tenant, actor, and immutable revision-bound key',async()=>{
    const res=await GET(new Request(url));expect(await res.json()).toEqual({state:'recorded',taskId:id(7)})
    expect(m.eq.mock.calls).toEqual([['account_id',id(5)],['created_by',id(6)],['task_type','coverage.sourcing'],
      ['idempotency_key','coverage:sourcing:request:'+id(4)+':agent:'+id(3)+':revision:'+id(2)+':manual:'+id(1)]])
    expect(res.headers.get('cache-control')).toContain('no-store')
  })
  it('absence is unconfirmed, not permission to retry',async()=>{
    m.one.mockResolvedValue({data:null,error:null});expect(await (await GET(new Request(url))).json()).toEqual({state:'unconfirmed'})
  })
  it('rejects extra tenant field, unauthorized and lookup error',async()=>{
    expect((await GET(new Request(url+'&accountId='+id(9)))).status).toBe(400);expect(m.from).not.toHaveBeenCalled()
    m.auth.mockRejectedValueOnce(new Error());expect((await GET(new Request(url))).status).toBe(403)
    m.one.mockResolvedValue({data:null,error:{message:'private'}});expect((await GET(new Request(url))).status).toBe(503)
  })
})
