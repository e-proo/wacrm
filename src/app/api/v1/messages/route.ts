// POST /api/v1/messages: provider-neutral WhatsApp send via the shared core.
import { requireApiKey } from '@/lib/auth/api-context'
import { ok, fail, toApiErrorResponse } from '@/lib/api/v1/respond'
import { resolveConversationByPhone } from '@/lib/whatsapp/resolve-conversation'
import { sendMessageToConversation, validateSendMessageParams, SendMessageError } from '@/lib/whatsapp/send-message'
import { isOutboundPolicyReviewEnabled } from '@/lib/whatsapp/outbound-policy-review-mode'
import type { InteractiveMessagePayload } from '@/lib/whatsapp/interactive'

export async function POST(request: Request) {
  try {
    const ctx = await requireApiKey(request, 'messages:send')
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return fail('bad_request', 'Request body must be a JSON object', 400)
    }
    const to = typeof body.to === 'string' ? body.to.trim() : ''
    if (!to) return fail('bad_request', "'to' is required", 400)

    const headerKey = request.headers.get('idempotency-key')?.trim()
    const bodyKey = typeof body.idempotency_key === 'string' ? body.idempotency_key.trim() : null
    const idempotencyKey = headerKey || bodyKey || null
    if (isOutboundPolicyReviewEnabled()) {
      if (headerKey && bodyKey && headerKey !== bodyKey) {
        return fail('outbound_attempt_key_conflict', 'Attempt keys must match', 400)
      }
      if (!idempotencyKey || !/^[A-Za-z0-9._:-]{1,128}$/.test(idempotencyKey)) {
        return fail('outbound_attempt_key_required', 'A stable attempt key is required', 400)
      }
      // The key lookup authorizes the existing messages:send API permission
      // and fixes the account, but has no persisted owner-approved purpose,
      // audience, connection, or recipient proof for this policy review.
      // Fail before conversation creation, message reservation, or dispatch.
      return fail(
        'outbound_integration_approval_required',
        'No current owner-approved outbound integration scope is available',
        403,
      )
    }

    const type = typeof body.type === 'string' ? body.type : 'text'
    const template = body.template && typeof body.template === 'object'
      ? (body.template as Record<string, unknown>) : null
    const templateParams = Array.isArray(template?.params)
      ? (template.params as unknown[]).filter((p): p is string => typeof p === 'string') : undefined
    const templateMessageParams = template?.params && !Array.isArray(template.params) ? template.params : undefined
    const interactivePayload = body.interactive_payload && typeof body.interactive_payload === 'object'
      ? (body.interactive_payload as InteractiveMessagePayload) : null
    const contentText = typeof body.text === 'string' ? body.text : null
    const mediaUrl = typeof body.media_url === 'string' ? body.media_url : null
    const templateName = typeof template?.name === 'string' ? template.name : null
    validateSendMessageParams({ messageType: type, contentText, mediaUrl, templateName, interactivePayload })
    const resolved = await resolveConversationByPhone(
      ctx.supabase, ctx.accountId, to, typeof body.name === 'string' ? body.name : null,
    )
    const result = await sendMessageToConversation(ctx.supabase, ctx.accountId, {
      conversationId: resolved.conversationId,
      messageType: type,
      contentText,
      mediaUrl,
      filename: typeof body.filename === 'string' ? body.filename : null,
      templateName,
      templateLanguage: typeof template?.language === 'string' ? template.language : null,
      templateParams,
      templateMessageParams,
      interactivePayload,
      replyToMessageId: typeof body.reply_to_message_id === 'string' ? body.reply_to_message_id : null,
      connectionId: typeof body.connection_id === 'string' ? body.connection_id : null,
      idempotencyKey,
      workload: 'api',
    })
    return ok({
      message_id: result.messageId,
      whatsapp_message_id: result.whatsappMessageId,
      conversation_id: resolved.conversationId,
      contact_id: resolved.contactId,
      contact_created: resolved.contactCreated,
    }, 201)
  } catch (err) {
    if (err instanceof SendMessageError) return fail(err.code, err.message, err.status)
    return toApiErrorResponse(err)
  }
}

