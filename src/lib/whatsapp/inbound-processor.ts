import { scopedInboxEnabled } from '@/lib/inbox/scoped-ui-gate'
import { captureVerifiedOutreachInbound, outreachIngressEvidenceEnabled } from './inbound-outreach-evidence'
import { createClient } from '@supabase/supabase-js'
import { getMediaUrl } from '@/lib/whatsapp/meta-api'
import { mirrorInboundMedia } from '@/lib/whatsapp/mirror-inbound-media'
import { hydrateOpenWAInboundMessageMedia } from '@/lib/whatsapp/transport/openwa/inbound-media'
import { normalizePhone } from '@/lib/whatsapp/phone-utils'
import { resolveOpenWAInboundContactIdentity } from '@/lib/whatsapp/transport/openwa/contact-identity'
import { findExistingContact, isUniqueViolation } from '@/lib/contacts/dedupe'
import { reopenClosedConversation } from '@/lib/conversations/reopen'
import { runAutomationsForTrigger } from '@/lib/automations/engine'
import { dispatchInboundToFlows } from '@/lib/flows/engine'
import { dispatchInboundToAiReply } from '@/lib/ai/auto-reply'
import {
  dispatchInboundToAiAgent,
  resolveTrustedAdminIdentity,
  shouldRouteToMultiAgent,
} from '@/lib/ai/runtime/dispatch'
import { dispatchWebhookEvent } from '@/lib/webhooks/deliver'
import { loadRuntimeRoutingSignals } from '@/lib/ai/runtime/routing-signals'
import { handleAdminChangeCommand } from '@/lib/ai/runtime/admin-change-commands'
import { engineSendText } from '@/lib/automations/meta-send'
import { correlateInboundTaskReply } from '@/lib/ai/tasks/reply-correlation'
import type { NormalizedInboundMessage } from '@/lib/whatsapp/inbound-normalization'
import { withCanonicalRoute } from '@/lib/inbox/canonical-route-context'
import { hasExplicitCanonicalPeer, runCanonicalStage, canonicalReceiptOutcome, commitAndClaimCanonicalInbound, finishCanonicalDispatch, type CanonicalDispatch, type CanonicalReceipt } from '@/lib/inbox/canonical-ingress'

let _adminClient: ReturnType<typeof createClient> | null = null
function supabaseAdmin() {
  if (!_adminClient) {
    _adminClient = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!,
      { auth: { persistSession: false, autoRefreshToken: false } },
    )
  }
  return _adminClient
}

/**
 * If an inbound message's sender is on a still-unreplied
 * broadcast_recipients row, flip it to `replied` so the reply count
 * advances on the parent broadcast.
 *
 * Runs on a best-effort basis — failures here must not break the
 * main inbound-message flow, so errors are swallowed with a log.
 */
async function flagBroadcastReplyIfAny(accountId: string, contactId: string) {
  try {
    // Most recent outbound broadcast in this account that hasn't
    // been replied to yet. Account-scoped so a shared inbox reply
    // marks the broadcast as replied regardless of which teammate
    // sent it.
    const { data: recs, error } = await supabaseAdmin()
      .from('broadcast_recipients')
      .select('id, status, broadcast_id, broadcasts!inner(account_id)')
      .eq('contact_id', contactId)
      .eq('broadcasts.account_id', accountId)
      .in('status', ['sent', 'delivered', 'read'])
      .order('created_at', { ascending: false })
      .limit(1)

    if (error || !recs || recs.length === 0) return

    const row = recs[0]
    const { error: updErr } = await supabaseAdmin()
      .from('broadcast_recipients')
      .update({ status: 'replied', replied_at: new Date().toISOString() })
      .eq('id', row.id)

    if (updErr) {
      console.error('Error marking broadcast recipient replied:', updErr)
    }
  } catch (err) {
    console.error('flagBroadcastReplyIfAny failed:', err)
  }
}

/**
 * Resolve a provider message id into the matching internal UUID, scoped
 * to one conversation. Returns null when we never received the parent
 * (e.g. a swipe-reply to a message older than this CRM install).
 */
async function lookupInternalIdByMetaId(
  metaId: string,
  conversationId: string,
  route: Pick<NormalizedInboundMessage, 'provider' | 'connectionId'>,
): Promise<string | null> {
  // Native ID alone is not a transport identity. A provider-neutral row
  // may have no legacy message_id after a proven inter-channel collision.
  const { data, error } = await supabaseAdmin()
    .from('messages')
    .select('id')
    .eq('provider_message_id', metaId)
    .eq('conversation_id', conversationId)
    .eq('provider', route.provider)
    .eq('connection_id', route.connectionId)
    .maybeSingle()
  if (error) {
    console.error('[webhook] scoped message lookup failed:', error.code)
    return null
  }
  if (data?.id) return data.id
  // Preserve only the pre-provider Meta historical fallback. OpenWA cannot
  // authorize a native reply/reaction against a missing transport identity.
  if (route.provider !== 'meta_cloud') return null
  const { data: historical, error: historicalError } = await supabaseAdmin().from('messages').select('id')
    .eq('conversation_id',conversationId).eq('message_id',metaId)
    .is('provider',null).is('connection_id',null).maybeSingle()
  return historicalError ? null : historical?.id ?? null
}

/**
 * Persist an inbound reaction. WhatsApp reactions are not new messages —
 * they're per-(target, actor) state. We upsert / delete on
 * `message_reactions`, never write a row into `messages`.
 *
 * Best-effort: a missing parent (we never received it) is logged and
 * skipped so the webhook still acks 200 to Meta.
 */
