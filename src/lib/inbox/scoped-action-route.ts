import {NextResponse} from 'next/server'
import {requireRole,UnauthorizedError,ForbiddenError} from '@/lib/auth/account'
import {supabaseAdmin} from '@/lib/automations/admin-client'
import {checkRateLimit,rateLimitResponse,RATE_LIMITS} from '@/lib/rate-limit'
import {sendMessageToConversation} from '@/lib/whatsapp/send-message'
import {WhatsAppTransportError} from '@/lib/whatsapp/transport/types'
import {allowsContent} from './provider-policy-model'
import {evaluateInboxPolicy} from './provider-policy'
import {claimInboxAction,failInboxAction} from './action-intents'
import {parseScopedAction,type ScopedActionInput} from './scoped-action-input'
import {runScopedNativeAction} from './scoped-native-actions'
import {scopedInboxActionsEnabled,scopedInboxEnabled} from './scoped-ui-gate'
import {validId} from './scoped-list-model'
import {normalizeValidInternationalPhone} from './international-phone'
const headers={'Cache-Control':'private, no-store, max-age=0','Vary':'Cookie'}
const reply=(data:object,status=200)=>NextResponse.json(data,{status,headers})
const fail=(status:number,code:string)=>reply({state:'denied',code},status)
// A blocked action never reaches the provider, so the client only needs a stable
// public code. The concrete cause must still be observable server-side: without
// it every local denial looks identical and cannot be diagnosed.
function failureReason(error:unknown){
 if(error instanceof WhatsAppTransportError)return error.code
 // SendMessageError carries the same stable `code` contract; read it structurally
 // so classification never depends on class identity across module boundaries.
 if(error&&typeof error==='object'&&'code'in error&&typeof (error as {code:unknown}).code==='string')return (error as {code:string}).code
 return 'unexpected_error'
}
export async function performScopedAction(request:Request,threadId:string){
 try{
  const ctx=await requireRole('agent')
  if(!scopedInboxActionsEnabled())return fail(403,'actions_disabled')
  if(request.headers.get('x-wacrm-inbox-account')!==ctx.accountId||request.headers.get('x-wacrm-inbox-actor')!==ctx.userId)return fail(403,'context_changed')
  const origin=request.headers.get('origin')
  if(request.headers.get('sec-fetch-site')==='cross-site'||origin!==null&&origin!==new URL(request.url).origin)return fail(403,'forbidden_origin')
  if(!validId(threadId)||request.headers.get('content-type')?.split(';')[0]!=='application/json'||Number(request.headers.get('content-length')??0)>32768)return fail(400,'invalid_action')
  const raw=await request.text()
  if(raw.length>32768)return fail(400,'invalid_action')
  let input:ScopedActionInput
  try{input=parseScopedAction(JSON.parse(raw),threadId,ctx.accountId)}catch{return fail(400,'invalid_action')}
  const limit=checkRateLimit('send:'+ctx.userId,RATE_LIMITS.send)
  if(!limit.success)return rateLimitResponse(limit)
  const db=supabaseAdmin(),actor={accountId:ctx.accountId,userId:ctx.userId},s=input.scope
  const policy=await evaluateInboxPolicy(db,{...actor,threadId:s.threadId,channelId:s.channelId,connectionId:s.connectionId})
  if(!policy||policy.context.membership_id!==s.membershipId||policy.context.provider!==s.provider||!policy.context.recipient)return fail(409,'scope_changed')
  const recipient=policy.context.recipient
  const payload=input.kind==='send'?{...input.params,conversationId:policy.context.conversation_id}:input.kind==='reaction'?{messageId:input.messageId,emoji:input.emoji}:{messageId:input.messageId}
  // Existing keys are resolved by the journal, never create a second provider request.
  if(input.kind==='send'?(!allowsContent(policy.capabilities,input.params.messageType)||Boolean(input.params.replyToMessageId)&&!policy.capabilities.may_reply):input.kind==='reaction'?!policy.capabilities.may_react:!policy.capabilities.may_read)return fail(409,'policy_denied')
  const intent=await claimInboxAction(db,actor,s,input.key,input.kind,recipient,payload).catch(()=>null)
  if(!intent)return reply({state:'uncertain',code:'admission_unconfirmed'},503)
  if(intent.state==='conflict'||intent.state==='denied')return fail(409,intent.state==='conflict'?'idempotency_conflict':'scope_changed')
  if(intent.state!=='claimed')return reply({state:intent.state,intent_id:intent.intent_id,message_id:intent.message_id??null,replayed:true},intent.state==='accepted'?200:409)
  const id=intent.intent_id!
  try{
   if(input.kind==='send'){
    const result=await sendMessageToConversation(ctx.supabase,ctx.accountId,{...input.params,conversationId:policy.context.conversation_id,connectionId:s.connectionId,idempotencyKey:'inbox-action:'+id,workload:'manual',senderType:'agent',scopedInbox:{userId:ctx.userId,threadId:s.threadId,channelId:s.channelId,membershipId:s.membershipId,intentId:id,provider:s.provider,recipient}})
    return reply({state:'accepted',intent_id:id,message_id:result.messageId,replayed:false})
   }
   await runScopedNativeAction(db,ctx.supabase,actor,input,id,recipient)
   return reply({state:'accepted',intent_id:id,replayed:false})
  }catch(error){
   let state:'accepted'|'blocked'|'uncertain'='uncertain'
   try{state=await failInboxAction(db,actor,id)}catch{/* An unconfirmed outcome must never be reported as retryable. */}
   const reason=failureReason(error)
   console.error('[inbox-action] scoped action failed',{intent_id:id,action:input.kind,state,reason,detail:error instanceof Error?error.message.slice(0,200):String(error).slice(0,200)})
   return reply({state,intent_id:id,code:state==='blocked'?'pre_dispatch_denied':state==='uncertain'?'reconciliation_required':'accepted',...(state==='blocked'?{reason}:{})},state==='accepted'?200:409)
  }
 }catch(e){return e instanceof UnauthorizedError?fail(401,'unauthorized'):e instanceof ForbiddenError?fail(403,'forbidden'):fail(503,'action_unavailable')}
}

