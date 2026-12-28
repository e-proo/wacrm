import type {SupabaseClient} from '@supabase/supabase-js'
import {isOpenWATestProject} from '@/lib/whatsapp/transport/guardrails'
import {resolveFrozenTaskConsentScope,type FrozenTaskRecipient} from './recipient-consent-evidence'

type StageInput=FrozenTaskRecipient & {runId:string} & (
  | {stage:'preclaim'|'reserve'}
  | {stage:'claim';reservationId:string}
  | {stage:'dispatch';reservationId:string;workerId:string;actualRecipient:string}
)
const known=new Set([
  'normal_test_policy_not_enabled','normal_test_stage_invalid','normal_test_session_restricted',
  'normal_test_account_restricted','recipient_consent_required','recipient_consent_expired',
  'recipient_consent_revoked','recipient_identity_unverified','recipient_consent_unavailable',
  'suppressed','normal_test_scope_evidence_current',
])

/** Shared review-stage adapter. A fresh result is required at every boundary.
 * A positive preview is NOT authority to reserve, claim or call the provider.
 * No active execution caller until versioned SQL RPCs and reservation marker exist.
 */
export async function previewNormalTestTaskStage(db:SupabaseClient,input:StageInput):Promise<string>{
  if(!isOpenWATestProject()||process.env.WACRM_TEST_NORMAL_TASK_POLICY!=='true')
    return 'normal_test_policy_not_enabled'
  if(!input.runId|| (input.stage==='dispatch'&&(!input.workerId.trim()||!input.actualRecipient)))
    return 'normal_test_stage_invalid'
  try{
    const scope=await resolveFrozenTaskConsentScope(db,{
      accountId:input.accountId,contactId:input.contactId,conversationId:input.conversationId,
      connectionId:input.connectionId,
      ...(input.stage==='dispatch'?{actualRecipient:input.actualRecipient}:{}),
    })
    if(typeof scope==='string')return scope
    const {data,error}=await db.rpc('preview_agent_task_normal_test_stage',{
      ...scope,p_stage:input.stage,p_run:input.runId,p_conversation:input.conversationId,
      p_reservation:'reservationId' in input?input.reservationId:null,
      p_worker:input.stage==='dispatch'?input.workerId:null,
    })
    if(error||typeof data!=='string'||!known.has(data))return 'recipient_consent_unavailable'
    return data
  }catch{return 'recipient_consent_unavailable'}
}
