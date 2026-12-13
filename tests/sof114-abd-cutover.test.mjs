import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {loadManifest,validateCutover} from '../plans/sof-114/verify-abd-cutover.mjs'
const m=loadManifest()
const projectRef=m.projectRef
const base={
  cutover_schema_version:1,snapshot_timezone:m.baselineTimezone,observed_at:m.baselineObservedAt,
  ledger_count:m.baseLedgerCount,ledger_tail:[m.maintenancePrefix.at(-1)],
  cutover_ledger:{base_md5:m.baseLedgerMd5,maintenance_entries:m.maintenancePrefix,abd_entries:[]},
  policies:m.baselinePolicies,blockers:m.baselineBlockers,conservative_quiescence_snapshot_pass:false,
  cutover_data:m.baselineData,recovery_catalog:m.recovery,cutover_catalog:m.baselineCatalog,
  control_surface_acl:m.baselineControlAcl,profile_effective_md5:m.baselineProfileEffectiveMd5,
  a_dependencies:{membership_select:true,membership_lock:true,audit_select:true,audit_insert:true},
  paired_release_rpcs:['runtime_settings','outreach_suppression'].map(name=>({name,present:false,anon_exec:null,authenticated_exec:null,service_exec:null})),
  suppression_receipts_present:false,runtime_policy_rpc_present:false,a_catalog:null,
}
function simulate(m,base,stageIndex) {
  const s=JSON.parse(JSON.stringify(base));
  const candidates=m.candidates.slice(0,stageIndex);
  s.ledger_count=m.baseLedgerCount+stageIndex;
  s.cutover_ledger.abd_entries=candidates.map((c,i)=>({name:c.name,version:'2026121303000'+(i+1)}));
  if(stageIndex){
    s.ledger_tail=[s.cutover_ledger.abd_entries.at(-1)];
    s.a_catalog={body_md5:m.aBodyMd5,owner:'postgres',security_definer:false,config:['search_path=""']};
    s.runtime_policy_rpc_present=true;
    Object.assign(s.paired_release_rpcs.find(x=>x.name==='runtime_settings'),{present:true,anon_exec:false,authenticated_exec:false,service_exec:true});
    const changed=new Set(candidates.flatMap(c=>c.surfaces));
    for(const x of s.cutover_catalog)if(changed.has(x.name))x.acl_md5='a'.repeat(32);
    for(const x of s.control_surface_acl)if(changed.has(x.name)&&x.role_name!=='service_role'){
      if(x.role_name==='authenticated')x.can_select=true;
      for(const k of ['can_insert','can_update','can_delete','can_truncate'])x[k]=false;
    }
  }
  return s;
}
const series=[base,...[1,2,3].map(i=>simulate(m,base,i))]
const stages=['baseline','A','B','D']
const check=(i,s=series[i],previous=i?series[i-1]:undefined,ref=projectRef)=>validateCutover({manifest:m,projectRef:ref,stage:stages[i],snapshot:s,previous})
test('source blobs and exact A body match the green review manifest',()=>{
  for(const c of m.candidates){
    const bytes=readFileSync(new URL('../'+c.source,import.meta.url))
    const blob=createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex')
    assert.equal(blob,c.gitBlob)
    if(c.stage==='A')assert.equal(createHash('md5').update(bytes.toString('utf8').split('$fn$')[1]).digest('hex'),m.aBodyMd5)
  }
})
for(let i=0;i<4;i++)test('accepts exact '+stages[i]+' snapshot without granting release authority',()=>{
  const r=check(i)
  assert.equal(r.status,'CATALOG_CHECK_PASS')
  assert.equal(r.authorization,false)
  assert.equal(r.releaseReady,false)
})
const cases=[
 ['wrong ledger count',s=>s.ledger_count++,/LEDGER_COUNT/],
 ['historical ledger drift',s=>s.cutover_ledger.base_md5='0'.repeat(32),/HISTORICAL_LEDGER_DRIFT/],
 ['wrong migration order',s=>s.cutover_ledger.abd_entries.reverse(),/ABD_LEDGER_ORDER/],
 ['wrong ledger tail',s=>s.ledger_tail=[{...s.ledger_tail[0],version:'20261213000000'}],/LEDGER_TAIL/],
 ['new lease',s=>s.blockers.active_leases=1,/WORK_STATE_CHANGED/],
 ['enabled worker',s=>s.policies.worker_not_paused=1,/RUNTIME_FLAGS/],
 ['held Run data changed',s=>s.cutover_data.find(x=>x.name==='ai_agent_runs').data_md5='0'.repeat(32),/CONTROL_DATA_CHANGED/],
 ['new outbound row',s=>s.cutover_data.find(x=>x.name==='ai_agent_task_outbound_messages').rows++,/CONTROL_DATA_CHANGED/],
 ['recovery grant drift',s=>s.recovery_catalog[0].anon_exec=true,/RECOVERY_CATALOG_DRIFT/],
 ['C RPC installed',s=>s.paired_release_rpcs.find(x=>x.name==='outreach_suppression').present=true,/C_PRESENT/],
 ['C receipts installed',s=>s.suppression_receipts_present=true,/C_PRESENT/],
 ['C ACL changed',s=>s.cutover_catalog.find(x=>x.name==='ai_outreach_contact_controls').acl_md5='0'.repeat(32),/UNTOUCHED_ACL_CHANGED/],
 ['RLS changed',s=>s.cutover_catalog[0].rls_md5='0'.repeat(32),/RLS_OR_CATALOG_DRIFT/],
 ['TRUNCATE remains',s=>s.control_surface_acl.find(x=>x.name==='ai_runtime_policies'&&x.role_name==='anon').can_truncate=true,/BROWSER_MUTATION_REMAINS/],
 ['authenticated read lost',s=>s.control_surface_acl.find(x=>x.name==='ai_agent_tasks'&&x.role_name==='authenticated').can_select=false,/READ_ACL_CHANGED/],
 ['service write lost',s=>s.control_surface_acl.find(x=>x.name==='ai_agent_tasks'&&x.role_name==='service_role').can_update=false,/EFFECTIVE_ACL_CHANGED/],
 ['A body mismatch',s=>s.a_catalog.body_md5='0'.repeat(32),/A_RPC_CONTRACT/],
 ['A service grant lost',s=>s.paired_release_rpcs.find(x=>x.name==='runtime_settings').service_exec=false,/A_RPC_CONTRACT/],
 ['profile effective ACL changed',s=>s.profile_effective_md5='0'.repeat(32),/PROFILE_EFFECTIVE_ACL_CHANGED/],
 ['A lock grant lost',s=>s.a_dependencies.membership_lock=false,/A_DEPENDENCY_ACL/],
 ['missing control table',s=>s.cutover_catalog.pop(),/CATALOG_SURFACES/],
 ['missing snapshot timezone',s=>delete s.snapshot_timezone,/SNAPSHOT_FORMAT_OR_TIMEZONE/],
 ['false release readiness',s=>s.conservative_quiescence_snapshot_pass=true,/CONSERVATIVE_GATE_CHANGED/],
]
for(const [name,mutate,pattern] of cases)test('rejects '+name,()=>{
  const s=structuredClone(series[3]);mutate(s);assert.throws(()=>check(3,s),pattern)
})
test('rejects skipped stage and wrong project',()=>{
  assert.throws(()=>check(3,series[3],series[1]),/LEDGER_COUNT/)
  assert.throws(()=>check(3,series[3],null),/PREVIOUS_STAGE_REQUIRED/)
  assert.throws(()=>check(0,base,undefined,'wrong-project'),/PROJECT_MISMATCH/)
})
test('rejects drift in already applied ACL between B and D',()=>{
  const s=structuredClone(series[3])
  s.cutover_catalog.find(x=>x.name==='ai_runtime_policies').acl_md5='b'.repeat(32)
  assert.throws(()=>check(3,s),/BETWEEN_STAGE_ACL_DRIFT/)
})

test('rejects historical A/B ledger versions altered between stages',()=>{
  const s=structuredClone(series[3]);s.cutover_ledger.abd_entries[0].version='20261213020000'
  assert.throws(()=>check(3,s),/PREVIOUS_ABD_LEDGER_DRIFT/)
})
