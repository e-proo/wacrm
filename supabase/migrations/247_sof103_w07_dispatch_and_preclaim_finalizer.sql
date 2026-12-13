-- REFERENCE SNAPSHOT ONLY — NOT A SUPABASE CLI MIGRATION.
-- Supabase CLI migration history uses 14-digit timestamp prefixes. This
-- numeric file is retained for review/reference only; it is not applied by
-- `supabase db reset` or `supabase db push`. Do not infer TEST/Production
-- application from this file; use the timestamped ledger migrations instead.

-- SOF-103A/B: close final W07 TOCTOU and terminalize known-unsent
-- preclaim denials for sticky normal TEST reservations. Additive only.
-- No policy publication, acceptance, activation, enrollment, worker enablement,
-- provider call, hosted TEST mutation, or Production change.

CREATE OR REPLACE FUNCTION public.begin_normal_test_agent_task_dispatch_v1(
 p_account uuid,p_run uuid,p_reservation uuid,p_worker text,p_contact uuid,p_conversation uuid,
 p_connection uuid,p_channel uuid,p_membership uuid,p_identity_fingerprint bytea
) RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path=''
AS $fn$
DECLARE
 v_reason text;
 v_revision bigint;
 v_owner public.whatsapp_openwa_consent_state%ROWTYPE;
 v_activation public.whatsapp_openwa_activation_state%ROWTYPE;
BEGIN
 IF p_account IS NULL OR p_run IS NULL OR p_reservation IS NULL
   OR p_worker IS NULL OR pg_catalog.btrim(p_worker)=''
   OR p_connection IS NULL OR p_channel IS NULL OR p_membership IS NULL
 THEN RETURN 'normal_test_stage_invalid'; END IF;

 PERFORM 1 FROM public.ai_agent_task_outbound_messages
  WHERE id=p_reservation AND account_id=p_account AND run_id=p_run
    AND provider='openwa' AND connection_id=p_connection AND status='sending'
  FOR UPDATE;
 IF NOT FOUND THEN RETURN 'normal_test_stage_invalid'; END IF;

 -- Shared W07 linearization point. All W07 writers take this lock before
 -- mutating consent or per-session activation.
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('w07-operational:'||p_account::text));
 SELECT * INTO v_owner FROM public.whatsapp_openwa_consent_state
 WHERE account_id=p_account AND status='accepted';
 IF NOT FOUND OR v_owner.accepted_event_id IS NULL THEN
   RETURN 'w07_owner_consent_required';
 END IF;

 IF NOT EXISTS (
   SELECT 1 FROM public.whatsapp_openwa_policy_versions p
   JOIN public.whatsapp_openwa_consent_audit e
     ON e.account_id=p_account AND e.id=v_owner.accepted_event_id
    AND e.action='accept' AND e.revision=v_owner.revision
    AND e.policy_version=p.version AND e.policy_digest=p.digest
   WHERE p.version=v_owner.policy_version AND p.digest=v_owner.policy_digest AND p.is_current IS TRUE
 ) THEN RETURN 'w07_policy_not_current'; END IF;

 SELECT * INTO v_activation FROM public.whatsapp_openwa_activation_state
 WHERE account_id=p_account AND connection_id=p_connection
   AND status='enabled' AND consent_event_id=v_owner.accepted_event_id;
 IF NOT FOUND OR NOT EXISTS (
   SELECT 1 FROM public.whatsapp_openwa_activation_audit a
   WHERE a.account_id=p_account AND a.connection_id=p_connection
     AND a.revision=v_activation.revision AND a.new_status='enabled'
     AND a.consent_event_id=v_owner.accepted_event_id
 ) THEN RETURN 'w07_session_not_enabled'; END IF;

 IF NOT EXISTS (
   SELECT 1 FROM public.whatsapp_connections c
   WHERE c.id=p_connection AND c.account_id=p_account AND c.provider='openwa'
     AND c.archived_at IS NULL AND c.status IN ('ready','connected') AND c.session_id IS NOT NULL
 ) THEN RETURN 'w07_session_not_ready'; END IF;

 -- Established SOF-103 lock order: W07 operational, then recipient evidence.
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('sof103-evidence:'||p_account::text));
 v_reason:=public.preview_agent_task_normal_test_stage(
   'dispatch',p_account,p_run,p_reservation,p_worker,p_contact,p_conversation,
   p_connection,p_channel,p_membership,p_identity_fingerprint);
 IF v_reason IS DISTINCT FROM 'normal_test_scope_evidence_current' THEN RETURN v_reason; END IF;

 v_revision:=(public.agent_task_recipient_consent_status(
   p_account,p_contact,p_connection,p_channel,p_membership,p_identity_fingerprint
 )->>'revision')::bigint;
 UPDATE wacrm_internal.agent_task_normal_test_reservations m
 SET dispatch_started_at=pg_catalog.clock_timestamp()
 WHERE m.reservation_id=p_reservation AND m.account_id=p_account
   AND m.channel_id=p_channel AND m.membership_id=p_membership
   AND m.consent_revision=v_revision AND m.dispatch_started_at IS NULL;
 IF NOT FOUND THEN RETURN 'normal_test_consent_revision_changed_or_dispatch_started'; END IF;
 RETURN 'normal_test_dispatch_started';
