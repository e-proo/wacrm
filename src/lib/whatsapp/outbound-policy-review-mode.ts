import { createHash } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { isOpenWATestProject } from './transport/openwa/environment'
import { OpenWAPreDispatchDenied } from './transport/openwa/pre-dispatch-denied'
import type { WhatsAppProvider, WhatsAppTransportSendRequest } from './transport/types'

export function isOutboundPolicyReviewEnabled(): boolean {
  return process.env.WACRM_OUTBOUND_POLICY_REVIEW === 'true' && isOpenWATestProject()
}

// Server-only binding, deliberately unavailable as serialized HTTP/queue
// input. This does not create evidence; the route supplies a verifier based
// on its durable original work and invokes it at the provider boundary.
type Fence = NonNullable<WhatsAppTransportSendRequest['beforeProviderDispatch']>
const boundManualFences = new WeakMap<Fence, string>()

function manualScope(provider: WhatsAppProvider, request: WhatsAppTransportSendRequest): string | null {
  if (request.workload !== 'manual' || !request.idempotencyKey ||
      !request.accountId || !request.connectionId || !request.recipient) return null
  return JSON.stringify([
    provider, request.accountId, request.connectionId, request.recipient, request.idempotencyKey,
    request.replyToProviderMessageId ?? null, request.content,
  ])
}

const denied = () => new OpenWAPreDispatchDenied(
  'Outbound policy review has no verified route bound to this provider request.',
  'outbound_policy_review_unverified_route',
)

export function bindReviewedManualOutboundFence(
  provider: WhatsAppProvider,
  request: WhatsAppTransportSendRequest,
  verify: () => Promise<void>,
): () => Promise<void> {
  const scope = manualScope(provider, request)
  if (!scope) throw denied()
  let started = false
  const callback = async () => {
    if (started) throw denied()
    started = true
    await verify()
  }
  boundManualFences.set(callback, scope)
  return callback
}

const automatedPaths = {
  agent: ['agent', 'begin_reviewed_agent_outbound_attempt_v1'],
  scheduled: ['agent', 'begin_reviewed_scheduled_outbound_attempt_v1'],
  automation: ['automation', 'begin_reviewed_automation_outbound_attempt_v1'],
  broadcast: ['broadcast', 'begin_reviewed_campaign_outbound_attempt_v1'],
  campaign: ['broadcast', 'begin_reviewed_campaign_outbound_attempt_v1'],
  api: ['api', 'begin_reviewed_api_outbound_attempt_v1'],
} as const
export type ReviewedAutomatedOutboundPath = keyof typeof automatedPaths

const boundAutomatedFences = new WeakMap<Fence, {
  path: ReviewedAutomatedOutboundPath
  scope: string
}>()

/** Canonical JSON, retaining string bytes and array order. Transport content is
 * JSON data; undefined optional object fields are absent on the wire. */
function canonicalPayload(value: unknown): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value)
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value)
  if (Array.isArray(value)) return '[' + Array.from(value, canonicalPayload).join(',') + ']'
  if (typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    const record = value as Record<string, unknown>
    return '{' + Object.keys(record).sort().filter(key => record[key] !== undefined)
      .map(key => JSON.stringify(key) + ':' + canonicalPayload(record[key])).join(',') + '}'
  }
  throw denied()
}

/** Fingerprint version and field order are part of the database contract. */
export function reviewedOutboundPayloadDigest(request: Pick<WhatsAppTransportSendRequest, 'content' | 'replyToProviderMessageId'>): string {
  return createHash('sha256').update(canonicalPayload([
    'wacrm-reviewed-outbound-content-v1', request.replyToProviderMessageId ?? null, request.content,
  ])).digest('hex')
}

function automatedScope(path: ReviewedAutomatedOutboundPath, provider: WhatsAppProvider, request: WhatsAppTransportSendRequest) {
  if (!Object.prototype.hasOwnProperty.call(automatedPaths, path) ||
      request.workload !== automatedPaths[path][0] || !request.idempotencyKey ||
      !request.accountId || !request.connectionId || !request.recipient ||
      (request.content.kind !== 'text' && !(provider === 'meta_cloud' && request.content.kind === 'template')) ||
      (provider !== 'meta_cloud' && provider !== 'openwa')) return null
  const digest = reviewedOutboundPayloadDigest(request)
  const args = {
    p_path: path,
    p_account_id: request.accountId,
    p_connection_id: request.connectionId,
    p_provider: provider,
    p_recipient: request.recipient,
    p_attempt_key: request.idempotencyKey,
    p_payload_digest: digest,
  }
  return { key: JSON.stringify(args), args }
}

// Server-only and not an approval grant. The hardcoded per-route RPC must
// re-read the durable approval, current recipient permission/suppression,
// provider scope and reservation, then consume this exact attempt atomically.
// A missing RPC, stale approval, false answer or uncertain DB result cannot
// reach the provider. Retrying this callback would be unsafe.
export function bindReviewedAutomatedOutboundFence(
  db: Pick<SupabaseClient, 'rpc'>,
  path: ReviewedAutomatedOutboundPath,
  provider: WhatsAppProvider,
  request: WhatsAppTransportSendRequest,
  approvalId: string,
): Fence {
  const scope = automatedScope(path, provider, request)
  if (!scope || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(approvalId)) throw denied()
  const rpc = automatedPaths[path][1]
  let started = false
  const callback: Fence = async finalOpenWAText => {
    if (started || !isOutboundPolicyReviewEnabled() ||
        automatedScope(path, provider, request)?.key !== scope.key) throw denied()
    // OpenWA text is pinned before its asynchronous checks. Verify the actual
    // wire snapshot as well as the request bound by the server caller.
    if (provider === 'openwa' && request.content.kind === 'text' &&
        (!finalOpenWAText || automatedScope(path, provider, {
          accountId: finalOpenWAText.accountId,
          connectionId: finalOpenWAText.connectionId,
          recipient: finalOpenWAText.recipient,
          content: { kind: 'text', text: finalOpenWAText.text },
          replyToProviderMessageId: finalOpenWAText.replyToProviderMessageId,
          idempotencyKey: finalOpenWAText.idempotencyKey,
          workload: request.workload,
        })?.key !== scope.key)) throw denied()
    started = true
    try {
      const { data, error } = await db.rpc(rpc, { ...scope.args, p_approval_id: approvalId })
      if (error || data !== true) throw denied()
    } catch {
      throw denied()
    }
  }
  boundAutomatedFences.set(callback, { path, scope: scope.key })
  return callback
}

/** Admission by the deployed provider policies is still separate. Until a
 * route can present a server-verified binding, review mode is a known-unsent
 * denial. In particular a generic callback is not evidence. */
export function assertOutboundPolicyReviewProviderScope(provider: WhatsAppProvider, request: WhatsAppTransportSendRequest): void {
  if (!isOutboundPolicyReviewEnabled()) return
  const callback = request.beforeProviderDispatch
  if (!callback) throw denied()
  const manual = manualScope(provider, request)
  if (manual && boundManualFences.get(callback) === manual) return
  const automated = boundAutomatedFences.get(callback)
  if (automated && automatedScope(automated.path, provider, request)?.key === automated.scope) return
  throw denied()
}
