import { beforeEach, describe, expect, it, vi } from 'vitest'

const stubs = vi.hoisted(() => ({
  guard: vi.fn(), auth: vi.fn(), error: vi.fn((err: unknown) => { throw err }),
  from: vi.fn(), rpc: vi.fn(),
}))
vi.mock('@/lib/auth/account', () => ({
  requireAgentCapability: stubs.auth, toErrorResponse: stubs.error,
}))
vi.mock('@/lib/ai/admin-client', () => ({
  supabaseAdmin: () => ({ from: stubs.from, rpc: stubs.rpc }),
}))
vi.mock('@/lib/whatsapp/transport/guardrails', () => ({
  isOpenWATestProject: stubs.guard,
}))
import { GET, POST } from './route'

const accountId = '11111111-1111-4111-8111-111111111111'
const userId = '22222222-2222-4222-8222-222222222222'

beforeEach(() => {
  vi.clearAllMocks()
  stubs.guard.mockReturnValue(true)
  stubs.auth.mockResolvedValue({accountId,userId,role:'admin'})
  stubs.rpc.mockImplementation((name: string, args: Record<string, unknown>) => {
    if (name === 'inspect_agent_task_schedule_health') {
      expect(args).toEqual({p_account_id:accountId})
      return Promise.resolve({ data: {
        runnerLastSucceededAt: new Date(Date.now()-4000).toISOString(),
        runnerLastStartedAt: new Date(Date.now()-4000).toISOString(),
        runnerTickCount:123,runnerConsecutiveFailures:0,runnerLastResult:'success',
        enabledSchedules:2,backlog:3,backlogCap:100,dead:0,staleClaims:0,dueLagSeconds:12,
      }, error:null})
    }
    if (name === 'set_agent_task_worker_enabled') {
      expect(args).toMatchObject({p_account_id: accountId,p_actor_user_id:userId,p_enabled:false})
      return Promise.resolve({data:{updated:true,enabled:false},error:null})
    }
    throw Error('Unexpected RPC '+name)
  })
  stubs.from.mockImplementation((name: string) => ({
    select() { return this },
    eq(key: string,value: string) {
      if (key === 'account_id') expect(value).toBe(accountId)
      else throw new Error('Unexpected query scope')
      return this
    },
    maybeSingle() { return Promise.resolve({data:{task_worker_enabled:false,outbound_task_delivery_enabled:false,kill_switch:false},error:null}) },
    in() { return this },
    limit() {
      if (name === 'ai_agent_task_outbound_messages') {
        return Promise.resolve({data:[{status:'reserved'},{status:'sending'},{status:'requires_reconciliation'}],error:null})
      }
      return Promise.resolve({data:[{status:'completed'},{status:'queued'}],error:null})
    },
  }))
})

