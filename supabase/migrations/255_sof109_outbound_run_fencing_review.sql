-- REFERENCE SNAPSHOT ONLY — NOT A SUPABASE CLI MIGRATION.
-- Supabase CLI migration history uses 14-digit timestamp prefixes. This
-- numeric file is retained for review/reference only; it is not applied by
-- `supabase db reset` or `supabase db push`. Do not infer TEST/Production
-- application from this file; use the timestamped ledger migrations instead.

-- REVIEW ONLY. No hosted changes; preserve existing transport reservation APIs.
-- Run generation fence is separate from the durable transport reservation lease.
CREATE FUNCTION public.claim_outbound_agent_run_v1(
  p_account_id uuid,p_run_id uuid,p_worker_id text,p_lease_secs integer
) RETURNS integer LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $fn$
DECLARE v_attempt integer;
BEGIN
  IF p_account_id IS NULL OR p_run_id IS NULL OR p_worker_id IS NULL
     OR pg_catalog.btrim(p_worker_id)='' OR p_lease_secs IS NULL
     OR p_lease_secs NOT BETWEEN 1 AND 300 THEN
    RAISE EXCEPTION 'invalid_outbound_claim' USING ERRCODE='22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ai_agent_runs r WHERE r.account_id=p_account_id
                  AND r.id=p_run_id AND r.run_mode='outbound') THEN RETURN NULL; END IF;
  -- Reuse existing account pause lock ordering and atomic claim audit.
  IF public.claim_agent_run(p_run_id,p_worker_id,p_lease_secs) IS DISTINCT FROM 'claimed' THEN RETURN NULL; END IF;
  SELECT r.attempt_count INTO v_attempt FROM public.ai_agent_runs r
    WHERE r.account_id=p_account_id AND r.id=p_run_id AND r.run_mode='outbound'
      AND r.status='claimed' AND r.claimed_by=p_worker_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'outbound_claim_context_mismatch'; END IF;
  RETURN v_attempt;
END
$fn$;

CREATE FUNCTION public.is_outbound_agent_run_claim_current_v1(
  p_account_id uuid,p_run_id uuid,p_worker_id text,p_attempt integer
) RETURNS boolean LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $fn$
  SELECT EXISTS (SELECT 1 FROM public.ai_agent_runs r
    WHERE r.account_id=p_account_id AND r.id=p_run_id AND r.run_mode='outbound'
      AND r.status='claimed' AND r.claimed_by=p_worker_id AND r.attempt_count=p_attempt
      AND r.lease_expires_at>pg_catalog.clock_timestamp());
$fn$;

