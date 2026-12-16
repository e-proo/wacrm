import { isOpenWATestProject } from './transport/openwa/environment'
import { OpenWAPreDispatchDenied } from './transport/openwa/pre-dispatch-denied'
import type { WhatsAppProvider, WhatsAppTransportSendRequest } from './transport/types'

export function isOutboundPolicyReviewEnabled(): boolean {
  return process.env.WACRM_OUTBOUND_POLICY_REVIEW === 'true' && isOpenWATestProject()
}

// Server-only binding, deliberately unavailable as serialized HTTP/queue
// input. This does not create evidence; the route supplies a verifier based
// on its durable original work and invokes it at the provider boundary.
const boundManualFences = new WeakMap<() => Promise<void>, string>()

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

/** Admission by the deployed provider policies is still separate. Until a
 * route can present a server-verified binding, review mode is a known-unsent
 * denial. In particular a generic callback is not evidence. */
export function assertOutboundPolicyReviewProviderScope(provider: WhatsAppProvider, request: WhatsAppTransportSendRequest): void {
  if (!isOutboundPolicyReviewEnabled()) return
  const callback = request.beforeProviderDispatch
  const scope = manualScope(provider, request)
  if (!scope || !callback || boundManualFences.get(callback) !== scope) throw denied()
}