export async function getScopedAction(request:Request,threadId:string){
 try{
  const ctx=await requireRole('agent')
  if(!scopedInboxEnabled()||request.headers.get('x-wacrm-inbox-account')!==ctx.accountId||request.headers.get('x-wacrm-inbox-actor')!==ctx.userId)return fail(403,'context_changed')
  const q=new URL(request.url).searchParams,key=q.get('key')
  if(!validId(threadId)||!validId(key)||[...q.keys()].some(k=>k!=='key'||q.getAll(k).length!==1))return fail(400,'invalid_action')
  const {data,error}=await supabaseAdmin().from('inbox_action_intents').select('id,state,message_id').eq('account_id',ctx.accountId).eq('actor_id',ctx.userId).eq('thread_id',threadId).eq('request_key',key).maybeSingle()
  if(error)return fail(503,'action_unavailable')
  if(!data)return reply({state:'unconfirmed'},404)
  return reply({state:data.state,intent_id:data.id,message_id:data.message_id})
 }catch(e){return e instanceof UnauthorizedError?fail(401,'unauthorized'):e instanceof ForbiddenError?fail(403,'forbidden'):fail(503,'action_unavailable')}
}

type OpenThreadRecipient =
  | { type: 'contact'; contactId: string }
  | { type: 'phone'; phone: string; name: string | null }

function exactKeys(value: Record<string, unknown>, expected: string[]): boolean {
  const actual = Object.keys(value).sort()
  const wanted = [...expected].sort()
  return actual.length === wanted.length && actual.every((key, index) => key === wanted[index])
}