CREATE FUNCTION public.reserve_outbound_agent_run_fenced_v1(
  p_account_id uuid,p_run_id uuid,p_worker_id text,p_attempt integer,
  p_reservation_mode text,p_policy_key text,p_policy_version integer,p_message_kind text,
  p_candidate_text text,p_template_name text,p_template_language text,p_template_params jsonb,
  p_max_followups integer,p_minimum_interval_minutes integer,p_maximum_interval_minutes integer,p_stop_on_reply boolean,
  p_expected_provider text,p_connection uuid,p_channel uuid,p_membership uuid,p_identity_fingerprint bytea
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $fn$
DECLARE v_run public.ai_agent_runs%rowtype;
BEGIN
  -- Every existing reservation entrypoint takes the Run row first. Preserve
  -- that order, and check clock AFTER waiting for the row lock.
  SELECT r.* INTO v_run FROM public.ai_agent_runs r
    WHERE r.account_id=p_account_id AND r.id=p_run_id AND r.run_mode='outbound'
    FOR UPDATE;
  IF (v_run.id IS NOT NULL AND v_run.status='claimed'
     AND v_run.claimed_by=p_worker_id AND v_run.attempt_count=p_attempt
     AND v_run.lease_expires_at>pg_catalog.clock_timestamp()) IS DISTINCT FROM true THEN
    RETURN pg_catalog.jsonb_build_object('reserved',false,'reason','claim_lost');
  END IF;
  -- No dynamic dispatch, no fallback from normal TEST evidence to legacy.
  IF p_reservation_mode='normal_test' THEN
    IF p_expected_provider IS NOT NULL OR p_connection IS NULL OR p_channel IS NULL
       OR p_membership IS NULL OR p_identity_fingerprint IS NULL THEN
      RAISE EXCEPTION 'invalid_normal_reservation_scope' USING ERRCODE='22023';
    END IF;
    RETURN public.reserve_normal_test_agent_task_outbound_message_v1(
      p_run_id,p_policy_key,p_policy_version,p_message_kind,p_candidate_text,p_template_name,
      p_template_language,p_template_params,p_max_followups,p_minimum_interval_minutes,
      p_maximum_interval_minutes,p_stop_on_reply,p_connection,p_channel,p_membership,p_identity_fingerprint);
  END IF;
  IF p_connection IS NOT NULL OR p_channel IS NOT NULL OR p_membership IS NOT NULL OR p_identity_fingerprint IS NOT NULL THEN
    RAISE EXCEPTION 'unexpected_normal_reservation_scope' USING ERRCODE='22023';
  END IF;
  IF p_reservation_mode='expected_provider' AND p_expected_provider IN ('meta_cloud','openwa') THEN
    RETURN public.reserve_expected_provider_agent_task_outbound_message(
      p_run_id,p_policy_key,p_policy_version,p_message_kind,p_candidate_text,p_template_name,
      p_template_language,p_template_params,p_max_followups,p_minimum_interval_minutes,
      p_maximum_interval_minutes,p_stop_on_reply,p_expected_provider);
  ELSIF p_reservation_mode='bound' AND p_expected_provider IS NULL THEN
    RETURN public.reserve_bound_agent_task_outbound_message(
      p_run_id,p_policy_key,p_policy_version,p_message_kind,p_candidate_text,p_template_name,
      p_template_language,p_template_params,p_max_followups,p_minimum_interval_minutes,
      p_maximum_interval_minutes,p_stop_on_reply);
  END IF;
  RAISE EXCEPTION 'invalid_outbound_reservation_mode' USING ERRCODE='22023';
END
$fn$;

CREATE FUNCTION public.fail_agent_task_outbound_run_fenced_v1(
  p_account_id uuid,p_run_id uuid,p_worker_id text,p_attempt integer,p_error_code text,p_delay_secs integer
) RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $fn$
DECLARE
  v_run public.ai_agent_runs%rowtype;
  v_task_status text;
  v_target_status text;
BEGIN
  SELECT r.* INTO v_run FROM public.ai_agent_runs r
    WHERE r.account_id=p_account_id AND r.id=p_run_id AND r.run_mode='outbound'
    FOR UPDATE;
  IF (v_run.id IS NOT NULL AND v_run.status='claimed'
     AND v_run.claimed_by=p_worker_id AND v_run.attempt_count=p_attempt
     AND v_run.lease_expires_at>pg_catalog.clock_timestamp()) IS DISTINCT FROM true THEN RETURN 'claim_lost'; END IF;
  -- Reservation claim takes reservation -> task, not Run -> reservation.
  -- Do not acquire reservation locks here or race delivery: any live/resolved
  -- reservation is owned by the existing transport recovery/reconciliation.
  -- All new reservation writers must lock this Run; no reservation can be
  -- created concurrently after this check by those writers.
  IF EXISTS (SELECT 1 FROM public.ai_agent_task_outbound_messages m
    WHERE m.account_id=p_account_id AND m.run_id=p_run_id
      AND m.status IN ('reserved','sending','sent','requires_reconciliation')) THEN
    RETURN 'reconciliation_required';
  END IF;
  -- Same Run -> Task -> Target lock order as existing failure function.
  SELECT t.status INTO v_task_status FROM public.ai_agent_tasks t
    WHERE t.account_id=p_account_id AND t.id=v_run.task_id FOR UPDATE;
  SELECT t.status INTO v_target_status FROM public.ai_agent_task_targets t
    WHERE t.account_id=p_account_id AND t.task_id=v_run.task_id AND t.id=v_run.task_target_id FOR UPDATE;
  IF v_task_status IS NULL OR v_target_status IS NULL THEN RETURN 'target_context_missing'; END IF;
  IF v_task_status NOT IN ('running','paused','cancelled') THEN RETURN 'task_not_running'; END IF;
  IF v_task_status='running' AND v_target_status<>'in_progress' THEN RETURN 'target_not_in_progress'; END IF;
  IF v_run.lease_expires_at<=pg_catalog.clock_timestamp() THEN RETURN 'claim_lost'; END IF;
  RETURN public.fail_agent_task_outbound_run(p_run_id,p_error_code,p_delay_secs);
END
$fn$;

REVOKE ALL ON FUNCTION public.claim_outbound_agent_run_v1(uuid,uuid,text,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.claim_outbound_agent_run_v1(uuid,uuid,text,integer) TO service_role;
REVOKE ALL ON FUNCTION public.is_outbound_agent_run_claim_current_v1(uuid,uuid,text,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.is_outbound_agent_run_claim_current_v1(uuid,uuid,text,integer) TO service_role;
REVOKE ALL ON FUNCTION public.reserve_outbound_agent_run_fenced_v1(uuid,uuid,text,integer,text,text,integer,text,text,text,text,jsonb,integer,integer,integer,boolean,text,uuid,uuid,uuid,bytea) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.reserve_outbound_agent_run_fenced_v1(uuid,uuid,text,integer,text,text,integer,text,text,text,text,jsonb,integer,integer,integer,boolean,text,uuid,uuid,uuid,bytea) TO service_role;
REVOKE ALL ON FUNCTION public.fail_agent_task_outbound_run_fenced_v1(uuid,uuid,text,integer,text,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.fail_agent_task_outbound_run_fenced_v1(uuid,uuid,text,integer,text,integer) TO service_role;