describe('OW14-W04 tenant-safe worker status', () => {
  it('reports durable TEST DB pulse without checking NODE_ENV or npm runner', async () => {
    const response = await GET()
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toContain('no-store')
    const body = await response.json()
    expect(body).toMatchObject({
      enabled:false,
      canEnableWorker:false,
      accountReadiness:{state:'attention_required',workerEnabled:false,outboundEnabled:false,killSwitch:false,
        reasons:['account_worker_disabled','account_outbound_disabled']},
      scheduler:{state:'healthy',tickCount:123,source:'shared_test_database_heartbeat'},
      schedules:{enabledSchedules:2,backlog:3,backlogCap:100,dead:0,staleClaims:0,dueLagSeconds:12},
      tasks:{queued:1},
      outbound:{queued:1,inFlight:1,reconciliation:1},
    })
    expect(body).not.toHaveProperty('localRunnerAvailable')
    expect(stubs.auth).toHaveBeenCalledWith('agents.manage_tasks')
    expect(stubs.from).not.toHaveBeenCalledWith('ai_agent_task_scheduler_heartbeat')
  })
  it('rejects non-TEST without authorization or database access', async () => {
    stubs.guard.mockReturnValue(false)
    expect((await GET()).status).toBe(403)
    expect(stubs.auth).not.toHaveBeenCalled()
    expect(stubs.from).not.toHaveBeenCalled()
    expect(stubs.rpc).not.toHaveBeenCalled()
  })
  it('requires agent task management capability before any database query', async () => {
    stubs.auth.mockRejectedValue(new Error('FORBIDDEN'))
    await expect(GET()).rejects.toThrow('FORBIDDEN')
    expect(stubs.rpc).not.toHaveBeenCalled()
    expect(stubs.from).not.toHaveBeenCalled()
  })
  it('shows stalled heartbeat as an alert without dispatching tasks', async () => {
    stubs.rpc.mockResolvedValue({data:{
      runnerLastSucceededAt:new Date(Date.now()-300000).toISOString(),
      runnerTickCount:23,runnerConsecutiveFailures:0,
    },error:null})
    const body = await (await GET()).json()
    expect(body.scheduler.state).toBe('stopped')
    expect(stubs.rpc).not.toHaveBeenCalledWith('begin_agent_task_scheduler_tick',expect.anything())
  })
  it('does not block the admin STOP control when only the heartbeat read fails', async () => {
    stubs.rpc.mockImplementation((name: string) => name === 'inspect_agent_task_schedule_health'
      ? Promise.resolve({data:null,error:new Error('database monitor read failed')})
      : Promise.resolve({data:{updated:true,enabled:false},error:null}))
    const result = await POST(new Request('http://localhost/api/agent-tasks/worker',{
      method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'stop'}),
    }))
    expect(result.status).toBe(200)
    const body = await result.json()
    expect(body.schedulerUnavailable).toBe(true)
    expect(body.schedules).toBeNull()
    expect(body.scheduler.state).toBe('missing')
    expect(stubs.rpc).toHaveBeenCalledWith('set_agent_task_worker_enabled',{
      p_account_id:accountId,p_actor_user_id:userId,p_enabled:false,
    })
  })
  it('preserves account-scoped STOP with the existing audited RPC', async () => {
    const response = await POST(new Request('http://localhost/api/agent-tasks/worker',{
      method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({action:'stop',accountId:'FOREIGN'}),
    }))
    expect(response.status).toBe(200)
    expect(stubs.rpc).toHaveBeenCalledWith('set_agent_task_worker_enabled',{
      p_account_id:accountId,p_actor_user_id:userId,p_enabled:false,
    })
  })
  const start = (confirmation?: string, origin = 'http://localhost') => POST(new Request('http://localhost/api/agent-tasks/worker',{
    method:'POST',headers:{'content-type':'application/json',origin},
    body:JSON.stringify({action:'start',confirmation,accountId:'FOREIGN',actorId:'FOREIGN'}),
  }))
  it('does not expose owner permission to an admin or let them enable the worker', async () => {
    expect(await (await GET()).json()).toMatchObject({canEnableWorker:false})
    stubs.rpc.mockClear()
    const result = await start('ENABLE_TEST_TASK_WORKER')
    expect(result.status).toBe(403)
    expect(await result.json()).toMatchObject({code:'WORKER_OWNER_REQUIRED'})
    expect(stubs.rpc).not.toHaveBeenCalled()
  })
  it('rejects a worker start from an untrusted origin without changing account state', async () => {
    stubs.auth.mockResolvedValue({accountId,userId,role:'owner'})
    const result = await start('ENABLE_TEST_TASK_WORKER', 'https://outside.example.test')
    expect(result.status).toBe(403)
    expect(await result.json()).toMatchObject({code:'WORKER_ORIGIN_REQUIRED'})
    expect(stubs.rpc).not.toHaveBeenCalled()
  })
  it('requires explicit confirmation even for the owner', async () => {
    stubs.auth.mockResolvedValue({accountId,userId,role:'owner'})
    const result = await start()
    expect(result.status).toBe(400)
    expect(await result.json()).toMatchObject({code:'WORKER_CONFIRMATION_REQUIRED'})
    expect(stubs.rpc).not.toHaveBeenCalled()
  })
  it('uses only the new transactional RPC for a confirmed owner and ignores forged scope', async () => {
    stubs.auth.mockResolvedValue({accountId,userId,role:'owner'})
    stubs.rpc.mockResolvedValueOnce({data:{updated:true,enabled:true},error:null})
    const result = await start('ENABLE_TEST_TASK_WORKER')
    expect(result.status).toBe(200)
    expect(await result.json()).toMatchObject({canEnableWorker:true})
    expect(stubs.rpc).toHaveBeenNthCalledWith(1,'enable_reviewed_test_agent_task_worker',{
      p_account_id:accountId,p_actor_user_id:userId,
    })
    expect(stubs.rpc).not.toHaveBeenCalledWith('set_agent_task_worker_enabled',expect.anything())
    expect(stubs.rpc).not.toHaveBeenCalledWith('set_ai_agent_task_test_cutover_mode',expect.anything())
  })
  it.each(['WORKER_EXISTING_TASKS','WORKER_EXISTING_OUTBOUND','WORKER_EXISTING_SCHEDULES','WORKER_EMERGENCY_STOP_ACTIVE'])(
    'returns the guarded database blocker without fallback: %s', async reason => {
    stubs.auth.mockResolvedValue({accountId,userId,role:'owner'})
    stubs.rpc.mockResolvedValueOnce({data:{updated:false,reason},error:null})
    const result = await start('ENABLE_TEST_TASK_WORKER')
    expect(result.status).toBe(409)
    expect(await result.json()).toMatchObject({code:reason})
    expect(stubs.from).not.toHaveBeenCalled()
    expect(stubs.rpc).toHaveBeenCalledTimes(1)
  })
  it('fails closed if the deployment lacks the reviewed start migration', async () => {
    stubs.auth.mockResolvedValue({accountId,userId,role:'owner'})
    stubs.rpc.mockResolvedValueOnce({data:null,error:{code:'PGRST202'}})
    const result = await start('ENABLE_TEST_TASK_WORKER')
    expect(result.status).toBe(409)
    expect(await result.json()).toMatchObject({code:'WORKER_START_UNAVAILABLE'})
    expect(stubs.rpc).toHaveBeenCalledTimes(1)
  })
  it('rejects unknown actions without changing the durable policy', async () => {
    const response = await POST(new Request('http://localhost/api/agent-tasks/worker',{
      method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'drain'}),
    }))
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({code:'INVALID_ACTION'})
    expect(stubs.rpc).not.toHaveBeenCalledWith('set_agent_task_worker_enabled',expect.anything())
  })
})
