-- REVIEW-ONLY candidate, NOT a numbered migration. Never execute on hosted TEST.
-- Generate a new additive migration with the pinned Supabase CLI after review.
-- First slice: runtime settings/control boundary. Other tables are NOT changed.
CREATE FUNCTION public.update_account_runtime_settings_v1(
  p_account_id uuid, p_actor_id uuid, p_patch jsonb,
  p_initial_multi_agent_enabled boolean
) RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $fn$
DECLARE
  v_key text;
  v_value jsonb;
  v_number numeric;
BEGIN
  IF p_account_id IS NULL OR p_actor_id IS NULL OR p_patch IS NULL
     OR pg_catalog.jsonb_typeof(p_patch) IS DISTINCT FROM 'object'
     OR p_initial_multi_agent_enabled IS NULL THEN
    RAISE EXCEPTION 'invalid_runtime_settings' USING ERRCODE = '22023';
  END IF;

  -- Mirror the existing account-role source; lock membership against a concurrent role change.
  PERFORM 1 FROM public.profiles p
    WHERE p.user_id = p_actor_id AND p.account_id = p_account_id
      AND p.account_role IN ('owner','admin') FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501'; END IF;

  FOR v_key, v_value IN SELECT key, value FROM pg_catalog.jsonb_each(p_patch) LOOP
    IF v_key IN ('multi_agent_enabled','admin_plane_enabled','native_tools_enabled',
       'proposal_tools_enabled','recovery_worker_enabled','kill_switch') THEN
      IF pg_catalog.jsonb_typeof(v_value) <> 'boolean' THEN
        RAISE EXCEPTION 'invalid_runtime_boolean' USING ERRCODE = '22023';
      END IF;
    ELSIF v_key IN ('max_runs_per_minute','daily_input_token_budget','daily_output_token_budget') THEN
      IF v_value = 'null'::jsonb AND v_key <> 'max_runs_per_minute' THEN CONTINUE; END IF;
      IF pg_catalog.jsonb_typeof(v_value) <> 'number' THEN
        RAISE EXCEPTION 'invalid_runtime_number' USING ERRCODE = '22023';
      END IF;
      v_number := (v_value #>> '{}')::numeric;
      IF v_number <> pg_catalog.trunc(v_number) OR v_number < 0 OR v_number > 9007199254740991
         OR (v_key = 'max_runs_per_minute' AND (v_number < 1 OR v_number > 1000)) THEN
        RAISE EXCEPTION 'invalid_runtime_number_range' USING ERRCODE = '22023';
      END IF;
    ELSE
      RAISE EXCEPTION 'unsupported_runtime_field' USING ERRCODE = '22023';
    END IF;
  END LOOP;

  -- New rows must not implicitly enable task execution. Existing rows keep their
  -- current execution controls. This initial-row policy is a REVIEW decision.
  INSERT INTO public.ai_runtime_policies(account_id,multi_agent_enabled,task_worker_enabled,
    outbound_task_delivery_enabled,updated_by,updated_at)
  VALUES(p_account_id,p_initial_multi_agent_enabled,false,false,p_actor_id,pg_catalog.now())
  ON CONFLICT(account_id) DO NOTHING;
  IF FOUND THEN
    INSERT INTO public.ai_agent_task_worker_control_events(account_id,enabled,changed_by)
    VALUES(p_account_id,false,p_actor_id);
  END IF;

  -- UPDATE evaluates against the current row under its lock; no read/merge/upsert race.
  UPDATE public.ai_runtime_policies AS p SET
    multi_agent_enabled = COALESCE((p_patch->>'multi_agent_enabled')::boolean,p.multi_agent_enabled),
    admin_plane_enabled = COALESCE((p_patch->>'admin_plane_enabled')::boolean,p.admin_plane_enabled),
    native_tools_enabled = COALESCE((p_patch->>'native_tools_enabled')::boolean,p.native_tools_enabled),
    proposal_tools_enabled = COALESCE((p_patch->>'proposal_tools_enabled')::boolean,p.proposal_tools_enabled),
    recovery_worker_enabled = COALESCE((p_patch->>'recovery_worker_enabled')::boolean,p.recovery_worker_enabled),
    kill_switch = COALESCE((p_patch->>'kill_switch')::boolean,p.kill_switch),
    max_runs_per_minute = COALESCE((p_patch->>'max_runs_per_minute')::numeric::integer,p.max_runs_per_minute),
    daily_input_token_budget = CASE WHEN p_patch ? 'daily_input_token_budget'
      THEN (p_patch->>'daily_input_token_budget')::numeric::bigint ELSE p.daily_input_token_budget END,
    daily_output_token_budget = CASE WHEN p_patch ? 'daily_output_token_budget'
      THEN (p_patch->>'daily_output_token_budget')::numeric::bigint ELSE p.daily_output_token_budget END,
    updated_by = p_actor_id, updated_at = pg_catalog.now()
  WHERE p.account_id = p_account_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'runtime_policy_missing'; END IF;
  RETURN true;
END
$fn$;
REVOKE ALL ON FUNCTION public.update_account_runtime_settings_v1(uuid,uuid,jsonb,boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.update_account_runtime_settings_v1(uuid,uuid,jsonb,boolean)
  TO service_role;

-- SECURITY INVOKER membership lock requires SELECT on the predicate columns
-- and UPDATE on at least one column (PostgreSQL SELECT locking-clause ACL).
-- Hosted TEST already grants service_role table SELECT/UPDATE on profiles;
-- clean replay does not. Grant the minimum required in the candidate, never
-- UPDATE on account_role/account_id, never a new browser privilege.
GRANT SELECT (user_id, account_id, account_role) ON TABLE public.profiles TO service_role;
GRANT UPDATE (full_name) ON TABLE public.profiles TO service_role;

-- Explicit read contract: clean replay and long-lived TEST have different default grants.
-- RLS remains unchanged (account admin/owner only). No anonymous read grant.
GRANT SELECT ON TABLE public.ai_runtime_policies TO authenticated;
-- Required by the existing server readers and the SECURITY INVOKER settings RPC.
GRANT SELECT, INSERT, UPDATE ON TABLE public.ai_runtime_policies TO service_role;

-- Deliberately restrict only this table's mutation path. Keep existing RLS.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.ai_runtime_policies FROM PUBLIC, anon, authenticated;
-- Table-level REVOKE does not revoke explicit column-level ACLs; remove those too.
DO $acl$
DECLARE v_col record;
BEGIN
  FOR v_col IN SELECT a.attname FROM pg_catalog.pg_attribute a
    WHERE a.attrelid = 'public.ai_runtime_policies'::regclass AND a.attnum > 0 AND NOT a.attisdropped
  LOOP
    EXECUTE pg_catalog.format('REVOKE INSERT (%I), UPDATE (%I) ON TABLE public.ai_runtime_policies FROM PUBLIC, anon, authenticated',v_col.attname,v_col.attname);
  END LOOP;
END
$acl$;
-- Existing service-role audited STOP RPC remains unchanged. No policy activation,
-- change to existing data, or modification to migrations 204/245/246/247/248.
