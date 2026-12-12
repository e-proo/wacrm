import type {SupabaseClient} from '@supabase/supabase-js'
import {loadAccountRuntimePolicy} from '@/lib/ai/runtime/runtime-policy'
import {isOpenWATestProject} from '@/lib/whatsapp/transport/guardrails'
import {assertOpenWAOperationalSendAllowed,openWAOperationalGateMode} from '@/lib/whatsapp/transport/openwa/operational-consent-gate'
import {OpenWAPreDispatchDenied} from '@/lib/whatsapp/transport/openwa/pre-dispatch-denied'
import {inspectFrozenTaskRecipientConsent} from './recipient-consent-evidence'
import {deferredTestOpenWATaskReason} from './test-openwa-task-admission'
import {observedSuppression,type CoveragePreflightInput,type CoveragePreflight,type RecipientPreview} from './coverage-preflight-contract'

/** Read-only, explicit operator request. No claims, reserve, provider calls or
 * consent writes. Every selected ID is represented, even if missing/foreign.
 * The existing identity resolver is bounded to batches of four (max 20).
 */
export async function inspectCoveragePreflight(db:SupabaseClient,accountId:string,input:CoveragePreflightInput):Promise<CoveragePreflight>{
  const ids=[...input.contactIds],connectionId=input.connectionId
  const [contacts,request,controls,policy,connection]=await Promise.all([
    db.from('contacts').select('id,name').eq('account_id',accountId).in('id',ids).limit(ids.length),
    db.from('coverage_requests').select('id,status,requester_contact_id').eq('account_id',accountId).eq('id',input.coverageRequestId).maybeSingle(),
    db.from('ai_outreach_contact_controls').select('contact_id,state,suppressed_until').eq('account_id',accountId).eq('channel','whatsapp').in('contact_id',ids).limit(ids.length),
    loadAccountRuntimePolicy(db,accountId),
    connectionId?db.from('whatsapp_connections').select('id,provider,status,archived_at,session_id').eq('account_id',accountId).eq('id',connectionId).maybeSingle():Promise.resolve({data:null,error:null}),
  ])
  if(contacts.error||request.error||controls.error||connection.error||!Array.isArray(contacts.data)||!Array.isArray(controls.data))throw Error('preflight_unavailable')
  const controlRows=controls.data
  const now=Date.now()
  const contactMap=new Map(contacts.data.map(c=>[c.id,c]))
  const recipients:RecipientPreview[]=ids.map(contactId=>{
    const c=contactMap.get(contactId)
    return {contactId,name:typeof c?.name==='string'?c.name:null,
      selection:!c?'missing':request.data?.requester_contact_id===contactId?'requester':'present',
      suppression:c?observedSuppression(controlRows.filter(r=>r.contact_id===contactId),now):'unknown',
      evidence:'not_checked'}
  })
  const runtime=policy.multiAgentEnabled&&policy.recoveryWorkerEnabled&&policy.nativeToolsEnabled&&policy.proposalToolsEnabled&&policy.outboundTaskDeliveryEnabled&&!policy.killSwitch
  const c=connection.data
  const ready=c&&!c.archived_at&&['ready','connected'].includes(c.status)
  const route:CoveragePreflight['route']=!connectionId?'latest_unresolved':ready&&c?.provider==='meta_cloud'?'meta':ready&&c?.provider==='openwa'&&c.session_id?'openwa':'unavailable'
  const result:CoveragePreflight={observedAt:new Date(now).toISOString(),
    request:request.data&&['active','partially_reserved'].includes(request.data.status)?'active':'unavailable',
    runtime:runtime?'enabled':'blocked',route,pilot:'not_applicable',pilotReview:'not_applicable',
    ownerReview:'not_applicable',recipients}
  if(route!=='openwa'||!connectionId)return result
  result.ownerReview='unknown'
  try{
    const mode=openWAOperationalGateMode()
    if(mode==='legacy_test')result.ownerReview='legacy_test'
    else{
      await assertOpenWAOperationalSendAllowed(db,accountId,connectionId)
      result.ownerReview='no_denial_observed'
    }
  }catch(error){
    if(error instanceof OpenWAPreDispatchDenied&&error.denialReason!=='operational_evidence_unavailable')result.ownerReview='denied'
  }
  if(!isOpenWATestProject()){result.pilot='unknown';result.pilotReview='unknown';return result}
  result.pilot='unknown';result.pilotReview='unknown'
  const guard=await db.from('whatsapp_connection_guardrails').select('pilot_enabled').eq('account_id',accountId).eq('connection_id',connectionId).maybeSingle()
  if(!guard.error&&typeof guard.data?.pilot_enabled==='boolean'){
    result.pilot=guard.data.pilot_enabled?'on':'off'
    // Use the SAME preclaim helper as progress/worker, only for scoped contacts.
    // Its success is not a dispatch decision; Pilot OFF lacks frozen conversation.
    if(recipients.every(r=>r.selection==='present')){
      try{
        const reason=await deferredTestOpenWATaskReason({db,accountId,connectionId,contactIds:ids})
        result.pilotReview=reason?'deferred':result.pilot==='on'?'no_deferral_observed':'unknown'
      }catch{result.pilotReview='unknown'}
    }
  }
  // Honor existing independent evidence editor deployment switch. No new
  // evidence read when the existing management contract is disabled.
  if(process.env.WACRM_TEST_RECIPIENT_CONSENT_EDITOR!=='true')return result
  const candidates=recipients.filter(r=>r.selection==='present')
  // At most two conversations per contact are needed to establish ambiguity.
  // Reuse the existing evidence resolver, with bounded parallelism.
  for(let i=0;i<candidates.length;i+=4){
    await Promise.all(candidates.slice(i,i+4).map(async r=>{
      try{
        const lookup=await db.from('conversations').select('id').eq('account_id',accountId).eq('contact_id',r.contactId).limit(2)
        r.evidence=lookup.error?'recipient_consent_unavailable':lookup.data?.length===1?
          await inspectFrozenTaskRecipientConsent(db,{accountId,contactId:r.contactId,conversationId:lookup.data[0].id,connectionId}):'recipient_identity_unverified'
      }catch{r.evidence='recipient_consent_unavailable'}
    }))
  }
  return result
}
