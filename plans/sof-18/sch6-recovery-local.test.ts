import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { defaultBuilderTaskBinding, validateBuilderV2Configuration } from './builder-v2'
import { CURRENT_AGENT_TASK_PLATFORM, CURRENT_AGENT_TASK_TRIGGER_REGISTRY } from './current-platform'
import { normalizeAgentTaskTriggerFiring } from './triggers'
import { processAgentTaskTriggerQueue } from './trigger-worker'

const uid = () => randomUUID()
const q = (s: string) => "'" + s.replaceAll("'", "''") + "'"
const j = (x: unknown) => q(JSON.stringify(x)) + '::jsonb'
const own = uid(), agent = uid(), rev = uid(), provider = uid(), wa = uid()
const requester = uid(), supplier = uid(), recover = uid(), denied = uid()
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

it('SCH-AC-05 and 07: isolated restart after Task creation and disabled-runtime fences', async () => {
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
      [recover,denied].map(v=>'('+q(v)+')').join(',')+
      ") seed(id) WHERE s.account_id="+A+" AND s.code='coverage'; COMMIT;")
    expect(sql('SELECT count(*) FROM public.coverage_requests WHERE account_id='+A)).toBe('2')
    noSend()

    const A0=q(acct)
    const taskCount=()=>Number(sql('SELECT count(*) FROM public.ai_agent_tasks WHERE account_id='+A0))
    const pastDue=()=>new Date(Date.now()-1000).toISOString()
    const recoveryRule=rule(recover,'once',pastDue())
    enable(recoveryRule)
    // Model a process exit precisely after the real handler created a durable
    // Task, but before it could finalize its firing. Do not start the delivery job.
    const produced=JSON.parse(sql("SET ROLE service_role; SELECT public.materialize_agent_task_trigger_firings(clock_timestamp(),1);"))
    expect(produced).toMatchObject({schedule_firings:1,business_event_firings:0})
    const oldClaim=JSON.parse(sql("SET ROLE service_role; SELECT public.claim_next_agent_task_trigger_firing('sch6-disposable-first',120);"))
    const oldFiring=normalizeAgentTaskTriggerFiring(oldClaim)
    expect(oldFiring?.triggerId).toBe(recoveryRule)
    if(!oldFiring) throw Error('SCH6_LOCAL_MISSING_FIRING')
    const handler=CURRENT_AGENT_TASK_TRIGGER_REGISTRY.get('coverage.sourcing',2)
    if(!handler) throw Error('SCH6_LOCAL_MISSING_HANDLER')
    const started=await handler.start(oldFiring)
    expect(started.created).toBe(true)
    expect(taskCount()).toBe(1)
    expect(lineage(recoveryRule,recover)).toEqual([expect.objectContaining({status:'claimed',matches:false})])
    noSend()

    // Move only this synthetic lease expiration into the past, not its IDs,
    // schedule, execution history, task state or timestamps linked to policy.
    expect(sql("UPDATE public.ai_agent_task_trigger_firings SET lease_expires_at=now()-interval '1 second' WHERE id="+q(oldFiring.firingId)+" AND account_id="+A0+" AND status='claimed' RETURNING id;")).toBe(oldFiring.firingId)
    expect(await tick()).toMatchObject({materialized:{schedules:0,businessEvents:0},claimed:1,completed:1})
    const afterRecovery=lineage(recoveryRule,recover)
    expect(afterRecovery).toEqual([expect.objectContaining({status:'completed',matches:true})])
    expect(sql("SELECT task_id FROM public.ai_agent_task_trigger_firings WHERE id="+q(oldFiring.firingId))).toBe(started.taskId)
    expect(sql("SET ROLE service_role; SELECT public.complete_agent_task_trigger_firing(" +
      [q(oldFiring.firingId),q(oldClaim.claim_owner),q(started.taskId)].join(',') + ");")).toBe('f')
    expect(taskCount()).toBe(1)
    noSend()
    console.info('SCH-AC-05 isolated restart: actual handler-created Task reused; expired claim owner rejected; zero targets/runs/messages/outbound')

    const deniedRule=rule(denied,'once',pastDue())
    enable(deniedRule)
    // Keep scheduling rule enabled to exercise account-level suppression.
    sql("UPDATE public.ai_runtime_policies SET task_worker_enabled=false, outbound_task_delivery_enabled=false WHERE account_id="+A0)
    expect(await tick()).toMatchObject({materialized:{schedules:0,businessEvents:0},claimed:0})
    expect(lineage(deniedRule,denied)).toEqual([])
    expect(taskCount()).toBe(1)
    sql("UPDATE public.ai_runtime_policies SET task_worker_enabled=true WHERE account_id="+A0)
    expect(await tick()).toMatchObject({materialized:{schedules:1,businessEvents:0},claimed:1,failed:1,completed:0})
    expect(lineage(deniedRule,denied)).toEqual([expect.objectContaining({
      status:'failed',error:'COVERAGE_SOURCING_RUNTIME_NOT_READY',matches:false,ref:null,
    })])
    expect(taskCount()).toBe(1)
    noSend()
    console.info('SCH-AC-07 local runtime flags: account pause prevented a firing; disabled delivery policy refused Task creation; zero delivery')
  } finally {
    vi.unstubAllGlobals()
  }
}, 90000)