END
$fn$;

REVOKE ALL ON FUNCTION public.begin_normal_test_agent_task_dispatch_v1(
 uuid,uuid,uuid,text,uuid,uuid,uuid,uuid,uuid,bytea
) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.begin_normal_test_agent_task_dispatch_v1(
 uuid,uuid,uuid,text,uuid,uuid,uuid,uuid,uuid,bytea
) TO service_role;
COMMENT ON FUNCTION public.begin_normal_test_agent_task_dispatch_v1(
 uuid,uuid,uuid,text,uuid,uuid,uuid,uuid,uuid,bytea
) IS 'SOF-103A: one-shot final dispatch fence serialized with W07 owner revocation and exact-session disable before recipient evidence.';

CREATE FUNCTION public.finalize_normal_test_agent_task_preclaim_denial_v1(
 p_account_id uuid,p_reservation_id uuid,p_worker_id text,p_reason_code text
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $fn$
DECLARE
 v_outbound public.ai_agent_task_outbound_messages%ROWTYPE;
 v_run public.ai_agent_runs%ROWTYPE;
 v_task public.ai_agent_tasks%ROWTYPE;
 v_target public.ai_agent_task_targets%ROWTYPE;
BEGIN
 IF p_account_id IS NULL OR p_reservation_id IS NULL
   OR p_worker_id IS NULL OR pg_catalog.btrim(p_worker_id)=''
   OR p_reason_code IS NULL OR p_reason_code NOT IN (
     'normal_test_policy_not_enabled','normal_test_stage_invalid',
     'normal_test_session_restricted','normal_test_account_restricted',
     'recipient_consent_required','recipient_consent_expired','recipient_consent_revoked',
     'recipient_identity_unverified','recipient_consent_unavailable',
     'normal_test_consent_revision_changed','suppressed','connection_unbound',
     'connection_preflight_failed','runtime_circuit_open'
   )
 THEN RETURN 'invalid_request'; END IF;

 -- Same row-lock order as the post-claim finalizer and normal claim:
 -- reservation -> Run -> Task -> Target.
 SELECT * INTO v_outbound FROM public.ai_agent_task_outbound_messages
 WHERE id=p_reservation_id AND account_id=p_account_id FOR UPDATE;
 IF NOT FOUND THEN RETURN 'not_found'; END IF;

 IF v_outbound.provider IS DISTINCT FROM 'openwa'
   OR NOT EXISTS (
     SELECT 1 FROM wacrm_internal.agent_task_normal_test_reservations m
     WHERE m.reservation_id=v_outbound.id AND m.account_id=p_account_id
       AND m.task_id=v_outbound.task_id AND m.target_id=v_outbound.task_target_id
       AND m.dispatch_started_at IS NULL
   )
 THEN RETURN 'not_normal_test_reservation'; END IF;

 IF v_outbound.status IN ('sending','requires_reconciliation','sent','delivered') THEN RETURN 'claim_already_started'; END IF;
 IF v_outbound.status IN ('failed','cancelled','delivered') THEN RETURN 'already_terminal'; END IF;
 IF v_outbound.status IS DISTINCT FROM 'reserved' THEN RETURN 'state_changed'; END IF;

 SELECT * INTO v_run FROM public.ai_agent_runs
 WHERE id=v_outbound.run_id AND account_id=p_account_id
   AND task_id=v_outbound.task_id AND task_target_id=v_outbound.task_target_id
 FOR UPDATE;
 IF NOT FOUND OR v_run.run_mode IS DISTINCT FROM 'outbound'
   OR v_run.status IS DISTINCT FROM 'claimed' OR v_run.claimed_by IS DISTINCT FROM p_worker_id
 THEN RETURN 'run_state_changed'; END IF;

 SELECT * INTO v_task FROM public.ai_agent_tasks
 WHERE id=v_outbound.task_id AND account_id=p_account_id FOR UPDATE;
 IF NOT FOUND OR v_task.status IS DISTINCT FROM 'running' THEN RETURN 'task_state_changed'; END IF;

 SELECT * INTO v_target FROM public.ai_agent_task_targets
 WHERE id=v_outbound.task_target_id AND account_id=p_account_id AND task_id=v_outbound.task_id
 FOR UPDATE;
 IF NOT FOUND OR v_target.status IS DISTINCT FROM 'in_progress' OR v_target.attempt_count<1
 THEN RETURN 'target_state_changed'; END IF;

 UPDATE public.ai_agent_task_outbound_messages
 SET status='failed',claimed_by=NULL,lease_expires_at=NULL,
     error_code='NORMAL_TEST_PRECLAIM_DENIED',error_detail=left(p_reason_code,120)
 WHERE id=v_outbound.id AND account_id=p_account_id AND status='reserved';
 IF NOT FOUND THEN RETURN 'state_changed'; END IF;

 UPDATE public.ai_agent_runs
 SET status='failed',completed_at=pg_catalog.clock_timestamp(),claimed_by=NULL,
     lease_expires_at=NULL,error_code='NORMAL_TEST_PRECLAIM_DENIED'
 WHERE id=v_run.id AND account_id=p_account_id AND status='claimed' AND claimed_by=p_worker_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'NORMAL_TEST_PRECLAIM_RUN_TRANSITION_FAILED'; END IF;

 UPDATE public.ai_agent_task_targets
 SET status='exhausted',completed_at=COALESCE(completed_at,pg_catalog.clock_timestamp()),
     next_action_at=NULL,available_at=pg_catalog.clock_timestamp(),
     failure_code='NORMAL_TEST_PRECLAIM_DENIED'
 WHERE id=v_target.id AND account_id=p_account_id AND task_id=v_task.id AND status='in_progress';
 IF NOT FOUND THEN RAISE EXCEPTION 'NORMAL_TEST_PRECLAIM_TARGET_TRANSITION_FAILED'; END IF;

 PERFORM public.append_agent_task_event(
   p_account_id,v_task.id,v_target.id,v_run.id,'message.pre_dispatch_denied','service',p_worker_id,
   pg_catalog.jsonb_build_object('reservation_id',v_outbound.id,'reason_code',p_reason_code,
     'denial_stage','preclaim','provider_dispatch_attempted',false,'retry_allowed',false)
 );
 RETURN 'finalized';
END
$fn$;

REVOKE ALL ON FUNCTION public.finalize_normal_test_agent_task_preclaim_denial_v1(uuid,uuid,text,text)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.finalize_normal_test_agent_task_preclaim_denial_v1(uuid,uuid,text,text)
 TO service_role;
COMMENT ON FUNCTION public.finalize_normal_test_agent_task_preclaim_denial_v1(uuid,uuid,text,text)
 IS 'SOF-103B: atomically terminalize a still-reserved marked normal TEST attempt after a known preclaim denial; a competing sending claim is never overwritten.';


-- Persist ambiguous database outcomes for a marked normal TEST reservation.
-- This is not a provider outcome: the final dispatch marker must still be NULL.
CREATE FUNCTION public.mark_normal_test_agent_task_preclaim_reconciliation_v1(
 p_account_id uuid,p_reservation_id uuid,p_worker_id text,p_reason_code text,p_error_detail text
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $fn$
DECLARE
 v_outbound public.ai_agent_task_outbound_messages%ROWTYPE;
 v_run public.ai_agent_runs%ROWTYPE;
 v_task public.ai_agent_tasks%ROWTYPE;
 v_target public.ai_agent_task_targets%ROWTYPE;
 v_dispatch_started_at timestamptz;
BEGIN
 IF p_account_id IS NULL OR p_reservation_id IS NULL
   OR p_worker_id IS NULL OR pg_catalog.btrim(p_worker_id)=''
   OR p_reason_code IS NULL OR p_reason_code NOT IN (
     'normal_test_claim_outcome_unknown',
     'normal_test_preclaim_finalizer_outcome_unknown',
     'normal_test_preclaim_state_unconfirmed'
   )
 THEN RETURN 'invalid_request'; END IF;

 -- Same first lock as claim and finalizer. A dispatch-start transaction also
 -- locks this row before it writes the one-shot marker.
 SELECT * INTO v_outbound
 FROM public.ai_agent_task_outbound_messages
 WHERE id=p_reservation_id AND account_id=p_account_id
 FOR UPDATE;
 IF NOT FOUND THEN RETURN 'not_found'; END IF;

 IF v_outbound.provider IS DISTINCT FROM 'openwa'
   OR NOT EXISTS (
     SELECT 1 FROM wacrm_internal.agent_task_normal_test_reservations m
     WHERE m.reservation_id=v_outbound.id AND m.account_id=p_account_id
       AND m.task_id=v_outbound.task_id AND m.target_id=v_outbound.task_target_id
   )
 THEN RETURN 'not_normal_test_reservation'; END IF;

 SELECT m.dispatch_started_at INTO v_dispatch_started_at
 FROM wacrm_internal.agent_task_normal_test_reservations m
 WHERE m.reservation_id=v_outbound.id AND m.account_id=p_account_id;
 IF NOT FOUND THEN RETURN 'not_normal_test_reservation'; END IF;
 IF v_dispatch_started_at IS NOT NULL THEN RETURN 'dispatch_already_started'; END IF;

 IF v_outbound.status='requires_reconciliation' THEN RETURN 'already_reconciliation'; END IF;
 IF v_outbound.status IN ('failed','cancelled') THEN RETURN 'already_terminal'; END IF;
 IF v_outbound.status NOT IN ('reserved','sending') THEN RETURN 'state_changed'; END IF;
 IF v_outbound.local_message_id IS NOT NULL OR v_outbound.whatsapp_message_id IS NOT NULL
 THEN RETURN 'provider_result_exists'; END IF;
 IF v_outbound.status='sending' AND v_outbound.claimed_by IS DISTINCT FROM p_worker_id
 THEN RETURN 'worker_mismatch'; END IF;
 IF v_outbound.status='reserved' AND v_outbound.claimed_by IS NOT NULL
 THEN RETURN 'state_changed'; END IF;

 SELECT * INTO v_run
 FROM public.ai_agent_runs
 WHERE id=v_outbound.run_id AND account_id=p_account_id
   AND task_id=v_outbound.task_id AND task_target_id=v_outbound.task_target_id
 FOR UPDATE;
 IF NOT FOUND OR v_run.status IS DISTINCT FROM 'claimed'
   OR v_run.claimed_by IS DISTINCT FROM p_worker_id
 THEN RETURN 'run_state_changed'; END IF;

 SELECT * INTO v_task
 FROM public.ai_agent_tasks
 WHERE id=v_outbound.task_id AND account_id=p_account_id
 FOR UPDATE;
 IF NOT FOUND OR v_task.status IS DISTINCT FROM 'running' THEN RETURN 'task_state_changed'; END IF;

 SELECT * INTO v_target
 FROM public.ai_agent_task_targets
 WHERE id=v_outbound.task_target_id AND account_id=p_account_id
   AND task_id=v_outbound.task_id
 FOR UPDATE;
 IF NOT FOUND OR v_target.status IS DISTINCT FROM 'in_progress' THEN RETURN 'target_state_changed'; END IF;

 UPDATE public.ai_agent_task_outbound_messages
 SET status='requires_reconciliation',claimed_by=NULL,lease_expires_at=NULL,
     error_code='NORMAL_TEST_PRECLAIM_STATE_UNCONFIRMED',
     error_detail=pg_catalog.left(COALESCE(p_error_detail,p_reason_code),1200)
 WHERE id=v_outbound.id AND account_id=p_account_id
   AND status IN ('reserved','sending');
 IF NOT FOUND THEN RETURN 'state_changed'; END IF;

 UPDATE public.ai_agent_runs
 SET status='failed',completed_at=pg_catalog.clock_timestamp(),
     claimed_by=NULL,lease_expires_at=NULL,
     error_code='OUTBOUND_REQUIRES_RECONCILIATION'
 WHERE id=v_run.id AND account_id=p_account_id AND status='claimed'
   AND claimed_by=p_worker_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'NORMAL_TEST_PRECLAIM_RECONCILIATION_RUN_TRANSITION_FAILED'; END IF;

 UPDATE public.ai_agent_task_targets
 SET failure_code='OUTBOUND_REQUIRES_RECONCILIATION'
 WHERE id=v_target.id AND account_id=p_account_id AND task_id=v_task.id;
 IF NOT FOUND THEN RAISE EXCEPTION 'NORMAL_TEST_PRECLAIM_RECONCILIATION_TARGET_TRANSITION_FAILED'; END IF;

 PERFORM public.append_agent_task_event(
   p_account_id,v_task.id,v_target.id,v_run.id,'message.requires_reconciliation','service',p_worker_id,
   pg_catalog.jsonb_build_object('reservation_id',v_outbound.id,'error_code',
     'NORMAL_TEST_PRECLAIM_STATE_UNCONFIRMED','reason_code',p_reason_code,
     'denial_stage','preclaim','provider_dispatch_attempted',false,'retry_allowed',false)
 );
 RETURN 'marked';
END
$fn$;

REVOKE ALL ON FUNCTION public.mark_normal_test_agent_task_preclaim_reconciliation_v1(uuid,uuid,text,text,text)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.mark_normal_test_agent_task_preclaim_reconciliation_v1(uuid,uuid,text,text,text)
 TO service_role;
COMMENT ON FUNCTION public.mark_normal_test_agent_task_preclaim_reconciliation_v1(uuid,uuid,text,text,text)
 IS 'SOF-103B: persist an unknown preclaim DB outcome as requires_reconciliation only while the exact normal TEST reservation has no dispatch-start marker; never retries or asserts provider I/O.';
