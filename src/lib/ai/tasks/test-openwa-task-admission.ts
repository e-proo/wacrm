import type { SupabaseClient } from '@supabase/supabase-js'
import {
  isOpenWATestProject,
  openWAPilotRecipientHash,
} from '@/lib/whatsapp/transport/guardrails'
import { normalizeTestRecipient } from '@/lib/whatsapp/transport/openwa/pilot-recipient-input'
import { resolveOpenWAPilotRecipientForGrant } from '@/lib/whatsapp/transport/openwa/pilot-recipient'

export type OpenWATaskDeferralReason =
  | 'connection_not_ready'
  | 'connection_paused'
  | 'connection_circuit_open'
  | 'connection_session_window_closed'
  | 'recipient_identity_unverified'
  | 'pilot_guardrail_missing'
  | 'pilot_recipient_not_verified'
  | 'pilot_recipient_not_approved'

/**
 * TEST-only preclaim protection.
 *
 * Missing/expired grants or a paused OpenWA session are a temporary *wait*,
 * not grounds to consume a Task Run's only attempt or terminalize a
 * pre-dispatch reservation. All actual sends still use their full, separate
 * authoritative transport admission check and durable reservation.
 *
 * No raw phone/JID is stored or logged here; lookups are tenant + connection
 * scoped. Meta and non-TEST behavior are intentionally unchanged.
 */
export async function deferredTestOpenWATaskReason(input: {
  db: SupabaseClient
  accountId: string
  connectionId: string | null
  contactIds?: readonly string[]
  /** Frozen target conversation, available only at the outbound Run boundary. */
  conversationId?: string
}): Promise<OpenWATaskDeferralReason | null> {
  if (!isOpenWATestProject() || !input.connectionId) return null
  const { db, accountId, connectionId } = input
  const { data: connection, error: connectionError } = await db
    .from('whatsapp_connections')
    .select('provider,status,archived_at')
    .eq('account_id', accountId)
    .eq('id', connectionId)
    .maybeSingle()
  if (connectionError) throw connectionError
  if (!connection || connection.archived_at ||
      !['ready','connected'].includes(connection.status)) {
    return 'connection_not_ready'
  }
  if (connection.provider !== 'openwa') return null

  const { data: guard, error: guardError } = await db
    .from('whatsapp_connection_guardrails')
    .select('manual_paused,pilot_enabled,circuit_open_until')
    .eq('account_id', accountId)
    .eq('connection_id', connectionId)
    .maybeSingle()
  if (guardError) throw guardError
  if (!guard) return 'pilot_guardrail_missing'
  if (guard.manual_paused) return 'connection_paused'
  if (guard.circuit_open_until &&
      new Date(guard.circuit_open_until).getTime() > Date.now()) {
    return 'connection_circuit_open'
  }

  // Pilot OFF is not consent. Until independent recipient consent is
  // integrated into the authoritative reserve/claim/dispatch policy, the
  // existing SQL still requires a recent inbound on this exact connection.
  // Do not consume the outbound Run's attempt when that window is closed.
  // At task materialization there is no frozen conversation yet; defer this
  // check to the per-target outbound boundary, never guess a conversation.
  if (guard.pilot_enabled === false) {
    if (input.conversationId === undefined) return null
    const contactIds = [...new Set(input.contactIds ?? [])]
    if (!input.conversationId || contactIds.length !== 1) {
      return 'recipient_identity_unverified'
    }
    const { data: conversation, error: conversationError } = await db
      .from('conversations').select('id')
      .eq('account_id', accountId)
      .eq('id', input.conversationId)
      .eq('contact_id', contactIds[0])
      .maybeSingle()
    if (conversationError) throw conversationError
    if (!conversation) return 'recipient_identity_unverified'

    const { data: inbound, error: inboundError } = await db.from('messages')
      .select('id')
      .eq('conversation_id', conversation.id)
      .eq('connection_id', connectionId)
      .eq('provider', 'openwa')
      .eq('sender_type', 'customer')
      .gte('created_at', new Date(Date.now() - 24 * 3600_000).toISOString())
      .limit(1)
    if (inboundError) throw inboundError
    return inbound?.length ? null : 'connection_session_window_closed'
  }

  const contactIds = [...new Set(input.contactIds ?? [])]
  if (!contactIds.length) {
    // A dynamic Task has not frozen its recipients here yet. The outbound
    // per-target check runs once the SQL materializer creates its targets.
    return null
  }

  const { data: scoped, error: contactsError } = await db.from('contacts')
    .select('id,phone')
    .eq('account_id', accountId)
    .in('id', contactIds)
    .limit(contactIds.length)
  if (contactsError) throw contactsError
  const phones = new Map((scoped ?? []).map(row => [row.id, row.phone]))
  if (phones.size !== contactIds.length) return 'pilot_recipient_not_verified'

  const recipients: Array<{ hash: string; recentInbound: boolean }> = []
  for (const contactId of contactIds) {
    const phone = phones.get(contactId)
    const normalized = typeof phone === 'string'
      ? normalizeTestRecipient(phone) : null
    if (!normalized) return 'pilot_recipient_not_verified'

    // A phone-call opt-in may legitimately have no prior WhatsApp chat.
    // Still resolve the exact native session identity and reject ambiguity.
    let recipient: string
    let source: string
    try {
      const resolved = await resolveOpenWAPilotRecipientForGrant(
        db, accountId, connectionId, normalized,
      )
      recipient = resolved.recipient
      source = resolved.source
    } catch {
      return 'pilot_recipient_not_verified'
    }
    if (source === 'direct_recipient') return 'pilot_recipient_not_verified'

    let recentInbound = false
    if (source === 'verified_inbound_chat') {
      const { data: recent, error: recentError } = await db.from('messages')
        .select('id')
        .eq('connection_id', connectionId)
        .eq('provider', 'openwa')
        .eq('sender_type', 'customer')
        .eq('provider_chat_id', recipient)
        .gte('created_at', new Date(Date.now() - 24 * 3600_000).toISOString())
        .limit(1)
      if (recentError) throw recentError
      recentInbound = Boolean(recent?.length)
    }

    const hash = openWAPilotRecipientHash(accountId, connectionId, recipient)
    if (!hash) return 'pilot_recipient_not_verified'
    recipients.push({ hash, recentInbound })
  }
  const hashes = recipients.map(recipient => recipient.hash)
  const { data: granted, error: grantsError } = await db
    .from('whatsapp_openwa_pilot_allowlist')
    .select('recipient_hash,consent_basis,consent_attested_at')
    .eq('account_id', accountId)
    .eq('connection_id', connectionId)
    .eq('workload', 'agent')
    .eq('active', true)
    .gt('expires_at', new Date().toISOString())
    .in('recipient_hash', hashes)
    .limit(hashes.length)
  if (grantsError) throw grantsError
  const byHash = new Map((granted ?? []).map(row => [row.recipient_hash, row]))
  return recipients.every(recipient => {
    const grant = byHash.get(recipient.hash)
    return grant && (
      (grant.consent_basis === 'phone_call' && Boolean(grant.consent_attested_at)) ||
      (grant.consent_basis === 'verified_inbound' && recipient.recentInbound)
    )
  }) ? null : 'pilot_recipient_not_approved'
}
