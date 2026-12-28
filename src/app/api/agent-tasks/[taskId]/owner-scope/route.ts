import {NextResponse} from 'next/server'
import {createHash} from 'node:crypto'
import {requireRole,ForbiddenError,UnauthorizedError} from '@/lib/auth/account'
import {supabaseAdmin} from '@/lib/ai/admin-client'
import {isOpenWATestProject} from '@/lib/whatsapp/transport/openwa/environment'
import {getApprovedOpenWATerms} from '@/lib/whatsapp/transport/openwa/approved-policy-catalog'
import {resolveFrozenTaskConsentScope} from '@/lib/ai/tasks/recipient-consent-evidence'
import {parseExplicitCoverageContactIds} from '@/lib/services/coverage/selected-targets'
import {checkRateLimit,rateLimitResponse,RATE_LIMITS} from '@/lib/rate-limit'

export const runtime='nodejs'
const id=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)
const headers={'Cache-Control':'private, no-store, max-age=0',Vary:'Cookie'}
const reply=(body:Record<string,unknown>,status=200)=>NextResponse.json(body,{status,headers})
type Ctx={params:Promise<{taskId:string}>}
function failed(error:unknown){
 return reply({code:error instanceof UnauthorizedError?'unauthorized':error instanceof ForbiddenError?'owner_required':'review_unavailable'},
 error instanceof UnauthorizedError?401:error instanceof ForbiddenError?403:503)
}
function writeEnabled(){return process.env.WACRM_TEST_NORMAL_OWNER_REVIEW==='true'}
async function inspect(accountId:string,userId:string,taskId:string,contactId:string){
 const db=supabaseAdmin()
 const {data:task,error}=await db.from('ai_agent_tasks').select('id,status,task_type,task_type_version,trigger_type,channel,max_targets,max_attempts_per_target,target_policy')
   .eq('account_id',accountId).eq('id',taskId).maybeSingle()
 if(error)throw error
 if(!task)return {db,reason:'task_not_found'} as const
 let selected:readonly string[]|null=null
 try{selected=parseExplicitCoverageContactIds(task.target_policy??{})}catch{return {db,reason:'task_not_bounded'} as const}
 const connectionId=task.target_policy?.whatsappConnectionId
 if(task.task_type!=='coverage.sourcing'||task.task_type_version!==2||task.trigger_type!=='manual'||task.channel!=='whatsapp'||
 !['paused','running'].includes(task.status)||task.max_targets<1||task.max_targets>3||task.max_attempts_per_target!==1||
 !selected||selected.length>3||!selected.includes(contactId)||!id(connectionId))return {db,reason:'task_not_bounded'} as const
 const [contact,connection,target,policy,owner,activation,worker,active,outbound,guard]=await Promise.all([
   db.from('contacts').select('id,name,phone').eq('account_id',accountId).eq('id',contactId).maybeSingle(),
   db.from('whatsapp_connections').select('id,display_name,provider,status,archived_at').eq('account_id',accountId).eq('id',connectionId).maybeSingle(),
   db.from('ai_agent_task_targets').select('id,conversation_id,status,attempt_count').eq('account_id',accountId).eq('task_id',taskId).eq('contact_id',contactId).maybeSingle(),
   db.from('whatsapp_openwa_policy_versions').select('version,digest').eq('is_current',true).maybeSingle(),
   db.from('whatsapp_openwa_consent_state').select('status,policy_version,policy_digest,accepted_event_id').eq('account_id',accountId).maybeSingle(),
   db.from('whatsapp_openwa_activation_state').select('status,consent_event_id,revision').eq('account_id',accountId).eq('connection_id',connectionId).maybeSingle(),
   db.from('ai_runtime_policies').select('task_worker_enabled,kill_switch').eq('account_id',accountId).maybeSingle(),
   db.from('ai_agent_runs').select('id').eq('account_id',accountId).eq('run_mode','outbound').in('status',['claimed','running']).limit(1),
   db.from('ai_agent_task_outbound_messages').select('id').eq('account_id',accountId).in('status',['reserved','sending','requires_reconciliation']).limit(1),
   db.from('whatsapp_connection_guardrails').select('pilot_enabled,manual_paused,circuit_open_until').eq('account_id',accountId).eq('connection_id',connectionId).maybeSingle(),
 ])
 if([contact,connection,target,policy,owner,activation,worker,active,outbound,guard].some(v=>v.error))throw Error('review_unavailable')
 if(!contact.data||!connection.data||connection.data.provider!=='openwa')return {db,reason:'recipient_identity_unverified'} as const
 const summary={taskId,contactId,name:contact.data.name??null,phone:contact.data.phone??null,connectionName:connection.data.display_name??'OpenWA',maxTargets:task.max_targets,maxAttempts:1}
 const blockers:string[]=[]
 if(!worker.data||worker.data.task_worker_enabled!==false||worker.data.kill_switch!==false||active.data?.length||outbound.data?.length)blockers.push('stop_and_drain_required')
 if(!guard.data||guard.data.pilot_enabled!==false||guard.data.manual_paused!==false||
 (guard.data.circuit_open_until&&Date.parse(guard.data.circuit_open_until)>Date.now())||connection.data.archived_at||
 !['ready','connected'].includes(connection.data.status))blockers.push('session_restricted')
 const current=policy.data,accepted=owner.data,enabled=activation.data
 if(!current||!getApprovedOpenWATerms(current.version,current.digest))blockers.push('w07_policy_not_approved')
 else if(accepted?.status!=='accepted'||accepted.policy_version!==current.version||accepted.policy_digest!==current.digest||!id(accepted.accepted_event_id))blockers.push('w07_owner_required')
 else if(enabled?.status!=='enabled'||enabled.consent_event_id!==accepted.accepted_event_id||!Number.isSafeInteger(enabled.revision))blockers.push('w07_session_required')
 if(!target.data||!id(target.data.conversation_id)||target.data.status!=='in_progress'||target.data.attempt_count!==1)blockers.push('target_not_materialized')
 let scope:Awaited<ReturnType<typeof resolveFrozenTaskConsentScope>>='recipient_identity_unverified'
 let revision:number|null=null
 if(target.data&&id(target.data.conversation_id)){
   scope=await resolveFrozenTaskConsentScope(db,{accountId,contactId,connectionId,conversationId:target.data.conversation_id})
   if(typeof scope==='string')blockers.push(scope)
   else {
     const {data,error}=await db.rpc('agent_task_recipient_consent_status',scope)
     if(error||!data||typeof data!=='object'||data.reason!=='recipient_consent_evidence_current'||!Number.isSafeInteger(data.revision)||data.revision<1)blockers.push('recipient_evidence_required')
     else revision=data.revision
   }
 }else blockers.push('recipient_evidence_required')
 if(target.data){
   const queued=await db.from('ai_agent_runs').select('id').eq('account_id',accountId).eq('task_id',taskId)
     .eq('task_target_id',target.data.id).eq('run_mode','outbound').eq('status','queued').limit(1)
   if(queued.error)throw queued.error
   if(!queued.data?.length&&!blockers.includes('target_not_materialized'))blockers.push('target_not_materialized')
 }
 if(!writeEnabled())blockers.push('review_editor_disabled')
 if(blockers.length||typeof scope==='string'||revision===null||!target.data||!accepted||!enabled)return {db,summary,blockers,reason:null,token:null,args:null} as const
 const args={...scope,p_actor:userId,p_task:taskId,p_target:target.data.id,p_conversation:target.data.conversation_id,
   p_recipient_revision:revision,p_w07_event:accepted.accepted_event_id,p_w07_activation_revision:enabled.revision}
 const token=createHash('sha256').update(JSON.stringify([args,summary,task.status])).digest('hex')
 return {db,summary,blockers,reason:null,token,args} as const
}
async function authorize(){
 const ctx=await requireRole('owner')
 if(ctx.role!=='owner')throw new ForbiddenError()
 return ctx
}
export async function GET(request:Request,context:Ctx){
 try{
  const ctx=await authorize()
  if(!isOpenWATestProject())return reply({code:'review_editor_disabled'},403)
  const {taskId}=await context.params
  const contactId=new URL(request.url).searchParams.get('contactId')
  if(!id(taskId)||!id(contactId))return reply({code:'invalid_request'},400)
  const limit=checkRateLimit('normal-owner-review:'+ctx.accountId+':'+ctx.userId+':read',RATE_LIMITS.adminAction)
  if(!limit.success)return rateLimitResponse(limit)
  const result=await inspect(ctx.accountId,ctx.userId,taskId,contactId)
  if(result.reason)return reply({code:result.reason},409)
  return reply({summary:result.summary,blockers:result.blockers,reviewToken:result.token,sendAuthorized:false})
 }catch(error){return failed(error)}
}
export async function POST(request:Request,context:Ctx){
 try{
  const ctx=await authorize()
  if(!isOpenWATestProject()||!writeEnabled())return reply({code:'review_editor_disabled'},403)
  if(request.headers.get('origin')!==new URL(request.url).origin||request.headers.get('sec-fetch-site')==='cross-site')return reply({code:'forbidden_origin'},403)
  if(request.headers.get('content-type')?.split(';')[0]!=='application/json'||Number(request.headers.get('content-length')??0)>1024)return reply({code:'invalid_request'},400)
  const raw=await request.text();if(raw.length>1024)return reply({code:'invalid_request'},400)
  let v:Record<string,unknown>;try{v=JSON.parse(raw)}catch{return reply({code:'invalid_request'},400)}
  const {taskId}=await context.params
  if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).some(k=>!['contactId','requestId','reviewToken','confirmed'].includes(k))||
    !id(taskId)||!id(v.contactId)||!id(v.requestId)||v.confirmed!==true||typeof v.reviewToken!=='string'||!/^[0-9a-f]{64}$/.test(v.reviewToken))return reply({code:'invalid_request'},400)
  const limit=checkRateLimit('normal-owner-review:'+ctx.accountId+':'+ctx.userId+':write',RATE_LIMITS.adminAction)
  if(!limit.success)return rateLimitResponse(limit)
  const result=await inspect(ctx.accountId,ctx.userId,taskId,v.contactId)
  if(result.reason||!result.args||result.token!==v.reviewToken)return reply({code:'review_changed'},409)
  const {data,error}=await result.db.rpc('record_agent_task_normal_owner_review',{...result.args,p_request:v.requestId})
  if(error||data?.recorded!==true)return reply({code:'review_not_recorded'},409)
  return reply({recorded:true,expiresAt:data.expiresAt,sendAuthorized:false})
 }catch(error){return failed(error)}
}
