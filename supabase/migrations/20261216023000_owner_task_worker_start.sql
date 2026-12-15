-- TEST account owner approval for future Agent Task claims, not for outbound delivery.
-- The server admits registered TEST deployments only. This service-only RPC independently
-- verifies account ownership and refuses to release any unsettled or copied work.
CREATE OR REPLACE FUNCTION public.enable_reviewed_test_agent_task_worker(
  p_account_id uuid, p_actor_user_id uuid
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $fn$
DECLARE
  v_policy public.ai_runtime_policies%ROWTYPE;
BEGIN
  IF p_account_id IS NULL OR p_actor_user_id IS NULL THEN
    RETURN jsonb_build_object('updated', false, 'reason', 'WORKER_OWNER_REQUIRED');
  END IF;

  -- Verify tenant binding in the database as well as in the server route.
  -- Holding the membership row prevents a concurrent demotion mid-approval.
  PERFORM 1 FROM public.profiles AS p
    WHERE p.account_id = p_account_id AND p.user_id = p_actor_user_id
      AND p.account_role::text = 'owner'
    FOR SHARE OF p;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('updated', false, 'reason', 'WORKER_OWNER_REQUIRED');
  END IF;

  -- Same per-account cutover lock as the existing outbound-control RPC.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_account_id::text || ':agent-task-cutover', 6518));
  SELECT * INTO v_policy
    FROM public.ai_runtime_policies WHERE account_id = p_account_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('updated', false, 'reason', 'WORKER_RUNTIME_POLICY_MISSING');
  END IF;
  IF v_policy.kill_switch IS DISTINCT FROM false THEN
    RETURN jsonb_build_object('updated', false, 'reason', 'WORKER_EMERGENCY_STOP_ACTIVE');
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.ai_agent_tasks
    WHERE account_id = p_account_id
      AND status IN ('validating', 'scheduled', 'queued', 'running', 'paused')
  ) OR EXISTS (
    SELECT 1 FROM public.ai_agent_runs
    WHERE account_id = p_account_id AND task_id IS NOT NULL
      AND status IN ('queued', 'claimed', 'running')
  ) THEN
    RETURN jsonb_build_object('updated', false, 'reason', 'WORKER_EXISTING_TASKS');
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.ai_agent_task_triggers
    WHERE account_id = p_account_id AND status = 'enabled'
  ) OR EXISTS (
    SELECT 1 FROM public.ai_agent_task_trigger_firings
    WHERE account_id = p_account_id AND status IN ('pending', 'claimed', 'failed')
  ) THEN
    RETURN jsonb_build_object('updated', false, 'reason', 'WORKER_EXISTING_SCHEDULES');
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.ai_agent_task_outbound_messages
    WHERE account_id = p_account_id AND status IN ('reserved', 'sending', 'requires_reconciliation')
  ) THEN
    RETURN jsonb_build_object('updated', false, 'reason', 'WORKER_EXISTING_OUTBOUND');
  END IF;

  IF v_policy.task_worker_enabled IS TRUE THEN
    RETURN jsonb_build_object('updated', true, 'enabled', true, 'changed', false);
  END IF;

  -- Preserve the existing audit path. Do not enable outbound delivery, alter
  -- approved schedules, replay work, or change the process/timer settings.
  RETURN public.set_agent_task_worker_enabled(p_account_id, p_actor_user_id, true);
END
$fn$;

REVOKE ALL ON FUNCTION public.enable_reviewed_test_agent_task_worker(uuid, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enable_reviewed_test_agent_task_worker(uuid, uuid)
  TO service_role;
