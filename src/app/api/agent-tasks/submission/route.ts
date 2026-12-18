import {NextResponse} from 'next/server'
import {requireAgentCapability,toErrorResponse} from '@/lib/auth/account'
import {supabaseAdmin} from '@/lib/ai/admin-client'
import {checkRateLimit,rateLimitResponse,RATE_LIMITS} from '@/lib/rate-limit'
import {coverageSourcingIdempotencyKey} from '@/lib/services/coverage/task-idempotency'
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const headers={'Cache-Control':'private, no-store, max-age=0',Vary:'Cookie'}
/** Receipt lookup only. Absence does not prove the original POST did not commit.
 * Do not return another actor's receipt, raw task context, or provider data.
 */
export async function GET(request:Request){
  try{
    const ctx=await requireAgentCapability('agents.manage_tasks')
    const p=new URL(request.url).searchParams,keys=['submissionId','revisionId','agentId','coverageRequestId']
    if([...p.keys()].some(k=>!keys.includes(k))||keys.some(k=>p.getAll(k).length!==1||!uuid.test(p.get(k)??'')))
      return NextResponse.json({code:'INVALID_SUBMISSION_LOOKUP'},{status:400,headers})
    const rate=checkRateLimit('manual-submission-lookup:'+ctx.accountId+':'+ctx.userId,RATE_LIMITS.adminAction)
    if(!rate.success)return rateLimitResponse(rate)
    const key=coverageSourcingIdempotencyKey({coverageRequestId:p.get('coverageRequestId')!,agentId:p.get('agentId')!,
      revisionId:p.get('revisionId')!,manualSubmissionId:p.get('submissionId')!})
    const {data,error}=await supabaseAdmin().from('ai_agent_tasks').select('id')
      .eq('account_id',ctx.accountId).eq('created_by',ctx.userId).eq('task_type','coverage.sourcing')
      .eq('idempotency_key',key).maybeSingle()
    if(error)return NextResponse.json({code:'SUBMISSION_LOOKUP_UNAVAILABLE'},{status:503,headers})
    return NextResponse.json(data&&uuid.test(data.id)?{state:'recorded',taskId:data.id}:{state:'unconfirmed'},{headers})
  }catch(error){return toErrorResponse(error)}
}
