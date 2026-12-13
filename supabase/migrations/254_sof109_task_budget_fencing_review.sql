-- REFERENCE SNAPSHOT ONLY — NOT A SUPABASE CLI MIGRATION.
-- Supabase CLI migration history uses 14-digit timestamp prefixes. This
-- numeric file is retained for review/reference only; it is not applied by
-- `supabase db reset` or `supabase db push`. Do not infer TEST/Production
-- application from this file; use the timestamped ledger migrations instead.

-- REVIEW ONLY. Apply after inbound-execution-fencing-candidate.sql.
-- Shared inbound/outbound budget fence; keep one existing budget ledger.
-- Delegate to existing business functions within the same transaction.
-- Budget lock order MUST stay account advisory lock -> run row, matching the
-- existing reserve_ai_agent_runtime_budget function. Never invert that order.
CREATE FUNCTION public.reserve_agent_run_budget_fenced_v1(
  p_account_id uuid,p_run_id uuid,p_worker_id text,p_attempt integer,p_run_mode text,
  p_estimated_input_tokens integer,p_estimated_output_tokens integer
) RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $fn$
DECLARE v_run public.ai_agent_runs%rowtype;
BEGIN
  IF p_account_id IS NULL OR p_run_id IS NULL OR p_worker_id IS NULL
     OR p_attempt IS NULL OR p_attempt NOT BETWEEN 1 AND 10
     OR p_run_mode IS NULL OR p_run_mode NOT IN ('inbound','outbound')
     OR p_estimated_input_tokens IS NULL OR p_estimated_output_tokens IS NULL
     OR p_estimated_input_tokens<0 OR p_estimated_output_tokens<0 THEN
    RAISE EXCEPTION 'invalid_claimed_budget_reservation' USING ERRCODE='22023';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_account_id::text,6501));
  -- Acquire row ownership before checking time; a lock wait may cross expiry.
  SELECT r.* INTO v_run FROM public.ai_agent_runs r
    WHERE r.account_id=p_account_id AND r.id=p_run_id AND r.run_mode=p_run_mode
    FOR UPDATE;
  IF (v_run.id IS NOT NULL AND v_run.status='claimed' AND v_run.claimed_by=p_worker_id
      AND v_run.attempt_count=p_attempt AND v_run.lease_expires_at>pg_catalog.clock_timestamp()) IS DISTINCT FROM true THEN
    RETURN 'AGENT_RUN_CLAIM_LOST';
  END IF;
  RETURN public.reserve_ai_agent_runtime_budget(p_account_id,p_run_id,p_estimated_input_tokens,p_estimated_output_tokens);
END
$fn$;

CREATE FUNCTION public.release_agent_run_budget_fenced_v1(
  p_account_id uuid,p_run_id uuid,p_worker_id text,p_attempt integer,p_run_mode text
) RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $fn$
DECLARE v_run public.ai_agent_runs%rowtype;
BEGIN
  IF p_account_id IS NULL OR p_run_id IS NULL OR p_worker_id IS NULL OR p_attempt IS NULL
     OR p_run_mode IS NULL OR p_run_mode NOT IN ('inbound','outbound') THEN RETURN false; END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_account_id::text,6501));
  -- Acquire row ownership before checking time; a lock wait may cross expiry.
  SELECT r.* INTO v_run FROM public.ai_agent_runs r
    WHERE r.account_id=p_account_id AND r.id=p_run_id AND r.run_mode=p_run_mode
    FOR UPDATE;
  IF (v_run.id IS NOT NULL AND v_run.status='claimed' AND v_run.claimed_by=p_worker_id
      AND v_run.attempt_count=p_attempt AND v_run.lease_expires_at>pg_catalog.clock_timestamp()) IS DISTINCT FROM true THEN
    RETURN false;
  END IF;
  -- The reservation key is still run_id. The run row lock serializes release
  -- with a new claim and reservation. Stale cleanup leaves TTL expiry intact.
  PERFORM public.release_ai_agent_runtime_budget(p_run_id);
  RETURN true;
END
$fn$;

CREATE FUNCTION public.record_agent_task_target_outcome_fenced_v1(
  p_account_id uuid,p_run_id uuid,p_worker_id text,p_attempt integer,p_outcome text,p_detail text
) RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $fn$
BEGIN
  -- Acquire row ownership before checking time; a lock wait may cross expiry.
  PERFORM 1 FROM public.ai_agent_runs r
    WHERE r.account_id=p_account_id AND r.id=p_run_id AND r.run_mode='inbound'
    FOR UPDATE;
  IF NOT FOUND OR NOT public.is_inbound_agent_run_claim_current_v1(p_account_id,p_run_id,p_worker_id,p_attempt) THEN
    RETURN false;
  END IF;
  RETURN public.record_agent_task_target_outcome(p_run_id,p_outcome,p_detail);
END
$fn$;

CREATE FUNCTION public.complete_agent_task_reply_turn_fenced_v1(
  p_account_id uuid,p_run_id uuid,p_worker_id text,p_attempt integer,p_local_message_id uuid
) RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $fn$
BEGIN
  -- Acquire row ownership before checking time; a lock wait may cross expiry.
  PERFORM 1 FROM public.ai_agent_runs r
    WHERE r.account_id=p_account_id AND r.id=p_run_id AND r.run_mode='inbound'
    FOR UPDATE;
  IF NOT FOUND OR NOT public.is_inbound_agent_run_claim_current_v1(p_account_id,p_run_id,p_worker_id,p_attempt) THEN
    RETURN false;
  END IF;
  RETURN public.complete_agent_task_reply_turn(p_run_id,p_local_message_id);
END
$fn$;

REVOKE ALL ON FUNCTION public.reserve_agent_run_budget_fenced_v1(uuid,uuid,text,integer,text,integer,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.reserve_agent_run_budget_fenced_v1(uuid,uuid,text,integer,text,integer,integer) TO service_role;
REVOKE ALL ON FUNCTION public.release_agent_run_budget_fenced_v1(uuid,uuid,text,integer,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.release_agent_run_budget_fenced_v1(uuid,uuid,text,integer,text) TO service_role;
REVOKE ALL ON FUNCTION public.record_agent_task_target_outcome_fenced_v1(uuid,uuid,text,integer,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.record_agent_task_target_outcome_fenced_v1(uuid,uuid,text,integer,text,text) TO service_role;
REVOKE ALL ON FUNCTION public.complete_agent_task_reply_turn_fenced_v1(uuid,uuid,text,integer,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.complete_agent_task_reply_turn_fenced_v1(uuid,uuid,text,integer,uuid) TO service_role;
