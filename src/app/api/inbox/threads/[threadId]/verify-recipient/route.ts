import { NextResponse } from 'next/server'
import { requireRole, UnauthorizedError, ForbiddenError } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { checkRateLimit, rateLimitResponse } from '@/lib/rate-limit'
import { loadPolicyContext } from '@/lib/inbox/provider-policy'
import { inboxRecipientPhoneFingerprint, INBOX_RECIPIENT_PROOF_FINGERPRINT_KEY_VERSION } from '@/lib/inbox/recipient-identity-proof'
import { resolveOpenWAClient, resolveOpenWACredentials } from '@/lib/whatsapp/transport/openwa/credentials'
import { OpenWAReverseLookupError } from '@/lib/whatsapp/transport/openwa/client'
import { isOpenWAOneToOneChatId } from '@/lib/whatsapp/transport/openwa/recipient'
import { WhatsAppTransportError } from '@/lib/whatsapp/transport/types'

type Context = { params: Promise<{ threadId: string }> }
type Scope = {
  threadId: string
  conversationId: string
  channelId: string
  connectionId: string
  membershipId: string
  contactId: string
  phone: string
  sessionId: string
  phoneIdentity: string
  instanceId: string | null
  sessionSnapshot: string
  instanceSnapshot: string | null
  channelIdentitySnapshot: string
}
class RouteFailure extends Error {
  constructor(readonly status: number, readonly code: string) { super(code) }
}
const noStore = { 'Cache-Control': 'private, no-store, max-age=0', Vary: 'Cookie' }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const fail = (status: number, code: string) => NextResponse.json({ error: code }, { status, headers: noStore })
const validId = (value: unknown): value is string => typeof value === 'string' && UUID.test(value)

async function readScope(db: ReturnType<typeof supabaseAdmin>, accountId: string, userId: string, threadId: string, connectionId: string): Promise<Scope> {
  const { data: thread, error: threadError } = await db.from('inbox_threads')
    .select('id,conversation_id,channel_id').eq('account_id', accountId).eq('id', threadId).maybeSingle()
  if (threadError) throw new RouteFailure(503, 'scope_unavailable')
  if (!thread) throw new RouteFailure(404, 'thread_not_found')

  const policy = await loadPolicyContext(db, {
    accountId, userId, threadId, channelId: thread.channel_id, connectionId,
  })
  if (!policy || policy.provider !== 'openwa' || policy.connection_id !== connectionId
      || !policy.membership_id || policy.ready !== true || policy.can_operate !== true) {
    throw new RouteFailure(409, 'membership_changed')
  }

  const [
    { data: conversation, error: conversationError },
    { data: connection, error: connectionError },
    { data: membership, error: membershipError },
    { data: channel, error: channelError },
  ] = await Promise.all([
    db.from('conversations').select('contact_id').eq('account_id', accountId)
      .eq('id', thread.conversation_id).maybeSingle(),
    db.from('whatsapp_connections').select('id,status,session_id,phone_identity,instance_id')
      .eq('account_id', accountId).eq('id', connectionId).eq('provider', 'openwa')
      .is('archived_at', null).maybeSingle(),
    db.from('whatsapp_channel_memberships').select('id,session_snapshot,instance_snapshot')
      .eq('account_id', accountId).eq('provider', 'openwa').eq('channel_id', thread.channel_id)
      .eq('connection_id', connectionId).eq('id', policy.membership_id).is('valid_until', null).maybeSingle(),
    db.from('whatsapp_channels').select('id,identity_key').eq('account_id', accountId)
      .eq('id', thread.channel_id).eq('provider', 'openwa').maybeSingle(),
  ])
  if (conversationError || connectionError || membershipError || channelError) throw new RouteFailure(503, 'scope_unavailable')
  if (!conversation?.contact_id) throw new RouteFailure(409, 'contact_unavailable')
  if (!connection || !['ready', 'connected'].includes(connection.status)
      || typeof connection.session_id !== 'string' || !connection.session_id
      || typeof connection.phone_identity !== 'string' || !connection.phone_identity
      || (connection.instance_id !== null && (typeof connection.instance_id !== 'string' || !connection.instance_id))) {
    throw new RouteFailure(409, 'connection_not_ready')
  }
  if (!membership || membership.session_snapshot !== connection.session_id
      || membership.instance_snapshot !== connection.instance_id) {
    throw new RouteFailure(409, 'membership_changed')
  }
  if (!channel || typeof channel.identity_key !== 'string'
      || !/^e164:[1-9][0-9]{6,14}$/.test(channel.identity_key)
      || connection.phone_identity.replace(/^\+/, '') !== channel.identity_key.slice('e164:'.length)) {
    throw new RouteFailure(409, 'membership_changed')
  }

  const { data: contact, error: contactError } = await db.from('contacts')
    .select('id,phone_normalized').eq('account_id', accountId)
    .eq('id', conversation.contact_id).maybeSingle()
  if (contactError) throw new RouteFailure(503, 'scope_unavailable')
  if (!contact || typeof contact.phone_normalized !== 'string'
      || !/^[1-9][0-9]{6,14}$/.test(contact.phone_normalized)) {
    throw new RouteFailure(409, 'contact_phone_unavailable')
  }

  return {
    threadId, conversationId: thread.conversation_id, channelId: thread.channel_id,
    connectionId, membershipId: policy.membership_id, contactId: contact.id,
    phone: contact.phone_normalized, sessionId: connection.session_id,
    phoneIdentity: connection.phone_identity, instanceId: connection.instance_id,
    sessionSnapshot: membership.session_snapshot, instanceSnapshot: membership.instance_snapshot,
    channelIdentitySnapshot: channel.identity_key,
  }
}

