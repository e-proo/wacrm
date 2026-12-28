import type { OpenWAWebhookEnvelope } from '@/lib/whatsapp/transport/openwa/webhook'

export type InboundWhatsAppProvider = 'meta_cloud' | 'openwa'

export interface NormalizedInboundMedia {
  id: string
  chat_id?: string
  mime_type: string
  caption?: string
  filename?: string
  file_size?: number
}

export interface NormalizedInboundMessage {
  id: string
  provider: InboundWhatsAppProvider
  connectionId: string
  providerMessageId: string
  providerEventId?: string
  /** Distinguish a provider-native message identifier from delivery-only fallback. */
  providerMessageIdentityKind?: 'native' | 'event_fallback'
  /** Provider-native 1:1 chat destination, separate from the CRM phone identity. */
  providerChatId?: string
  from: string
  recipient?: string
  timestamp: string
  /** Original message occurrence in UTC seconds, never the display-time fallback.
   * Not proof of authentication: persist only against admitted signed inbound. */
  originalInboundTimestamp?: string
  type: string
  text?: { body: string }
  image?: NormalizedInboundMedia
  video?: NormalizedInboundMedia
  document?: NormalizedInboundMedia
  audio?: NormalizedInboundMedia
  sticker?: { id: string; mime_type: string }
  location?: { latitude: number; longitude: number; name?: string; address?: string }
  reaction?: { message_id: string; emoji: string }
  interactive?: {
    type: 'button_reply' | 'list_reply'
    button_reply?: { id: string; title: string }
    list_reply?: { id: string; title: string; description?: string }
  }
  button?: { text?: string; payload?: string }
  context?: { id: string }
  providerMetadata?: Record<string, unknown>
}

export interface NormalizedInboundContact {
  profile: { name: string }
  wa_id: string
}

export interface NormalizedInbound {
  message: NormalizedInboundMessage
  contact: NormalizedInboundContact
}

type MetaMessageLike = Omit<NormalizedInboundMessage, 'provider' | 'connectionId' | 'providerMessageId' | 'originalInboundTimestamp'>

export function normalizeMetaInboundMessage(
  message: MetaMessageLike,
  contact: NormalizedInboundContact,
  connectionId: string,
): NormalizedInbound {
  const originalInboundTimestamp = trustedInboundSeconds(message.timestamp, false)
  return {
    message: {
      ...message,
      provider: 'meta_cloud',
      connectionId,
      providerMessageId: message.id,
      providerMessageIdentityKind: 'native',
      originalInboundTimestamp: isOriginalCustomerMessage(message.type) ? originalInboundTimestamp : undefined,
    },
    contact,
  }
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function numberValue(value: unknown): number | undefined {
  const numeric = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN
  return Number.isFinite(numeric) && numeric >= 0 ? numeric : undefined
}

/** Conservative parser for occurrence evidence; not used by sort/render logic.
 * Keep second granularity to match the persisted source; equality is ineligible. */
function trustedInboundSeconds(value: unknown, allowMillisOrIso: boolean): string | undefined {
  let seconds: number
  if ((typeof value === 'number' && Number.isSafeInteger(value)) ||
      (typeof value === 'string' && /^\d{10}(?:\d{3})?$/.test(value))) {
    const raw = Number(value)
    if (!Number.isSafeInteger(raw) || raw <= 0) return undefined
    if (allowMillisOrIso && raw >= 1_000_000_000_000 && raw <= 9_999_999_999_999) {
      seconds = Math.floor(raw / 1000)
    } else if (raw >= 1_000_000_000 && raw <= 9_999_999_999) {
      seconds = raw
    } else return undefined
  } else if (allowMillisOrIso && typeof value === 'string') {
    const match = /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(value)
    if (!match) return undefined
    const [, y, m, d] = match
    const calendar = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)))
    if (calendar.getUTCFullYear() !== Number(y) || calendar.getUTCMonth() !== Number(m) - 1 ||
        calendar.getUTCDate() !== Number(d)) return undefined
    seconds = Math.floor(Date.parse(value) / 1000)
  } else return undefined
  return Number.isSafeInteger(seconds) && seconds >= 1_000_000_000 && seconds <= 9_999_999_999
    ? String(seconds) : undefined
}

function isOriginalCustomerMessage(type: string): boolean {
  return ['text','chat','image','video','audio','voice','ptt','document','file','sticker',
    'location','contacts','interactive','button','list_response','buttons_response'].includes(type)
}

