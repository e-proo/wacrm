import { describe, expect, it } from 'vitest'
import { outboundPolicyPaths, reviewOutboundPolicyCandidate } from './outbound-policy-acceptance-candidate'

type Evidence = Parameters<typeof reviewOutboundPolicyCandidate>[0]
const fixture: Evidence = {
  path: 'agent', release: 'isolated_test', accountOutbound: true, exactAccountAndConnection: true,
  activeOwnerPolicyAndSession: true, actorAuthorized: true, matchingWorkApproval: true, recipientEligible: true,
  suppression: 'clear', providerAdmission: true, withinLimits: true, paused: false, pilot: 'off',
  content: 'plain', dispatchState: 'new',
}

describe.each(outboundPolicyPaths)('all-path release review: %s', path => {
  const review = (patch: Partial<Evidence> = {}) => reviewOutboundPolicyCandidate({ ...fixture, path, ...patch })
  it('reviews complete evidence but never returns authorisation to send', () => {
    expect(review()).toEqual({ status: 'eligible_for_transactional_review', sendAuthorized: false })
  })
  it('does not treat Pilot off as work approval', () => {
    const expected = path === 'manual' || path === 'direct' ? 'eligible_for_transactional_review' : 'work_approval_required'
    expect(review({ matchingWorkApproval: false, pilot: 'off' }).status).toBe(expected)
    expect(review({ actorAuthorized: false, pilot: 'off' }).status).toBe('actor_not_authorized')
    expect(review({ pilot: 'on', pilotAdmitted: false }).status).toBe('pilot_not_admitted')
  })
  const denials: [Partial<Evidence>, string][] = [
    [{ release: 'disabled' }, 'release_disabled'], [{ exactAccountAndConnection: false }, 'scope_mismatch'],
    [{ accountOutbound: false }, 'account_or_session_disabled'],
    [{ activeOwnerPolicyAndSession: false }, 'account_or_session_disabled'],
    [{ recipientEligible: false }, 'recipient_not_eligible'],
    [{ suppression: 'blocked' }, 'suppressed_or_unverified'],
    [{ suppression: 'unavailable' }, 'suppressed_or_unverified'],
    [{ paused: true }, 'stopped_or_invalid'], [{ withinLimits: false }, 'stopped_or_invalid'],
    [{ providerAdmission: false }, 'provider_not_admitted'],
    [{ content: 'template', approvedTemplate: false }, 'template_not_approved'],
    [{ dispatchState: 'already_started' }, 'duplicate_or_unconfirmed'],
    [{ dispatchState: 'unknown' }, 'duplicate_or_unconfirmed'],
  ]
  it.each(denials)('denies %j as %s', (patch, status) => {
    expect(review(patch)).toEqual({ status, sendAuthorized: false })
  })
})