async function handleReaction(
  message: NormalizedInboundMessage,
  conversationId: string,
  contactId: string
) {
  const reaction = message.reaction
  if (!reaction?.message_id) return

  const targetInternalId = await lookupInternalIdByMetaId(
    reaction.message_id,
    conversationId,
    message,
  )
  if (!targetInternalId) {
    console.warn(
      '[webhook] reaction target message not found; skipping',
      reaction.message_id
    )
    return
  }

  // Empty emoji = removal (per Meta's Cloud API spec).
  if (!reaction.emoji) {
    const { error: delError } = await supabaseAdmin()
      .from('message_reactions')
      .delete()
      .eq('message_id', targetInternalId)
      .eq('actor_type', 'customer')
      .eq('actor_id', contactId)
    if (delError) {
      console.error('[webhook] reaction delete failed:', delError.message)
    }
    return
  }

  const { error: upsertError } = await supabaseAdmin()
    .from('message_reactions')
    .upsert(
      {
        message_id: targetInternalId,
        conversation_id: conversationId,
        actor_type: 'customer',
        actor_id: contactId,
        emoji: reaction.emoji,
      },
      { onConflict: 'message_id,actor_type,actor_id' }
    )
  if (upsertError) {
    console.error('[webhook] reaction upsert failed:', upsertError.message)
  }
}

