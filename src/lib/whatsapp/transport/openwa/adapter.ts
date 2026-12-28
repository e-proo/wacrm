import type { SupabaseClient } from '@supabase/supabase-js'
import { assertOutboundPolicyReviewProviderScope } from '@/lib/whatsapp/outbound-policy-review-mode'

import {
  WhatsAppTransportError,
  type WhatsAppTransport,
  type WhatsAppTransportSendRequest,
  type WhatsAppTransportSendResult,
} from '@/lib/whatsapp/transport/types'
import { resolveOpenWAClient } from './credentials'
import { assertOpenWAOperationalSendAllowed } from './operational-consent-gate'

interface OpenWAConnectionRow { id: string; account_id: string; provider: 'openwa'; status: string; session_id: string | null }
export interface ResolvedOpenWATransport { connectionId: string; transport: WhatsAppTransport }

class OpenWAWhatsAppTransport implements WhatsAppTransport {
  readonly provider = 'openwa' as const
  constructor(private readonly db: SupabaseClient, private readonly accountId: string, private readonly connectionId: string, private readonly sessionId: string, private readonly client: Awaited<ReturnType<typeof resolveOpenWAClient>>['client']) {}

  async send(request: WhatsAppTransportSendRequest): Promise<WhatsAppTransportSendResult> {
    if (request.accountId !== this.accountId || request.connectionId !== this.connectionId) throw new WhatsAppTransportError('invalid_request', 'WhatsApp transport request does not match the resolved OpenWA connection')
    if (!request.idempotencyKey) throw new WhatsAppTransportError('invalid_request', 'OpenWA outbound requires a stable WACRM idempotency key')
    if (request.content.kind === 'template' || request.content.kind === 'interactive') throw new WhatsAppTransportError('unsupported_capability', 'OpenWA transport does not implement Meta templates or interactive payloads')

    // Check the object's review binding before freezing its wire payload.
    // Retain the checks after W07 and the receipt fence to catch later mutation.
    assertOutboundPolicyReviewProviderScope('openwa', request)
    // Pin the primitive wire fields before the fence awaits the DB. The
    // verifier and provider must never see different text or route values.
    const textPayload = request.content.kind === 'text' ? Object.freeze({
      accountId: request.accountId,
      connectionId: request.connectionId,
      recipient: request.recipient,
      text: request.content.text,
      idempotencyKey: request.idempotencyKey,
      replyToProviderMessageId: request.replyToProviderMessageId,
    }) : undefined
    // W07, the receipt fence, and the provider see the same recipient.
    // Existing W07 still observes revocation and disconnect after pacing.
    const beforeDispatch = request.beforeProviderDispatch
    await assertOpenWAOperationalSendAllowed(this.db, request.accountId, request.connectionId, this.sessionId,
      request.workload ?? 'api', textPayload?.recipient ?? request.recipient, request)

    assertOutboundPolicyReviewProviderScope('openwa', request)
    await beforeDispatch?.(textPayload)
    assertOutboundPolicyReviewProviderScope('openwa', request)
    const result = textPayload
      ? await this.client.sendText({ sessionId: this.sessionId, to: textPayload.recipient, text: textPayload.text, replyToProviderMessageId: textPayload.replyToProviderMessageId, idempotencyKey: textPayload.idempotencyKey }, textPayload.idempotencyKey)
      : request.content.kind === 'media' ? await this.client.sendMedia({ sessionId: this.sessionId, to: request.recipient, kind: request.content.mediaKind, link: request.content.link, caption: request.content.caption, filename: request.content.filename, replyToProviderMessageId: request.replyToProviderMessageId, idempotencyKey: request.idempotencyKey }, request.idempotencyKey)
        : null
    if (!result) throw new WhatsAppTransportError('invalid_request', 'OpenWA transport content changed before dispatch')

    return { provider: 'openwa', connectionId: this.connectionId, providerMessageId: result.providerMessageId, providerMetadata: result.raw }
  }
}

export async function resolveOpenWATransport(db: SupabaseClient, accountId: string, connectionId: string): Promise<ResolvedOpenWATransport> {
  const { data, error } = await db.from('whatsapp_connections').select('id, account_id, provider, status, session_id').eq('id', connectionId).eq('account_id', accountId).eq('provider', 'openwa').is('archived_at', null).maybeSingle()
  if (error || !data) throw new WhatsAppTransportError('authentication_or_configuration', 'OpenWA connection is not configured for this account', error)
  const connection = data as OpenWAConnectionRow
  if (connection.status !== 'connected' && connection.status !== 'ready') throw new WhatsAppTransportError('connection_restricted', `OpenWA connection is not ready (${connection.status})`)
  if (!connection.session_id) throw new WhatsAppTransportError('authentication_or_configuration', 'OpenWA connection has no session identity')
  const { client } = await resolveOpenWAClient(db, accountId, connectionId)
  return { connectionId, transport: new OpenWAWhatsAppTransport(db, accountId, connectionId, connection.session_id, client) }
}
