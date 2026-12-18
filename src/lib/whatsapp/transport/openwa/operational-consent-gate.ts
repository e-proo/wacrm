import type { SupabaseClient } from '@supabase/supabase-js'

import { isAdditionalOpenWATestProject, isOpenWATestProject } from './environment'
import type { WhatsAppSendWorkload, WhatsAppTransportSendRequest } from '../types'
import { openWAPilotRecipientHash } from './pilot-recipient-key'
import { OPENWA_TEST_POLICY, OPENWA_TEST_POLICY_V4, getInternalOpenWATestTerms, isInternalOpenWATestPolicy } from './test-operational-policy'
import { openWAPolicyTextDigest } from './approved-policy-catalog'
import { assertOutboundPolicyReviewProviderScope, isOutboundPolicyReviewEnabled } from '../../outbound-policy-review-mode'
import { OpenWAPreDispatchDenied } from './pre-dispatch-denied'

/**
 * OW14-W07-04 outbound-only admission; Meta, inbound, ACK and reconciliation
 * MUST NOT call this module.
 *
 * Production and any non-TEST Supabase project require an explicit deployment
 * release gate PLUS current owner consent and same-event per-session activation.
 * Legacy Pilot behavior survives only for accounts with no recorded W07
 * decision. Accepting or revoking the policy cannot fall back to legacy
 * delivery, even if the operator removes deployment configuration.
 */
export type OpenWAOperationalGateMode = 'legacy_test' | 'enforce_test' | 'enforce_release'

export type OpenWAOperationalDenialReason =
  | 'operational_test_configuration_invalid'
  | 'operational_release_disabled'
  | 'operational_evidence_unavailable'
  | 'operational_policy_not_approved'
  | 'operational_test_policy_manual_only'
  | 'operational_test_exact_review_required'
  | 'operational_test_recipient_not_approved'
  | 'operational_consent_required'
  | 'operational_consent_outdated'
  | 'operational_activation_required'
  | 'operational_activation_suspended'
  | 'operational_consent_changed'
  | 'operational_connection_not_ready'
  | 'operational_connection_scope_mismatch'

function deny(reason: OpenWAOperationalDenialReason): never {
  // All possible messages are intentionally generic and contain no tenant,
  // phone, gateway, secret, session or recipient identifiers.
  throw new OpenWAPreDispatchDenied(
    'OpenWA operational approval does not permit this outbound send; review the current account policy and connection state.',
    reason,
  )
}

export function openWAOperationalGateMode(hasAccountDecision = false): OpenWAOperationalGateMode {
  if (isOpenWATestProject()) {
    const mode = process.env.WACRM_W07_TEST_GATE_MODE
    if (isAdditionalOpenWATestProject()) {
      if (mode === undefined || mode === '' || mode === 'enforce') return 'enforce_test'
      return deny('operational_test_configuration_invalid')
    }
    if (mode === undefined || mode === '' || mode === 'legacy') return hasAccountDecision ? 'enforce_test' : 'legacy_test'
    if (mode === 'enforce') return 'enforce_test'
    return deny('operational_test_configuration_invalid')
  }
  // Unknown/invalid project URLs and non-TEST environments must NEVER
  // select the TEST legacy carve-out.
  return 'enforce_release'
}

/** No browser or admin can override a deployment release flag with a DB row.
 * Setting this flag does not override W07 consent, guardrails or Pilot. */
function assertReleaseGate(mode: OpenWAOperationalGateMode): void {
  if (mode === 'enforce_release' &&
      process.env.WACRM_OPENWA_PRODUCTION_RELEASE_ENABLED !== 'true') {
    deny('operational_release_disabled')
  }
}

type ApprovalRow = { version: string; digest: string }
type ConsentRow = {
  status: string
  policy_version: string
  policy_digest: string
  accepted_event_id: string | null
}
type ActivationRow = { status: string; consent_event_id: string | null }
type EventRow = { action: string; policy_version: string; policy_digest: string }
type ConnectionRow = { status: string; session_id: string | null }

/**
 * Server-side, account-scoped proof for ONE send. Must be called before
 * guardrail capacity reservation and again at the last adapter boundary.
 * Even successful return means only the W07 layer was passed, NOT that
 * recipient policy, cap, Pilot or emergency stop allows dispatch.
 */
