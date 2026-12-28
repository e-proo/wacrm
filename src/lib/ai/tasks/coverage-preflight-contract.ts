import { MAX_EXPLICIT_COVERAGE_CONTACTS, parseExplicitCoverageContactIds } from '@/lib/services/coverage/selected-targets'
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
export interface CoveragePreflightInput { coverageRequestId:string; connectionId:string|null; contactIds:readonly string[] }
export function parseCoveragePreflight(params:URLSearchParams): CoveragePreflightInput|null {
  const keys=['coverageRequestId','connectionId','contactIds']
  if ([...params.keys()].some(k=>!keys.includes(k)) || keys.some(k=>params.getAll(k).length!==1)) return null
  const request=params.get('coverageRequestId')??'', connection=params.get('connectionId')??''
  if (!uuid.test(request)||(connection!=='latest'&&!uuid.test(connection))) return null
  try {
    const ids=parseExplicitCoverageContactIds({selectedContactIds:(params.get('contactIds')??'').split(',')})
    if(!ids||ids.length>MAX_EXPLICIT_COVERAGE_CONTACTS)return null
    return {coverageRequestId:request,connectionId:connection==='latest'?null:connection,contactIds:ids}
  } catch { return null }
}
export type RecipientPreview = {
  contactId:string; name:string|null
  selection:'present'|'missing'|'requester'
  suppression:'active'|'none_observed'|'unknown'
  evidence:'not_checked'|'recipient_consent_required'|'recipient_consent_expired'|'recipient_consent_revoked'|'recipient_identity_unverified'|'recipient_consent_evidence_current'|'recipient_consent_unavailable'|'normal_test_policy_not_enabled'
}
export type CoveragePreflight = {
  observedAt:string
  request:'active'|'unavailable'
  runtime:'enabled'|'blocked'
  route:'latest_unresolved'|'meta'|'openwa'|'unavailable'
  pilot:'on'|'off'|'unknown'|'not_applicable'
  pilotReview:'no_deferral_observed'|'deferred'|'unknown'|'not_applicable'
  ownerReview:'no_denial_observed'|'denied'|'unknown'|'legacy_test'|'not_applicable'
  recipients:RecipientPreview[]
}
export function observedSuppression(rows:readonly {state:unknown;suppressed_until:unknown}[],now:number):RecipientPreview['suppression']{
  if(!Number.isFinite(now))return 'unknown'
  let unknown=false
  for(const row of rows){
    if(row.state!=='opted_out'&&row.state!=='blocked'){unknown=true;continue}
    if(row.suppressed_until===null)return 'active'
    const expiry=typeof row.suppressed_until==='string'?Date.parse(row.suppressed_until):NaN
    if(!Number.isFinite(expiry))unknown=true
    else if(expiry>now)return 'active'
  }
  return unknown?'unknown':'none_observed'
}
/** UI safety check only. Existing creation/worker admission remains authoritative.
 * Pilot and owner-scope deferrals are shown separately: queued is not sent.
 */
export function permitsQueueReview(value:CoveragePreflight|null,ids:readonly string[]):boolean{
  return !!value && value.request==='active'&&value.runtime==='enabled'&&(['latest_unresolved','meta','openwa'] as const).some(route=>value.route===route)&&
    value.recipients.length===ids.length&&ids.length>0&&value.recipients.every((r,i)=>
      r.contactId===ids[i]&&r.selection==='present'&&r.suppression==='none_observed')
}

/** Do not render or accept a malformed/truncated API result. */
export function isCoveragePreflight(value:unknown,ids:readonly string[]):value is CoveragePreflight {
  if(!value||typeof value!=='object'||Array.isArray(value))return false
  const v=value as Record<string,unknown>
  const oneOf=(x:unknown,allowed:readonly string[])=>typeof x==='string'&&allowed.includes(x)
  return typeof v.observedAt==='string'&&Number.isFinite(Date.parse(v.observedAt))&&
    oneOf(v.request,['active','unavailable'])&&oneOf(v.runtime,['enabled','blocked'])&&
    oneOf(v.route,['latest_unresolved','meta','openwa','unavailable'])&&
    oneOf(v.pilot,['on','off','unknown','not_applicable'])&&
    oneOf(v.pilotReview,['no_deferral_observed','deferred','unknown','not_applicable'])&&
    oneOf(v.ownerReview,['no_denial_observed','denied','unknown','legacy_test','not_applicable'])&&
    Array.isArray(v.recipients)&&v.recipients.length===ids.length&&v.recipients.every((row,i)=>{
      if(!row||typeof row!=='object'||Array.isArray(row))return false
      const r=row as Record<string,unknown>
      return r.contactId===ids[i]&&(r.name===null||typeof r.name==='string')&&
        oneOf(r.selection,['present','missing','requester'])&&
        oneOf(r.suppression,['active','none_observed','unknown'])&&
        oneOf(r.evidence,['not_checked','recipient_consent_required','recipient_consent_expired','recipient_consent_revoked','recipient_identity_unverified','recipient_consent_evidence_current','recipient_consent_unavailable','normal_test_policy_not_enabled'])
    })
}
