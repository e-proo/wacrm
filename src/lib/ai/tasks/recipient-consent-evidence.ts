import type { SupabaseClient } from '@supabase/supabase-js'
import { isOpenWATestProject } from '@/lib/whatsapp/transport/guardrails'
import { resolveOpenWAConversationRecipient } from '@/lib/whatsapp/transport/openwa/recipient'
import { WhatsAppTransportError } from '@/lib/whatsapp/transport/types'
import { agentTaskRecipientConsentFingerprint } from './recipient-consent-fingerprint'

export type TaskConsentEvidenceReason =
  | 'recipient_consent_required' | 'recipient_consent_expired' | 'recipient_consent_revoked'
  | 'recipient_identity_unverified' | 'recipient_consent_evidence_current'
  | 'recipient_consent_unavailable' | 'normal_test_policy_not_enabled'

export interface FrozenTaskRecipient {
  accountId: string
  contactId: string
  conversationId: string
  connectionId: string
}

const knownReasons = new Set<string>([
  'recipient_consent_required','recipient_consent_expired','recipient_consent_revoked',
  'recipient_identity_unverified','recipient_consent_evidence_current',
])

type ScopeResult = {
  p_account: string; p_contact: string; p_connection: string
  p_channel: string; p_membership: string; p_identity_fingerprint: string
}

type ScopeFailure = Exclude<TaskConsentEvidenceReason,
  'recipient_consent_required' | 'recipient_consent_expired' | 'recipient_consent_revoked' | 'recipient_consent_evidence_current'>

/** Trusted server resolver shared by evidence reads and writes; no provider dispatch. */
export async function resolveFrozenTaskConsentScope(
  db: SupabaseClient, input: FrozenTaskRecipient & { actualRecipient?: string },
): Promise<ScopeResult | ScopeFailure> {
  if (!isOpenWATestProject()) return 'normal_test_policy_not_enabled'
  const {accountId,contactId,conversationId,connectionId} = input
  if (!accountId || !contactId || !conversationId || !connectionId) return 'recipient_identity_unverified'
  try {
    const [conversation, contact, membership] = await Promise.all([
      db.from('conversations').select('id,contact_id')
        .eq('account_id',accountId).eq('id',conversationId).eq('contact_id',contactId).maybeSingle(),
      db.from('contacts').select('id,phone_normalized')
        .eq('account_id',accountId).eq('id',contactId).maybeSingle(),
      db.from('whatsapp_channel_memberships').select('id,channel_id,session_snapshot,instance_snapshot')
        .eq('account_id',accountId).eq('provider','openwa').eq('connection_id',connectionId)
        .is('valid_until',null).maybeSingle(),
    ])
    if (conversation.error || contact.error || membership.error) return 'recipient_consent_unavailable'
    const m = membership.data
    const phone = contact.data?.phone_normalized
    if (conversation.data?.id !== conversationId || conversation.data.contact_id !== contactId
      || contact.data?.id !== contactId || typeof phone !== 'string'
      || !/^[1-9][0-9]{6,14}$/.test(phone) || !m?.id || !m.channel_id
      || typeof m.session_snapshot !== 'string' || !m.session_snapshot
      || (m.instance_snapshot !== null && typeof m.instance_snapshot !== 'string')) {
      return 'recipient_identity_unverified'
    }

    const {data:thread,error:threadError} = await db.from('inbox_threads').select('id')
      .eq('account_id',accountId).eq('conversation_id',conversationId)
      .eq('channel_id',m.channel_id).maybeSingle()
    if (threadError) return 'recipient_consent_unavailable'
    if (!thread?.id) return 'recipient_identity_unverified'

    // This resolver already verifies exact current channel/connection/member,
    // signed ingress, current LID proof and cold-phone fallback rules.
    const recipient = await resolveOpenWAConversationRecipient(db,{
      accountId,conversationId,connectionId,fallbackPhone:phone,
      channelId:m.channel_id,membershipId:m.id,threadId:thread.id,
    })
    if (input.actualRecipient !== undefined) {
      // Match the exact native identity; only the same normalized cold phone
      // may have either bare or c.us spelling. Never reinterpret LID digits.
      const canonical = (value:string) => value===phone ? phone+'@c.us' : value
      if (canonical(input.actualRecipient)!==canonical(recipient)) return 'recipient_identity_unverified'
    }
    const fingerprint = agentTaskRecipientConsentFingerprint({
      accountId,contactId,connectionId,channelId:m.channel_id,membershipId:m.id,
      sessionSnapshot:m.session_snapshot,instanceSnapshot:m.instance_snapshot,phone,recipient,
    })
    return {
      p_account:accountId,p_contact:contactId,p_connection:connectionId,
      p_channel:m.channel_id,p_membership:m.id,p_identity_fingerprint:'\\x'+fingerprint,
    }
  } catch (error) {
    return error instanceof WhatsAppTransportError && error.code === 'connection_restricted'
      ? 'recipient_identity_unverified' : 'recipient_consent_unavailable'
  }
}

/** Evidence only. The legacy task admission policy remains authoritative. */
export async function inspectFrozenTaskRecipientConsent(
  db: SupabaseClient, input: FrozenTaskRecipient,
): Promise<TaskConsentEvidenceReason> {
  const scope = await resolveFrozenTaskConsentScope(db,input)
  if (typeof scope === 'string') return scope
  try {
    const {data,error} = await db.rpc('inspect_agent_task_recipient_consent',scope)
    if (error || typeof data !== 'string' || !knownReasons.has(data)) return 'recipient_consent_unavailable'
    return data as TaskConsentEvidenceReason
  } catch { return 'recipient_consent_unavailable' }
}
