import type {SupabaseClient} from '@supabase/supabase-js'
import {isOpenWATestProject,OpenWAPreDispatchDenied} from '@/lib/whatsapp/transport/guardrails'
import {resolveFrozenTaskConsentScope,type FrozenTaskRecipient} from './recipient-consent-evidence'

export function normalTestExecutionRequested():boolean{
  return isOpenWATestProject()&&process.env.WACRM_TEST_NORMAL_TASK_POLICY==='true'
}
export function normalTestExecutionEnabled():boolean{
  return normalTestExecutionRequested()&&process.env.WACRM_W07_TEST_GATE_MODE==='enforce'
}
export async function normalTestRunSelected(db:SupabaseClient,accountId:string,runId:string):Promise<boolean>{
  if(!isOpenWATestProject())return false
  const {data,error}=await db.rpc('agent_task_normal_test_selected',{p_account:accountId,p_run:runId})
  if(error||typeof data!=='boolean')throw Error('normal_test_selection_unavailable')
  return data
}
export async function normalTestReservationMarked(db:SupabaseClient,accountId:string,reservationId:string):Promise<boolean>{
  if(!isOpenWATestProject())return false
  const {data,error}=await db.rpc('agent_task_normal_test_reservation_marked',{p_account:accountId,p_reservation:reservationId})
  if(error||typeof data!=='boolean')throw Error('normal_test_reservation_unavailable')
  return data
}
export async function resolveNormalTestExecutionEvidence(db:SupabaseClient,input:FrozenTaskRecipient){
  if(!normalTestExecutionEnabled())return 'normal_test_policy_not_enabled' as const
  return resolveFrozenTaskConsentScope(db,input)
}
export async function beginNormalTestDispatch(db:SupabaseClient,input:FrozenTaskRecipient&{
  runId:string;reservationId:string;workerId:string;actualRecipient:string
}):Promise<void>{
  if(!normalTestExecutionEnabled())throw new OpenWAPreDispatchDenied('normal_test_policy_not_enabled','normal_test_policy_not_enabled')
  const scope=await resolveFrozenTaskConsentScope(db,input)
  if(typeof scope==='string')throw new OpenWAPreDispatchDenied(scope,scope)
  // A failed/unknown response to a one-shot transaction cannot prove that the
  // marker was not committed. Keep the delivery in reconciliation, never retry.
  // The candidate adds a veto only on this already-bounded Normal TEST text
  // callback. No fallback to the prior RPC if the new RPC is absent or fails.
  const fence = process.env.WACRM_SOF115_TASK_FINAL_FENCE_REVIEW === 'true'
    ? 'begin_sof115_normal_agent_task_text_dispatch_v1' : 'begin_normal_test_agent_task_dispatch_v1'
  const {data,error}=await db.rpc(fence,{
    ...scope,p_run:input.runId,p_reservation:input.reservationId,p_worker:input.workerId,
    p_conversation:input.conversationId,
  })
  if(error||typeof data!=='string'||data==='normal_test_consent_revision_changed_or_dispatch_started')
    throw Error('normal_test_dispatch_state_unconfirmed')
  if(data==='normal_test_dispatch_started')return
  const known=new Set(['normal_test_policy_not_enabled','normal_test_stage_invalid','normal_test_session_restricted',
    'normal_test_account_restricted','recipient_consent_required','recipient_consent_expired','recipient_consent_revoked',
    'recipient_identity_unverified','recipient_consent_unavailable','suppressed',
    'w07_owner_consent_required','w07_policy_not_current','w07_session_not_enabled','w07_session_not_ready',
    'account_outbound_disabled'])
  if(!known.has(data))throw Error('normal_test_dispatch_state_unconfirmed')
  throw new OpenWAPreDispatchDenied(data,data)
}
