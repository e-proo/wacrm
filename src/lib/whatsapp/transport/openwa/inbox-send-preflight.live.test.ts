import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { describe, expect, it } from 'vitest'
import { assertInboxSendPolicy, evaluateInboxPolicy } from '@/lib/inbox/provider-policy'
import { resolveOpenWAConversationRecipient } from './recipient'

/**
 * Opt-in TEST verification for the scoped Inbox send path.
 *
 * It executes every local admission step of a real scoped send (policy context,
 * recipient resolution including current-ingress provenance, and the final
 * pre-dispatch policy fence) and stops before the provider reservation. Nothing
 * is sent, no intent is claimed and no row is written.
 *
 * Run with:
 *   WACRM_INBOX_PREFLIGHT_LIVE=1
 *   WACRM_INBOX_PREFLIGHT_LIVE_THREAD_ID=<inbox_threads.id>
 *   WACRM_INBOX_PREFLIGHT_LIVE_ACTOR_ID=<account member user id>
 *   node ./node_modules/vitest/vitest.mjs run src/lib/whatsapp/transport/openwa/inbox-send-preflight.live.test.ts
 */
const enabled = process.env.WACRM_INBOX_PREFLIGHT_LIVE === '1'
const liveDescribe = enabled ? describe : describe.skip

liveDescribe('scoped OpenWA send preflight on TEST', () => {
  it('resolves recipient, membership and policy without dispatching', async () => {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY
    const threadId = process.env.WACRM_INBOX_PREFLIGHT_LIVE_THREAD_ID
    const actorId = process.env.WACRM_INBOX_PREFLIGHT_LIVE_ACTOR_ID
    if (!url || !key) throw new Error('SUPABASE_TEST_ENV_REQUIRED')
    if (!threadId || !actorId) throw new Error('INBOX_PREFLIGHT_SCOPE_REQUIRED')

    const db = createClient(url, key, { auth: { persistSession: false } }) as SupabaseClient

    const { data: thread, error: threadError } = await db.from('inbox_threads')
      .select('id,account_id,conversation_id,channel_id,provider')
      .eq('id', threadId).eq('provider', 'openwa').maybeSingle()
    expect(threadError).toBeNull()
    expect(thread).toBeTruthy()
    const accountId = thread!.account_id as string
    const conversationId = thread!.conversation_id as string
    const channelId = thread!.channel_id as string

    const { data: inbound, error: inboundError } = await db.from('messages')
      .select('id,connection_id,provider_chat_id')
      .eq('conversation_id', conversationId).eq('provider', 'openwa').eq('sender_type', 'customer')
      .order('created_at', { ascending: false }).limit(1).maybeSingle()
    expect(inboundError).toBeNull()
    expect(inbound?.connection_id).toBeTruthy()
    const connectionId = inbound!.connection_id as string

    const { data: membership, error: membershipError } = await db.from('whatsapp_channel_memberships')
      .select('id')
      .eq('account_id', accountId).eq('provider', 'openwa').eq('channel_id', channelId)
      .eq('connection_id', connectionId).is('valid_until', null).maybeSingle()
    expect(membershipError).toBeNull()
    expect(membership?.id).toBeTruthy()
    const membershipId = membership!.id as string

    const { data: contact, error: contactError } = await db.from('contacts')
      .select('id,phone_normalized')
      .eq('account_id', accountId)
      .eq('id', (await db.from('conversations').select('contact_id').eq('id', conversationId).eq('account_id', accountId).single()).data?.contact_id as string)
      .maybeSingle()
    expect(contactError).toBeNull()
    expect(contact?.phone_normalized).toBeTruthy()
    const phone = String(contact!.phone_normalized).replace(/\D/g, '')

    const actor = { accountId, userId: actorId }
    const scope = { ...actor, threadId, channelId, connectionId }

    const preview = await evaluateInboxPolicy(db, scope)
    expect(preview).not.toBeNull()
    expect(preview!.context.membership_id).toBe(membershipId)
    expect(preview!.context.conversation_id).toBe(conversationId)
    expect(preview!.capabilities.blocked_reason).toBeNull()

    const recipient = await resolveOpenWAConversationRecipient(
      db,
      // The scoped contract requires the exact thread/channel/membership, so the
      // resolver exercises current-ingress provenance and the proof RPC instead
      // of the cold legacy path.
      { accountId, conversationId, connectionId, fallbackPhone: phone, threadId, channelId, membershipId },
      db,
    )
    expect(recipient).toMatch(/^[0-9]{5,20}@(c\.us|lid)$/)
    expect(recipient).toBe(preview!.context.recipient)

    await expect(assertInboxSendPolicy(db, scope, {
      conversationId, provider: 'openwa', connectionId, membershipId, recipient, kind: 'text',
    })).resolves.toBeUndefined()

    // The runtime counterpart of the source guard: these tables must stay
    // unreadable outside service_role, which is why the resolver may only reach
    // them through the privileged client. If a migration grants them to client
    // roles, this assertion fails and the client split must be re-reviewed.
    const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
    if (!anonKey) throw new Error('SUPABASE_ANON_KEY_REQUIRED')
    const client = createClient(url, anonKey, { auth: { persistSession: false } })
    for (const table of ['inbox_message_memberships', 'whatsapp_channels', 'whatsapp_channel_memberships']) {
      const probe = await client.from(table).select('*').limit(1)
      expect(probe.error?.message, table).toContain('permission denied')
    }

    console.info('[inbox-preflight] ready', { threadId, connectionId, membershipId, recipient })
  }, 120_000)
})
