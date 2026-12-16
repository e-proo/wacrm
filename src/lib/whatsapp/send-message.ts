import { allowsContent } from '@/lib/inbox/provider-policy-model';
import { bindReviewedAutomatedOutboundFence, bindReviewedManualOutboundFence, isOutboundPolicyReviewEnabled } from '@/lib/whatsapp/outbound-policy-review-mode';
import { assertWhatsAppOutreachDispatchAllowed, OutreachDispatchDenied } from '@/lib/whatsapp/outreach-dispatch-guard';
import { randomUUID } from 'node:crypto';
import { assertInboxSendPolicy, evaluateInboxPolicy, ScopedInboxPolicyDenied } from '@/lib/inbox/provider-policy';
import { beginInboxDispatch,getInboxNativeTarget } from '@/lib/inbox/action-intents';
import { scopedInboxActionsEnabled } from '@/lib/inbox/scoped-ui-gate';
import type { WhatsAppProvider } from '@/lib/whatsapp/transport/types';
import { OpenWAPreDispatchDenied } from '@/lib/whatsapp/transport/guardrails';
import type { SupabaseClient } from '@supabase/supabase-js';
import { validateInteractivePayload, interactivePayloadPreviewText, type InteractiveMessagePayload } from '@/lib/whatsapp/interactive';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { sanitizePhoneForMeta, isValidE164 } from '@/lib/whatsapp/phone-utils';
import type { MessageTemplate } from '@/types';
import { resolveTemplateRow, templateBodyParams, templateContentText } from '@/lib/whatsapp/template-body';
import { resolveConversationTransport } from '@/lib/whatsapp/transport/router';
import { resolveOpenWAConversationRecipient } from '@/lib/whatsapp/transport/openwa/recipient';
import { WhatsAppTransportError, type WhatsAppMediaKind, type WhatsAppSendWorkload, type WhatsAppTemplateSendParams, type WhatsAppTransportContent, type WhatsAppTransportSendRequest } from '@/lib/whatsapp/transport/types';
export const MEDIA_KINDS = ['image','video','document','audio'] as const; export const VALID_MESSAGE_TYPES = ['text','template','interactive',...MEDIA_KINDS] as const;
export class SendMessageError extends Error { readonly code: string; readonly status: number; constructor(code: string, message: string, status: number) { super(message); this.name='SendMessageError'; this.code=code; this.status=status } }
export interface SendMessageParams { conversationId: string; messageType: string; contentText?: string | null; mediaUrl?: string | null; filename?: string | null; templateName?: string | null; templateLanguage?: string | null; templateParams?: string[]; templateMessageParams?: WhatsAppTemplateSendParams; interactivePayload?: InteractiveMessagePayload | null; replyToMessageId?: string | null; connectionId?: string | null; idempotencyKey?: string | null; workload?: WhatsAppSendWorkload; senderType?: 'agent' | 'bot'; expectedContactId?: string; aiAgentRunId?: string; engineIdempotencyKey?: string; aiGenerated?: boolean; preservePreDispatchError?: boolean; pauseActiveFlows?: boolean; /** Internal task-only fence; never accepted from HTTP. */ beforeOpenWATaskDispatch?: (recipient:string)=>Promise<void>; /** Server-created for bound Agent Task text, never populated from request JSON. */ beforeScopedTaskTextDispatch?: ()=>Promise<void>; expectedTaskTextProvider?: WhatsAppProvider; /** Server-internal explicit scope, never accepted directly from legacy HTTP JSON. */ manualActorId?: string; /** Internal verified grant lookup; never copy from HTTP JSON. */ reviewedOutbound?: { path: 'agent' | 'scheduled' | 'automation' | 'api'; approvalId: string }; scopedInbox?: {userId:string;threadId:string;channelId:string;membershipId:string;intentId:string;provider:WhatsAppProvider;recipient:string} }
export interface SendMessageResult { messageId: string; whatsappMessageId: string }
export function resolveOpenWARecipientForDispatch(
 db: SupabaseClient,
 accountId: string,
 conversationId: string,
 connectionId: string,
 fallbackPhone: string,
 scopedInbox?: SendMessageParams['scopedInbox'],
): Promise<string> {
 return resolveOpenWAConversationRecipient(
  db,
  {
   accountId,conversationId,connectionId,fallbackPhone,
   ...(scopedInbox?{channelId:scopedInbox.channelId,membershipId:scopedInbox.membershipId,threadId:scopedInbox.threadId}:{}),
  },
  scopedInbox ? supabaseAdmin() : db,
 )
}

