import type { SupabaseClient } from '@supabase/supabase-js'

import {
  inboxRecipientPhoneFingerprint,
  INBOX_RECIPIENT_PROOF_FINGERPRINT_KEY_VERSION,
} from '@/lib/inbox/recipient-identity-proof'
import { WhatsAppTransportError } from '../types'

/** Strictly the two 1:1 JID dialects supported by the WACRM OpenWA adapter. */
export function isOpenWAOneToOneChatId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9]{5,20}@(c\.us|lid)$/.test(value)
}

type RecipientScope = {
  channelId: string
  membershipId: string
  threadId: string
}

type RecipientInput = {
  accountId: string
  conversationId: string
  connectionId: string
  fallbackPhone: string
} & Partial<RecipientScope>

function denied(message: string): never {
  throw new WhatsAppTransportError('connection_restricted', message)
}

function unavailable(message: string, cause?: unknown): never {
  throw new WhatsAppTransportError('retryable_provider_failure', message, cause)
}

async function resolveLegacyRecipient(db: SupabaseClient, input: RecipientInput): Promise<string> {
  const { data: inbound, error } = await db.from('messages')
    .select('provider_chat_id')
    .eq('conversation_id', input.conversationId)
    .eq('provider', 'openwa')
    .eq('connection_id', input.connectionId)
    .eq('sender_type', 'customer')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()

  if (error) unavailable('Cannot resolve OpenWA inbound chat identity', error)
  if (inbound) {
    if (!isOpenWAOneToOneChatId(inbound.provider_chat_id)) {
      denied('OpenWA inbound chat identity is missing or unsupported')
    }
    return inbound.provider_chat_id
  }
  if (!/^[1-9][0-9]{6,14}$/.test(input.fallbackPhone)) {
    throw new WhatsAppTransportError('invalid_request', 'OpenWA outbound-only recipient must be a valid phone number')
  }
  return input.fallbackPhone
}

/**
 * Resolve the exact Inbox destination for one current membership.
 * Current-ingress provenance wins; otherwise a current, unexpired, phone-bound
 * proof may resolve a historical LID. Cold phone fallback is allowed only when
 * this conversation has no OpenWA or unscoped inbound history.
 * `db` is the caller-scoped client and is used for CRM rows that the actor may
 * read under RLS. Channel, membership and ingress-provenance rows live in
 * service-role-only tables, so they are read through `privilegedDb` with the
 * same tenant/route filters applied.
 */
