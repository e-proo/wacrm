-- Recovery-only catalog verification: A/B/D/C intentionally absent.
DO $verify$
DECLARE f text; p oid;
BEGIN
  IF to_regprocedure('public.update_account_runtime_settings_v1(uuid,uuid,jsonb,boolean)') IS NOT NULL OR to_regclass('wacrm_internal.outreach_suppression_receipts') IS NOT NULL THEN
    RAISE EXCEPTION 'Unexpected SOF-114 candidate in recovery-only rehearsal';
  END IF;
  FOREACH f IN ARRAY ARRAY[
    'public.claim_agent_run(uuid,text,integer)',
    'public.recover_expired_agent_run_v1(uuid,uuid,integer,text,timestamptz,timestamptz)',
    'public.claim_inbound_agent_run_v1(uuid,uuid,text,integer)',
    'public.is_inbound_agent_run_claim_current_v1(uuid,uuid,text,integer)',
    'public.finish_inbound_agent_run_v1(uuid,uuid,text,integer,text,text,uuid,integer,integer)',
    'public.reserve_agent_run_budget_fenced_v1(uuid,uuid,text,integer,text,integer,integer)',
    'public.release_agent_run_budget_fenced_v1(uuid,uuid,text,integer,text)',
    'public.record_agent_task_target_outcome_fenced_v1(uuid,uuid,text,integer,text,text)',
    'public.complete_agent_task_reply_turn_fenced_v1(uuid,uuid,text,integer,uuid)',
    'public.claim_outbound_agent_run_v1(uuid,uuid,text,integer)',
    'public.is_outbound_agent_run_claim_current_v1(uuid,uuid,text,integer)',
    'public.reserve_outbound_agent_run_fenced_v1(uuid,uuid,text,integer,text,text,integer,text,text,text,text,jsonb,integer,integer,integer,boolean,text,uuid,uuid,uuid,bytea)',
    'public.fail_agent_task_outbound_run_fenced_v1(uuid,uuid,text,integer,text,integer)'
  ] LOOP
    p:=to_regprocedure(f);
    IF p IS NULL THEN RAISE EXCEPTION 'Missing RPC: %',f; END IF;
    IF has_function_privilege('anon',p,'EXECUTE') OR has_function_privilege('authenticated',p,'EXECUTE')
       OR NOT has_function_privilege('service_role',p,'EXECUTE') THEN RAISE EXCEPTION 'RPC ACL mismatch: %',f; END IF;
    IF f NOT LIKE 'public.claim_agent_run(%' AND (SELECT prosecdef FROM pg_proc WHERE oid=p) THEN
      RAISE EXCEPTION 'Unexpected SECURITY DEFINER: %',f;
    END IF;
  END LOOP;
END
$verify$;
WITH signatures(f) AS (SELECT unnest(ARRAY[
    'public.claim_agent_run(uuid,text,integer)',
    'public.recover_expired_agent_run_v1(uuid,uuid,integer,text,timestamptz,timestamptz)',
    'public.claim_inbound_agent_run_v1(uuid,uuid,text,integer)',
    'public.is_inbound_agent_run_claim_current_v1(uuid,uuid,text,integer)',
    'public.finish_inbound_agent_run_v1(uuid,uuid,text,integer,text,text,uuid,integer,integer)',
    'public.reserve_agent_run_budget_fenced_v1(uuid,uuid,text,integer,text,integer,integer)',
    'public.release_agent_run_budget_fenced_v1(uuid,uuid,text,integer,text)',
    'public.record_agent_task_target_outcome_fenced_v1(uuid,uuid,text,integer,text,text)',
    'public.complete_agent_task_reply_turn_fenced_v1(uuid,uuid,text,integer,uuid)',
    'public.claim_outbound_agent_run_v1(uuid,uuid,text,integer)',
    'public.is_outbound_agent_run_claim_current_v1(uuid,uuid,text,integer)',
    'public.reserve_outbound_agent_run_fenced_v1(uuid,uuid,text,integer,text,text,integer,text,text,text,text,jsonb,integer,integer,integer,boolean,text,uuid,uuid,uuid,bytea)',
    'public.fail_agent_task_outbound_run_fenced_v1(uuid,uuid,text,integer,text,integer)'
])), fingerprints AS (
  SELECT s.f,md5(pg_get_functiondef(p.oid)) AS definition_hash,
    p.prosecdef,p.proconfig,
    has_function_privilege('service_role',p.oid,'EXECUTE') AS service_exec,
    has_function_privilege('authenticated',p.oid,'EXECUTE') AS browser_exec,
    has_function_privilege('anon',p.oid,'EXECUTE') AS anon_exec
  FROM signatures s JOIN pg_proc p ON p.oid=to_regprocedure(s.f)
)
SELECT md5(jsonb_agg(to_jsonb(f) ORDER BY f.f)::text) FROM fingerprints f;
