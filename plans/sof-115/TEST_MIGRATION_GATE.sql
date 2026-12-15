-- SOF-110/SOF-115: read-only TEST migration gate.
-- Choose project wacrm test (pqirsnfupofhulmewakq) outside SQL.
-- This SQL cannot prove project identity, backup/restore, worker shutdown, or authorization.
BEGIN READ ONLY;
WITH wanted(name, signature) AS (
  VALUES
   ('runtime_settings','public.update_account_runtime_settings_v1(uuid,uuid,jsonb,boolean)'),
   ('record_suppression','public.record_agent_outreach_suppression_v1(uuid,uuid,uuid,uuid,text,timestamptz)'),
   ('inspect_scoped_release','public.inspect_whatsapp_outreach_release_v1(uuid,uuid,uuid)'),
   ('record_scoped_release','public.release_whatsapp_outreach_v1(uuid,uuid,uuid,uuid,uuid)'),
   ('task_reservation','public.reserve_sof115_agent_task_text_fenced_v1(uuid,uuid,text,integer,text,text,integer,text,text,text,text,jsonb,integer,integer,integer,boolean,text,uuid,uuid,uuid,bytea)'),
   ('task_claim','public.claim_sof115_agent_task_text_v1(uuid,text,integer,boolean,uuid,uuid,bytea)'),
   ('task_final_veto','public.begin_sof115_normal_agent_task_text_dispatch_v1(uuid,uuid,uuid,text,uuid,uuid,uuid,uuid,uuid,bytea)'),
   ('task_bound_delivery_check','public.check_sof115_bound_task_text_dispatch_v1(uuid,uuid,uuid,text,uuid,uuid,uuid,text)')
), functions AS (
 SELECT name, p.oid IS NOT NULL AS present,
   coalesce(has_function_privilege('service_role',p.oid,'EXECUTE'),false) AS service_exec,
   coalesce(has_function_privilege('anon',p.oid,'EXECUTE'),false) AS anon_exec,
   coalesce(has_function_privilege('authenticated',p.oid,'EXECUTE'),false) AS browser_exec
 FROM wanted LEFT JOIN pg_proc p ON p.oid=to_regprocedure(wanted.signature)
), tables AS (
 SELECT name,to_regclass('wacrm_internal.'||name) IS NOT NULL AS present
 FROM (VALUES ('sof115_verified_outreach_inbound'),('sof115_task_origin'),('sof115_firing_origin'),('sof115_release_receipts')) AS a(name)
), queue AS (
 SELECT
   (SELECT count(*) FROM public.ai_agent_runs WHERE lease_expires_at>now() AND claimed_by IS NOT NULL) AS active_run_leases,
   (SELECT count(*) FROM public.ai_agent_runs WHERE status='claimed' AND (lease_expires_at IS NULL OR lease_expires_at<=now())) AS held_runs,
   (SELECT count(*) FROM public.ai_agent_task_outbound_messages WHERE status IN ('reserved','sending','requires_reconciliation')) AS unsettled_outbound,
   (SELECT count(*) FROM public.accounts a LEFT JOIN public.ai_runtime_policies p ON p.account_id=a.id
      WHERE p.task_worker_enabled IS DISTINCT FROM false OR p.outbound_task_delivery_enabled IS DISTINCT FROM false) AS account_controls_not_confirmed_off
)
SELECT jsonb_build_object(
 'checked_at_utc',pg_catalog.timezone('UTC',now()),
 'ledger_count',(SELECT count(*) FROM supabase_migrations.schema_migrations),
 'ledger_tail',(SELECT max(version) FROM supabase_migrations.schema_migrations),
 'functions',(SELECT jsonb_object_agg(name,jsonb_build_object('present',present,'service_exec',service_exec,'anon_exec',anon_exec,'browser_exec',browser_exec)) FROM functions),
 'tables',(SELECT jsonb_object_agg(name,present) FROM tables),
 'runtime_snapshot',(SELECT to_jsonb(queue) FROM queue),
 'catalog_ready_only',(SELECT bool_and(present AND service_exec AND NOT anon_exec AND NOT browser_exec) FROM functions)
   AND (SELECT bool_and(present) FROM tables),
 'hosted_acceptance',false
) AS migration_gate;
ROLLBACK;