function timestampSeconds(value: unknown): string {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value > 10_000_000_000 ? Math.floor(value / 1000) : Math.floor(value))
  }
  const raw = stringValue(value)
  if (!raw) return String(Math.floor(Date.now() / 1000))
  if (/^\d+$/.test(raw)) {
    const numeric = Number(raw)
    return String(numeric > 10_000_000_000 ? Math.floor(numeric / 1000) : numeric)
  }
  const parsed = Date.parse(raw)
  return Number.isFinite(parsed) ? String(Math.floor(parsed / 1000)) : String(Math.floor(Date.now() / 1000))
}

function normalizeOpenWAMedia(message: Record<string, unknown>, kind: 'image' | 'video' | 'document' | 'audio'): NormalizedInboundMedia | null {
  const nested = record(message[kind]) ?? record(message.media)
  const id =
    stringValue(nested?.id) ??
    stringValue(nested?.mediaId) ??
    stringValue(nested?.media_id) ??
    stringValue(message.mediaId) ??
    stringValue(message.media_id) ??
    stringValue(message.id)
  if (!id) return null
  const mimeType =
    stringValue(nested?.mime_type) ??
    stringValue(nested?.mimeType) ??
    stringValue(nested?.mimetype) ??
    stringValue(message.mime_type) ??
    stringValue(message.mimeType) ??
    'application/octet-stream'
  const caption = stringValue(nested?.caption) ?? stringValue(message.caption)
  const filename = stringValue(nested?.filename) ?? stringValue(nested?.fileName) ?? stringValue(message.filename)
  const fileSize = numberValue(nested?.file_size ?? nested?.fileSize ?? nested?.sizeBytes ?? message.file_size ?? message.fileSize)
  return {
    id,
    ...(stringValue(message.chatId) ?? stringValue(nested?.chatId) ? { chat_id: stringValue(message.chatId) ?? stringValue(nested?.chatId) } : {}),
    mime_type: mimeType,
    ...(caption ? { caption } : {}),
    ...(filename ? { filename } : {}),
    ...(fileSize !== undefined ? { file_size: fileSize } : {}),
  }
}

/** Never infer a phone number from the digits of a WhatsApp privacy LID. */
function openWAOneToOneChatId(value: string | undefined): string | undefined {
  return value && /^[0-9]{5,20}@(c\.us|lid)$/.test(value) ? value : undefined
}

