import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { defaultBuilderTaskBinding, validateBuilderV2Configuration } from './builder-v2'
import { CURRENT_AGENT_TASK_PLATFORM } from './current-platform'
import { processAgentTaskTriggerQueue } from './trigger-worker'

const uid = () => randomUUID()
const q = (s: string) => "'" + s.replaceAll("'", "''") + "'"
const j = (x: unknown) => q(JSON.stringify(x)) + '::jsonb'
const own = uid(), agent = uid(), rev = uid(), provider = uid(), wa = uid()
const requester = uid(), supplier = uid(), once = uid(), recurrence = uid(), event = uid(), cancelled = uid()
let acct: string

function sql(source: string): string {
  if (process.env.GITHUB_ACTIONS !== 'true' ||
      process.env.GITHUB_REPOSITORY !== 'e-proo/wacrm' ||
      process.env.GITHUB_REF !== 'refs/heads/qa/sof18-sch6-local-c6ec9a7') throw Error('REFUSE_NOT_ISOLATED_QA')
  return execFileSync('psql', ['-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1',
    '-h', '127.0.0.1', '-p', '54322', '-U', 'postgres', '-d', 'postgres'], {
    input: source, encoding: 'utf8', timeout: 20000,
    env: { PATH: process.env.PATH, HOME: process.env.RUNNER_TEMP,
      PGPASSWORD: 'postgres', PGCONNECT_TIMEOUT: '4',
      PGOPTIONS: '-c statement_timeout=10000 -c lock_timeout=3000' },
  }).trim()
}
function noSend() {
  expect(sql('SELECT (SELECT count(*) FROM public.ai_agent_runs) + (SELECT count(*) FROM public.ai_agent_task_targets) + (SELECT count(*) FROM public.ai_agent_task_outbound_messages) + (SELECT count(*) FROM public.messages)')).toBe('0')
}
function rule(request: string, kind: 'once'|'recurring'|'business_event', due?: string) {
  const isEvent = kind === 'business_event'
  const id = sql("SET ROLE service_role; SELECT public.create_reviewed_agent_task_trigger(" +
    [q(acct), "'coverage.sourcing'", 2, q(agent), isEvent ? "'business_event'" : "'schedule'",
    isEvent ? 'null' : q(kind), due ? q(due) : 'null', kind === 'recurring' ? 60 : 'null',
    isEvent ? "'coverage.request.approved'" : 'null', isEvent ? 1 : 'null',
    j({coverageRequestId:request,whatsappConnectionId:wa,selectedContactIds:[supplier]}),
    j(isEvent ? {subject_type:'coverage_request',subject_id:request} : {}),
    q('sch6-local-'+request),q(own),q(rev),"'skip'"].join(',') + ');')
  expect(id).toMatch(/^[0-9a-f-]{36}$/)
  return id
}
function enable(id: string) {
  expect(sql("SET ROLE service_role; SELECT public.set_reviewed_agent_task_trigger_status(" +
    [q(acct),q(id),"'enabled'",q(own)].join(',') + ');')).toBe('t')
}
function lineage(ruleId: string, request: string) {
  return JSON.parse(sql("SELECT coalesce(jsonb_agg(jsonb_build_object(" +
    "'status', f.status,'error',coalesce(f.skip_reason,f.last_error),'fire',f.scheduled_for,'ref',t.trigger_ref," +
    "'matches',coalesce(t.task_type='coverage.sourcing' AND t.task_type_version=2 AND t.agent_revision_id="+q(rev)+
    " AND t.task_context->>'coverageRequestId'="+q(request)+" AND t.account_id=f.account_id,false)" +
    ") ORDER BY f.scheduled_for),'[]') FROM public.ai_agent_task_trigger_firings f LEFT JOIN public.ai_agent_tasks t ON t.id=f.task_id WHERE f.trigger_id="+q(ruleId)+";"))
}
const tick = () => processAgentTaskTriggerQueue({workerId:'sch6-disposable',limit:5})