function parseOpenThreadInput(value: unknown): {
  channelId: string
  connectionId: string
  recipient: OpenThreadRecipient
  legacyProvider: string | null
} | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const p = value as Record<string, unknown>

  // Temporary compatibility contract: {contactId, channelId, connectionId, provider}.
  if (exactKeys(p, ['contactId', 'channelId', 'connectionId', 'provider'])) {
    if (!validId(p.contactId) || !validId(p.channelId) || !validId(p.connectionId)
        || (p.provider !== 'meta_cloud' && p.provider !== 'openwa')) return null
    return {
      channelId: p.channelId,
      connectionId: p.connectionId,
      recipient: { type: 'contact', contactId: p.contactId },
      legacyProvider: p.provider,
    }
  }

  if (!exactKeys(p, ['recipient', 'channelId', 'connectionId'])
      || !validId(p.channelId) || !validId(p.connectionId)
      || !p.recipient || typeof p.recipient !== 'object' || Array.isArray(p.recipient)) return null

  const recipient = p.recipient as Record<string, unknown>
  if (recipient.type === 'contact' && exactKeys(recipient, ['type', 'contactId']) && validId(recipient.contactId)) {
    return {
      channelId: p.channelId,
      connectionId: p.connectionId,
      recipient: { type: 'contact', contactId: recipient.contactId },
      legacyProvider: null,
    }
  }
  if (recipient.type === 'phone'
      && (exactKeys(recipient, ['type', 'phone']) || exactKeys(recipient, ['type', 'phone', 'name']))
      && typeof recipient.phone === 'string') {
    const normalizedPhone = normalizeValidInternationalPhone(recipient.phone)
    if (!normalizedPhone) return null
    let name: string | null = null
    if (recipient.name !== undefined) {
      if (typeof recipient.name !== 'string' || recipient.name.trim().length > 120
          || /[\u0000-\u001f\u007f]/.test(recipient.name)) return null
      name = recipient.name.trim() || null
    }
    return {
      channelId: p.channelId,
      connectionId: p.connectionId,
      recipient: { type: 'phone', phone: normalizedPhone, name },
      legacyProvider: null,
    }
  }
  return null
}

function mapOpenThreadError(error: unknown): { status: number; code: string } {
  const message = typeof error === 'object' && error !== null && 'message' in error
    && typeof error.message === 'string' ? error.message : ''
  if (message.includes('INBOX_RECIPIENT_PHONE_INVALID')) return { status: 400, code: 'invalid_phone' }
  if (message.includes('INBOX_RECIPIENT_CONTACT_SCOPE')) return { status: 404, code: 'contact_not_found' }
  if (message.includes('INBOX_RECIPIENT_MEMBERSHIP_SCOPE')) return { status: 409, code: 'membership_changed' }
  if (message.includes('INBOX_RECIPIENT_NOT_READY')) return { status: 409, code: 'connection_not_ready' }
  if (message.includes('INBOX_RECIPIENT_ACTOR')) return { status: 403, code: 'forbidden' }
  if (message.includes('INBOX_RECIPIENT_EXACTLY_ONE_TARGET')) return { status: 400, code: 'invalid_recipient' }
  if (message.includes('INBOX_RECIPIENT_CONTACT_CONFLICT')) return { status: 409, code: 'contact_conflict' }
  return { status: 503, code: 'action_unavailable' }
}

/**
 * Opens or reuses one recipient thread under the current channel membership.
 * It creates no message, send intent, or provider request.
 */