function sameScope(a: Scope, b: Scope): boolean {
  return a.threadId === b.threadId && a.conversationId === b.conversationId
    && a.channelId === b.channelId && a.connectionId === b.connectionId
    && a.membershipId === b.membershipId && a.contactId === b.contactId
    && a.phone === b.phone && a.sessionId === b.sessionId
    && a.phoneIdentity === b.phoneIdentity && a.instanceId === b.instanceId
    && a.sessionSnapshot === b.sessionSnapshot && a.instanceSnapshot === b.instanceSnapshot
    && a.channelIdentitySnapshot === b.channelIdentitySnapshot
}

function lookupFailure(error: unknown): { status: number; code: string } {
  if (error instanceof WhatsAppTransportError && error.code === 'connection_restricted') {
    return { status: 409, code: 'membership_changed' }
  }
  if (error instanceof OpenWAReverseLookupError) {
    switch (error.reason) {
      case 'unsupported_route': return { status: 501, code: 'identity_lookup_unsupported' }
      case 'permission_denied': return { status: 403, code: 'identity_lookup_forbidden' }
      case 'engine_unavailable': return { status: 503, code: 'identity_lookup_unavailable' }
      case 'gateway_not_ready': return { status: 503, code: 'identity_gateway_not_ready' }
      case 'timeout': return { status: 504, code: 'identity_lookup_timeout' }
      case 'rate_limited': return { status: 429, code: 'identity_lookup_rate_limited' }
      case 'invalid_response': return { status: 502, code: 'identity_lookup_invalid_response' }
      default: return { status: 503, code: 'identity_lookup_unavailable' }
    }
  }
  return { status: 503, code: 'identity_lookup_unavailable' }
}

/**
 * Explicit, one-recipient Inbox verification action.
 * Phone is derived from the account-scoped CRM contact, never from request JSON.
 * It performs one read-only Gateway lookup and never sends a message or creates
 * a CRM record. The current membership/session/credential epoch is rechecked
 * before the proof is committed.
 */