export async function processNormalizedInboundMessage(
  message: NormalizedInboundMessage,
  contact: { profile: { name: string }; wa_id: string },
  // Tenancy. Resolved from the matched whatsapp_config row; every
  // contact / conversation / message row created downstream is
  // stamped with this so any member of the account can see it.
  accountId: string,
  inboxId: string,
  // Sender-of-record for inserts that need a NOT NULL user_id FK
  // (contacts, conversations). Always the admin who saved the
  // WhatsApp config; the choice is arbitrary post-017 but stable.
  configOwnerUserId: string,
  accessToken: string,
  // Per-account opt-out for the inbound-media mirror (migration 039).
  // See parseMessageContent for what it turns off.
  mirrorMedia: boolean,
  // Signed OpenWA webhook may carry small inline media bytes. Never include
  // these bytes in NormalizedInboundMessage sent to agents/automations.
  signedInlineMedia?: string,
  canonicalReceipt?: CanonicalReceipt,
  signedMetaPhoneNumberId?: string,
  strictOpenWAReceipt = false,
) {
  const strictReceipt = strictOpenWAReceipt && message.provider === 'openwa'
  if (canonicalReceipt && !hasExplicitCanonicalPeer(message)) throw new Error('Canonical inbound requires explicit verified peer identity')
  const openWAIdentity = message.provider === 'openwa'
    ? await resolveOpenWAInboundContactIdentity(supabaseAdmin(), {
        accountId, connectionId: message.connectionId,
        sender: message.from, providerChatId: message.providerChatId,
      })
    : null
  const senderPhone = openWAIdentity?.phone ?? normalizePhone(message.from)
  const contactName = contact.profile.name

  // A verified historical native LID already belongs to a real CRM contact.
  // Reuse that exact account-scoped contact without changing its saved name.
  // Never create a second contact using opaque LID digits as the phone.
  const contactOutcome = openWAIdentity?.contactId
    ? await (async () => {
        const { data: existing, error } = await supabaseAdmin().from('contacts')
          .select('*').eq('account_id', accountId).eq('id', openWAIdentity.contactId)
          .eq('phone_normalized', senderPhone).maybeSingle()
        if (error || !existing) throw new Error('Verified OpenWA contact mapping changed before processing')
        return { contact: existing, wasCreated: false }
      })()
    : await findOrCreateContact(accountId, configOwnerUserId, senderPhone, contactName)
  if (!contactOutcome) { if (canonicalReceipt||strictReceipt) throw new Error('Inbound contact unavailable'); return }
  const contactRecord = contactOutcome.contact

  // Find or create conversation
  const convResult = await findOrCreateConversation(
    accountId,
    configOwnerUserId,
    contactRecord.id
  )
  if (!convResult) { if (canonicalReceipt||strictReceipt) throw new Error('Inbound parent unavailable'); return }
  const conversation = convResult.conversation

  // Emit conversation.created as soon as the thread is opened — BEFORE
  // the reaction short-circuit below — so a conversation first opened by
  // a reaction still fires the event, and a subscriber always sees the
  // thread open before its first message.received.
  if (convResult.created && !canonicalReceipt) {
    await dispatchWebhookEvent(supabaseAdmin(), accountId, 'conversation.created', {
      conversation_id: conversation.id,
      contact_id: contactRecord.id,
    })
  }

  // Reactions short-circuit here — they aren't messages. We never insert
  // into `messages`, never bump unread_count, never update last_message_text.
  // Done before parseMessageContent so the media-URL fetch is skipped.
  if (message.type === 'reaction') {
    await handleReaction(message, conversation.id, contactRecord.id)
    return
  }

  // Parse message content based on type
  const { contentText, mediaUrl, mediaType, interactiveReplyId } =
    await parseMessageContent(
      message,
      accessToken,
      mirrorMedia ? { accountId } : null
    )

  // Resolve swipe-reply context if present. A missing parent is fine —
  // we just store NULL and the UI renders the message without a quote.
  let replyToInternalId: string | null = null
  if (message.context?.id) {
    replyToInternalId = await lookupInternalIdByMetaId(
      message.context.id,
      conversation.id,
      message,
    )
    if (!replyToInternalId) {
      console.warn(
        '[webhook] reply context parent not found:',
        message.context.id
      )
    }
  }

  // Insert message — field names MUST match the messages table schema
  // (see supabase/migrations/001_initial_schema.sql):
  //   conversation_id, sender_type, content_type, content_text,
  //   media_url, media_type, template_name, message_id, status,
  //   created_at

  // The messages.content_type CHECK constraint (widened in migration 010
  // to add 'interactive' for button/list taps) allows:
  //   text, image, document, audio, video, location, template, interactive
  // Map incoming WhatsApp types that aren't in that list to the closest
  // allowed value so the INSERT doesn't fail with a constraint error.
  const ALLOWED_CONTENT_TYPES = new Set([
    'text', 'image', 'document', 'audio', 'video',
    'location', 'template', 'interactive',
  ])
  const contentType = ALLOWED_CONTENT_TYPES.has(message.type)
    ? message.type
    : message.type === 'sticker'
      ? 'image'         // stickers are images
      : message.type === 'button'
        ? 'interactive' // template quick-reply tap (issue #478)
        : 'text'        // reaction, unknown → text fallback

  // Determine whether this is the contact's very first inbound message
  // BEFORE we insert, so the count is accurate. Covers the case where
  // the contact row already exists (manual add / CSV import) but they've
  // never messaged us before — which new_contact_created wouldn't catch.
  const { count: priorCustomerMsgCount } = await supabaseAdmin()
    .from('messages')
    .select('id', { count: 'exact', head: true })
    .eq('conversation_id', conversation.id)
    .eq('sender_type', 'customer')
  let isFirstInboundMessage = (priorCustomerMsgCount ?? 0) === 0
  let contactCreated = contactOutcome.wasCreated
  let canonicalRun: CanonicalDispatch | null = null
  let isInboundReplay = false
  let persistedInboundMessageId: string | null = null

  if (canonicalReceipt) {
    canonicalRun = await commitAndClaimCanonicalInbound(supabaseAdmin(), {
      accountId, conversationId: conversation.id, message, receipt: canonicalReceipt,
      contentType, contentText, mediaType, contactCreated, conversationCreated: convResult.created,
    })
    // A durable review or a duplicate observation cannot reach any business effect.
    if (!canonicalRun) {
      // Exact original signed observation may safely repair absent media
      // even after effects have already been claimed or returned.
      if (mirrorMedia && ['image','video','audio','document'].includes(message.type)) {
        const outcome = await canonicalReceiptOutcome(supabaseAdmin(), accountId, message, canonicalReceipt)
        if (outcome.messageId && outcome.conversationId === conversation.id) {
          try {
            await hydrateOpenWAInboundMessageMedia({ db: supabaseAdmin(), storage: supabaseAdmin().storage, accountId,
              conversationId: conversation.id, inboundMessageId: outcome.messageId, message, signedInlineMedia })
          } catch { if(strictReceipt)throw Error('Canonical media persistence unconfirmed'); console.warn('[openwa-media] scoped canonical retry unavailable') }
        }
      }
      return
    }
    persistedInboundMessageId = canonicalRun.messageId
    replyToInternalId = canonicalRun.replyToMessageId
    isFirstInboundMessage = canonicalRun.firstInbound
    contactCreated = canonicalRun.contactCreated
  } else {
    // Idempotent insert. Meta retries webhook deliveries (a slow ack, a
    // transient 5xx), and each retry replays the exact same message.id. The
    // unique index on (conversation_id, message_id) added in migration 037
    // makes a replay conflict; `ignoreDuplicates` turns that into an ON
    // CONFLICT DO NOTHING, and the `.select()` then returns the inserted row
    // ONLY on a genuine first insert — an empty result means this delivery
    // was a replay. This is the single idempotency boundary that must sit
    // BEFORE the unread bump and all downstream fan-out below (issue #367).
    const { data: insertedRows, error: msgError } = await supabaseAdmin()
      .from('messages')
      .upsert(
        {
          conversation_id: conversation.id,
          sender_type: 'customer',
          content_type: contentType,
          content_text: contentText,
          media_url: mediaUrl,
          // Meta's MIME type for the attachment (migration 039). Was
          // discarded before, which forced the download path to guess an
          // extension from the fetched blob — impossible to do until the
          // bytes had already been fetched successfully.
          media_type: mediaType,
          message_id: message.providerMessageId,
          provider: message.provider,
          connection_id: message.connectionId,
          provider_message_id: message.providerMessageId,
          // OpenWA @lid is a privacy/chat JID, not a phone. Persist the signed
          // gateway chat identity alongside the provider-scoped inbound row.
          ...(message.provider === 'openwa' ? { provider_chat_id: message.providerChatId ?? null } : {}),
          status: 'delivered',
          created_at: new Date(parseInt(message.timestamp) * 1000).toISOString(),
          reply_to_message_id: replyToInternalId,
          // Only populated for content_type='interactive'. Migration 010 added
          // the column; null for every other content_type so existing inserts
          // behave identically.
          interactive_reply_id: interactiveReplyId,
        },
        { onConflict: 'conversation_id,message_id', ignoreDuplicates: true }
      )
      .select('id')

    if (msgError) {
      if(strictReceipt)throw Error('Inbound source persistence unconfirmed')
      console.error('Error inserting message:', msgError)
      return
    }

    // Replayed delivery remains a no-op for unread counts, flows,
    // automations, public webhook fan-out, and ordinary AI handling. We retain
    // the persisted message id long enough to recover one durable Task-reply
    // correlation if a previous invocation crashed after INSERT but before the
    // correlation RPC. That RPC is itself idempotent on inbound_message_id.
    isInboundReplay = !insertedRows || insertedRows.length === 0
    persistedInboundMessageId = insertedRows?.[0]?.id ?? null

    if (isInboundReplay) {
      console.info(
        '[webhook] duplicate inbound message seen (idempotent replay):',
        message.id,
      )

      const { data: persistedInbound, error: persistedInboundError } =
        await supabaseAdmin()
          .from('messages')
          .select('id')
          .eq('conversation_id', conversation.id)
          .eq('provider_message_id', message.providerMessageId)
          .eq('provider', message.provider)
          .eq('connection_id', message.connectionId)
          .maybeSingle()

      if (persistedInboundError || !persistedInbound?.id) {
        if(strictReceipt)throw Error('Inbound duplicate source unconfirmed')
        console.error(
          '[webhook] duplicate inbound message could not be reloaded:',
          persistedInboundError,
        )
        return
      }
      persistedInboundMessageId = persistedInbound.id as string
      if (message.provider === 'openwa') {
        // Rolling back the feature flag cannot re-run an admitted canonical
        // source (including an interrupted/held effect) via legacy Task replay.
        const { data: canonicalMembership, error: membershipError } = await supabaseAdmin().from('inbox_message_memberships')
          .select('message_id').eq('account_id', accountId).eq('message_id', persistedInboundMessageId)
          .in('evidence_kind', ['verified_current_ingress','verified_historical_epoch']).maybeSingle()
        if(canonicalMembership)return
        if(membershipError&&!['42P01','PGRST205'].includes(membershipError.code)){
          if(strictReceipt)throw Error('Inbound source scope unavailable')
          return
        }
      }
    }

    if (!persistedInboundMessageId) {
      if(strictReceipt)throw Error('Inbound source identity missing')
      console.error('[webhook] inbound message id missing after persistence')
      return
    }

  }
  if (!persistedInboundMessageId) return
  const inboundMessageId = persistedInboundMessageId
  // Fresh signed Meta events only; never elevate historical/replayed CRM
  // rows to a trusted 24h window. The existing fanout/idempotency stays intact.
  let verifiedSignedMeta = false
  if (signedMetaPhoneNumberId && message.provider === 'meta_cloud' && !isInboundReplay && scopedInboxEnabled()) {
    try {
      const {data,error}=await supabaseAdmin().rpc('inbox_record_meta_signed_ingress',{
        p_account:accountId,p_connection:message.connectionId,p_conversation:conversation.id,
        p_message:inboundMessageId,p_native:message.providerMessageId,p_external:signedMetaPhoneNumberId,
        p_sender:message.from,p_at:new Date(parseInt(message.timestamp)*1000).toISOString()
      })
      verifiedSignedMeta = !error && data === true
      if(error) console.warn('[inbox] signed Meta evidence unavailable; scoped window stays closed')
    } catch { console.warn('[inbox] signed Meta evidence unavailable; scoped window stays closed') }
  }

  if (outreachIngressEvidenceEnabled() && !isInboundReplay && (verifiedSignedMeta || canonicalRun)) {
    await captureVerifiedOutreachInbound(supabaseAdmin(), {
      accountId, conversationId: conversation.id, messageId: inboundMessageId,
      message, verifiedSignedMeta, canonicalReceipt: canonicalRun ? canonicalReceipt : undefined,
    })
  }

  let returned = true
  const runEffect = <T>(stage: string, fn: () => Promise<T>): Promise<T> => canonicalRun
    ? runCanonicalStage(supabaseAdmin(),accountId,canonicalRun,stage,() => withCanonicalRoute({ accountId, conversationId:conversation.id,messageId:inboundMessageId,connectionId:message.connectionId },fn))
    : fn()
  try {
    if (canonicalRun?.conversationCreated) {
      await runEffect('conversation_created', () => dispatchWebhookEvent(supabaseAdmin(), accountId, 'conversation.created', {
        conversation_id: conversation.id, contact_id: contactRecord.id,
      }))
    }
  // OpenWA media must NEVER block the initial message INSERT. The gateway may
  // be slow to archive a video/document, or may mark the bytes unavailable.
  // Persist the message first, then hydrate its media URL. A redelivery of the
  // signed event may safely fill a still-empty URL without re-running business
  // side effects; stable storage paths make this idempotent.
  if (message.provider === 'openwa' && mirrorMedia) {
    try {
      await hydrateOpenWAInboundMessageMedia({
        db: supabaseAdmin(),
        storage: supabaseAdmin().storage,
        accountId,
        conversationId: conversation.id,
        inboundMessageId,
        message,
        signedInlineMedia,
      })
      if(strictReceipt&&['image','video','audio','document'].includes(message.type)){
        const {data:stored,error}=await supabaseAdmin().from('messages').select('media_url').eq('id',inboundMessageId).eq('conversation_id',conversation.id).maybeSingle()
        if(error||!stored?.media_url)throw Error('Inbound media persistence unconfirmed')
      }
    } catch (error) {
      if(strictReceipt)throw Error('Inbound media persistence unconfirmed')
      console.warn('[openwa-media] hydration failed', {
        connectionId: message.connectionId,
        kind: message.type,
        code: error instanceof Error ? error.name : 'unknown',
      })
    }
  }

  // Update conversation. The unread bump is done DB-side (migration 037's
  // bump_conversation_on_inbound) rather than as a read-modify-write of the
  // snapshot loaded above: two inbound messages for the same conversation
  // can process concurrently, and computing `snapshot + 1` in the app let
  // both reads see the same value and write the same increment, losing one
  // (issue #369). The RPC increments in a single UPDATE and refreshes the
  // last-message summary in the same statement.
  if (!isInboundReplay) {
    if (!canonicalRun) {
    const { error: convError } = await supabaseAdmin().rpc(
      'bump_conversation_on_inbound',
      {
        p_conversation_id: conversation.id,
        p_last_message_text: contentText || `[${message.type}]`,
      },
    )

    if (convError) {
      if(strictReceipt)throw Error('Inbound conversation update unconfirmed')
      console.error('Error updating conversation:', convError)
    }
    }

    // A customer writing again re-opens the thread (issue #409).
    await runEffect('reopen', () => reopenClosedConversation(supabaseAdmin(), conversation))

    // If this contact was a recent broadcast recipient, flag the reply
    // so the broadcast's replied_count advances.
    await runEffect('broadcast_reply', async () => {
      if (!canonicalRun) return flagBroadcastReplyIfAny(accountId, contactRecord.id)
      const {data,error}=await supabaseAdmin().rpc('inbox_correlate_broadcast_reply',{p_account:accountId,p_canonical:canonicalRun.canonicalId,p_claim:canonicalRun.claim})
      if(error||data==='review') throw new Error('Canonical broadcast correlation requires review')
    })
  }

  // SECURITY BOUNDARY: resolve the sender plane before ANY customer Flow,
  // Automation, or legacy auto-reply sees the message. A verified admin
  // address is owned exclusively by the admin-plane runtime. If the lookup
  // itself fails we fail closed for this message rather than accidentally
  // executing customer automations with an administrator's instructions.
  const normalizedSenderAddress = normalizePhone(senderPhone)
  let trustedAdminIdentity = null
  try {
    trustedAdminIdentity = await resolveTrustedAdminIdentity({
      accountId,
      senderAddress: normalizedSenderAddress,
    })
  } catch (err) {
    console.error('[webhook] trusted-admin plane lookup failed:', err)
    if (canonicalRun) returned = false
    if(strictReceipt)throw Error('Inbound sender plane unavailable')
    return
  }

  if (trustedAdminIdentity) {
    const adminIdentity = trustedAdminIdentity
    // A replay must never re-execute administrator commands or generation.
    if (isInboundReplay) return

    const adminText = contentText ?? message.text?.body ?? ''
    const multiAgent = process.env.MULTI_AGENT_ENABLED === 'true'
    console.info(
      `[ai gate] plane=admin identity=${trustedAdminIdentity.id.slice(0, 8)} env=${multiAgent}`,
    )

    const changeCommand = await runEffect('admin_command', () => handleAdminChangeCommand({
      accountId,
      identity: adminIdentity,
      inboundMessageId,
      text: adminText,
    }))
    if (changeCommand.handled) {
      if (configOwnerUserId) {
        const ownerUserId = configOwnerUserId
        await runEffect('admin_reply', () => engineSendText({
          accountId,
          userId: ownerUserId,
          conversationId: conversation.id,
          contactId: contactRecord.id,
          text: changeCommand.reply,
          workload: 'api',
          engineIdempotencyKey: `trusted-admin-command-reply:${inboundMessageId}`,
        }))
      }
      await runEffect('message_received', () => dispatchWebhookEvent(supabaseAdmin(), accountId, 'message.received', {
        conversation_id: conversation.id,
        contact_id: contactRecord.id,
        whatsapp_message_id: message.id,
        content_type: contentType,
        text: contentText,
      }))
      return
    }

    if (multiAgent && !interactiveReplyId && adminText.trim()) {
      await runEffect('agent_dispatch', () => dispatchInboundToAiAgent({
        accountId,
        conversationId: conversation.id,
        inboundMessageId,
        contactId: contactRecord.id,
        configOwnerUserId,
        senderAddress: normalizedSenderAddress,
        hasHumanAssignee: Boolean(conversation.assigned_agent_id),
        multiAgentEnabled: true,
        workerId: 'webhook-admin',
      }))
    }

    // Public inbound event remains observable, but customer-plane engines
    // below are intentionally skipped even if the admin agent is disabled.
    await runEffect('message_received', () => dispatchWebhookEvent(supabaseAdmin(), accountId, 'message.received', {
      conversation_id: conversation.id,
      contact_id: contactRecord.id,
      whatsapp_message_id: message.id,
      content_type: contentType,
      text: contentText,
    }))
    return
  }

  // ============================================================
  // Agent Task reply correlation.
  //
  // Trusted-admin ownership has already been resolved above. This layer is
  // generic: it knows only task/target/message provenance, never Coverage or
  // Services semantics. A unique match creates/reuses the durable inbound
  // task-reply run atomically before dispatch.
  // ============================================================
  const multiAgentEnabled = process.env.MULTI_AGENT_ENABLED === 'true'
  let taskCorrelation:
    | Awaited<ReturnType<typeof correlateInboundTaskReply>>
    | null = null

  if (multiAgentEnabled) {
    try {
      taskCorrelation = await runEffect('task_correlation', () => correlateInboundTaskReply({
        accountId,
        conversationId: conversation.id,
        inboundMessageId,
        replyToMessageId: replyToInternalId,
        hasHumanAssignee: Boolean(conversation.assigned_agent_id),
      }))
    } catch (err) {
      console.error('[task reply] correlation failed closed:', err)
      if (canonicalRun) returned = false
      if(strictReceipt)throw Error('Inbound task correlation unconfirmed')

      // Correlation errors must not fall through to a different AI agent and
      // answer a message that may belong to an active Task target.
      if (!isInboundReplay) {
        await runEffect('message_received', () => dispatchWebhookEvent(
          supabaseAdmin(),
          accountId,
          'message.received',
          {
            conversation_id: conversation.id,
            contact_id: contactRecord.id,
            whatsapp_message_id: message.id,
            content_type: contentType,
            text: contentText,
          },
        ))
      }
      return
    }
  }

  if (taskCorrelation?.status === 'matched' && taskCorrelation.signal) {
    const taskReply = taskCorrelation.signal
    const dispatched = await runEffect('agent_dispatch', () => dispatchInboundToAiAgent({
      accountId,
      conversationId: conversation.id,
      inboundMessageId,
      contactId: contactRecord.id,
      configOwnerUserId,
      senderAddress: normalizedSenderAddress,
      hasHumanAssignee: Boolean(conversation.assigned_agent_id),
      multiAgentEnabled: true,
      workerId: isInboundReplay ? 'webhook-task-replay' : 'webhook-task-reply',
      taskReply,
    }))

    console.info(
      `[ai gate] path=task-reply queued=${dispatched.queued} reason=${dispatched.decision.reason}`,
    )

    if (!isInboundReplay) {
      await runEffect('message_received', () => dispatchWebhookEvent(
        supabaseAdmin(),
        accountId,
        'message.received',
        {
          conversation_id: conversation.id,
          contact_id: contactRecord.id,
          whatsapp_message_id: message.id,
          content_type: contentType,
          text: contentText,
        },
      ))
    }
    return
  }

  if (
    taskCorrelation?.status === 'ambiguous' ||
    taskCorrelation?.status === 'correlated_unroutable' ||
    taskCorrelation?.status === 'inbound_already_routed'
  ) {
    console.warn(
      `[task reply] fail-closed status=${taskCorrelation.status} reason=${taskCorrelation.reason}`,
    )

    if (!isInboundReplay) {
      await runEffect('message_received', () => dispatchWebhookEvent(
        supabaseAdmin(),
        accountId,
        'message.received',
        {
          conversation_id: conversation.id,
          contact_id: contactRecord.id,
          whatsapp_message_id: message.id,
          content_type: contentType,
          text: contentText,
        },
      ))
    }
    return
  }

  // An ordinary Meta replay never re-enters Flows/Automations/legacy AI.
  // The only replay recovery permitted above is the idempotent Task
  // correlation path.
  if (isInboundReplay) return

  // ============================================================
  // Flow runner dispatch.
  //
  // If the runner consumes the message (it either advanced an active
  // run or started a new one), we suppress the `new_message_received`
  // + `keyword_match` automation triggers for this inbound. Customer
  // is navigating the bot menu, not sending a fresh trigger word
  // that should fork into automations.
  //
  // The relationship-level triggers (`new_contact_created`,
  // `first_inbound_message`) still fire even when consumed — those
  // are about WHO is messaging, not what they said.
  //
  // Awaited (not fire-and-forget) because we need the `consumed`
  // result before deciding whether to dispatch automations. The
  // runner has its own try/catch and never throws. Accounts with
  // no active flows take the runner's early-exit "no_match" path
  // basically for free (one indexed SELECT for the active run).
  // ============================================================
  const flowResult = await runEffect('flows', () => dispatchInboundToFlows({
    accountId,
    userId: configOwnerUserId,
    contactId: contactRecord.id,
    conversationId: conversation.id,
    message:
      interactiveReplyId
        ? {
            kind: 'interactive_reply',
            reply_id: interactiveReplyId,
            reply_title: contentText ?? '',
            meta_message_id: message.id,
          }
        : {
            kind: 'text',
            text: contentText ?? message.text?.body ?? '',
            meta_message_id: message.id,
          },
    isFirstInboundMessage,
  }))
  const flowConsumed = flowResult.consumed

  // Fire any automations that react to this webhook event. All dispatches
  // run here (not earlier) so the contact, conversation, and inbound
  // message all exist before any step — including send_message — runs.
  // Fire-and-forget: a slow or failing automation must not block the
  // webhook's 200 OK response to Meta.
  const inboundText = contentText ?? message.text?.body ?? ''
  const automationTriggers: (
    | 'new_contact_created'
    | 'first_inbound_message'
    | 'new_message_received'
    | 'keyword_match'
    | 'interactive_reply'
  )[] = []
  // Content-level triggers are suppressed when a flow consumed the
  // message — see the comment block above.
  if (!flowConsumed) {
    automationTriggers.push('new_message_received', 'keyword_match')
    // Interactive tap → fire the interactive_reply trigger too (only
    // meaningful when a button/list reply actually arrived). Enables
    // automation-only chained menus; when a Flow owns the menu it will
    // have consumed the reply and this is skipped.
    if (interactiveReplyId) {
      automationTriggers.push('interactive_reply')
    }
  }
  // new_contact_created fires only when the webhook just auto-created the
  // contact row. first_inbound_message fires whenever this is the contact's
  // first-ever customer-sent message — a superset that also catches
  // manually-imported contacts sending for the first time. We dispatch both
  // so users can pick whichever semantic they want; an automation that
  // listens to only one trigger runs only when that trigger matches.
  if (contactCreated) automationTriggers.unshift('new_contact_created')
  if (isFirstInboundMessage) automationTriggers.unshift('first_inbound_message')
  // Awaited — not fire-and-forget. We're inside the route's `after()`
  // block, which only keeps the function alive for promises it can see, so
  // a detached dispatch can be frozen part-way through: the log row is
  // inserted, then the steps never run. That is issue #301's failure mode
  // recurring one level down, and it's what issue #409 reported as runs
  // logging zero steps. `runAutomationsForTrigger` owns its own try/catch
  // and never throws; the `.catch` is belt-and-braces so one trigger
  // type's failure can't skip the rest of the loop.
  for (const triggerType of automationTriggers) {
    await runEffect('automation:'+triggerType, () => runAutomationsForTrigger({
      accountId,
      triggerType,
      contactId: contactRecord.id,
      ...(canonicalRun && !isInboundReplay && message.provider === 'openwa'
        ? { verifiedOpenWAInboundMessageId: inboundMessageId } : {}),
      context: {
        message_text: inboundText,
        conversation_id: conversation.id,
        // Only set on interactive taps; drives the interactive_reply
        // trigger's exact-id match.
        interactive_reply_id: interactiveReplyId ?? undefined,
      },
    })).catch((err) => { if (canonicalRun) returned = false; if(strictReceipt)throw Error('Inbound automation outcome unconfirmed'); console.error('[automations] dispatch failed:', err) })
  }

  // Load route signals AFTER Flows/Automations have had their chance to
  // update contact tags, but feed the SAME snapshot to pre-check + dispatch
  // so ownership cannot change between the two routing passes.
  let routingSignals: Awaited<ReturnType<typeof loadRuntimeRoutingSignals>>
  try {
    routingSignals = await loadRuntimeRoutingSignals(supabaseAdmin(), {
      accountId,
      contactId: contactRecord.id,
      inboxId,
      text: inboundText,
    })
  } catch (err) {
    console.error('[ai gate] routing signal lookup failed:', err)
    if (canonicalRun||strictReceipt) throw err
    routingSignals = { inboxId, tags: [], language: null }
  }

  // AI reply — EXACTLY ONE path owns the message.
  //
  // Gate order (fail-safe to the legacy path):
  //   1. Flows/automations already consumed it → no AI.
  //   2. MULTI_AGENT_ENABLED + pre-check routes it → the multi-agent
  //      loop replies (agent loop handles admin plane, tools, and
  //      its own handoff policy).
  //   3. Otherwise → the legacy single-config auto-reply.
  // `shouldRouteToMultiAgent` is fail-safe: on any internal error
  // it returns false, so customers keep getting the proven path.
  if (!flowConsumed && !interactiveReplyId && inboundText.trim()) {
    const multiAgent = process.env.MULTI_AGENT_ENABLED === 'true'
    let handledByAgent = false
    if (multiAgent) {
      handledByAgent = await shouldRouteToMultiAgent({
        accountId,
        conversationId: conversation.id,
        senderAddress: normalizePhone(senderPhone),
        hasHumanAssignee: Boolean(conversation.assigned_agent_id),
        ...routingSignals,
      })
    }
    // Permanent diagnostic: one line per message shows which path
    // owns it — makes 'who replied?' instantly answerable.
    console.info(
      `[ai gate] path=${handledByAgent ? 'multi-agent' : 'legacy'} env=${multiAgent}`,
    )
    if (handledByAgent) {
      await runEffect('agent_dispatch', () => dispatchInboundToAiAgent({
        accountId,
        conversationId: conversation.id,
        inboundMessageId,
        contactId: contactRecord.id,
        configOwnerUserId,
        senderAddress: normalizePhone(senderPhone),
        hasHumanAssignee: Boolean(conversation.assigned_agent_id),
        multiAgentEnabled: true,
        workerId: 'webhook',
        ...routingSignals,
      }))
    } else {
      await runEffect('legacy_ai', () => dispatchInboundToAiReply({
        accountId,
        conversationId: conversation.id,
        contactId: contactRecord.id,
        inboundMessageId,
        configOwnerUserId,
      }))
    }
  }

  // message.received webhook (public API). Awaited — not fire-and-forget
  // — because we're inside the route's `after()` block, which only keeps
  // the function alive for promises it can see; a detached promise could
  // be frozen before it delivers. `dispatchWebhookEvent` early-exits
  // when the account has no matching endpoint and never throws.
  // (conversation.created is emitted earlier, right after the thread is
  // opened.)
  await runEffect('message_received', () => dispatchWebhookEvent(supabaseAdmin(), accountId, 'message.received', {
    conversation_id: conversation.id,
    contact_id: contactRecord.id,
    whatsapp_message_id: message.id,
    content_type: contentType,
    text: contentText,
  }))
  } catch (error) {
    returned = false
    throw error
  } finally {
    if (canonicalRun) await finishCanonicalDispatch(supabaseAdmin(), accountId, canonicalRun, returned)
  }
}

