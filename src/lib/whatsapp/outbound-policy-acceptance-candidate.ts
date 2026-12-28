/** Review candidate: explicit contract for all outbound paths.
 * Do not wire until a server-side transactional adapter can supply current,
 * scope-bound evidence. Never trust data from a client or a queued payload
 * as evidence of a current approval. This function does not reserve or send.
 */
export const outboundPolicyPaths = [
  'manual', 'direct', 'agent', 'scheduled', 'automation', 'broadcast', 'campaign', 'api',
] as const

type Path = typeof outboundPolicyPaths[number]
type Evidence = Readonly<{
  path: Path
  release: 'isolated_test' | 'disabled'
  accountOutbound: boolean
  exactAccountAndConnection: boolean
  activeOwnerPolicyAndSession: boolean
  actorAuthorized: boolean
  matchingWorkApproval: boolean
  recipientEligible: boolean
  suppression: 'clear' | 'new_work_only' | 'blocked' | 'unavailable'
  providerAdmission: boolean
  withinLimits: boolean
  paused: boolean
  pilot: 'on' | 'off'
  pilotAdmitted?: boolean
  content: 'plain' | 'template'
  approvedTemplate?: boolean
  dispatchState: 'new' | 'already_started' | 'unknown'
}>

type Denial =
  | 'release_disabled' | 'unknown_path' | 'scope_mismatch' | 'account_or_session_disabled'
  | 'stopped_or_invalid' | 'actor_not_authorized' | 'work_approval_required'
  | 'recipient_not_eligible' | 'suppressed_or_unverified' | 'provider_not_admitted'
  | 'pilot_not_admitted' | 'template_not_approved' | 'duplicate_or_unconfirmed'

type Review = Readonly<{ status: 'eligible_for_transactional_review', sendAuthorized: false }
  | { status: Denial, sendAuthorized: false }>

export function reviewOutboundPolicyCandidate(e: Evidence): Review {
  const deny = (status: Denial): Review => ({ status, sendAuthorized: false })
  if (e.release !== 'isolated_test') return deny('release_disabled')
  if (!outboundPolicyPaths.includes(e.path)) return deny('unknown_path')
  if (e.exactAccountAndConnection !== true) return deny('scope_mismatch')
  if (e.accountOutbound !== true || e.activeOwnerPolicyAndSession !== true) return deny('account_or_session_disabled')
  if (e.paused !== false || e.withinLimits !== true) return deny('stopped_or_invalid')
  if (e.actorAuthorized !== true) return deny('actor_not_authorized')
  if (e.path !== 'manual' && e.path !== 'direct' && e.matchingWorkApproval !== true) return deny('work_approval_required')
  if (e.recipientEligible !== true) return deny('recipient_not_eligible')
  // new_work_only must come from the protected transaction comparing the
  // actual durable work occurrence with the recorded suppression release.
  if (e.suppression !== 'clear' && e.suppression !== 'new_work_only') return deny('suppressed_or_unverified')
  if (e.providerAdmission !== true) return deny('provider_not_admitted')
  if (e.pilot !== 'off' && (e.pilot !== 'on' || e.pilotAdmitted !== true)) return deny('pilot_not_admitted')
  if (e.content !== 'plain' && (e.content !== 'template' || e.approvedTemplate !== true)) return deny('template_not_approved')
  if (e.dispatchState !== 'new') return deny('duplicate_or_unconfirmed')
  return { status: 'eligible_for_transactional_review', sendAuthorized: false }
}