export async function POST(request: Request, routeContext: Context) {
  let ctx: Awaited<ReturnType<typeof requireRole>>
  try { ctx = await requireRole('agent') }
  catch (error) {
    return error instanceof UnauthorizedError ? fail(401, 'unauthorized')
      : error instanceof ForbiddenError ? fail(403, 'forbidden') : fail(503, 'identity_verification_unavailable')
  }

  try {
    const { threadId } = await routeContext.params
    if (!validId(threadId)) return fail(400, 'invalid_thread')
    if (request.headers.get('x-wacrm-inbox-account') !== ctx.accountId
        || request.headers.get('x-wacrm-inbox-actor') !== ctx.userId) return fail(403, 'context_changed')
    const origin = request.headers.get('origin')
    if (request.headers.get('sec-fetch-site') === 'cross-site'
        || (origin !== null && origin !== new URL(request.url).origin)) return fail(403, 'forbidden_origin')
    if (request.headers.get('content-type')?.split(';')[0] !== 'application/json'
        || Number(request.headers.get('content-length') ?? 0) > 2048) return fail(400, 'invalid_request')
    const raw = await request.text()
    if (raw.length > 2048) return fail(400, 'invalid_request')
    let body: Record<string, unknown>
    try { body = JSON.parse(raw) as Record<string, unknown> } catch { return fail(400, 'invalid_request') }
    if (!body || typeof body !== 'object' || Array.isArray(body)
        || Object.keys(body).length !== 1 || !validId(body.connectionId)) return fail(400, 'invalid_request')

    const db = supabaseAdmin()
    const connectionId = body.connectionId
    const scope = await readScope(db, ctx.accountId, ctx.userId, threadId, connectionId)

    const { data: inbound, error: inboundError } = await db.from('messages')
      .select('id,provider_chat_id')
      .eq('conversation_id', scope.conversationId).eq('provider', 'openwa')
      .eq('connection_id', connectionId).eq('sender_type', 'customer')
      .order('created_at', { ascending: false }).limit(1).maybeSingle()
    if (inboundError) return fail(503, 'identity_history_unavailable')
    if (inbound) {
      if (!isOpenWAOneToOneChatId(inbound.provider_chat_id)) return fail(409, 'identity_ambiguous')
      if (inbound.provider_chat_id.endsWith('@c.us')) {
        if (inbound.provider_chat_id.slice(0, -5) !== scope.phone) return fail(409, 'identity_mismatch')
        const { data: provenance, error: provenanceError } = await db.from('inbox_message_memberships')
          .select('message_id').eq('message_id', inbound.id).eq('account_id', ctx.accountId)
          .eq('conversation_id', scope.conversationId).eq('thread_id', scope.threadId)
          .eq('channel_id', scope.channelId).eq('provider', 'openwa')
          .eq('connection_id', connectionId).eq('membership_id', scope.membershipId)
          .eq('evidence_kind', 'verified_current_ingress').maybeSingle()
        if (provenanceError) return fail(503, 'identity_history_unavailable')
        if (provenance) {
          return NextResponse.json({ verified: true, code: 'identity_already_resolved' }, { headers: noStore })
        }
      }
    }

    const rate = checkRateLimit(
      'inbox-identity:' + ctx.accountId + ':' + ctx.userId + ':' + connectionId,
      { limit: 3, windowMs: 60_000 },
    )
    if (!rate.success) return rateLimitResponse(rate)

    const resolved = await resolveOpenWAClient(db, ctx.accountId, connectionId, { timeoutMs: 7000 })
    if (!resolved.credentials.credentialVersion) return fail(503, 'identity_credentials_version_unavailable')
    const lookup = await resolved.client.lookupContactLid(scope.sessionId, scope.phone, 7000)

    // Revalidate the complete account/channel/membership/session scope and the
    // credential epoch before interpreting any provider result. A null mapping
    // or historical-LID mismatch is still a provider round-trip and must not
    // bypass the post-lookup stale-scope fence.
    const after = await readScope(db, ctx.accountId, ctx.userId, threadId, connectionId)
    if (!sameScope(scope, after)) return fail(409, 'membership_changed')
    const credentialsAfter = await resolveOpenWACredentials(db, ctx.accountId, connectionId)
    if (!credentialsAfter.credentialVersion
        || credentialsAfter.credentialVersion !== resolved.credentials.credentialVersion
        || credentialsAfter.baseUrl !== resolved.credentials.baseUrl) {
      return fail(409, 'connection_credentials_changed')
    }

    if (lookup.lid === null) {
      return NextResponse.json({ verified: false, code: 'identity_no_mapping' }, { headers: noStore })
    }
    if (inbound && inbound.provider_chat_id.endsWith('@lid') && lookup.lid !== inbound.provider_chat_id) return fail(409, 'identity_mismatch')

    let fingerprint: string
    try { fingerprint = inboxRecipientPhoneFingerprint(ctx.accountId, scope.contactId, scope.phone) }
    catch { return fail(503, 'identity_fingerprint_key_unavailable') }

    const { data: proofId, error: proofError } = await db.rpc('inbox_record_recipient_identity_proof_v3', {
      p_account: ctx.accountId,
      p_actor: ctx.userId,
      p_contact: scope.contactId,
      p_channel: scope.channelId,
      p_connection: connectionId,
      p_membership: scope.membershipId,
      p_native_lid: lookup.lid,
      p_phone_fingerprint: '\\x' + fingerprint,
      p_fingerprint_key_version: INBOX_RECIPIENT_PROOF_FINGERPRINT_KEY_VERSION,
      p_session_snapshot: scope.sessionSnapshot,
      p_instance_snapshot: scope.instanceSnapshot,
      p_channel_identity_snapshot: scope.channelIdentitySnapshot,
    })
    if (proofError || !validId(proofId)) {
      const message = typeof proofError?.message === 'string' ? proofError.message : ''
      if (message.includes('INBOX_RECIPIENT_PROOF_CONFLICT')) return fail(409, 'identity_conflict')
      if (message.includes('INBOX_RECIPIENT_PROOF_MEMBERSHIP_NOT_READY')) return fail(409, 'membership_changed')
      return fail(503, 'identity_proof_persistence_unavailable')
    }
    return NextResponse.json({ verified: true, code: 'identity_verified', expires_in_seconds: 86400 }, { headers: noStore })
  } catch (error) {
    if (error instanceof RouteFailure) return fail(error.status, error.code)
    const failure = lookupFailure(error)
    return fail(failure.status, failure.code)
  }
}
