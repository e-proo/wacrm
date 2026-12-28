import { NextResponse } from 'next/server'
import { assertAgentCapability, requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { isOpenWATestProject } from '@/lib/whatsapp/transport/guardrails'
import { scopedInboxActionsEnabled } from '@/lib/inbox/scoped-ui-gate'
import { resolveFrozenTaskConsentScope } from '@/lib/ai/tasks/recipient-consent-evidence'

export const runtime = 'nodejs'
const noStore = {'Cache-Control':'private, no-store, max-age=0',Vary:'Cookie'}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const id = (x:unknown):x is string => typeof x==='string' && UUID.test(x)
const fail = (code:string,status:number) => NextResponse.json({code},{status,headers:noStore})

async function authorize(action:'read'|'write') {
  const ctx = await requireRole('admin')
  assertAgentCapability(ctx,'agents.manage_tasks')
  // Explicit server deployment switch, off by default. This enables only
  // evidence management; never enables normal-mode sending.
  if (!isOpenWATestProject() || process.env.WACRM_TEST_RECIPIENT_CONSENT_EDITOR !== 'true')
    return {ctx:null,blocked:fail('normal_test_editor_disabled',403)}
  const rate = checkRateLimit('sof103-consent:'+ctx.accountId+':'+ctx.userId+':'+action,RATE_LIMITS.adminAction)
  return rate.success ? {ctx,blocked:null} : {ctx:null,blocked:rateLimitResponse(rate)}
}

async function scopeForContact(accountId:string,contactId:string,connectionId:string) {
  const db = supabaseAdmin()
  // No guesses or new conversations: the existing verified Inbox flow must
  // establish a canonical conversation before evidence can be recorded.
  const {data,error} = await db.from('conversations').select('id')
    .eq('account_id',accountId).eq('contact_id',contactId).limit(2)
  if (error) return {db,scope:'recipient_consent_unavailable' as const}
  if (!data || data.length!==1) return {db,scope:'recipient_identity_unverified' as const}
  return {db,scope:await resolveFrozenTaskConsentScope(db,{accountId,contactId,connectionId,conversationId:data[0].id})}
}

export async function GET(request:Request) {
  try {
    const {ctx,blocked}=await authorize('read')
    if (blocked || !ctx) return blocked ?? fail('forbidden',403)
    const url=new URL(request.url)
    const contactId=url.searchParams.get('contactId'),connectionId=url.searchParams.get('connectionId')
    if (!id(contactId)||!id(connectionId)) return fail('invalid_request',400)
    const {db,scope}=await scopeForContact(ctx.accountId,contactId,connectionId)
    if (typeof scope==='string') return fail(scope,scope==='recipient_identity_unverified'?409:503)
    const {data,error}=await db.rpc('agent_task_recipient_consent_status',scope)
    if (error || !data || typeof data!=='object' || Array.isArray(data)) return fail('recipient_consent_unavailable',503)
    const value=data as Record<string,unknown>
    if (!['recipient_consent_required','recipient_consent_expired','recipient_consent_revoked',
      'recipient_identity_unverified','recipient_consent_evidence_current'].includes(String(value.reason)))
      return fail('recipient_consent_unavailable',503)
    return NextResponse.json({reason:value.reason,revision:Number.isSafeInteger(value.revision)?value.revision:null},{headers:noStore})
  } catch(error) { return toErrorResponse(error) }
}

export async function POST(request:Request) {
  try {
    const {ctx,blocked}=await authorize('write')
    if (blocked || !ctx) return blocked ?? fail('forbidden',403)
    const origin=request.headers.get('origin')
    if (request.headers.get('sec-fetch-site')==='cross-site' ||
        (origin!==null && origin!==new URL(request.url).origin)) return fail('forbidden_origin',403)
    if (request.headers.get('content-type')?.split(';')[0]!=='application/json' ||
        Number(request.headers.get('content-length')??0)>2048) return fail('invalid_request',400)
    const raw=await request.text()
    if (raw.length>2048) return fail('invalid_request',400)
    let body:unknown
    try {body=JSON.parse(raw)} catch {return fail('invalid_request',400)}
    if (!body||typeof body!=='object'||Array.isArray(body)) return fail('invalid_request',400)
    const v=body as Record<string,unknown>
    // Explicitly open/reuse the canonical Inbox thread for a selected CRM contact.
    // Never create a second contact store or send a message from this endpoint.
    if (v.action==='prepare') {
      if (Object.keys(v).some(k=>!['contactId','connectionId','action'].includes(k)) ||
          !id(v.contactId)||!id(v.connectionId)) return fail('invalid_request',400)
      if (!scopedInboxActionsEnabled()) return fail('recipient_thread_open_disabled',403)
      const db=supabaseAdmin()
      const {data:membership,error}=await db.from('whatsapp_channel_memberships')
        .select('id,channel_id').eq('account_id',ctx.accountId).eq('provider','openwa')
        .eq('connection_id',v.connectionId).is('valid_until',null).maybeSingle()
      if(error||!id(membership?.id)||!id(membership.channel_id)) return fail('recipient_identity_unverified',409)
      const {data:opened,error:openError}=await db.rpc('inbox_open_thread_for_recipient_result',{
        p_account:ctx.accountId,p_actor:ctx.userId,p_contact:v.contactId,p_phone:null,p_name:null,
        p_channel:membership.channel_id,p_connection:v.connectionId,p_membership:membership.id,
      })
      if(openError||!opened||typeof opened!=='object'||Array.isArray(opened))return fail('recipient_thread_open_failed',409)
      const result=opened as Record<string,unknown>
      if(result.contact_id!==v.contactId||!id(result.conversation_id)||!id(result.thread_id))
        return fail('recipient_thread_open_failed',409)
      // The identity resolver remains authoritative. Thread opening alone is
      // not proof, consent or authorization; historical LID ambiguity stays blocked.
      const scope=await resolveFrozenTaskConsentScope(db,{accountId:ctx.accountId,contactId:v.contactId,
        connectionId:v.connectionId,conversationId:result.conversation_id})
      return NextResponse.json({prepared:true,identityReady:typeof scope!=='string'},{headers:noStore})
    }
    const allowed=['contactId','connectionId','action','requestId','expectedRevision','attestedAt','confirmed']
    if (Object.keys(v).some(key=>!allowed.includes(key))||!id(v.contactId)||!id(v.connectionId)||!id(v.requestId)
      ||(v.action!=='grant'&&v.action!=='revoke')||v.confirmed!==true
      ||typeof v.expectedRevision!=='number'||!Number.isSafeInteger(v.expectedRevision)
      ||v.expectedRevision<0||v.expectedRevision>=2147483647) return fail('invalid_request',400)
    let attestedAt:string|null=null,expiresAt:string|null=null
    if(v.action==='grant'){
      const now=Date.now()
      const time=typeof v.attestedAt==='string'?Date.parse(v.attestedAt):NaN
      // An explicit current operator attestation, not inferred consent.
      // Bound input and preserve exact retry identity.
      if(!Number.isFinite(time)||time>now||time<now-5*60_000) return fail('consent_time_invalid',400)
      attestedAt=new Date(time).toISOString()
      expiresAt=new Date(time+24*3600_000).toISOString()
    } else if(v.attestedAt!==null) return fail('invalid_request',400)
    const {db,scope}=await scopeForContact(ctx.accountId,v.contactId,v.connectionId)
    if(typeof scope==='string') return fail(scope,scope==='recipient_identity_unverified'?409:503)
    const {data,error}=await db.rpc('record_agent_task_recipient_consent',{
      ...scope,p_actor:ctx.userId,p_action:v.action,p_request:v.requestId,p_expected_revision:v.expectedRevision,
      p_identity_fingerprint:v.action==='grant'?scope.p_identity_fingerprint:null,
      p_attested_at:attestedAt,p_expires_at:expiresAt,
    })
    if(error||!data||typeof data!=='object'||Array.isArray(data)) return fail('recipient_consent_unavailable',503)
    const result=data as Record<string,unknown>
    if(result.updated!==true&&result.idempotent!==true) return fail('consent_write_rejected',409)
    // An idempotent old grant may already be revoked: always reread latest status in UI.
    return NextResponse.json({recorded:true},{headers:noStore})
  } catch(error) {return toErrorResponse(error)}
}
