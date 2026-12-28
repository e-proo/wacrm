// Read-only offline comparator for pinned hosted TEST. Never applies a migration.
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
function canonical(value) {
  if (Array.isArray(value)) return '['+value.map(canonical).join(',')+']'
  if (value && typeof value==='object') return '{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}'
  return JSON.stringify(value)
}
export function validateCutover({manifest:m,projectRef,stage,snapshot,previous}) {
  const stages=['baseline','A','B','D']
  const index=stages.indexOf(stage)
  const require=(ok,code)=>{if(!ok)throw new Error(code)}
  const same=(a,b)=>canonical(a)===canonical(b)
  const md5=x=>typeof x==='string'&&/^[0-9a-f]{32}$/.test(x)
  require(m?.status==='REVIEW_ONLY_NOT_APPROVED'&&m.schemaVersion===1,'MANIFEST_INVALID')
  require(projectRef===m.projectRef&&projectRef==='pqirsnfupofhulmewakq','PROJECT_MISMATCH')
  require(index>=0,'STAGE_INVALID')
  const rows=(array,keys,key,code)=>{
    require(Array.isArray(array)&&array.length===keys.length,code)
    const map=new Map(array.map(item=>[item?.[key],item]))
    require(map.size===keys.length&&keys.every(k=>map.has(k)),code)
    return map
  }
  function inspect(s,i) {
    require(s?.cutover_schema_version===1&&s.snapshot_timezone===m.baselineTimezone,'SNAPSHOT_FORMAT_OR_TIMEZONE')
    require(typeof s.observed_at==='string'&&Number.isFinite(Date.parse(s.observed_at))&&Date.parse(s.observed_at)>=Date.parse(m.baselineObservedAt),'SNAPSHOT_TIME')
    require(s.ledger_count===m.baseLedgerCount+i,'LEDGER_COUNT')
    const l=s.cutover_ledger
    require(l?.base_md5===m.baseLedgerMd5&&same(l.maintenance_entries,m.maintenancePrefix),'HISTORICAL_LEDGER_DRIFT')
    require(Array.isArray(l.abd_entries)&&l.abd_entries.length===i,'ABD_LEDGER_COUNT')
    let last=m.maintenancePrefix.at(-1).version
    l.abd_entries.forEach((entry,j)=>{
      require(entry?.name===m.candidates[j].name&&typeof entry.version==='string'&&/^\d{14}$/.test(entry.version)&&entry.version>last,'ABD_LEDGER_ORDER')
      last=entry.version
    })
    require(s.ledger_tail?.[0]?.version===last&&s.ledger_tail?.[0]?.name===(i?m.candidates[i-1].name:m.maintenancePrefix.at(-1).name),'LEDGER_TAIL')
    require(same(s.policies,m.baselinePolicies)&&s.policies.worker_not_paused===0&&s.policies.outbound_not_disabled===0,'RUNTIME_FLAGS_OR_ACCOUNTS_CHANGED')
    require(same(s.blockers,m.baselineBlockers)&&s.blockers.active_leases===0&&s.blockers.unsettled_tasks===0&&s.blockers.unsettled_outbound===0&&s.blockers.unsettled_firings===0,'WORK_STATE_CHANGED')
    require(s.conservative_quiescence_snapshot_pass===false,'CONSERVATIVE_GATE_CHANGED')
    require(same(s.cutover_data,m.baselineData),'CONTROL_DATA_CHANGED')
    require(same(s.recovery_catalog,m.recovery),'RECOVERY_CATALOG_DRIFT')
    require(s.profile_effective_md5===m.baselineProfileEffectiveMd5,'PROFILE_EFFECTIVE_ACL_CHANGED')
    require(s.a_dependencies?.membership_select===true&&s.a_dependencies.membership_lock===true&&s.a_dependencies.audit_select===true&&s.a_dependencies.audit_insert===true,'A_DEPENDENCY_ACL')
    const changed=new Set(m.candidates.slice(0,i).flatMap(c=>c.surfaces))
    const catalog=rows(s.cutover_catalog,m.baselineCatalog.map(x=>x.name),'name','CATALOG_SURFACES')
    for(const base of m.baselineCatalog){
      const now=catalog.get(base.name)
      require(md5(now.acl_md5)&&now.rls_md5===base.rls_md5,'RLS_OR_CATALOG_DRIFT:'+base.name)
      if(!changed.has(base.name))require(now.acl_md5===base.acl_md5,'UNTOUCHED_ACL_CHANGED:'+base.name)
    }
    const keyed=arr=>arr.map(x=>({...x,key:x.name+':'+x.role_name}))
    require(Array.isArray(s.control_surface_acl),'CONTROL_ACL_MISSING')
    const acl=rows(keyed(s.control_surface_acl),keyed(m.baselineControlAcl).map(x=>x.key),'key','CONTROL_ACL_SURFACES')
    for(const base of keyed(m.baselineControlAcl)){
      const now=acl.get(base.key)
      require(now.present===true&&now.rls===true,'RLS_MISSING:'+base.key)
      if(!changed.has(base.name)||base.role_name==='service_role'){
        require(same(now,base),'EFFECTIVE_ACL_CHANGED:'+base.key)
      }else{
        require(now.can_select===(base.role_name==='authenticated'?true:base.can_select),'READ_ACL_CHANGED:'+base.key)
        require(['can_insert','can_update','can_delete','can_truncate'].every(k=>now[k]===false),'BROWSER_MUTATION_REMAINS:'+base.key)
      }
    }
    const rpcs=rows(s.paired_release_rpcs,['runtime_settings','outreach_suppression'],'name','PAIRED_RPC_LIST')
    const a=rpcs.get('runtime_settings'), c=rpcs.get('outreach_suppression')
    const absent=x=>x.present===false&&x.anon_exec===null&&x.authenticated_exec===null&&x.service_exec===null
    require(absent(c)&&s.suppression_receipts_present===false,'C_PRESENT_OR_ACL_CHANGED')
    if(i===0)require(absent(a)&&s.a_catalog===null&&s.runtime_policy_rpc_present===false,'A_PRESENT_BEFORE_CUTOVER')
    else require(a.present===true&&a.anon_exec===false&&a.authenticated_exec===false&&a.service_exec===true&&s.runtime_policy_rpc_present===true&&s.a_catalog?.body_md5===m.aBodyMd5&&s.a_catalog.owner==='postgres'&&s.a_catalog.security_definer===false&&same(s.a_catalog.config,['search_path=""']),'A_RPC_CONTRACT')
    return {catalog,entries:l.abd_entries}
  }
  const current=inspect(snapshot,index)
  if(index===0)require(previous===undefined||previous===null,'BASELINE_PREVIOUS_NOT_ALLOWED')
  else {
    require(previous!=null,'PREVIOUS_STAGE_REQUIRED')
    const prior=inspect(previous,index-1)
    require(Date.parse(snapshot.observed_at)>=Date.parse(previous.observed_at),'SNAPSHOT_ORDER')
    require(same(current.entries.slice(0,-1),prior.entries),'PREVIOUS_ABD_LEDGER_DRIFT')
    const changedNow=new Set(m.candidates[index-1].surfaces)
    for(const [name,record] of current.catalog)if(!changedNow.has(name))require(record.acl_md5===prior.catalog.get(name).acl_md5,'BETWEEN_STAGE_ACL_DRIFT:'+name)
    if(index>1)require(same(snapshot.a_catalog,previous.a_catalog),'A_RPC_CHANGED_BETWEEN_STAGES')
  }
  return {status:'CATALOG_CHECK_PASS',stage,projectRef,observedAt:snapshot.observed_at,ledgerCount:snapshot.ledger_count,authorization:false,releaseReady:false}
}
const manifestUrl=new URL('./abd-cutover-manifest.json',import.meta.url)
export function loadManifest(){return JSON.parse(readFileSync(manifestUrl,'utf8'))}
function readSnapshot(path){
  const value=JSON.parse(readFileSync(path,'utf8'))
  // Accept psql JSON output, a single SQL row, or the unwrapped observation.
  return Array.isArray(value)?(value.length===1?value[0]?.rollout_observation:null):(value?.rollout_observation??value)
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const [projectRef,stage,current,prior,...extra]=process.argv.slice(2)
  try{
    if(!projectRef||!stage||!current||extra.length)throw new Error('USAGE: node verify-abd-cutover.mjs <project-ref> <baseline|A|B|D> <snapshot.json> [previous.json]')
    console.log(JSON.stringify(validateCutover({manifest:loadManifest(),projectRef,stage,snapshot:readSnapshot(current),previous:prior?readSnapshot(prior):undefined}),null,2))
  }catch(error){
    // Never dump snapshots, connection strings, SQL or raw payloads.
    console.error('CUTOVER_CHECK_FAILED: '+(error instanceof SyntaxError?'INVALID_JSON':error?.code?'FILE_READ_FAILED':error?.message??'UNKNOWN'))
    process.exitCode=1
  }
}