async function parseMessageContent(
  message: NormalizedInboundMessage,
  accessToken: string,
  // Tenancy + opt-out for the media mirror. Null disables mirroring
  // entirely, which is what the account-level toggle does.
  mirror: { accountId: string } | null
): Promise<{
  contentText: string | null
  mediaUrl: string | null
  mediaType: string | null
  /**
   * For interactive button / list replies: the stable id of the tapped
   * option (whatever we put on the button when sending). Used by the
   * Flows engine to advance the per-contact run; persisted to
   * `messages.interactive_reply_id` so the inbox bubble can render the
   * tap with the right affordance. Null for everything else.
   */
  interactiveReplyId: string | null
}> {
  // getMediaUrl signature is (mediaId, accessToken) — earlier code had
  // the args swapped, so every verification hit an invalid Meta URL and
  // fell through to the catch block, leaving mediaUrl as null. That's
  // why images showed up as empty bubbles in the inbox.
  //
  // Beyond verifying, this is where inbound media gets COPIED into the
  // `chat-media` bucket (issue #466). Meta deletes media ~30 days after
  // receipt, so the `/api/whatsapp/media/<id>` proxy URL we used to
  // store is a pointer with an expiry date on it — every inbound
  // attachment silently became "Photo unavailable" a month later.
  // Mirroring stores a durable public URL instead.
  //
  // The mirror is strictly best-effort. `mirrorInboundMedia` swallows
  // its own failures and returns null, and we fall back to the proxy
  // URL — a webhook that throws would have Meta retry the delivery and
  // re-run everything downstream, which is a far worse outcome than an
  // attachment that expires.
  const verifyAndBuildUrl = async (
    mediaId: string,
    fileName?: string | null
  ): Promise<string | null> => {
    // For OpenWA, defer potentially slow media download until AFTER the
    // idempotent inbound message INSERT. Meta's existing behavior is unchanged.
    if (message.provider === 'openwa') return null
    try {
      const info = await getMediaUrl({ mediaId, accessToken })

      if (mirror) {
        const mirrored = await mirrorInboundMedia({
          storage: supabaseAdmin().storage,
          accountId: mirror.accountId,
          mediaId,
          downloadUrl: info.url,
          accessToken,
          mimeType: info.mimeType,
          fileSize: info.fileSize,
          fileName,
          messageTimestamp: message.timestamp,
        })
        if (mirrored) return mirrored
      }

      return `/api/whatsapp/media/${mediaId}`
    } catch (error) {
      console.error(
        `Failed to verify media ${mediaId} with Meta:`,
        error instanceof Error ? error.message : error
      )
      return null
    }
  }

  // Default shape — each case overrides only the fields it cares about.
  // Keeps the new `interactiveReplyId` field DRY across every return site.
  const empty = {
    contentText: null,
    mediaUrl: null,
    mediaType: null,
    interactiveReplyId: null,
  }

  switch (message.type) {
    case 'text':
      return { ...empty, contentText: message.text?.body || null }

    case 'image':
      if (message.image?.id) {
        return {
          ...empty,
          contentText: message.image.caption || null,
          mediaUrl: await verifyAndBuildUrl(message.image.id),
          mediaType: message.image.mime_type,
        }
      }
      return empty

    case 'video':
      if (message.video?.id) {
        return {
          ...empty,
          contentText: message.video.caption || null,
          mediaUrl: await verifyAndBuildUrl(message.video.id),
          mediaType: message.video.mime_type,
        }
      }
      return empty

    case 'document':
      if (message.document?.id) {
        return {
          ...empty,
          contentText:
            message.document.caption || message.document.filename || null,
          // The sender's own filename becomes the mirrored object's
          // name, so saving the attachment yields `invoice.pdf` even
          // when a caption displaced the filename in content_text.
          mediaUrl: await verifyAndBuildUrl(
            message.document.id,
            message.document.filename
          ),
          mediaType: message.document.mime_type,
        }
      }
      return empty

    case 'audio':
      if (message.audio?.id) {
        return {
          ...empty,
          mediaUrl: await verifyAndBuildUrl(message.audio.id),
          mediaType: message.audio.mime_type,
        }
      }
      return empty

    case 'sticker':
      // Stickers are images under the hood. Treat them as such so the
      // MessageBubble renders the <img>. The caller maps the DB
      // content_type to 'image' for the CHECK constraint.
      if (message.sticker?.id) {
        return {
          ...empty,
          mediaUrl: await verifyAndBuildUrl(message.sticker.id),
          mediaType: message.sticker.mime_type,
        }
      }
      return empty

    case 'location':
      if (message.location) {
        const loc = message.location
        const locationText = [loc.name, loc.address, `${loc.latitude},${loc.longitude}`]
          .filter(Boolean)
          .join(' - ')
        return { ...empty, contentText: locationText }
      }
      return empty

    case 'reaction':
      return { ...empty, contentText: message.reaction?.emoji || null }

    case 'interactive': {
      // The customer tapped a reply button or a list row on a message
      // we previously sent. Meta delivers `interactive.button_reply` for
      // 3-button messages and `interactive.list_reply` for list messages.
      // Use the human-readable title as contentText so the inbox bubble
      // renders the tap legibly ("Existing customer"), and stash the
      // stable id separately so the Flows engine can route on it.
      const reply =
        message.interactive?.button_reply ?? message.interactive?.list_reply
      if (reply?.id) {
        return {
          ...empty,
          contentText: reply.title || reply.id,
          interactiveReplyId: reply.id,
        }
      }
      return { ...empty, contentText: '[Interactive reply]' }
    }

    case 'button': {
      // Quick-reply tap on a TEMPLATE message. Meta delivers these under
      // their own `button` envelope rather than `interactive` above, so
      // without this case they fell through to `default` and landed in
      // the inbox as "[Unsupported message type: button]" with a null
      // interactiveReplyId — which also meant the Flows engine and the
      // `interactive_reply` automation trigger never saw the tap, so
      // nothing chained off a broadcast reply (issue #478).
      //
      // `payload` is the stable value (the analogue of
      // `button_reply.id`); `text` is the visible label. Prefer the
      // payload for routing and the label for display, each falling
      // back to the other since a template may carry only one.
      const payload = message.button?.payload || null
      const label = message.button?.text || null
      return {
        ...empty,
        contentText: label || payload,
        interactiveReplyId: payload || label,
      }
    }

    default:
      return {
        ...empty,
        contentText: `[Unsupported message type: ${message.type}]`,
      }
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type ContactRow = any

interface ContactOutcome {
  contact: ContactRow
  /** True when this call created the row; drives new_contact_created
   *  automation dispatch in processMessage. */
  wasCreated: boolean
}

export async function findOrCreateContact(
  accountId: string,
  configOwnerUserId: string,
  phone: string,
  name: string
): Promise<ContactOutcome | null> {
  // Find an existing contact for this account by phone. The shared
  // helper pre-filters in SQL by the last-8-digit suffix (so we don't
  // pull every contact on every inbound message) then applies the
  // strict `phonesMatch` in JS on the small candidate set. The same
  // helper backs the manual contact form and CSV import, so all three
  // paths agree on what "same number" means (issue #212).
  const existingContact = await findExistingContact(
    supabaseAdmin(),
    accountId,
    phone,
  )

  if (existingContact) {
    // Update name if it changed
    if (name && name !== existingContact.name) {
      await supabaseAdmin()
        .from('contacts')
        .update({ name, updated_at: new Date().toISOString() })
        .eq('id', existingContact.id)
    }
    return { contact: existingContact, wasCreated: false }
  }

  // Create new contact. account_id is the tenancy column;
  // user_id is the NOT NULL FK audit column (no inbound message
  // has a single "user who created" it — we attribute to the
  // WhatsApp config owner as a stable default).
  const { data: newContact, error: createError } = await supabaseAdmin()
    .from('contacts')
    .insert({
      account_id: accountId,
      user_id: configOwnerUserId,
      phone,
      name: name || phone,
    })
    .select()
    .single()

  if (createError) {
    // Lost a race: a concurrent inbound delivery (or another path)
    // created this contact between our lookup and insert, and the
    // unique index (migration 022) rejected the duplicate. Re-resolve
    // the existing row instead of dropping the message.
    if (isUniqueViolation(createError)) {
      const raced = await findExistingContact(supabaseAdmin(), accountId, phone)
      if (raced) return { contact: raced, wasCreated: false }
    }
    console.error('Error creating contact:', createError)
    return null
  }

  return { contact: newContact, wasCreated: true }
}

export async function findOrCreateConversation(
  accountId: string,
  configOwnerUserId: string,
  contactId: string,
) {
  // Look for an existing conversation in this account, oldest-first.
  //
  // We deliberately do NOT use `.single()` here. `.single()` errors on
  // *both* 0 rows and ≥2 rows, and the old code treated any error as
  // "none found" and inserted a new row. So once two conversations
  // existed for a contact (from a race — Meta retries a delivery, or a
  // batch fans out to concurrent runs), every subsequent inbound
  // message errored on the lookup and created yet another conversation,
  // snowballing into a wall of duplicate chats (issue #363).
  //
  // Ordering oldest-first and taking one row makes the lookup resolve to
  // the same canonical survivor the dedup migration (036) keeps, so any
  // pre-existing duplicates converge instead of compounding.
  const { data: existingRows, error: findError } = await supabaseAdmin()
    .from('conversations')
    .select('*')
    .eq('account_id', accountId)
    .eq('contact_id', contactId)
    .order('created_at', { ascending: true })
    .limit(1)

  if (findError) {
    console.error('Error finding conversation:', findError)
    return null
  }

  if (existingRows && existingRows.length > 0) {
    return { conversation: existingRows[0], created: false }
  }

  // Create new conversation. Same tenancy + audit split as
  // findOrCreateContact above.
  const { data: newConv, error: createError } = await supabaseAdmin()
    .from('conversations')
    .insert({
      account_id: accountId,
      user_id: configOwnerUserId,
      contact_id: contactId,
    })
    .select()
    .single()

  if (createError) {
    // Lost a race: a concurrent inbound delivery created the
    // conversation between our lookup and insert, and the unique index
    // (migration 036) rejected the duplicate. Re-resolve the winning
    // row instead of dropping the message — mirrors findOrCreateContact.
    if (isUniqueViolation(createError)) {
      const { data: raced } = await supabaseAdmin()
        .from('conversations')
        .select('*')
        .eq('account_id', accountId)
        .eq('contact_id', contactId)
        .order('created_at', { ascending: true })
        .limit(1)
      if (raced && raced.length > 0) {
        return { conversation: raced[0], created: false }
      }
    }
    console.error('Error creating conversation:', createError)
    return null
  }

  return { conversation: newConv, created: true }
}
