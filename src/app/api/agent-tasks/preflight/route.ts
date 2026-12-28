import {NextResponse} from 'next/server'
import {requireAgentCapability,toErrorResponse} from '@/lib/auth/account'
import {supabaseAdmin} from '@/lib/ai/admin-client'
import {checkRateLimit,rateLimitResponse,RATE_LIMITS} from '@/lib/rate-limit'
import {parseCoveragePreflight} from '@/lib/ai/tasks/coverage-preflight-contract'
import {inspectCoveragePreflight} from '@/lib/ai/tasks/coverage-preflight'
export const runtime='nodejs'
const headers={'Cache-Control':'private, no-store, max-age=0',Vary:'Cookie'}
export async function GET(request:Request){
  try{
    const ctx=await requireAgentCapability('agents.manage_tasks')
    const input=parseCoveragePreflight(new URL(request.url).searchParams)
    if(!input)return NextResponse.json({code:'INVALID_PREFLIGHT_INPUT'},{status:400,headers})
    const limit=checkRateLimit('coverage-preflight:'+ctx.accountId+':'+ctx.userId,RATE_LIMITS.adminAction)
    if(!limit.success)return rateLimitResponse(limit)
    try{
      return NextResponse.json(await inspectCoveragePreflight(supabaseAdmin(),ctx.accountId,input),{headers})
    }catch{return NextResponse.json({code:'PREFLIGHT_UNAVAILABLE'},{status:503,headers})}
  }catch(error){return toErrorResponse(error)}
}
