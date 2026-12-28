import { beforeEach, describe, expect, it, vi } from 'vitest'

const stubs = vi.hoisted(() => ({
  requireAgentCapability: vi.fn(),
  from: vi.fn(),
  preflight: vi.fn(),
  scoped:vi.fn(),
}))
vi.mock('@/lib/auth/account', () => ({
  requireAgentCapability: stubs.requireAgentCapability,
  toErrorResponse: (error: unknown) => { throw error },
}))
vi.mock('@/lib/ai/admin-client', () => ({
  supabaseAdmin: () => ({ from: stubs.from }),
}))
vi.mock('@/lib/ai/tasks/test-openwa-task-admission', () => ({
  deferredTestOpenWATaskReason: stubs.preflight,
}))
vi.mock('@/lib/inbox/scoped-ui-gate',()=>({scopedInboxEnabled:stubs.scoped}))
import { GET } from './route'

const acct = '11111111-1111-4111-8111-111111111111'
const taskId = '22222222-2222-4222-8222-222222222222'
const first = '33333333-3333-4333-8333-333333333333'
const second = '44444444-4444-4444-8444-444444444444'
const targetId = '55555555-5555-4555-8555-555555555555'
const messageId = '66666666-6666-4666-8666-666666666666'
const connectionId = '77777777-7777-4777-8777-777777777777'
const ctx = { params: Promise.resolve({ taskId }) }

function query(name: string) {
  const data: Record<string, unknown[]> = {
    ai_agent_tasks: [{
      id: taskId, task_type: 'coverage.sourcing', status: 'running',
      target_policy: { selectedContactIds: [second, first], whatsappConnectionId: connectionId },
    }],
    contacts: [{ id: first, name: 'Test contact', phone: '+123456' }, { id: second, name: 'Test 2', phone: '+456789' }],
    ai_agent_task_targets: [{
      id: targetId, contact_id: first, status: 'awaiting_reply', attempt_count: 1,
      skip_reason: null, failure_code: null, last_outbound_message_id: messageId,
    }],
    ai_agent_task_outbound_messages: [{
      task_target_id: targetId, status: 'sent', provider: 'openwa', error_code: null, error_detail: null,
    }],
  }
  const q = {
    select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
    in: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn(async () => ({ data: data[name]?.[0] ?? null, error: null })),
    limit: vi.fn(async () => ({ data: data[name] ?? [], error: null })),
  }
  return q
}

beforeEach(() => {
  vi.clearAllMocks()
  stubs.requireAgentCapability.mockResolvedValue({ accountId: acct })
  stubs.from.mockImplementation(query)
  stubs.preflight.mockResolvedValue(null)
  stubs.scoped.mockReturnValue(false)
})

