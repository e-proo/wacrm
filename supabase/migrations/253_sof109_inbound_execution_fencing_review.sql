-- REFERENCE SNAPSHOT ONLY — NOT A SUPABASE CLI MIGRATION.
-- Supabase CLI migration history uses 14-digit timestamp prefixes. This
-- numeric file is retained for review/reference only; it is not applied by
-- `supabase db reset` or `supabase db push`. Do not infer TEST/Production
-- application from this file; use the timestamped ledger migrations instead.

-- REVIEW ONLY, paired with inbound dispatch. Depends on the approved claim fence.
-- No new table privileges; all three operations are service-role only.
CREATE FUNCTION public.claim_inbound_agent_run_v1(
  p_account_id uuid,p_run_id uuid,p_worker_id text,p_lease_secs integer
) RETURNS integer LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $fn$
DECLARE v_attempt integer;
BEGIN
  IF p_account_id IS NULL OR p_run_id IS NULL OR p_worker_id IS NULL
     OR pg_catalog.btrim(p_worker_id)='' OR p_lease_secs IS NULL
     OR p_lease_secs NOT BETWEEN 1 AND 300 THEN
    RAISE EXCEPTION 'invalid_inbound_claim' USING ERRCODE='22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ai_agent_runs r WHERE r.account_id=p_account_id
                  AND r.id=p_run_id AND r.run_mode='inbound') THEN RETURN NULL; END IF;
  -- Existing claim owns policy/run lock ordering and attempt increment.
  IF public.claim_agent_run(p_run_id,p_worker_id,p_lease_secs) IS DISTINCT FROM 'claimed' THEN
    RETURN NULL;
  END IF;
  -- The row lock from the claim UPDATE is held until this RPC commits.
  SELECT r.attempt_count INTO v_attempt FROM public.ai_agent_runs r
    WHERE r.account_id=p_account_id AND r.id=p_run_id AND r.run_mode='inbound'
      AND r.status='claimed' AND r.claimed_by=p_worker_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'inbound_claim_context_mismatch'; END IF;
  RETURN v_attempt;
END
$fn$;

CREATE FUNCTION public.is_inbound_agent_run_claim_current_v1(
  p_account_id uuid,p_run_id uuid,p_worker_id text,p_attempt integer
) RETURNS boolean LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $fn$
  SELECT EXISTS (SELECT 1 FROM public.ai_agent_runs r
    WHERE r.account_id=p_account_id AND r.id=p_run_id AND r.run_mode='inbound'
      AND r.status='claimed' AND r.claimed_by=p_worker_id AND r.attempt_count=p_attempt
      AND r.lease_expires_at>pg_catalog.clock_timestamp());
$fn$;

CREATE FUNCTION public.finish_inbound_agent_run_v1(
  p_account_id uuid,p_run_id uuid,p_worker_id text,p_attempt integer,
  p_outcome text,p_error_code text,p_message_id uuid,p_input_tokens integer,p_output_tokens integer
) RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $fn$
DECLARE v_status text;
BEGIN
  IF p_account_id IS NULL OR p_run_id IS NULL OR p_worker_id IS NULL
     OR p_attempt IS NULL OR p_attempt NOT BETWEEN 1 AND 10
     OR p_outcome IS NULL OR p_outcome NOT IN ('succeeded','failed','handoff_requested')
     OR (p_outcome='succeeded' AND (p_message_id IS NULL OR p_input_tokens IS NULL
           OR p_output_tokens IS NULL OR p_input_tokens<0 OR p_output_tokens<0 OR p_error_code IS NOT NULL))
     OR (p_outcome<>'succeeded' AND (p_message_id IS NOT NULL OR p_input_tokens IS NOT NULL OR p_output_tokens IS NOT NULL)) THEN
    RAISE EXCEPTION 'invalid_inbound_settlement' USING ERRCODE='22023';
  END IF;
  -- Check the exact generation in the mutating statement, not a prior read.
  UPDATE public.ai_agent_runs r SET
    status=CASE WHEN p_outcome='succeeded' THEN 'succeeded' ELSE 'failed' END,
    completed_at=pg_catalog.clock_timestamp(),
    error_code=CASE WHEN p_outcome='succeeded' THEN NULL ELSE COALESCE(p_error_code,p_outcome) END,
    outbound_message_id=CASE WHEN p_outcome='succeeded' THEN p_message_id ELSE r.outbound_message_id END,
    input_tokens=CASE WHEN p_outcome='succeeded' THEN p_input_tokens ELSE r.input_tokens END,
    output_tokens=CASE WHEN p_outcome='succeeded' THEN p_output_tokens ELSE r.output_tokens END,
    claimed_by=NULL,lease_expires_at=NULL
  WHERE r.account_id=p_account_id AND r.id=p_run_id AND r.run_mode='inbound'
    AND r.status='claimed' AND r.claimed_by=p_worker_id AND r.attempt_count=p_attempt
    AND r.lease_expires_at>pg_catalog.clock_timestamp()
    AND (p_outcome<>'succeeded' OR EXISTS (SELECT 1 FROM public.messages m
      WHERE m.id=p_message_id AND m.conversation_id=r.conversation_id))
  RETURNING r.status INTO v_status;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM public.append_agent_run_event(p_account_id,p_run_id,v_status,'service','agent-loop',
    pg_catalog.jsonb_build_object('outcome',p_outcome,'error_code',p_error_code,'attempt',p_attempt));
  RETURN true;
END
$fn$;
REVOKE ALL ON FUNCTION public.claim_inbound_agent_run_v1(uuid,uuid,text,integer) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.is_inbound_agent_run_claim_current_v1(uuid,uuid,text,integer) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.finish_inbound_agent_run_v1(uuid,uuid,text,integer,text,text,uuid,integer,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.claim_inbound_agent_run_v1(uuid,uuid,text,integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.is_inbound_agent_run_claim_current_v1(uuid,uuid,text,integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.finish_inbound_agent_run_v1(uuid,uuid,text,integer,text,text,uuid,integer,integer) TO service_role;
