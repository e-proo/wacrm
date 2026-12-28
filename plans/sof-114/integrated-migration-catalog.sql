-- Disposable catalog assertions only; never output row contents.
-- Default remains the complete A/B/D/C contract. Only the independent
-- disposable rehearsal supplies abd_only; C must then be completely absent.
\if :{?abd_only}
SET wacrm.sof114_rehearsal_scope = 'abd';
\else
SET wacrm.sof114_rehearsal_scope = 'full';
\endif
\if :{?recovery_fingerprint_only}
SET wacrm.sof114_fingerprint_scope = 'recovery';
\else
SET wacrm.sof114_fingerprint_scope = 'all';
\endif
DO $verify$
DECLARE t text; r text; f text; p oid;
  abd_only boolean := current_setting('wacrm.sof114_rehearsal_scope') = 'abd';
BEGIN
  FOREACH t IN ARRAY ARRAY['ai_runtime_policies','ai_agent_tasks','ai_agent_runs','ai_agent_task_targets','ai_outreach_contact_controls'] LOOP
    IF abd_only AND t='ai_outreach_contact_controls' THEN CONTINUE; END IF;
    IF NOT has_table_privilege('authenticated','public.'||t,'SELECT')
       OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid=('public.'||t)::regclass)
       OR NOT has_table_privilege('service_role','public.'||t,'SELECT')
       OR NOT has_table_privilege('service_role','public.'||t,'INSERT')
       OR NOT has_table_privilege('service_role','public.'||t,'UPDATE') THEN
      RAISE EXCEPTION 'Read/RLS/service privilege mismatch: %',t;
    END IF;
    FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
      IF has_any_column_privilege(r,'public.'||t,'INSERT')
         OR has_any_column_privilege(r,'public.'||t,'UPDATE')
         OR has_table_privilege(r,'public.'||t,'DELETE')
         OR has_table_privilege(r,'public.'||t,'TRUNCATE') THEN
        RAISE EXCEPTION 'Browser mutation privilege: % %',r,t;
      END IF;
    END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'public.update_account_runtime_settings_v1(uuid,uuid,jsonb,boolean)',
    'public.record_agent_outreach_suppression_v1(uuid,uuid,uuid,uuid,text,timestamptz)',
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
    IF abd_only AND f LIKE 'public.record_agent_outreach_suppression_v1(%' THEN
      IF p IS NOT NULL THEN RAISE EXCEPTION 'Unexpected C RPC in A/B/D rehearsal'; END IF;
      CONTINUE;
    END IF;
    IF p IS NULL THEN RAISE EXCEPTION 'Missing RPC: %',f; END IF;
    IF has_function_privilege('anon',p,'EXECUTE') OR has_function_privilege('authenticated',p,'EXECUTE')
       OR NOT has_function_privilege('service_role',p,'EXECUTE') THEN RAISE EXCEPTION 'RPC ACL mismatch: %',f; END IF;
    IF f NOT LIKE 'public.claim_agent_run(%' AND (SELECT prosecdef FROM pg_proc WHERE oid=p) THEN
      RAISE EXCEPTION 'Unexpected SECURITY DEFINER: %',f;
    END IF;
  END LOOP;
  IF abd_only THEN
    IF to_regclass('wacrm_internal.outreach_suppression_receipts') IS NOT NULL THEN
      RAISE EXCEPTION 'Unexpected C receipts in A/B/D rehearsal';
    END IF;
  ELSE
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='wacrm_internal.outreach_suppression_receipts'::regclass)
     OR NOT has_table_privilege('service_role','wacrm_internal.outreach_suppression_receipts','SELECT')
     OR NOT has_table_privilege('service_role','wacrm_internal.outreach_suppression_receipts','INSERT')
     OR has_table_privilege('service_role','wacrm_internal.outreach_suppression_receipts','UPDATE')
     OR has_table_privilege('service_role','wacrm_internal.outreach_suppression_receipts','DELETE')
     OR has_any_column_privilege('authenticated','wacrm_internal.outreach_suppression_receipts','SELECT')
     OR has_any_column_privilege('anon','wacrm_internal.outreach_suppression_receipts','SELECT') THEN
    RAISE EXCEPTION 'Private suppression receipt ACL mismatch';
  END IF;
  END IF;
END
$verify$;
-- Compare exact function definitions and normalized effective ACLs across paths.
WITH signatures(f) AS (SELECT unnest(ARRAY[
    'public.update_account_runtime_settings_v1(uuid,uuid,jsonb,boolean)',
    'public.record_agent_outreach_suppression_v1(uuid,uuid,uuid,uuid,text,timestamptz)',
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
  WHERE current_setting('wacrm.sof114_fingerprint_scope') <> 'recovery'
    OR (s.f NOT LIKE 'public.update_account_runtime_settings_v1(%'
        AND s.f NOT LIKE 'public.record_agent_outreach_suppression_v1(%')
)
SELECT md5(jsonb_agg(to_jsonb(f) ORDER BY f.f)::text) FROM fingerprints f;
