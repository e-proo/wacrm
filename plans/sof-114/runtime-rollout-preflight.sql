-- SOF-114A rollout observation only. Execute against the explicitly selected
-- TEST project pqirsnfupofhulmewakq; this query cannot authenticate a project.
-- Single statement, no data/DDL/worker/provider changes; no identifiers or payloads.
-- A passing snapshot is NOT authorization or proof that processes are stopped.
WITH policies AS (
  SELECT count(*) AS accounts, count(p.account_id) AS policies,
    count(*) FILTER (WHERE p.account_id IS NULL) AS missing_policies,
    count(*) FILTER (WHERE p.task_worker_enabled IS DISTINCT FROM false) AS worker_not_paused,
    count(*) FILTER (WHERE p.outbound_task_delivery_enabled IS DISTINCT FROM false) AS outbound_not_disabled
  FROM public.accounts a LEFT JOIN public.ai_runtime_policies p ON p.account_id=a.id
), work AS (
  SELECT 'runs' AS surface, status, count(*) AS rows,
    count(*) FILTER (WHERE claimed_by IS NOT NULL AND lease_expires_at>now()) AS active_leases
  FROM public.ai_agent_runs GROUP BY status
  UNION ALL SELECT 'tasks',status,count(*),count(*) FILTER (WHERE claimed_by IS NOT NULL AND lease_expires_at>now())
  FROM public.ai_agent_tasks GROUP BY status
  UNION ALL SELECT 'outbound',status,count(*),count(*) FILTER (WHERE claimed_by IS NOT NULL AND lease_expires_at>now())
  FROM public.ai_agent_task_outbound_messages GROUP BY status
  UNION ALL SELECT 'trigger_firings',status,count(*),count(*) FILTER (WHERE claimed_by IS NOT NULL AND lease_expires_at>now())
  FROM public.ai_agent_task_trigger_firings GROUP BY status
), blockers AS (
  SELECT
    coalesce(sum(active_leases),0) AS active_leases,
    coalesce(sum(rows) FILTER (WHERE surface='runs' AND status NOT IN ('succeeded','failed','cancelled')),0) AS unsettled_runs,
    coalesce(sum(rows) FILTER (WHERE surface='tasks' AND status NOT IN ('completed','partially_completed','cancelled','failed')),0) AS unsettled_tasks,
    coalesce(sum(rows) FILTER (WHERE surface='outbound' AND status NOT IN ('sent','failed','cancelled')),0) AS unsettled_outbound,
    coalesce(sum(rows) FILTER (WHERE surface='trigger_firings' AND status NOT IN ('completed','failed','cancelled','skipped')),0) AS unsettled_firings
  FROM work
), stale AS (
  SELECT count(*) FILTER (WHERE task_id IS NULL) AS non_task_backed,
    count(*) FILTER (WHERE task_id IS NOT NULL) AS task_backed
  FROM public.ai_agent_runs WHERE status='claimed' AND (lease_expires_at IS NULL OR lease_expires_at<=now())
), ledger AS (
  SELECT version,name FROM supabase_migrations.schema_migrations ORDER BY version DESC LIMIT 8
), control_surfaces(name) AS (
  VALUES ('ai_runtime_policies'),('ai_agent_tasks'),('ai_agent_runs'),
    ('ai_agent_task_targets'),('ai_outreach_contact_controls')
), control_roles(role_name) AS (
  VALUES ('anon'),('authenticated'),('service_role')
), control_acl AS (
  SELECT s.name,r.role_name,c.oid IS NOT NULL AS present,c.relrowsecurity AS rls,
    has_table_privilege(r.role_name,c.oid,'SELECT') AS can_select,
    has_any_column_privilege(r.role_name,c.oid,'INSERT') AS can_insert,
    has_any_column_privilege(r.role_name,c.oid,'UPDATE') AS can_update,
    has_table_privilege(r.role_name,c.oid,'DELETE') AS can_delete,
    has_table_privilege(r.role_name,c.oid,'TRUNCATE') AS can_truncate
  FROM control_surfaces s CROSS JOIN control_roles r
  LEFT JOIN pg_class c ON c.oid=to_regclass('public.'||s.name)
), release_rpc_specs(name,signature) AS (
  VALUES ('runtime_settings','public.update_account_runtime_settings_v1(uuid,uuid,jsonb,boolean)'),
    ('outreach_suppression','public.record_agent_outreach_suppression_v1(uuid,uuid,uuid,uuid,text,timestamptz)')
), release_rpcs AS (
  SELECT s.name,p.oid IS NOT NULL AS present,
    has_function_privilege('anon',p.oid,'EXECUTE') AS anon_exec,
    has_function_privilege('authenticated',p.oid,'EXECUTE') AS authenticated_exec,
    has_function_privilege('service_role',p.oid,'EXECUTE') AS service_exec
  FROM release_rpc_specs s LEFT JOIN pg_proc p ON p.oid=to_regprocedure(s.signature)
), runtime_functions AS (
  SELECT n.nspname AS schema,p.proname AS function,pg_get_function_identity_arguments(p.oid) AS args,
    has_function_privilege('authenticated',p.oid,'EXECUTE') AS authenticated_exec,
    has_function_privilege('anon',p.oid,'EXECUTE') AS anon_exec
  FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname IN ('public','wacrm_internal') AND p.prosrc ILIKE '%ai_runtime_policies%'
)
SELECT jsonb_build_object(
  'observed_at',now(),
  'policies',(SELECT to_jsonb(p) FROM policies p),
  'work',(SELECT coalesce(jsonb_agg(to_jsonb(w) ORDER BY surface,status),'[]'::jsonb) FROM work w),
  'blockers',(SELECT to_jsonb(b) FROM blockers b),
  'expired_or_missing_claim_leases',(SELECT to_jsonb(s) FROM stale s),
  'ledger_tail',(SELECT coalesce(jsonb_agg(to_jsonb(l) ORDER BY version DESC),'[]'::jsonb) FROM ledger l),
  'runtime_policy_browser_write',jsonb_build_object(
    'insert',has_any_column_privilege('authenticated','public.ai_runtime_policies','INSERT'),
    'update',has_any_column_privilege('authenticated','public.ai_runtime_policies','UPDATE'),
    'delete',has_table_privilege('authenticated','public.ai_runtime_policies','DELETE')),
  'runtime_policy_rpc_present',to_regprocedure('public.update_account_runtime_settings_v1(uuid,uuid,jsonb,boolean)') IS NOT NULL,
  -- Catalog privileges are not proof of Data API exposure or a successful write.
  -- TRUNCATE is not subject to row-level policies; report even with RLS enabled.
  'control_surface_acl',(SELECT jsonb_agg(to_jsonb(a) ORDER BY name,role_name) FROM control_acl a),
  'paired_release_rpcs',(SELECT jsonb_agg(to_jsonb(r) ORDER BY name) FROM release_rpcs r),
  'suppression_receipts_present',to_regclass('wacrm_internal.outreach_suppression_receipts') IS NOT NULL,
  'ledger_count',(SELECT count(*) FROM supabase_migrations.schema_migrations),
  'runtime_reference_functions',(SELECT coalesce(jsonb_agg(to_jsonb(f) ORDER BY schema,function,args),'[]'::jsonb) FROM runtime_functions f),
  'conservative_quiescence_snapshot_pass',(
    SELECT p.accounts>0 AND p.missing_policies=0 AND p.worker_not_paused=0
      AND p.outbound_not_disabled=0 AND b.active_leases=0 AND b.unsettled_runs=0
      AND b.unsettled_tasks=0 AND b.unsettled_outbound=0 AND b.unsettled_firings=0
    FROM policies p CROSS JOIN blockers b
  )
) AS rollout_observation;
