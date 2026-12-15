import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { defaultBuilderTaskBinding, validateBuilderV2Configuration } from './builder-v2'
import { CURRENT_AGENT_TASK_PLATFORM } from './current-platform'
import { startCoverageSourcingTask } from '@/lib/services/coverage/agent-task-service'
import { correlateInboundTaskReply } from './reply-correlation'

const uid = () => randomUUID()
const q = (s: string) => "'" + s.replaceAll("'", "''") + "'"
const j = (x: unknown) => q(JSON.stringify(x)) + '::jsonb'
const own = uid(), agent = uid(), rev = uid(), provider = uid(), wa = uid()
const requester = uid(), supplier = uid(), request = uid(), secondRequest = uid()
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
it('Coverage V2: ambiguous inbound keeps both historical tasks untouched; explicit reply resolves', async () => {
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
      [request,secondRequest].map(v=>'('+q(v)+')').join(',')+
      ") seed(id) WHERE s.account_id="+A+" AND s.code='coverage'; COMMIT;")
    expect(sql('SELECT count(*) FROM public.coverage_requests WHERE account_id='+A)).toBe('2')
    noSend()

    const args={accountId:acct,agentId:agent,actorUserId:own,approvedRevisionId:rev,
      whatsappConnectionId:wa,requestedTaskTypeVersion:2 as const,selectedContactIds:[supplier]}
    const one=await startCoverageSourcingTask({...args,coverageRequestId:request,manualSubmissionId:uid()})
    const two=await startCoverageSourcingTask({...args,coverageRequestId:secondRequest,manualSubmissionId:uid()})
    expect(one.created && two.created && one.taskId !== two.taskId).toBe(true)
    const conv=uid()
    sql("INSERT INTO public.conversations(id,user_id,account_id,contact_id) VALUES ("+[q(conv),O,A,q(supplier)].join(',')+");")
    sql("UPDATE public.ai_agent_tasks SET status='running',started_at=now() WHERE account_id="+A+" AND id IN("+[q(one.taskId),q(two.taskId)].join(',')+");")
    function canned(taskId:string,label:string) {
      const id=uid(), outbound=uid()
      sql("INSERT INTO public.messages(id,conversation_id,sender_type,content_type,content_text,message_id,status) VALUES ("+
        [q(outbound),q(conv),"'bot'","'text'","'Fabricated historical fixture; never sent'",q('local-ambiguous-historical-'+label),"'sent'"].join(',')+");"+
        "INSERT INTO public.ai_agent_task_targets(id,account_id,task_id,contact_id,counterparty_role,status,conversation_id,attempt_count,first_contacted_at,last_outbound_message_id,idempotency_key,resolver_key,resolver_version) VALUES ("+
        [q(id),A,q(taskId),q(supplier),"'coverage_supplier'","'awaiting_reply'",q(conv),1,'now()',q(outbound),q('local-ambiguous-target-'+label),"'coverage.supplier_candidates'",2].join(',')+");")
      return {id,outbound,taskId}
    }
    const targetA=canned(one.taskId,'a')
    const targetB=canned(two.taskId,'b')
    function inbound(label:string, replyTo:string|null) {
      const msg=uid()
      sql("INSERT INTO public.messages(id,conversation_id,sender_type,content_type,content_text,message_id,status,reply_to_message_id) VALUES ("+
        [q(msg),q(conv),"'customer'","'text'","'Synthetic follow-up'",q('local-ambiguous-in-'+label),"'delivered'",replyTo ? q(replyTo) : 'null'].join(',')+");")
      return msg
    }
    const loose=inbound('no-context',null)
    const route=(msg:string, replyTo:string|null)=>correlateInboundTaskReply({
      accountId:acct,conversationId:conv,inboundMessageId:msg,replyToMessageId:replyTo,hasHumanAssignee:false
    })
    for(let i=0;i<2;i++) {
      expect(await route(loose,null)).toMatchObject({status:'ambiguous',reason:'multiple_active_task_targets',candidateCount:2,signal:null})
      expect(sql("SELECT count(*) FROM public.ai_agent_runs WHERE account_id="+A)).toBe('0')
      expect(sql("SELECT count(*) FROM public.ai_agent_task_targets WHERE account_id="+A+" AND status='awaiting_reply'")).toBe('2')
    }
    expect(sql("SELECT count(*) FROM public.messages WHERE id="+q(loose)+" AND conversation_id="+q(conv))).toBe('1')
    const explicit=inbound('exact-context',targetB.outbound)
    expect(await route(explicit,targetB.outbound)).toMatchObject({status:'matched'})
    const bound=sql("SELECT task_id::text||':'||task_target_id::text FROM public.ai_agent_runs WHERE inbound_message_id="+q(explicit)+" AND account_id="+A+" AND run_mode='inbound'")
    expect(bound).toBe(targetB.taskId+':'+targetB.id)
    expect(sql("SELECT status FROM public.ai_agent_task_targets WHERE id="+q(targetA.id))).toBe('awaiting_reply')
    expect(sql("SELECT status FROM public.ai_agent_task_targets WHERE id="+q(targetB.id))).toBe('replied')
    expect(sql("SELECT count(*) FROM public.ai_agent_runs WHERE account_id="+A)).toBe('1')
    expect(sql("SELECT count(*) FROM public.ai_agent_task_outbound_messages")).toBe('0')
    expect(sql("SELECT count(*) FROM public.messages")).toBe('4')
    console.info('CV-04 ambiguity PASS: two valid candidates kept unassigned on repeat, inbound retained; exact reply bound only intended task; zero outbound rows and no provider calls')
  } finally {
    vi.unstubAllGlobals()
  }
}, 90000)