export async function openScopedThread(request: Request) {
  try {
    const ctx = await requireRole('agent')
    if (!scopedInboxActionsEnabled()
        || request.headers.get('x-wacrm-inbox-account') !== ctx.accountId
        || request.headers.get('x-wacrm-inbox-actor') !== ctx.userId) return fail(403, 'context_changed')
    const origin = request.headers.get('origin')
    if (request.headers.get('sec-fetch-site') === 'cross-site'
        || (origin !== null && origin !== new URL(request.url).origin)) return fail(403, 'forbidden_origin')
    if (request.headers.get('content-type')?.split(';')[0] !== 'application/json'
        || Number(request.headers.get('content-length') ?? 0) > 4096) return fail(400, 'invalid_action')
    const raw = await request.text()
    if (raw.length > 4096) return fail(400, 'invalid_action')
    let payload: unknown
    try { payload = JSON.parse(raw) } catch { return fail(400, 'invalid_action') }
    const input = parseOpenThreadInput(payload)
    if (!input) return fail(400, 'invalid_action')

    const limit = checkRateLimit('inbox-thread-open:' + ctx.accountId + ':' + ctx.userId, { limit: 10, windowMs: 60_000 })
    if (!limit.success) return rateLimitResponse(limit)

    const db = supabaseAdmin()
    const { data: membership, error: membershipError } = await db.from('whatsapp_channel_memberships')
      .select('id,provider').eq('account_id', ctx.accountId)
      .eq('channel_id', input.channelId).eq('connection_id', input.connectionId)
      .is('valid_until', null).maybeSingle()
    if (membershipError || !validId(membership?.id)) return fail(409, 'membership_changed')

    const [
      { data: channel, error: channelError },
      { data: connection, error: connectionError },
    ] = await Promise.all([
      db.from('whatsapp_channels').select('id,provider')
        .eq('account_id', ctx.accountId).eq('id', input.channelId).maybeSingle(),
      db.from('whatsapp_connections').select('id,provider,status,archived_at')
        .eq('account_id', ctx.accountId).eq('id', input.connectionId).maybeSingle(),
    ])
    if (channelError || connectionError) return fail(503, 'scope_unavailable')
    if (!channel || !connection || channel.provider !== membership.provider
        || connection.provider !== membership.provider) return fail(409, 'channel_not_active')
    if (input.legacyProvider !== null && input.legacyProvider !== membership.provider) {
      return fail(409, 'provider_mismatch')
    }
    if (connection.archived_at !== null || !['ready', 'connected'].includes(connection.status)) {
      return fail(409, 'connection_not_ready')
    }

    const { data, error } = await db.rpc('inbox_open_thread_for_recipient_result', {
      p_account: ctx.accountId,
      p_actor: ctx.userId,
      p_contact: input.recipient.type === 'contact' ? input.recipient.contactId : null,
      p_phone: input.recipient.type === 'phone' ? input.recipient.phone : null,
      p_name: input.recipient.type === 'phone' ? input.recipient.name : null,
      p_channel: input.channelId,
      p_connection: input.connectionId,
      p_membership: membership.id,
    })
    if (error) {
      const failure = mapOpenThreadError(error)
      return fail(failure.status, failure.code)
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) return fail(503, 'action_unavailable')
    const result = data as Record<string, unknown>
    if (!validId(result.contact_id) || !validId(result.conversation_id) || !validId(result.thread_id)
        || (result.contact_resolution !== 'created' && result.contact_resolution !== 'reused')) {
      return fail(503, 'action_unavailable')
    }

    let sendReady = false
    let sendBlockedReason: string | null = 'policy_unavailable'
    try {
      const policy = await evaluateInboxPolicy(db, {
        accountId: ctx.accountId, userId: ctx.userId,
        threadId: result.thread_id, channelId: input.channelId, connectionId: input.connectionId,
      })
      if (policy && policy.context.membership_id === membership.id
          && policy.context.provider === membership.provider) {
        sendReady = policy.capabilities.blocked_reason === null
        sendBlockedReason = policy.capabilities.blocked_reason
      } else {
        sendBlockedReason = 'membership_changed'
      }
    } catch {
      // Thread creation is already committed; policy preview failure must not hide the new thread.
    }

    return reply({
      contact_id: result.contact_id,
      conversation_id: result.conversation_id,
      thread_id: result.thread_id,
      contact_resolution: result.contact_resolution,
      send_ready: sendReady,
      send_blocked_reason: sendBlockedReason,
    })
  } catch (error) {
    return error instanceof UnauthorizedError ? fail(401, 'unauthorized')
      : error instanceof ForbiddenError ? fail(403, 'forbidden') : fail(503, 'action_unavailable')
  }
}
