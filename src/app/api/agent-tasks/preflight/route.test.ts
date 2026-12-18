import {beforeEach,describe,it,expect,vi} from 'vitest'
const m=vi.hoisted(()=>({auth:vi.fn(),db:vi.fn(),inspect:vi.fn(),rate:vi.fn()}))
vi.mock('@/lib/auth/account',()=>({requireAgentCapability:m.auth,toErrorResponse:()=>new Response(null,{status:403})}))
vi.mock('@/lib/ai/admin-client',()=>({supabaseAdmin:m.db}))
vi.mock('@/lib/rate-limit',()=>({checkRateLimit:m.rate,rateLimitResponse:()=>new Response(null,{status:429}),RATE_LIMITS:{adminAction:{}}}))
vi.mock('@/lib/ai/tasks/coverage-preflight',()=>({inspectCoveragePreflight:m.inspect}))
import {GET} from './route'
const id=(n:number)=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0')
const url='http://localhost/api/agent-tasks/preflight?coverageRequestId='+id(1)+'&connectionId='+id(2)+'&contactIds='+id(3)
beforeEach(()=>{vi.resetAllMocks();m.auth.mockResolvedValue({accountId:id(8),userId:id(9)});m.rate.mockReturnValue({success:true});m.db.mockReturnValue('db');m.inspect.mockResolvedValue({recipients:[]})})
describe('authorized preflight read',()=>{
  it('passes only trusted account to the read service',async()=>{
    const res=await GET(new Request(url))
    expect(res.status).toBe(200);expect(res.headers.get('cache-control')).toContain('no-store')
    expect(m.auth).toHaveBeenCalledWith('agents.manage_tasks')
    expect(m.inspect).toHaveBeenCalledWith('db',id(8),{coverageRequestId:id(1),connectionId:id(2),contactIds:[id(3)]})
  })
  it('rejects foreign account parameter before database use',async()=>{
    expect((await GET(new Request(url+'&accountId='+id(7)))).status).toBe(400);expect(m.db).not.toHaveBeenCalled()
  })
  it('denies unauthorized and rate-limited reads',async()=>{
    m.auth.mockRejectedValueOnce(new Error('Forbidden'));expect((await GET(new Request(url))).status).toBe(403)
    m.rate.mockReturnValue({success:false});expect((await GET(new Request(url))).status).toBe(429);expect(m.db).not.toHaveBeenCalled()
  })
  it('reports service failure without raw details',async()=>{
    m.inspect.mockRejectedValue(new Error('private data'));const res=await GET(new Request(url))
    expect(res.status).toBe(503);expect(await res.json()).toEqual({code:'PREFLIGHT_UNAVAILABLE'})
  })
})
