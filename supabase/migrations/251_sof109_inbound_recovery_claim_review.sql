-- REFERENCE SNAPSHOT ONLY — NOT A SUPABASE CLI MIGRATION.
-- Supabase CLI migration history uses 14-digit timestamp prefixes. This
-- numeric file is retained for review/reference only; it is not applied by
-- `supabase db reset` or `supabase db push`. Do not infer TEST/Production
-- application from this file; use the timestamped ledger migrations instead.

-- REVIEW ONLY, not an active migration. Requires SOF-104 migration 248 and
-- matching worker/sweep review. No existing row mutations or new permissions.
-- SOF-104: serialize outbound Agent Run claims with the durable account pause.
-- The worker's earlier policy read is advisory; this row lock is the atomic fence.
-- A claim that wins the policy-row lock is already in flight before a later pause.
CREATE OR REPLACE FUNCTION public.claim_agent_run(
  p_run_id uuid,
  p_claimed_by text,
  p_lease_secs integer DEFAULT 60
) RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_status text;
  v_account_id uuid;
  v_task_id uuid;
  v_worker_enabled boolean;
BEGIN
  SELECT r.account_id, r.task_id
    INTO v_account_id, v_task_id
  FROM public.ai_agent_runs AS r
  WHERE r.id = p_run_id;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  -- Match the lock taken by set_agent_task_worker_enabled(). This makes STOP
  -- and a new Task Run claim linearizable for task-backed outbound runs.
  -- Legacy/non-task Agent Runs retain their previous claim behavior.
  IF v_task_id IS NOT NULL THEN
    SELECT policy.task_worker_enabled
      INTO v_worker_enabled
    FROM public.ai_runtime_policies AS policy
    WHERE policy.account_id = v_account_id
    FOR UPDATE;

    IF FOUND AND v_worker_enabled IS FALSE THEN
      RETURN NULL;
    END IF;
  END IF;

  UPDATE public.ai_agent_runs
     SET status = 'claimed',
         claimed_by = p_claimed_by,
         attempt_count = attempt_count + 1,
         lease_expires_at = pg_catalog.now()
           + pg_catalog.make_interval(secs => p_lease_secs),
         available_at = pg_catalog.now()
   WHERE id = p_run_id
     AND account_id = v_account_id
     AND status IN ('queued', 'claimed')
     -- Legacy inbound attempts cannot prove absence of external effects.
     -- Enforce the first-claim-only rule in the same atomic UPDATE, including
     -- previously requeued attempts. Task-backed claims keep their contract.
     AND (run_mode <> 'inbound' OR task_id IS NOT NULL
          OR (status = 'queued' AND attempt_count = 0))
     AND (lease_expires_at IS NULL OR lease_expires_at < pg_catalog.now())
  RETURNING status INTO v_status;

  IF v_status IS NOT NULL THEN
    PERFORM public.append_agent_run_event(
      v_account_id,
      p_run_id,
      'claimed',
      'service',
      p_claimed_by,
      pg_catalog.jsonb_build_object('lease_secs', p_lease_secs)
    );
  END IF;

  RETURN v_status;
END
$function$;

REVOKE ALL ON FUNCTION public.claim_agent_run(uuid, text, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_agent_run(uuid, text, integer)
  TO service_role;