it('SCH-AC-01 and 04: wall-clock once, exactly one settled Coverage V2 task on replay, zero delivery', async () => {
  const cfg = JSON.parse(readFileSync(process.env.RUNNER_TEMP + '/wacrm-local-status.json','utf8'))
  expect(new URL(cfg.API_URL).href).toBe('http://127.0.0.1:54321/')
  const database = new URL(cfg.DB_URL)
  expect(database.hostname + ':' + database.port + database.pathname).toBe('127.0.0.1:54322/postgres')
  expect(cfg.SERVICE_ROLE_KEY ?? cfg.SECRET_KEY).toBeTruthy()
  process.env.NEXT_PUBLIC_SUPABASE_URL = cfg.API_URL
  process.env.SUPABASE_SERVICE_ROLE_KEY = cfg.SERVICE_ROLE_KEY ?? cfg.SECRET_KEY
  const realFetch = globalThis.fetch
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.origin !== 'http://127.0.0.1:54321' || !url.pathname.startsWith('/rest/v1/'))
      throw Error('REFUSE_NON_LOCAL_DATABASE_API')
    const response=await realFetch(input, {...init,redirect:'error'})
    if(!response.ok) {
      const detail=await response.clone().json().catch(()=>null)
      const code=String(detail?.code ?? '')
      const category=/^[A-Z0-9]{5}$|^PGRST[0-9]{3}$/.test(code) ? code : 'redacted'
      const name=url.pathname.split('/').at(-1) ?? ''
      console.info('SCH6 LOCAL REST failure endpoint='+(/^[a-z_]{1,90}$/.test(name)?name:'redacted')+' status='+response.status+' code='+category)
    }
    return response
  })
  try {
    const distinctFixtureId = q(own)
    expect(sql("SELECT (SELECT count(*) FROM auth.users)+(SELECT count(*) FROM public.whatsapp_connections)+(SELECT count(*) FROM public.ai_agent_tasks)+(SELECT count(*) FROM public.ai_agent_task_triggers)+(SELECT count(*) FROM public.ai_agent_task_trigger_firings)")).toBe('0')
    const networkExtensions=sql("SELECT extname FROM pg_extension WHERE extname IN ('pg_cron','pg_net','http','postgres_fdw','wrappers') ORDER BY 1")
    if(networkExtensions) console.info('Removing default extensions from disposable stack before fixtures: '+networkExtensions.split('\n').join(', '))
    // RESTRICT (the default) fails closed if a migration depends on any of these.
    // Connection and branch guards above apply to every psql call, including DDL.
    sql('DROP EXTENSION IF EXISTS pg_cron,pg_net,http,postgres_fdw,wrappers RESTRICT;')
    expect(sql("SELECT count(*) FROM pg_extension WHERE extname IN ('pg_cron','pg_net','http','postgres_fdw','wrappers')")).toBe('0')
    const policyAcl=(role: string)=>sql("SELECT has_column_privilege("+q(role)+",'public.ai_runtime_policies','native_tools_enabled','SELECT')::int||':'||has_any_column_privilege("+q(role)+",'public.ai_runtime_policies','UPDATE')::int||':'||has_any_column_privilege("+q(role)+",'public.ai_runtime_policies','INSERT')::int")
    const priorUserAcl=['anon','authenticated'].map(policyAcl)
    const priorServiceAcl=policyAcl('service_role')
    if(priorServiceAcl.startsWith('0:')) {
      console.info('SCH6 canonical baseline: runtime read columns missing; testing candidate only in this disposable database')
    }
    sql(readFileSync('_qa/plans/sof-18/SCH6_COVERAGE_SERVER_READ_CANDIDATE.sql','utf8'))
    expect(['anon','authenticated'].map(policyAcl)).toEqual(priorUserAcl)
    expect(policyAcl('service_role')).toBe('1:'+priorServiceAcl.split(':').slice(1).join(':'))
    sql("INSERT INTO auth.users(id,email,raw_user_meta_data) VALUES ("+distinctFixtureId+",'sch6-local@example.test','{\"full_name\":\"SCH6 local\"}');")
    acct = sql('SELECT account_id FROM public.profiles WHERE user_id='+q(own))
    expect(acct).toMatch(/^[0-9a-f-]{36}$/)
    const manifest = CURRENT_AGENT_TASK_PLATFORM.taskTypes.get('coverage.sourcing', 2)!
    const binding = {...defaultBuilderTaskBinding(manifest),maxTargets:1}
    const grants = [
      {toolKey:'coverage.get_rates',toolVersion:1,permission:'read' as const},
      {toolKey:'coverage.propose_offer',toolVersion:2,permission:'propose' as const},
    ]
    const builder = validateBuilderV2Configuration({config:{operationalMode:'outbound',bindings:[binding]},
      registry:CURRENT_AGENT_TASK_PLATFORM.taskTypes,revisionToolGrants:grants})
    expect(builder.issues).toEqual([])
    const A=q(acct), O=q(own), AG=q(agent), R=q(rev), P=q(provider)
    sql("BEGIN; UPDATE public.profiles SET account_role='owner' WHERE user_id="+O+";"+
      "INSERT INTO public.ai_provider_connections(id,account_id,name,preset_id,protocol,api_root,encrypted_api_key,connection_fingerprint,status) VALUES "+
      "("+[P,A,"'SCH6 fake model'","'sch6-local'","'openai'","'https://example.test/v1'","'invalid-synthetic-key'","'sch6-local'","'verified'"].join(',')+");"+
      "INSERT INTO public.ai_agents(id,account_id,slug,name,purpose,status) VALUES ("+[AG,A,"'sch6-local'","'SCH6 disposable'","'custom'","'active'"].join(',')+");"+
      "INSERT INTO public.ai_agent_revisions(id,account_id,agent_id,revision_number,status,provider_connection_id,model,operational_mode,outreach_policy,max_tool_rounds) VALUES ("+
      [R,A,AG,1,"'draft'",P,"'synthetic-model'","'outbound'",j({bindings:[binding]}),2].join(',')+");"+
      "INSERT INTO public.ai_agent_revision_capabilities(account_id,agent_revision_id,capability,granted_by) VALUES "+
      builder.capabilities.map(c=>'('+[A,R,q(c),O].join(',')+')').join(',')+";"+
      "INSERT INTO public.ai_agent_tool_grants(account_id,agent_revision_id,tool_key,tool_version,permission) VALUES "+
      grants.map(g=>'('+[A,R,q(g.toolKey),g.toolVersion,q(g.permission)].join(',')+')').join(',')+";"+
      "UPDATE public.ai_agent_revisions SET status='published' WHERE id="+R+";"+
      "UPDATE public.ai_agents SET published_revision_id="+R+" WHERE id="+AG+";"+
      "INSERT INTO public.ai_runtime_policies(account_id,multi_agent_enabled,native_tools_enabled,proposal_tools_enabled,recovery_worker_enabled,outbound_task_delivery_enabled,kill_switch,task_worker_enabled,updated_by) VALUES "+
      "("+[A,true,true,true,true,true,false,true,O].join(',')+") ON CONFLICT(account_id) DO UPDATE SET multi_agent_enabled=true,native_tools_enabled=true,proposal_tools_enabled=true,recovery_worker_enabled=true,outbound_task_delivery_enabled=true,kill_switch=false,task_worker_enabled=true;"+
      "INSERT INTO public.whatsapp_connections(id,account_id,provider,status,provider_external_id) VALUES ("+[q(wa),A,"'meta_cloud'","'connected'","'sch6-fake-route'"].join(',')+");"+
      "INSERT INTO public.contacts(id,user_id,account_id,phone,name) VALUES ("+[q(requester),O,A,"'+12025550118'","'Synthetic requester'"].join(',')+"),("+[q(supplier),O,A,"'+12025550119'","'Synthetic supplier'"].join(',')+");"+
      "INSERT INTO public.coverage_requests(id,account_id,service_id,requester_contact_id,requested_amount,reserved_amount,fulfilled_amount,currency,attributes,status,created_by) SELECT seed.id::uuid,"+
      A+",s.id,"+q(requester)+",50000,0,0,'SAR',jsonb_build_object('coverage_scope','domestic','pay_region_id',n.id,'pay_method','cash','receive_region_id',r.id,'receive_method','networks'),'active',"+O+
      " FROM public.services s JOIN public.coverage_regions n ON n.account_id=s.account_id AND n.code='sanaa' JOIN public.coverage_regions r ON r.account_id=s.account_id AND r.code='aden' CROSS JOIN (VALUES "+
      [once,recurrence,event,cancelled].map(v=>'('+q(v)+')').join(',')+
      ") seed(id) WHERE s.account_id="+A+" AND s.code='coverage'; COMMIT;")
    expect(sql('SELECT count(*) FROM public.coverage_requests WHERE account_id='+A)).toBe('4')
    noSend()

    // Local policy allows the one explicit trigger-queue call. No scheduler daemon, task-delivery worker, or app server is started.
    const due = new Date(Date.now()+15000).toISOString()
    const onceId = rule(once,'once',due)
    enable(onceId)
    expect(Date.now()).toBeLessThan(new Date(due).getTime())
    expect(await tick()).toMatchObject({materialized:{schedules:0,businessEvents:0},claimed:0})
    expect(lineage(onceId,once)).toEqual([])
    expect(sql('SELECT count(*) FROM public.ai_agent_tasks')).toBe('0')
    console.info('SCH-AC-01 before real wall-clock due: no firing and no Task')

    await new Promise(resolve=>setTimeout(resolve,Math.max(0,new Date(due).getTime()-Date.now())+300))
    const dueTick=await tick()
    const row=lineage(onceId,once)
    expect(row).toEqual([expect.objectContaining({status:'completed',matches:true,
      ref:expect.stringContaining('schedule:'+onceId+':')})])
    expect(dueTick).toMatchObject({materialized:{schedules:1,businessEvents:0},claimed:1,completed:1})
    expect(new Date(row[0].fire).toISOString()).toBe(due)
    expect(sql("SELECT status||':'||(next_fire_at IS NULL)::text FROM public.ai_agent_task_triggers WHERE id="+q(onceId))).toBe('completed:true')
    expect(await tick()).toMatchObject({materialized:{schedules:0,businessEvents:0},claimed:0})
    expect(lineage(onceId,once)).toEqual(row)
    expect(sql('SELECT count(*) FROM public.ai_agent_tasks')).toBe('1')
    noSend()
    console.info('SCH-AC-01 / SCH-AC-04 PASS: wall-clock once, durable firing joined to exactly one Coverage V2 Task, repeated tick unchanged; zero targets/runs/messages/outbound')

    const cancelId=rule(cancelled,'once',new Date(Date.now()+1500).toISOString())
    const cancelledResult=JSON.parse(sql("SET ROLE service_role; SELECT public.cancel_reviewed_agent_task_trigger("+[A,q(cancelId),O,1].join(',')+");"))
    expect(cancelledResult.cancelled).toBe(true)
    await new Promise(resolve=>setTimeout(resolve,1800))
    expect(await tick()).toMatchObject({materialized:{schedules:0,businessEvents:0},claimed:0})
    expect(lineage(cancelId,cancelled)).toEqual([])
    expect(sql('SELECT count(*) FROM public.ai_agent_tasks')).toBe('1')
    noSend()
    console.info('SCH-AC-06 local: cancelled one-time schedule stays inert past its due time; existing Task preserved')

    // Local shadow event only; no route is enabled to deliver this event.
    const eventRule=rule(event,'business_event')
    enable(eventRule)
    const matchingId=uid()
    const putEvent=(id:string,subject:string)=>{
      sql("INSERT INTO public.business_event_outbox(id,account_id,event_type,event_version,subject_type,subject_id,actor_type,actor_id,audience,channel,correlation_id,causation_id,payload,delivery_mode,status,dedupe_key) VALUES ("+
        [q(id),A,"'coverage.request.approved'",1,"'coverage_request'",q(subject),"'system'","'sch6-local'","'internal'","null",q('sch6-ci-'+id),"null",j({account_id:acct}),"'shadow'","'pending'",q('sch6-ci-'+id)].join(',')+") ON CONFLICT DO NOTHING;")
    }
    putEvent(uid(),once)
    expect(await tick()).toMatchObject({materialized:{schedules:0,businessEvents:0},claimed:0})
    putEvent(matchingId,event)
    expect(await tick()).toMatchObject({materialized:{schedules:0,businessEvents:1},claimed:1,completed:1})
    const eventRows=lineage(eventRule,event)
    expect(eventRows).toEqual([expect.objectContaining({status:'completed',matches:true,ref:'business_event:'+matchingId})])
    putEvent(matchingId,event)
    expect(await tick()).toMatchObject({materialized:{schedules:0,businessEvents:0},claimed:0})
    expect(lineage(eventRule,event)).toEqual(eventRows)
    expect(sql('SELECT count(*) FROM public.ai_agent_tasks')).toBe('2')
    noSend()
    console.info('SCH-AC-03 / SCH-AC-04 local: exact shadow event creates one durable Task; wrong subject and duplicate event are inert')

    // Simulate the first UTC tick one hour earlier; materialization/claims and
    // Task creation still use the exact application and real local database.
    const first=new Date(Date.now()-3605000)
    const second=new Date(first.getTime()+3600000)
    const recurrenceId=rule(recurrence,'recurring',first.toISOString())
    enable(recurrenceId)
    vi.useFakeTimers({toFake:['Date']})
    vi.setSystemTime(new Date(first.getTime()+300))
    try {
      expect(await tick()).toMatchObject({materialized:{schedules:1,businessEvents:0},claimed:1,completed:1})
    } finally { vi.useRealTimers() }
    const next=await tick()
    const recurrenceRows=lineage(recurrenceId,recurrence)
    expect(recurrenceRows).toEqual([
      expect.objectContaining({status:'completed',matches:true}),
      expect.objectContaining({status:'skipped',matches:false,error:'OVERLAP_REUSED_ACTIVE_TASK'}),
    ])
    expect(recurrenceRows.map((r:{fire:string})=>new Date(r.fire).toISOString())).toEqual([first.toISOString(),second.toISOString()])
    expect(next).toMatchObject({materialized:{schedules:1,businessEvents:0},claimed:1,skipped:1})
    expect(await tick()).toMatchObject({materialized:{schedules:0,businessEvents:0},claimed:0})
    expect(sql('SELECT count(*) FROM public.ai_agent_tasks')).toBe('3')
    noSend()
    console.info('SCH-AC-02 local simulated clock: two UTC occurrences, second skipped by the approved overlap policy; no duplicate Task')

  } finally {
    vi.unstubAllGlobals()
  }
}, 90000)
