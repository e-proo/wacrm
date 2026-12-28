-- SOF-114A rollout observation only. Execute against the explicitly selected
-- TEST project pqirsnfupofhulmewakq; this query cannot authenticate a project.
-- Single statement, no data/DDL/worker/provider changes; no customer identifiers or payloads.
-- Cutover fields hash eight TEST tables and ledger records; maintenance only, not a polling endpoint.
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
), abd_names(name) AS (
  VALUES ('256_sof114_runtime_settings_review'),('257_sof114_task_run_control_review'),('258_sof114_task_target_control_review')
), maintenance_names(name) AS (
  VALUES ('247_sof103_w07_dispatch_and_preclaim_finalizer'),('248_sof104_atomic_worker_pause_claim_fence'),('249_sof109_openwa_intake_recovery_prefilter'),('250_sof109_inbox_filtered_directory_reuse'),('251_sof109_inbound_recovery_claim_review'),('252_sof109_atomic_recovery_review'),('253_sof109_inbound_execution_fencing_review'),('254_sof109_task_budget_fencing_review'),('255_sof109_outbound_run_fencing_review')
), cutover_ledger AS (
  SELECT
    md5(coalesce(string_agg(md5(to_jsonb(m)::text),'' ORDER BY m.version COLLATE "C")
      FILTER (WHERE NOT EXISTS(SELECT 1 FROM abd_names a WHERE a.name=m.name)),'')) AS base_md5,
    coalesce(jsonb_agg(jsonb_build_object('version',m.version,'name',m.name) ORDER BY m.version COLLATE "C")
      FILTER (WHERE EXISTS(SELECT 1 FROM abd_names a WHERE a.name=m.name)),'[]'::jsonb) AS abd_entries,
    coalesce(jsonb_agg(jsonb_build_object('version',m.version,'name',m.name) ORDER BY m.version COLLATE "C")
      FILTER (WHERE EXISTS(SELECT 1 FROM maintenance_names a WHERE a.name=m.name)),'[]'::jsonb) AS maintenance_entries
  FROM supabase_migrations.schema_migrations m
), cutover_surfaces(name) AS (
  SELECT name FROM control_surfaces UNION ALL SELECT 'profiles'
), cutover_catalog AS (
  SELECT s.name,
    md5(jsonb_build_object(
      'table',jsonb_build_array(c.relacl::text),
      'columns',(SELECT jsonb_agg(jsonb_build_array(attname,attacl::text) ORDER BY attname)
        FROM pg_attribute WHERE attrelid=c.oid AND attnum>0 AND NOT attisdropped))::text) AS acl_md5,
    md5(jsonb_build_object('rls',c.relrowsecurity,'force_rls',c.relforcerowsecurity,
      'policies',(SELECT jsonb_agg(to_jsonb(p) ORDER BY policyname) FROM pg_policies p
        WHERE schemaname='public' AND tablename=s.name))::text) AS rls_md5
  FROM cutover_surfaces s LEFT JOIN pg_class c ON c.oid=to_regclass('public.'||s.name)
), cutover_data AS (
  SELECT 'ai_runtime_policies' AS name,count(*) AS rows,md5(coalesce(string_agg(h,'' ORDER BY h),'')) AS data_md5 FROM (SELECT md5(to_jsonb(t)::text) AS h FROM public.ai_runtime_policies t) s
  UNION ALL
  SELECT 'ai_agent_tasks' AS name,count(*) AS rows,md5(coalesce(string_agg(h,'' ORDER BY h),'')) AS data_md5 FROM (SELECT md5(to_jsonb(t)::text) AS h FROM public.ai_agent_tasks t) s
  UNION ALL
  SELECT 'ai_agent_runs' AS name,count(*) AS rows,md5(coalesce(string_agg(h,'' ORDER BY h),'')) AS data_md5 FROM (SELECT md5(to_jsonb(t)::text) AS h FROM public.ai_agent_runs t) s
  UNION ALL
  SELECT 'ai_agent_task_targets' AS name,count(*) AS rows,md5(coalesce(string_agg(h,'' ORDER BY h),'')) AS data_md5 FROM (SELECT md5(to_jsonb(t)::text) AS h FROM public.ai_agent_task_targets t) s
  UNION ALL
  SELECT 'ai_outreach_contact_controls' AS name,count(*) AS rows,md5(coalesce(string_agg(h,'' ORDER BY h),'')) AS data_md5 FROM (SELECT md5(to_jsonb(t)::text) AS h FROM public.ai_outreach_contact_controls t) s
  UNION ALL
  SELECT 'ai_agent_task_outbound_messages' AS name,count(*) AS rows,md5(coalesce(string_agg(h,'' ORDER BY h),'')) AS data_md5 FROM (SELECT md5(to_jsonb(t)::text) AS h FROM public.ai_agent_task_outbound_messages t) s
  UNION ALL
  SELECT 'ai_agent_task_trigger_firings' AS name,count(*) AS rows,md5(coalesce(string_agg(h,'' ORDER BY h),'')) AS data_md5 FROM (SELECT md5(to_jsonb(t)::text) AS h FROM public.ai_agent_task_trigger_firings t) s
  UNION ALL
  SELECT 'ai_agent_task_worker_control_events' AS name,count(*) AS rows,md5(coalesce(string_agg(h,'' ORDER BY h),'')) AS data_md5 FROM (SELECT md5(to_jsonb(t)::text) AS h FROM public.ai_agent_task_worker_control_events t) s
), recovery_signatures(signature) AS (
  SELECT unnest(ARRAY[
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
  ])
), recovery_catalog AS (
  SELECT s.signature,p.oid IS NOT NULL AS present,md5(pg_get_functiondef(p.oid)) AS definition_md5,
    pg_get_userbyid(p.proowner) AS owner,p.prosecdef AS security_definer,
    has_function_privilege('anon',p.oid,'EXECUTE') AS anon_exec,
    has_function_privilege('authenticated',p.oid,'EXECUTE') AS authenticated_exec,
    has_function_privilege('service_role',p.oid,'EXECUTE') AS service_exec
  FROM recovery_signatures s LEFT JOIN pg_proc p ON p.oid=to_regprocedure(s.signature)
), profile_effective AS (
  SELECT md5(jsonb_agg(jsonb_build_array(r.role_name,a.attname,
    has_column_privilege(r.role_name,c.oid,a.attname,'SELECT'),
    has_column_privilege(r.role_name,c.oid,a.attname,'INSERT'),
    has_column_privilege(r.role_name,c.oid,a.attname,'UPDATE'),
    has_column_privilege(r.role_name,c.oid,a.attname,'REFERENCES'))
    ORDER BY r.role_name,a.attname)::text) AS effective_md5
  FROM control_roles r CROSS JOIN pg_class c
  JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
  WHERE c.oid='public.profiles'::regclass
), a_catalog AS (
  SELECT md5(p.prosrc) AS body_md5,pg_get_userbyid(p.proowner) AS owner,
    p.prosecdef AS security_definer,p.proconfig AS config
  FROM pg_proc p WHERE p.oid=to_regprocedure('public.update_account_runtime_settings_v1(uuid,uuid,jsonb,boolean)')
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
  'cutover_schema_version',1,
  'snapshot_timezone',current_setting('TimeZone'),
  'cutover_ledger',(SELECT to_jsonb(l) FROM cutover_ledger l),
  'cutover_catalog',(SELECT jsonb_agg(to_jsonb(c) ORDER BY name) FROM cutover_catalog c),
  'cutover_data',(SELECT jsonb_agg(to_jsonb(d) ORDER BY name) FROM cutover_data d),
  'recovery_catalog',(SELECT jsonb_agg(to_jsonb(c) ORDER BY signature) FROM recovery_catalog c),
  'a_catalog',(SELECT to_jsonb(c) FROM a_catalog c),
  'profile_effective_md5',(SELECT effective_md5 FROM profile_effective),
  'a_dependencies',jsonb_build_object(
    'membership_select',has_column_privilege('service_role','public.profiles','user_id','SELECT')
      AND has_column_privilege('service_role','public.profiles','account_id','SELECT')
      AND has_column_privilege('service_role','public.profiles','account_role','SELECT'),
    'membership_lock',has_column_privilege('service_role','public.profiles','full_name','UPDATE'),
    'audit_select',has_table_privilege('service_role','public.ai_agent_task_worker_control_events','SELECT'),
    'audit_insert',has_table_privilege('service_role','public.ai_agent_task_worker_control_events','INSERT')),
  'runtime_reference_functions',(SELECT coalesce(jsonb_agg(to_jsonb(f) ORDER BY schema,function,args),'[]'::jsonb) FROM runtime_functions f),
  'conservative_quiescence_snapshot_pass',(
    SELECT p.accounts>0 AND p.missing_policies=0 AND p.worker_not_paused=0
      AND p.outbound_not_disabled=0 AND b.active_leases=0 AND b.unsettled_runs=0
      AND b.unsettled_tasks=0 AND b.unsettled_outbound=0 AND b.unsettled_firings=0
    FROM policies p CROSS JOIN blockers b
  )
) AS rollout_observation;