export function normalizeOpenWAInboundMessage(
  envelope: OpenWAWebhookEnvelope,
  connectionId: string,
): NormalizedInbound | null {
  const event = envelope.event.toLowerCase().replace(/[\s_-]+/g, '.')
  if (!['message', 'message.received', 'message.receive', 'message.inbound'].includes(event)) return null

  const data = record(envelope.data)
  if (!data) throw new Error('OpenWA inbound message data is missing')
  const nested = record(data.message)
  const message = nested ?? data

  const nativeMessageId = stringValue(message.id) ?? stringValue(message.messageId) ?? stringValue(message.message_id)
  const providerMessageId = nativeMessageId ?? envelope.eventId
  const providerSender = stringValue(message.from) ?? stringValue(message.sender) ?? stringValue(message.senderId) ?? stringValue(message.sender_id)
  const rawFrom = stringValue(message.senderPhone) ?? providerSender
  const from = rawFrom?.endsWith('@c.us') ? rawFrom.slice(0, -5) : rawFrom
  const explicitChatId = stringValue(message.chatId)
  const sourceSenderJid = openWAOneToOneChatId(providerSender)
  // A group/channel chat is never a 1:1 recipient. If the gateway supplies
  // both sender and chat JIDs, reject a mismatch instead of guessing.
  const candidateChatId = explicitChatId ? openWAOneToOneChatId(explicitChatId) : sourceSenderJid
  const providerChatId = candidateChatId && (!sourceSenderJid || candidateChatId === sourceSenderJid)
    ? candidateChatId
    : undefined
  if (!from) throw new Error('OpenWA inbound sender is missing')

  const rawText = message.text
  const textRecord = record(rawText)
  const text = stringValue(rawText) ?? stringValue(textRecord?.body) ?? stringValue(message.body)
  const rawType = stringValue(message.type)?.toLowerCase()
  const reactionRecord = record(message.reaction)
  const reactionTarget = stringValue(reactionRecord?.message_id) ?? stringValue(reactionRecord?.messageId) ?? stringValue(message.reactionMessageId)
  const reactionEmoji = stringValue(reactionRecord?.emoji) ?? stringValue(message.emoji)
  const normalizedMediaType = rawType === 'voice' ? 'audio' : rawType === 'file' ? 'document' : rawType
  const mediaKind = normalizedMediaType && ['image', 'video', 'document', 'audio'].includes(normalizedMediaType) ? normalizedMediaType as 'image' | 'video' | 'document' | 'audio' : null
  const type = rawType === 'reaction' || reactionTarget ? 'reaction' : mediaKind ?? 'text'

  const replyRecord = record(message.reply)
  const quotedMessage = record(message.quotedMessage)
  const replyTo = stringValue(quotedMessage?.id) ?? stringValue(message.replyToMessageId) ?? stringValue(message.reply_to_message_id) ?? stringValue(replyRecord?.messageId) ?? stringValue(replyRecord?.id)
  const senderName = stringValue(message.senderName) ?? stringValue(message.pushName) ?? stringValue(message.profileName) ?? from

  // Without an explicit native message identity and recognized inbound content,
  // neither generic transport notifications nor delivery-only IDs can attest a reply.
  const originalTime = trustedInboundSeconds(message.timestamp ?? message.ts, true)
  const alternateTime = message.timestamp == null || message.ts == null
    ? originalTime : trustedInboundSeconds(message.ts, true)
  const originalInboundTimestamp = nativeMessageId && providerChatId &&
    (message.fromMe == null || message.fromMe === false) &&
    (message.isGroup == null || message.isGroup === false) &&
    (message.isStatus == null || message.isStatus === false) &&
    type !== 'reaction' && originalTime === alternateTime &&
    isOriginalCustomerMessage(rawType ?? (text ? 'text' : ''))
    ? originalTime : undefined
  const normalized: NormalizedInboundMessage = {
    id: providerMessageId,
    provider: 'openwa',
    connectionId,
    providerMessageId,
    providerEventId: envelope.eventId,
    providerMessageIdentityKind: nativeMessageId ? 'native' : 'event_fallback',
    ...(providerChatId ? { providerChatId } : {}),
    from,
    recipient: stringValue(message.to) ?? stringValue(message.recipient),
    timestamp: timestampSeconds(message.timestamp ?? message.ts ?? message.createdAt),
    ...(originalInboundTimestamp ? { originalInboundTimestamp } : {}),
    type,
    providerMetadata: {
      sessionId: envelope.sessionId,
      ...(envelope.instanceId ? { instanceId: envelope.instanceId } : {}),
    },
  }

  if (type === 'reaction') {
    if (!reactionTarget) throw new Error('OpenWA reaction target is missing')
    normalized.reaction = { message_id: reactionTarget, emoji: reactionEmoji ?? '' }
  } else if (mediaKind) {
    const media = normalizeOpenWAMedia(message, mediaKind)
    if (!media) throw new Error(`OpenWA ${mediaKind} message is missing provider media identity`)
    // A media descriptor's chat ID is not independently trusted. Only the
    // sender/chat pair validated above may authorize an archive download.
    // A mismatched chat ID must not survive into a privileged media fetch.
    if (providerChatId) media.chat_id = providerChatId
    else delete media.chat_id
    normalized[mediaKind] = media
    if (replyTo) normalized.context = { id: replyTo }
  } else {
    normalized.text = { body: text ?? '' }
    if (replyTo) normalized.context = { id: replyTo }
  }

  return { message: normalized, contact: { profile: { name: senderName }, wa_id: from } }
}

// An OpenWA message.sent event represents a write from the linked phone or
// the gateway. It must NEVER enter the inbound customer/AI pipeline.
// Reuse the same safe content normalization, with the authenticated
// provider-native chat as the remote peer rather than the account's own JID.
export function normalizeOpenWAOwnSentMessage(
  envelope: OpenWAWebhookEnvelope,
  connectionId: string,
): NormalizedInboundMessage | null {
  if (envelope.event.toLowerCase().replace(/[\s_-]+/g, '.') !== 'message.sent') return null
  const data = record(envelope.data)
  const message = record(data?.message) ?? data
  if (!message || message.fromMe === false || message.isGroup === true) return null
  const chatId = openWAOneToOneChatId(stringValue(message.chatId))
  if (!chatId) return null
  const remote = chatId.endsWith('@c.us') ? chatId.slice(0, -5) : chatId
  const normalized = normalizeOpenWAInboundMessage({
    ...envelope,
    event: 'message.received',
    data: { ...message, from: chatId, sender: chatId, senderPhone: remote, chatId },
  }, connectionId)
  // The synthetic inbound-shaped envelope was only used to normalize content.
  if (!normalized) return null
  delete normalized.message.originalInboundTimestamp
  return normalized.message
}