async function resolveScopedRecipient(
  db: SupabaseClient,
  input: RecipientInput & RecipientScope & { contactId: string },
  privilegedDb: SupabaseClient,
): Promise<string> {
  const phone = input.fallbackPhone.replace(/\D/g, '')
  if (!/^[1-9][0-9]{6,14}$/.test(phone)) {
    throw new WhatsAppTransportError('invalid_request', 'OpenWA recipient phone must be a valid normalized number')
  }

  const [
    { data: contact, error: contactError },
    { data: membership, error: membershipError },
    { data: connection, error: connectionError },
    { data: channel, error: channelError },
  ] = await Promise.all([
    db.from('contacts').select('id,phone_normalized')
      .eq('account_id', input.accountId).eq('id', input.contactId).maybeSingle(),
    privilegedDb.from('whatsapp_channel_memberships').select('id,channel_id,session_snapshot,instance_snapshot,valid_until')
      .eq('account_id', input.accountId).eq('provider', 'openwa')
      .eq('channel_id', input.channelId).eq('connection_id', input.connectionId)
      .eq('id', input.membershipId).is('valid_until', null).maybeSingle(),
    db.from('whatsapp_connections').select('id,status,session_id,instance_id,phone_identity,archived_at')
      .eq('account_id', input.accountId).eq('provider', 'openwa')
      .eq('id', input.connectionId).is('archived_at', null).maybeSingle(),
    privilegedDb.from('whatsapp_channels').select('id,identity_key')
      .eq('account_id', input.accountId).eq('provider', 'openwa')
      .eq('id', input.channelId).maybeSingle(),
  ])
  if (contactError || membershipError || connectionError || channelError) {
    unavailable('Cannot validate the current OpenWA Inbox membership')
  }
  if (!contact || contact.phone_normalized !== phone) denied('OpenWA CRM phone changed or is outside the current account')
  if (!membership || !connection || !channel
      || !['ready', 'connected'].includes(connection.status)
      || membership.session_snapshot !== connection.session_id
      || membership.instance_snapshot !== connection.instance_id
      || typeof membership.session_snapshot !== 'string' || !membership.session_snapshot
      || (membership.instance_snapshot !== null && (typeof membership.instance_snapshot !== 'string' || !membership.instance_snapshot))
      || (connection.instance_id !== null && (typeof connection.instance_id !== 'string' || !connection.instance_id))
      || typeof channel.identity_key !== 'string'
      || !/^e164:[1-9][0-9]{6,14}$/.test(channel.identity_key)
      || typeof connection.phone_identity !== 'string'
      || connection.phone_identity.replace(/^\+/, '') !== channel.identity_key.slice('e164:'.length)) {
    denied('OpenWA Inbox membership or session epoch is no longer current')
  }

  const { data: inbound, error: inboundError } = await db.from('messages')
    .select('id,provider_chat_id')
    .eq('conversation_id', input.conversationId)
    .eq('provider', 'openwa')
    .eq('connection_id', input.connectionId)
    .eq('sender_type', 'customer')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (inboundError) unavailable('Cannot resolve OpenWA inbound chat identity', inboundError)

  if (inbound) {
    const { data: provenance, error: provenanceError } = await privilegedDb.from('inbox_message_memberships')
      .select('message_id')
      .eq('message_id', inbound.id)
      .eq('account_id', input.accountId)
      .eq('conversation_id', input.conversationId)
      .eq('thread_id', input.threadId)
      .eq('channel_id', input.channelId)
      .eq('provider', 'openwa')
      .eq('connection_id', input.connectionId)
      .eq('membership_id', input.membershipId)
      .eq('evidence_kind', 'verified_current_ingress')
      .maybeSingle()
    if (provenanceError) unavailable('Cannot verify OpenWA inbound membership provenance', provenanceError)
    if (isOpenWAOneToOneChatId(inbound.provider_chat_id)
        && inbound.provider_chat_id.endsWith('@c.us')
        && inbound.provider_chat_id.slice(0, -5) !== phone) {
      denied('OpenWA inbound phone identity conflicts with the current CRM contact')
    }
    if (provenance && isOpenWAOneToOneChatId(inbound.provider_chat_id)) {
      return inbound.provider_chat_id
    }
    if (typeof inbound.provider_chat_id === 'string' && inbound.provider_chat_id.endsWith('@g.us')) {
      denied('OpenWA group chats cannot be used as a CRM one-to-one recipient')
    }
  }

  let fingerprint: string
  try {
    fingerprint = inboxRecipientPhoneFingerprint(input.accountId, input.contactId, phone)
  } catch (error) {
    unavailable('OpenWA recipient proof fingerprint key is unavailable', error)
  }
  const { data: proof, error: proofError } = await privilegedDb.rpc('inbox_resolve_recipient_identity_proof', {
    p_account: input.accountId,
    p_contact: input.contactId,
    p_channel: input.channelId,
    p_connection: input.connectionId,
    p_membership: input.membershipId,
    p_phone_fingerprint: '\\x' + fingerprint,
    p_fingerprint_key_version: INBOX_RECIPIENT_PROOF_FINGERPRINT_KEY_VERSION,
    p_session_snapshot: membership.session_snapshot,
    p_instance_snapshot: membership.instance_snapshot,
  })
  if (proofError) unavailable('Cannot resolve the current OpenWA recipient identity proof', proofError)
  if (proof !== null && proof !== undefined) {
    if (typeof proof !== 'string' || !proof.endsWith('@lid') || !isOpenWAOneToOneChatId(proof)) {
      unavailable('OpenWA recipient proof returned an invalid native identity')
    }
    if (inbound && typeof inbound.provider_chat_id === 'string'
        && inbound.provider_chat_id.endsWith('@lid') && inbound.provider_chat_id !== proof) {
      denied('OpenWA current-session proof conflicts with the historical inbound LID')
    }
    return proof
  }

  if (inbound) denied('OpenWA inbound recipient identity has no current membership proof')

  const [
    { data: siblingInbound, error: siblingError },
    { data: unscopedInbound, error: unscopedError },
  ] = await Promise.all([
    db.from('messages').select('id')
      .eq('conversation_id', input.conversationId).eq('provider', 'openwa')
      .neq('connection_id', input.connectionId).eq('sender_type', 'customer')
      .limit(1).maybeSingle(),
    db.from('messages').select('id')
      .eq('conversation_id', input.conversationId).is('provider', null)
      .eq('sender_type', 'customer').limit(1).maybeSingle(),
  ])
  if (siblingError || unscopedError) unavailable('Cannot verify OpenWA conversation history scope')
  if (siblingInbound || unscopedInbound) {
    denied('OpenWA conversation has inbound history on another or unresolved connection')
  }

  return phone
}

/**
 * One resolver contract for Inbox policy preview and final scoped dispatch.
 * Calls without Inbox membership context retain the existing non-Inbox routing
 * behavior; scoped Inbox calls additionally require current provenance or proof.
 */
/**
 * Resolve an OpenWA recipient using the caller-scoped client for conversations,
 * contacts and message-history reads. The server-only privileged client is used
 * only for channel/membership metadata (service-role-only tables) and the proof
 * RPC. Every privileged lookup retains the exact account and route scope filters.
 */
export async function resolveOpenWAConversationRecipient(
  db: SupabaseClient,
  input: RecipientInput,
  privilegedDb: SupabaseClient = db,
): Promise<string> {
  const { data: conversation, error: conversationError } = await db.from('conversations')
    .select('id,contact_id')
    .eq('id', input.conversationId)
    .eq('account_id', input.accountId)
    .maybeSingle()
  if (conversationError || !conversation) {
    throw new WhatsAppTransportError('authentication_or_configuration', 'OpenWA conversation is not in the current account', conversationError)
  }

  const channelId = input.channelId
  const membershipId = input.membershipId
  const threadId = input.threadId
  if (typeof channelId === 'string' && typeof membershipId === 'string' && typeof threadId === 'string') {
    if (typeof conversation.contact_id !== 'string') denied('OpenWA Inbox conversation has no CRM contact')
    return resolveScopedRecipient(db, { ...input, channelId, membershipId, threadId, contactId: conversation.contact_id }, privilegedDb)
  }
  return resolveLegacyRecipient(db, input)
}