export function assertScopedInboxDispatchMatchesPolicy(input: {
 requestedConnectionId: string | null | undefined
 resolvedConnectionId: string
 resolvedProvider: WhatsAppProvider
 resolvedRecipient: string
 scopedInbox: NonNullable<SendMessageParams['scopedInbox']>
}): void {
 if (input.resolvedConnectionId !== input.requestedConnectionId
     || input.resolvedProvider !== input.scopedInbox.provider
     || input.resolvedRecipient !== input.scopedInbox.recipient) {
  throw new ScopedInboxPolicyDenied()
 }
}

export function validateSendMessageParams(params: { messageType: string; contentText?: string | null; mediaUrl?: string | null; templateName?: string | null; interactivePayload?: InteractiveMessagePayload | null }): void { const { messageType,contentText,mediaUrl,templateName,interactivePayload }=params; if(!messageType) throw new SendMessageError('bad_request','message_type is required',400); const isMediaKind=(MEDIA_KINDS as readonly string[]).includes(messageType); if(!(VALID_MESSAGE_TYPES as readonly string[]).includes(messageType)) throw new SendMessageError('bad_request',`Unsupported message_type "${messageType}"`,400); if(messageType==='text'&&!contentText) throw new SendMessageError('bad_request','content_text is required for text messages',400); if(messageType==='template'&&!templateName) throw new SendMessageError('bad_request','template_name is required for template messages',400); if(messageType==='interactive'){const result=validateInteractivePayload(interactivePayload);if(!result.ok) throw new SendMessageError('bad_request',result.error,400)} if(isMediaKind&&!mediaUrl) throw new SendMessageError('bad_request',`media_url is required for ${messageType} messages`,400); if(isMediaKind&&mediaUrl){let parsed:URL;try{parsed=new URL(mediaUrl)}catch{throw new SendMessageError('bad_request','media_url must be a valid URL',400)}if(parsed.protocol!=='https:')throw new SendMessageError('bad_request','media_url must use HTTPS',400)} if(isMediaKind&&messageType!=='audio'&&typeof contentText==='string'&&contentText.length>1024) throw new SendMessageError('bad_request','Caption exceeds the 1024-character limit',400) }
function mapTransportError(error: unknown): SendMessageError { if(error instanceof WhatsAppTransportError){if(error.code==='authentication_or_configuration')return new SendMessageError('whatsapp_not_configured',error.message,400);if(error.code==='invalid_request'||error.code==='unsupported_capability')return new SendMessageError(error.code,error.message,400);if(error.code==='connection_restricted'||error.code==='ambiguous_outcome')return new SendMessageError(error.code,error.message,409);if(error.code==='recipient_invalid_or_unreachable')return new SendMessageError(error.code,error.message,422);if(error.code==='rate_limited')return new SendMessageError(error.code,error.message,429);return new SendMessageError(error.code,error.message,502)}return new SendMessageError('provider_error',error instanceof Error?error.message:'WhatsApp provider error',502) }
export async function sendMessageToConversation(db: SupabaseClient, accountId: string, params: SendMessageParams): Promise<SendMessageResult> {
 const {conversationId,messageType,contentText,mediaUrl,filename,templateName,templateLanguage,templateParams,templateMessageParams,interactivePayload,replyToMessageId,connectionId,idempotencyKey,workload='manual',senderType='agent',expectedContactId,aiAgentRunId,engineIdempotencyKey,aiGenerated=false,preservePreDispatchError=false,pauseActiveFlows,scopedInbox,manualActorId,reviewedOutbound,beforeOpenWATaskDispatch,beforeScopedTaskTextDispatch,expectedTaskTextProvider}=params; if(!conversationId)throw new SendMessageError('bad_request','conversation_id is required',400); validateSendMessageParams({messageType,contentText,mediaUrl,templateName,interactivePayload}); const isMediaKind=(MEDIA_KINDS as readonly string[]).includes(messageType);
 if(scopedInbox&&(!scopedInboxActionsEnabled()||!connectionId||workload!=='manual'||senderType!=='agent'||idempotencyKey!=='inbox-action:'+scopedInbox.intentId||aiAgentRunId||engineIdempotencyKey))throw new SendMessageError('invalid_request','Scoped send requires a reserved explicit sender',400);
 // Both legacy Flow and the newer automation engine reach this core.
 // Reject unbound review traffic before opening a conversation route or
 // reserving an outbound identity. W07 and the last-boundary fence still run
 // for a properly scoped manual action.
 const manualActor = scopedInbox?.userId ?? manualActorId;
 const reviewEnabled = isOutboundPolicyReviewEnabled();
 const manualPolicy = reviewEnabled && workload === 'manual' && senderType === 'agent' && Boolean(manualActor);
 const reviewedAutomated = reviewEnabled && reviewedOutbound &&
   (reviewedOutbound.path === 'scheduled' ? workload === 'agent' : reviewedOutbound.path === workload) &&
   (workload === 'agent' || workload === 'automation' ? senderType === 'bot' : workload === 'api' && senderType === 'agent') &&
   !scopedInbox && !manualActorId && !beforeOpenWATaskDispatch && !beforeScopedTaskTextDispatch &&
   !aiAgentRunId && !!idempotencyKey?.trim() && !!connectionId && !!expectedContactId;
 if ((reviewedOutbound && !reviewedAutomated) || (reviewEnabled && !manualPolicy && !reviewedAutomated)) {
   const code = 'outbound_policy_review_unverified_route';
   if (preservePreDispatchError) throw new OpenWAPreDispatchDenied('Outbound review requires a verified send route', code);
   throw new SendMessageError(code, 'Outbound review requires a verified send route', 409);
 }
 const {data:conversation,error:convError}=await db.from('conversations').select('*, contact:contacts(*)').eq('id',conversationId).eq('account_id',accountId).single(); if(convError||!conversation)throw new SendMessageError('not_found','Conversation not found',404); const contact=conversation.contact;if(expectedContactId&&contact?.id!==expectedContactId)throw new SendMessageError('invalid_request','Conversation contact does not match the requested outbound target',400);if(!contact?.phone)throw new SendMessageError('bad_request','Contact phone number not found',400); const sanitizedPhone=sanitizePhoneForMeta(contact.phone);
 let resolved;try{resolved=await resolveConversationTransport(db,accountId,conversationId,connectionId)}catch(error){throw mapTransportError(error)} if(resolved.transport.provider==='meta_cloud'&&!isValidE164(sanitizedPhone))throw new SendMessageError('bad_request','Invalid phone number format',400); const recipient=resolved.transport.provider==='openwa'?await resolveOpenWARecipientForDispatch(db,accountId,conversationId,resolved.connectionId,sanitizedPhone,scopedInbox).catch(error=>{throw mapTransportError(error)}):sanitizedPhone; let contextMessageId:string|undefined;
 if(beforeScopedTaskTextDispatch&&(beforeOpenWATaskDispatch||scopedInbox||workload!=='agent'||senderType!=='bot'||messageType!=='text'||!engineIdempotencyKey||!expectedContactId||!connectionId||resolved.connectionId!==connectionId||!expectedTaskTextProvider||resolved.transport.provider!==expectedTaskTextProvider))throw new SendMessageError('forbidden','Task text boundary requires an exact frozen route',403);
 if(beforeOpenWATaskDispatch&&(scopedInbox||workload!=='agent'||senderType!=='bot'||messageType!=='text'||!engineIdempotencyKey||!expectedContactId||!connectionId||resolved.connectionId!==connectionId||resolved.transport.provider!=='openwa'))throw new OpenWAPreDispatchDenied('normal_test_dispatch_scope_invalid','normal_test_dispatch_scope_invalid');
 const actor=scopedInbox?{accountId,userId:scopedInbox.userId}:null;
 const scope=scopedInbox&&connectionId?{threadId:scopedInbox.threadId,channelId:scopedInbox.channelId,connectionId,membershipId:scopedInbox.membershipId,provider:scopedInbox.provider}:null;
 if(scopedInbox)assertScopedInboxDispatchMatchesPolicy({requestedConnectionId:connectionId,resolvedConnectionId:resolved.connectionId,resolvedProvider:resolved.transport.provider,resolvedRecipient:recipient,scopedInbox});
 if(replyToMessageId&&actor&&scope){const target=await getInboxNativeTarget(supabaseAdmin(),actor,scope,replyToMessageId);if(!target)throw new ScopedInboxPolicyDenied();contextMessageId=target.nativeId;}
 else if(replyToMessageId){const {data:parent,error:parentError}=await db.from('messages').select('message_id, provider_message_id, provider, connection_id, conversation_id').eq('id',replyToMessageId).eq('conversation_id',conversationId).maybeSingle();if(parentError||!parent)throw new SendMessageError('bad_request','reply_to_message_id not found in this conversation',400);if(parent.connection_id&&parent.connection_id!==resolved.connectionId)throw new SendMessageError('invalid_request','Reply target belongs to a different WhatsApp connection',400);if(parent.provider&&parent.provider!==resolved.transport.provider)throw new SendMessageError('invalid_request','Reply target belongs to a different WhatsApp provider',400);contextMessageId=parent.provider_message_id||parent.message_id||undefined;if(!contextMessageId)throw new SendMessageError('invalid_request','Reply target has no provider-native message identity',400)}
 let templateRow:MessageTemplate|null=null;let sendLanguage=templateLanguage||'en_US';if(messageType==='template'&&templateName){if(resolved.transport.provider!=='meta_cloud')throw new SendMessageError('unsupported_capability','OpenWA does not use Meta approved-template policy',400);const template=await resolveTemplateRow(db,accountId,templateName,templateLanguage);if(template.malformed)throw new SendMessageError('template_malformed','Template row is malformed locally — run "Sync from Meta" in Settings to repair it.',500);templateRow=template.row;sendLanguage=template.language;if((scopedInbox||manualPolicy)&&(!templateRow||templateRow.status?.toLowerCase()!=='approved'||templateRow.language!==sendLanguage||(manualPolicy&&templateLanguage&&templateLanguage!==sendLanguage)))throw new SendMessageError('template_not_approved','An exact locally approved template is required',400)}
 let content:WhatsAppTransportContent;if(messageType==='template')content={kind:'template',templateName:templateName!,language:sendLanguage,template:templateRow??undefined,messageParams:templateMessageParams,params:templateParams||[]};else if(isMediaKind)content={kind:'media',mediaKind:messageType as WhatsAppMediaKind,link:mediaUrl!,caption:contentText||undefined,filename:filename||undefined};else if(messageType==='interactive')content={kind:'interactive',payload:interactivePayload!};else content={kind:'text',text:contentText!};if(resolved.transport.provider==='openwa'&&(content.kind==='template'||content.kind==='interactive'))throw new SendMessageError('unsupported_capability','OpenWA does not support Meta template/interactive payloads',400)
 // Resolve and bind the actual transport payload before reserving a message.
 // The existing row reservation and the distinct durable approval RPC are
 // both required; supplying only a server-side grant id cannot authorize I/O.
 const automatedKey = reviewedAutomated ? idempotencyKey!.trim() : undefined;
 if (reviewedAutomated && resolved.connectionId !== connectionId) {
   throw new SendMessageError('outbound_policy_review_unverified_route','Outbound review requires the exact approved connection',409);
 }
 const automatedFence = reviewedAutomated && reviewedOutbound && automatedKey
   ? bindReviewedAutomatedOutboundFence(supabaseAdmin(), reviewedOutbound.path, resolved.transport.provider,
     { accountId, connectionId:resolved.connectionId, recipient, content,
       replyToProviderMessageId:contextMessageId, idempotencyKey:automatedKey, workload }, reviewedOutbound.approvalId)
   : undefined;
 // Only the next-phase server action may supply this scope. Recheck policy
 // before reservation and at the provider boundary; legacy contracts unchanged.
 const scopedCheck=scopedInbox&&actor&&scope?async(afterReservation:boolean)=>{
  if(!scopedInboxActionsEnabled())throw new ScopedInboxPolicyDenied();
  await assertInboxSendPolicy(supabaseAdmin(),{...actor,threadId:scope.threadId,channelId:scope.channelId,connectionId:scope.connectionId},{conversationId,provider:resolved.transport.provider,connectionId:resolved.connectionId,membershipId:scope.membershipId,recipient,kind:messageType,reply:Boolean(replyToMessageId)},afterReservation);
  if(replyToMessageId){const target=await getInboxNativeTarget(supabaseAdmin(),actor,scope,replyToMessageId);if(!target||target.nativeId!==contextMessageId)throw new ScopedInboxPolicyDenied();}
  if(afterReservation&&!manualPolicy)try{await beginInboxDispatch(supabaseAdmin(),actor,scopedInbox.intentId,recipient)}catch{throw new ScopedInboxPolicyDenied();}
 }:undefined;
 if(scopedCheck)try{await scopedCheck(false)}catch(error){throw mapTransportError(error)}
 // Reserve the outbound identity BEFORE making any provider call. The DB's
 // messages_status_check allows 'sending' (not 'pending'); preserve this row
 // across ambiguous timeouts so a duplicate request cannot blindly resend.
 const sendKey=idempotencyKey?.trim()||engineIdempotencyKey?.trim()||aiAgentRunId?.trim()||randomUUID();const persistedText=messageType==='interactive'?interactivePayload!.body:messageType==='template'?templateContentText(templateRow,templateBodyParams(templateParams,templateMessageParams),contentText):(contentText??null);const pendingInsert=scopedInbox?await (async()=>{const {data,error}=await supabaseAdmin().rpc('inbox_reserve_action_message',{p_account:accountId,p_actor:scopedInbox.userId,p_intent:scopedInbox.intentId,p_recipient:recipient,p_content_type:messageType,p_content_text:persistedText,p_media_url:mediaUrl||null,p_template_name:templateName||null,p_interactive:messageType==='interactive'?interactivePayload:null,p_reply:replyToMessageId||null});if(error||typeof data!=='string')throw new ScopedInboxPolicyDenied();return {data:{id:data,message_id:null,provider_message_id:null,status:'sending'},error:null}})():await db.from('messages').insert({conversation_id:conversationId,sender_type:senderType,content_type:messageType,content_text:persistedText,media_url:mediaUrl||null,template_name:templateName||null,interactive_payload:messageType==='interactive'?interactivePayload:null,provider:resolved.transport.provider,connection_id:resolved.connectionId,status:'sending',reply_to_message_id:replyToMessageId||null,outbound_idempotency_key:sendKey,ai_generated:aiGenerated,...(aiAgentRunId?{ai_agent_run_id:aiAgentRunId}:{}),...(engineIdempotencyKey?{engine_idempotency_key:engineIdempotencyKey}:{})}).select('id, message_id, provider_message_id, status, created_at').maybeSingle();let messageRecord=pendingInsert.data;if(pendingInsert.error||!messageRecord){const {data:existing}=await db.from('messages').select('id, message_id, provider_message_id, status, provider, connection_id').eq('conversation_id',conversationId).eq('outbound_idempotency_key',sendKey).maybeSingle();if(existing&&(existing.provider!==resolved.transport.provider||existing.connection_id!==resolved.connectionId))throw new SendMessageError('ambiguous_outcome','This outbound key is bound to another or unverified WhatsApp connection; reconcile the original send',409);if(existing?.provider_message_id||existing?.message_id)return{messageId:existing.id,whatsappMessageId:existing.provider_message_id||existing.message_id};if(existing)throw new SendMessageError('ambiguous_outcome','An outbound send with this idempotency key is already pending reconciliation',409);throw new SendMessageError('db_error',`Failed to reserve outbound send identity: ${pendingInsert.error?.message??'unknown error'}`,500)}
 const reservedRecord=messageRecord;
 const manualCheck=manualPolicy?async()=>{
   const adminDb=supabaseAdmin();
   const unavailable=()=>new OutreachDispatchDenied('OUTREACH_WORK_UNVERIFIED');
   if(!manualActor||!contact.id)throw unavailable();
   let workCreatedAt: string | undefined;
   try {
     const [profile, thread, contactNow]=await Promise.all([
       adminDb.from('profiles').select('account_role').eq('user_id',manualActor).eq('account_id',accountId).maybeSingle(),
       adminDb.from('conversations').select('contact_id').eq('id',conversationId).eq('account_id',accountId).maybeSingle(),
       adminDb.from('contacts').select('phone').eq('id',contact.id).eq('account_id',accountId).maybeSingle(),
     ]);
     if(profile.error||thread.error||contactNow.error||!['owner','admin','agent'].includes(profile.data?.account_role)
       ||thread.data?.contact_id!==contact.id||!contactNow.data?.phone||sanitizePhoneForMeta(contactNow.data.phone)!==sanitizedPhone)throw unavailable();
     const route=await resolveConversationTransport(db,accountId,conversationId,resolved.connectionId);
     if(route.connectionId!==resolved.connectionId||route.transport.provider!==resolved.transport.provider)throw unavailable();
     if(resolved.transport.provider==='openwa'&&await resolveOpenWARecipientForDispatch(db,accountId,conversationId,resolved.connectionId,sanitizedPhone,scopedInbox)!==recipient)throw unavailable();
     if(!scopedInbox&&resolved.transport.provider==='meta_cloud'&&messageType!=='template'){
       const {data:membership,error:membershipError}=await adminDb.from('whatsapp_channel_memberships')
         .select('id,channel_id').eq('account_id',accountId).eq('connection_id',resolved.connectionId)
         .eq('provider','meta_cloud').is('valid_until',null).maybeSingle();
       if(membershipError||!membership)throw unavailable();
       const {data:thread,error:threadError}=await adminDb.from('inbox_threads').select('id')
         .eq('account_id',accountId).eq('conversation_id',conversationId).eq('channel_id',membership.channel_id).maybeSingle();
       if(threadError||!thread)throw unavailable();
       const policy=await evaluateInboxPolicy(adminDb,{accountId,userId:manualActor,threadId:thread.id,
         channelId:membership.channel_id,connectionId:resolved.connectionId});
       if(!policy||policy.context.conversation_id!==conversationId||policy.context.membership_id!==membership.id
         ||policy.context.provider!=='meta_cloud'||policy.context.recipient!==recipient
         ||!allowsContent(policy.capabilities,messageType)||(replyToMessageId&&!policy.capabilities.may_reply))throw unavailable();
     }
     if(messageType==='template'){
       const current=await resolveTemplateRow(db,accountId,templateName!,sendLanguage);
       if(current.malformed||!current.row||current.row.id!==templateRow?.id||current.row.status?.toLowerCase()!=='approved'||current.language!==sendLanguage||JSON.stringify(current.row)!==JSON.stringify(templateRow))throw unavailable();
     }
     if(scopedInbox){
       const {data: intent,error}=await adminDb.from('inbox_action_intents').select('created_at').eq('id',scopedInbox.intentId).eq('account_id',accountId).eq('actor_id',manualActor).eq('conversation_id',conversationId).eq('connection_id',resolved.connectionId).eq('action_kind','send').eq('state','pending').maybeSingle();
       if(error||!intent)throw unavailable();
       workCreatedAt=intent.created_at;
     }else if('created_at' in reservedRecord && typeof reservedRecord.created_at==='string')workCreatedAt=reservedRecord.created_at;
   }catch{throw unavailable();}
   await assertWhatsAppOutreachDispatchAllowed(adminDb,{accountId,contactId:contact.id,workCreatedAt});
   if(scopedInbox&&actor)try{await beginInboxDispatch(adminDb,actor,scopedInbox.intentId,recipient)}catch{throw new ScopedInboxPolicyDenied();}
 }:undefined;
 let sendResult;try{const sendRequest:WhatsAppTransportSendRequest={accountId,connectionId:resolved.connectionId,recipient,content,replyToProviderMessageId:contextMessageId,idempotencyKey:sendKey,workload,...(scopedCheck||manualCheck?{beforeProviderDispatch:async()=>{try{await scopedCheck?.(true);await manualCheck?.()}catch(error){if(resolved.transport.provider==='openwa'&&error instanceof ScopedInboxPolicyDenied)throw new OpenWAPreDispatchDenied(error.message,'scoped_inbox_policy_denied');throw error}}}:beforeOpenWATaskDispatch?{beforeProviderDispatch:()=>beforeOpenWATaskDispatch(recipient)}:beforeScopedTaskTextDispatch?{beforeProviderDispatch:beforeScopedTaskTextDispatch}:automatedFence?{beforeProviderDispatch:automatedFence}:{})};if(manualCheck&&sendRequest.beforeProviderDispatch)sendRequest.beforeProviderDispatch=bindReviewedManualOutboundFence(resolved.transport.provider,sendRequest,sendRequest.beforeProviderDispatch);sendResult=await resolved.transport.send(sendRequest)}catch(error){if(error instanceof OpenWAPreDispatchDenied||error instanceof ScopedInboxPolicyDenied||((beforeScopedTaskTextDispatch||manualCheck)&&error instanceof OutreachDispatchDenied)){if(!scopedInbox)await db.from('messages').update({status:'failed'}).eq('id',messageRecord.id).eq('conversation_id',conversationId).eq('status','sending');if(preservePreDispatchError)throw error;if(manualCheck&&error instanceof OutreachDispatchDenied)throw new SendMessageError(error.code,'WhatsApp outreach pre-dispatch check denied',409);}/* A provider request may have been accepted despite any other exception. Keep the reservation for reconciliation; never blindly resend. */throw mapTransportError(error)} const waMessageId=sendResult.providerMessageId;if(sendResult.provider!==resolved.transport.provider||sendResult.connectionId!==resolved.connectionId||!waMessageId)throw new SendMessageError('ambiguous_outcome','Provider outcome does not match the reserved WhatsApp route; reconciliation required',409);const {data:saved,error:saveError}=scopedInbox?await (async()=>{const {data,error}=await supabaseAdmin().rpc('inbox_complete_action_send',{p_account:accountId,p_actor:scopedInbox.userId,p_intent:scopedInbox.intentId,p_native:waMessageId,p_recipient:recipient});return {data:typeof data==='string'?{id:data}:null,error}})():await db.from('messages').update({message_id:waMessageId,provider:sendResult.provider,connection_id:sendResult.connectionId,provider_message_id:waMessageId,status:'sent'}).eq('id',messageRecord.id).eq('conversation_id',conversationId).select('id').single();if(saveError||!saved)throw new SendMessageError('ambiguous_outcome',`Provider accepted the message but WACRM could not finalize persistence: ${saveError?.message??'unknown error'}`,409);messageRecord={...messageRecord,id:saved.id};const workingPhone=typeof sendResult.providerMetadata?.workingRecipient==='string'?sendResult.providerMetadata.workingRecipient:sanitizedPhone;if(!scopedInbox&&resolved.transport.provider==='meta_cloud'&&workingPhone!==sanitizedPhone)await db.from('contacts').update({phone:workingPhone}).eq('id',contact.id).eq('account_id',accountId);const lastMessageText=messageType==='interactive'?interactivePayloadPreviewText(interactivePayload!):persistedText||`[${messageType}]`;await db.from('conversations').update({last_message_text:lastMessageText,last_message_at:new Date().toISOString(),updated_at:new Date().toISOString()}).eq('id',conversationId).eq('account_id',accountId);if(senderType==='agent'&&pauseActiveFlows!==false&&!scopedInbox)try{const {error:pauseErr}=await supabaseAdmin().from('flow_runs').update({status:'paused_by_agent',ended_at:new Date().toISOString(),end_reason:'agent_replied'}).eq('account_id',accountId).eq('contact_id',contact.id).eq('status','active');if(pauseErr)console.error('[flows] pause-on-agent-send failed:',pauseErr.message)}catch(error){console.error('[flows] pause-on-agent-send threw:',error instanceof Error?error.message:error)}return{messageId:messageRecord.id,whatsappMessageId:waMessageId}
}