describe('SOF-66 per-recipient progress, read-only and tenant-scoped', () => {
  it('preserves explicit selection order and does not mark unmaterialized recipients as sent', async () => {
    const response = await GET(new Request('http://localhost'), ctx)
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.recipients.map((r: { contactId: string }) => r.contactId)).toEqual([second, first])
    expect(body.recipients[0]).toMatchObject({
      targetStatus: null, outboundStatus: null, attemptCount: 0,
    })
    expect(body.recipients[1]).toMatchObject({
      targetStatus: 'awaiting_reply', outboundStatus: 'sent', attemptCount: 1,
    })
    const queries = stubs.from.mock.results.map(({ value }) => value)
    expect(queries).toHaveLength(5)
    expect(queries[3].in).toHaveBeenCalledWith('task_target_id', [targetId])
    expect(queries[4].eq).toHaveBeenCalledWith('task_id', taskId)
    for (const q of queries) expect(q.eq).toHaveBeenCalledWith('account_id', acct)
    expect(stubs.requireAgentCapability).toHaveBeenCalledWith('agents.manage_tasks')
  })

  it('uses recorded message membership, not task policy or a sibling connection, for scoped Inbox history',async()=>{
    stubs.scoped.mockReturnValue(true)
    const parent='88888888-8888-4888-8888-888888888888',channel='99999999-9999-4999-8999-999999999999',thread='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    stubs.from.mockImplementation((table:string)=>{
      const q=query(table)
      if(table==='ai_agent_task_targets')q.limit.mockResolvedValue({data:[{id:targetId,contact_id:first,conversation_id:parent,status:'awaiting_reply',attempt_count:1}],error:null})
      if(table==='ai_agent_task_outbound_messages')q.limit.mockResolvedValue({data:[{task_target_id:targetId,status:'sent',provider:'openwa',connection_id:connectionId,local_message_id:messageId}],error:null})
      if(table==='conversations')q.limit.mockResolvedValue({data:[{id:parent,contact_id:first}],error:null})
      if(table==='inbox_message_memberships')q.limit.mockResolvedValue({data:[{message_id:messageId,conversation_id:parent,connection_id:connectionId,provider:'openwa',channel_id:channel,thread_id:thread}],error:null})
      return q
    })
    const response=await GET(new Request('http://localhost'),ctx)
    const result=await response.json()
    expect(result.recipients[0].recordedRoute).toBeNull()
    expect(result.recipients[1].recordedRoute).toEqual({connectionId,provider:'openwa',href:'/inbox?'+new URLSearchParams({c:parent,connection:connectionId,channel,thread})})
    expect(response.headers.get('cache-control')).toContain('no-store')
    for(const {value:q} of stubs.from.mock.results)expect(q.eq).toHaveBeenCalledWith('account_id',acct)
  })

  it('reports durable reply and human pause separately from transport outcome',async()=>{
    stubs.from.mockImplementation((table:string)=>{
      const q=query(table)
      if(table==='ai_agent_task_targets')q.limit.mockResolvedValue({data:[{id:targetId,contact_id:first,status:'paused_for_human',replied_at:'2026-12-12T12:00:00Z',attempt_count:1}],error:null})
      if(table==='ai_agent_task_outbound_messages')q.limit.mockResolvedValue({data:[{task_target_id:targetId,status:'sending',provider:'openwa'}],error:null})
      return q
    })
    const body=await (await GET(new Request('http://localhost'),ctx)).json()
    expect(body.recipients[0]).toMatchObject({repliedAt:null,humanTakeover:false})
    expect(body.recipients[1]).toMatchObject({repliedAt:'2026-12-12T12:00:00Z',humanTakeover:true,outboundStatus:'sending'})
    expect(stubs.from).toHaveBeenCalledTimes(5)
    for(const {value:q} of stubs.from.mock.results)expect(q.eq).toHaveBeenCalledWith('account_id',acct)
  })
  it('returns only validated guardrail denial code without raw provider details', async () => {
    stubs.from.mockImplementation((name: string) => {
      const q = query(name)
      if (name === 'ai_agent_task_outbound_messages')
        q.limit.mockResolvedValue({ data: [{
          task_target_id: targetId, status: 'failed', provider: 'openwa',
          error_code: 'OPENWA_PRE_DISPATCH_DENIED',
          error_detail: 'OPENWA_SEND_BLOCKED_BY_WACRM_GUARDRAIL_FIRST_TOUCH_DAILY_CAP',
        }], error: null })
      return q
    })
    const body = await (await GET(new Request('http://localhost'), ctx)).json()
    expect(body.recipients[1].denialReason)
      .toBe('OPENWA_SEND_BLOCKED_BY_WACRM_GUARDRAIL_FIRST_TOUCH_DAILY_CAP')
  })

  it('reports a TEST worker hold without sending, claiming or editing Task state', async () => {
    stubs.preflight.mockResolvedValue('pilot_recipient_not_approved')
    const response = await GET(new Request('http://localhost'), ctx)
    expect(response.status).toBe(200)
    expect((await response.json()).holdReason).toBe('pilot_recipient_not_approved')
    expect(stubs.preflight).toHaveBeenCalledWith({
      db: expect.anything(), accountId: acct, connectionId, contactIds: [second, first],
    })
    expect(stubs.from).not.toHaveBeenCalledWith('whatsapp_openwa_pilot_allowlist')
  })

  it('identifies the exact missing Pilot recipient without exposing grant hashes or mutating delivery', async () => {
    stubs.preflight.mockImplementation(async (
      input: { contactIds: string[] },
    ) => input.contactIds.length > 1 ? 'pilot_recipient_not_approved'
      : input.contactIds[0] === second ? 'pilot_recipient_not_approved' : null)
    const response = await GET(new Request('http://localhost'), ctx)
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.holdReason).toBe('pilot_recipient_not_approved')
    expect(body.recipients.map((r: { pilotApproval: string }) => r.pilotApproval))
      .toEqual(['missing', 'approved'])
    expect(stubs.preflight).toHaveBeenCalledTimes(3)
    expect(stubs.preflight).toHaveBeenCalledWith({
      db: expect.anything(), accountId: acct, connectionId, contactIds: [second],
    })
    expect(stubs.preflight).toHaveBeenCalledWith({
      db: expect.anything(), accountId: acct, connectionId, contactIds: [first],
    })
    expect(JSON.stringify(body)).not.toContain('recipient_hash')
    expect(stubs.from).not.toHaveBeenCalledWith('whatsapp_openwa_pilot_allowlist')
  })

  it('rejects malformed Task IDs before accessing CRM data', async () => {
    const response = await GET(new Request('http://localhost'), {
      params: Promise.resolve({ taskId: 'untrusted' }),
    })
    expect(response.status).toBe(400)
    expect(stubs.from).not.toHaveBeenCalled()
  })

  it('never reports a Task from a different tenant', async () => {
    stubs.from.mockImplementation((table: string) => {
      const q = query(table)
      if (table === 'ai_agent_tasks') q.maybeSingle.mockResolvedValue({ data: null, error: null })
      return q
    })
    const response = await GET(new Request('http://localhost'), ctx)
    expect(response.status).toBe(404)
    expect(stubs.from).toHaveBeenCalledTimes(1)
  })
})