export async function assertOpenWAOperationalSendAllowed(
  db: SupabaseClient,
  accountId: string,
  connectionId: string,
  expectedSessionId?: string,
  workload?: WhatsAppSendWorkload,
  recipient?: string,
  exactRequest?: WhatsAppTransportSendRequest,
): Promise<OpenWAOperationalGateMode> {
  const deploymentMode = openWAOperationalGateMode()
  assertReleaseGate(deploymentMode)

  if (!accountId || !connectionId) deny('operational_connection_scope_mismatch')

  const loadConsent = () => db.from('whatsapp_openwa_consent_state')
    .select('status,policy_version,policy_digest,accepted_event_id')
    .eq('account_id', accountId).maybeSingle()
  // Transition guard: a durable owner decision must survive a fallback to
  // the old deployment profile. An unavailable DB is not "no decision".
  const legacyDecision = deploymentMode === 'legacy_test' ? await loadConsent() : null
  if (legacyDecision?.error) deny('operational_evidence_unavailable')
  if (deploymentMode === 'legacy_test' && !legacyDecision?.data) return 'legacy_test'
  if (legacyDecision?.data && legacyDecision.data.status !== 'accepted') deny('operational_consent_required')

  const { data: approved, error: policyError } = await db
    .from('whatsapp_openwa_policy_versions')
    .select('version,digest')
    .eq('is_current', true)
    .maybeSingle()
  if (policyError) deny('operational_evidence_unavailable')
  if (!approved || typeof approved.version !== 'string' ||
      !/^[a-f0-9]{64}$/.test(approved.digest)) deny('operational_policy_not_approved')
  const policy = approved as ApprovalRow
  const internalTestPolicy = isInternalOpenWATestPolicy(policy.version)
  if (internalTestPolicy) {
    const terms = getInternalOpenWATestTerms(policy.version)
    if (deploymentMode === 'enforce_release' || !terms ||
        policy.digest !== openWAPolicyTextDigest(terms)) deny('operational_policy_not_approved')
    if (policy.version === OPENWA_TEST_POLICY_V4.version) {
      // Do not turn a persisted V4 decision into legacy admission by removing
      // the review flag. Producer-side readiness checks never admit automation.
      if (!isOutboundPolicyReviewEnabled()) deny('operational_test_exact_review_required')
      if (exactRequest !== undefined) {
        if (exactRequest.accountId !== accountId || exactRequest.connectionId !== connectionId ||
            exactRequest.workload !== workload || exactRequest.recipient !== recipient) {
          deny('operational_test_exact_review_required')
        }
        assertOutboundPolicyReviewProviderScope('openwa', exactRequest)
      } else if (workload !== 'manual') {
        deny('operational_test_exact_review_required')
      }
    } else if (workload !== 'manual') deny('operational_test_policy_manual_only')
  }

  const { data: consent, error: consentError } = legacyDecision ?? await loadConsent()
  if (consentError) deny('operational_evidence_unavailable')
  if (!consent || consent.status !== 'accepted' || !consent.accepted_event_id) {
    deny('operational_consent_required')
  }
  const accountConsent = consent as ConsentRow
  if (accountConsent.policy_version !== policy.version ||
      accountConsent.policy_digest !== policy.digest) deny('operational_consent_outdated')

  const { data: activation, error: activationError } = await db
    .from('whatsapp_openwa_activation_state')
    .select('status,consent_event_id')
    .eq('account_id', accountId)
    .eq('connection_id', connectionId)
    .maybeSingle()
  if (activationError) deny('operational_evidence_unavailable')
  if (!activation || activation.status === 'disabled') deny('operational_activation_required')
  if (activation.status === 'suspended') deny('operational_activation_suspended')
  if (activation.status !== 'enabled' ||
      activation.consent_event_id !== accountConsent.accepted_event_id) {
    deny('operational_consent_changed')
  }
  const requested = activation as ActivationRow
  if (!requested.consent_event_id) deny('operational_consent_changed')

  // Verify the accepted event actually belongs to the same account and
  // version; not merely a UUID present in an activation state row.
  const { data: event, error: eventError } = await db
    .from('whatsapp_openwa_consent_audit')
    .select('action,policy_version,policy_digest')
    .eq('account_id', accountId)
    .eq('id', accountConsent.accepted_event_id)
    .maybeSingle()
  if (eventError) deny('operational_evidence_unavailable')
  if (!event || (event as EventRow).action !== 'accept' ||
      (event as EventRow).policy_version !== policy.version ||
      (event as EventRow).policy_digest !== policy.digest) {
    deny('operational_consent_changed')
  }

  // Repeat the exact provider + tenant + live readiness check so a session
  // archived/disconnected during pacing cannot be dispatched by a stale
  // transport object. No QR, credentials or private metadata are returned.
  const { data: connection, error: connectionError } = await db
    .from('whatsapp_connections')
    .select('status,session_id')
    .eq('account_id', accountId)
    .eq('id', connectionId)
    .eq('provider', 'openwa')
    .is('archived_at', null)
    .maybeSingle()
  if (connectionError) deny('operational_evidence_unavailable')
  if (!connection) deny('operational_connection_scope_mismatch')
  const live = connection as ConnectionRow
  if (!['connected', 'ready'].includes(live.status) ||
      typeof live.session_id !== 'string' || live.session_id.length === 0 ||
      (expectedSessionId !== undefined && live.session_id !== expectedSessionId)) {
    deny('operational_connection_not_ready')
  }
  // The v1 text explicitly promised a test-number grant even with Pilot off.
  // v2 has no second recipient list: the unchanged transport guard handles
  // Pilot admission when enabled, plus pause and limits in either mode.
  if (policy.version === OPENWA_TEST_POLICY.version && workload === 'manual') {
    const hash = recipient && openWAPilotRecipientHash(accountId, connectionId, recipient)
    if (!hash) deny('operational_test_recipient_not_approved')
    const { data: admission, error } = await db.from('whatsapp_openwa_pilot_allowlist')
      .select('id').eq('account_id', accountId).eq('connection_id', connectionId)
      .eq('recipient_hash', hash).eq('workload', 'manual').eq('active', true)
      .gt('expires_at', new Date().toISOString()).limit(1).maybeSingle()
    if (error) deny('operational_evidence_unavailable')
    if (!admission) deny('operational_test_recipient_not_approved')
  }
  return deploymentMode === 'enforce_release' ? 'enforce_release' : 'enforce_test'
}
