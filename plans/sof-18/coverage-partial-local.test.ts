import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { defaultBuilderTaskBinding, validateBuilderV2Configuration } from './builder-v2'
import { CURRENT_AGENT_TASK_PLATFORM } from './current-platform'
import { startCoverageSourcingTask } from '@/lib/services/coverage/agent-task-service'
import { correlateInboundTaskReply } from './reply-correlation'
import { handleCoverageSupplierTaskReply } from '@/lib/services/coverage/supplier-task-workflow'

const uid = () => randomUUID()
const q = (s: string) => "'" + s.replaceAll("'", "''") + "'"
const j = (x: unknown) => q(JSON.stringify(x)) + '::jsonb'
const own = uid(), agent = uid(), rev = uid(), provider = uid(), wa = uid()
const requester = uid(), supplier = uid(), supplierB = uid(), request = uid()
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
it('Coverage V2: partial supplier quote remains durable and non-activating', async () => {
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
    sql(readFileSync('_qa/plans/sof-18/SCH6_COVERAGE_SERVER_READ_REVIEW.sql','utf8'))
    expect(['anon','authenticated'].map(policyAcl)).toEqual(priorUserAcl)
    expect(policyAcl('service_role')).toBe('1:'+priorServiceAcl.split(':').slice(1).join(':'))
    sql("INSERT INTO auth.users(id,email,raw_user_meta_data) VALUES ("+distinctFixtureId+",'sch6-local@example.test','{\"full_name\":\"SCH6 local\"}');")
    acct = sql('SELECT account_id FROM public.profiles WHERE user_id='+q(own))
    expect(acct).toMatch(/^[0-9a-f-]{36}$/)
    const manifest = CURRENT_AGENT_TASK_PLATFORM.taskTypes.get('coverage.sourcing', 2)!
    const binding = {...defaultBuilderTaskBinding(manifest),maxTargets:2}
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
      [request].map(v=>'('+q(v)+')').join(',')+
      ") seed(id) WHERE s.account_id="+A+" AND s.code='coverage'; COMMIT;")
    expect(sql('SELECT count(*) FROM public.coverage_requests WHERE account_id='+A)).toBe('1')
    noSend()

    sql("INSERT INTO public.contacts(id,user_id,account_id,phone,name) VALUES ("+[q(supplierB),O,A,"'+12025550120'","'Synthetic supplier B'"].join(',')+");")
    const created=await startCoverageSourcingTask({accountId:acct,coverageRequestId:request,
      agentId:agent,actorUserId:own,approvedRevisionId:rev,whatsappConnectionId:wa,
      requestedTaskTypeVersion:2,manualSubmissionId:uid(),selectedContactIds:[supplier,supplierB]})
    expect(created.created).toBe(true)
    const task=q(created.taskId)
    const fixture=(contact:string, label:string, text:string)=>{
      const conv=uid(),target=uid(),out=uid(),msg=uid()
      sql("INSERT INTO public.conversations(id,user_id,account_id,contact_id) VALUES ("+[q(conv),O,A,q(contact)].join(',')+");"+
        "INSERT INTO public.messages(id,conversation_id,sender_type,content_type,content_text,message_id,status) VALUES ("+
          [q(out),q(conv),"'bot'","'text'","'Fabricated historical fixture; no delivery'",q('local-out-'+label),"'sent'"].join(',')+");"+
        "INSERT INTO public.ai_agent_task_targets(id,account_id,task_id,contact_id,counterparty_role,status,conversation_id,attempt_count,first_contacted_at,last_outbound_message_id,idempotency_key,resolver_key,resolver_version) VALUES ("+
          [q(target),A,task,q(contact),"'coverage_supplier'","'awaiting_reply'",q(conv),1,'now()',q(out),q('local-target-'+label),"'coverage.supplier_candidates'",2].join(',')+");"+
        "INSERT INTO public.messages(id,conversation_id,sender_type,content_type,content_text,message_id,status,reply_to_message_id) VALUES ("+
          [q(msg),q(conv),"'customer'","'text'",q(text),q('local-in-'+label),"'delivered'",q(out)].join(',')+");")
      return {conv,target,out,msg,contact}
    }
    sql("UPDATE public.ai_agent_tasks SET status='running',started_at=now() WHERE account_id="+A+" AND id="+task)
    const response=fixture(supplierB,'review-only','نعم المسار مطابق، أستطيع توفير 20000 ريال')
    const routed=await correlateInboundTaskReply({accountId:acct,conversationId:response.conv,
      inboundMessageId:response.msg,replyToMessageId:response.out,hasHumanAssignee:false})
    expect(routed.status).toBe('matched')
    const runId=routed.signal?.runId
    expect(runId).toMatch(/^[0-9a-f-]{36}$/)
    if(!runId) throw Error('MISSING_LOCAL_INBOUND_RUN')
    const worker='sch6-local-proposal-check'
    expect(sql("SET ROLE service_role; SELECT public.claim_inbound_agent_run_v1("+
      [A,q(runId),q(worker),120].join(',')+");")).toBe('1')
    const input={accountId:acct,taskId:created.taskId,taskTargetId:response.target,contactId:response.contact,
      conversationId:response.conv,sourceMessageId:response.msg,runId}
    // Reply processing is a distinct read surface from scheduling. The clean
    // replay plus narrowed scheduler candidate denied the status filter.
    expect(sql("SELECT has_column_privilege('service_role','public.coverage_regions','status','SELECT')")).toBe('f')
    const beforeBrowserRead=sql("SELECT has_column_privilege('anon','public.coverage_regions','status','SELECT')::int||':'||has_column_privilege('authenticated','public.coverage_regions','status','SELECT')::int")
    sql('GRANT SELECT(status) ON public.coverage_regions TO service_role;')
    expect(sql("SELECT has_column_privilege('anon','public.coverage_regions','status','SELECT')::int||':'||has_column_privilege('authenticated','public.coverage_regions','status','SELECT')::int")).toBe(beforeBrowserRead)
    const first=await handleCoverageSupplierTaskReply(input)
    expect(first?.text).toContain('العمولة')
    const getRow=()=>JSON.parse(sql("SELECT jsonb_build_object('contact',contact_id,'stage',stage,'version',version,'amount',offered_amount::text,'commission',commission_per_thousand,'last',last_inbound_message_id,'change',change_request_id) FROM public.ai_agent_coverage_supplier_negotiations WHERE account_id="+A+" AND task_id="+task+" AND task_target_id="+q(response.target)))
    const draft=getRow()
    expect(draft).toEqual({contact:response.contact,stage:'commission',version:1,amount:expect.stringMatching(/^20000(?:\.0+)?$/),commission:null,last:response.msg,change:null})
    const replay=await handleCoverageSupplierTaskReply(input)
    expect(replay?.text).toContain('لن يُنشأ')
    expect(getRow()).toEqual(draft)
    expect(sql("SELECT count(*) FROM public.change_requests WHERE account_id="+A)).toBe('0')
    expect(sql("SELECT count(*) FROM public.coverage_offers WHERE account_id="+A)).toBe('0')
    expect(sql("SELECT reserved_amount::text||':'||fulfilled_amount::text FROM public.coverage_requests WHERE account_id="+A+" AND id="+q(request))).toMatch(/^0(?:\.0+)?:0(?:\.0+)?$/)
    expect(sql("SELECT count(*) FROM public.ai_agent_task_outbound_messages")).toBe('0')
    expect(sql("SELECT count(*) FROM public.ai_agent_runs WHERE run_mode='outbound'")).toBe('0')
    expect(sql("SELECT count(*) FROM public.messages")).toBe('2')
    console.info('CV-03 durable partial quote PASS: real handler stored amount and missing commission; replay preserved one draft, no approval, offer, reservation or outbound')
  } finally {
    vi.unstubAllGlobals()
  }
}, 90000)
