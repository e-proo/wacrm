-- REFERENCE SNAPSHOT ONLY — NOT A SUPABASE CLI MIGRATION.
-- Supabase CLI migration history uses 14-digit timestamp prefixes. This
-- numeric file is retained for review/reference only; it is not applied by
-- `supabase db reset` or `supabase db push`. Do not infer TEST/Production
-- application from this file; use the timestamped ledger migrations instead.

-- REVIEW ONLY. Do not apply to hosted TEST without approved promotion.
-- The existing append_agent_run_event contract is reused in the same transaction.
-- This RPC is for the trusted global sweeper; caller passes the scanned account
-- and lease generation. It cannot resolve or replay a legacy inbound claim.
CREATE FUNCTION public.recover_expired_agent_run_v1(
  p_account_id uuid,
  p_run_id uuid,
  p_expected_attempt integer,
  p_expected_owner text,
  p_expected_expiry timestamptz,
  p_cutoff timestamptz
) RETURNS text
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $fn$
DECLARE
  v_status text;
  v_now timestamptz := pg_catalog.now();
BEGIN
  IF p_account_id IS NULL OR p_run_id IS NULL
     OR p_expected_attempt IS NULL OR p_expected_attempt NOT BETWEEN 0 AND 10
     OR p_expected_expiry IS NULL OR p_cutoff IS NULL THEN
    RAISE EXCEPTION 'invalid_recovery_claim' USING ERRCODE = '22023';
  END IF;

  UPDATE public.ai_agent_runs AS r SET
    status = CASE WHEN r.attempt_count >= 10 THEN 'failed' ELSE 'queued' END,
    lease_expires_at = NULL,
    claimed_by = NULL,
    available_at = v_now,
    error_code = CASE WHEN r.attempt_count >= 10 THEN 'LEASE_LOST_MAX_ATTEMPTS' ELSE NULL END,
    completed_at = CASE WHEN r.attempt_count >= 10 THEN v_now ELSE NULL END
  WHERE r.account_id = p_account_id AND r.id = p_run_id
    AND r.status = 'claimed'
    AND r.attempt_count = p_expected_attempt
    AND r.claimed_by IS NOT DISTINCT FROM p_expected_owner
    AND r.lease_expires_at = p_expected_expiry
    -- A caller-supplied future clock cannot expire a still-live lease.
    AND r.lease_expires_at < LEAST(p_cutoff, v_now)
    AND (r.run_mode <> 'inbound' OR r.task_id IS NOT NULL)
  RETURNING r.status INTO v_status;

  IF NOT FOUND THEN RETURN NULL; END IF;

  -- Do not catch audit errors: PostgreSQL rolls back the state change too.
  PERFORM public.append_agent_run_event(
    p_account_id,p_run_id,
    CASE WHEN v_status = 'failed' THEN 'failed' ELSE 'claimed' END,
    'system','recovery-sweep',
    pg_catalog.jsonb_build_object('reason','lease_expired','attempt',p_expected_attempt)
  );
  RETURN v_status;
END
$fn$;
REVOKE ALL ON FUNCTION public.recover_expired_agent_run_v1(uuid,uuid,integer,text,timestamptz,timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.recover_expired_agent_run_v1(uuid,uuid,integer,text,timestamptz,timestamptz)
  TO service_role;
