-- Inspect ONLY an authorized, isolated restored copy. This reads aggregate metadata.
-- The network and credential isolation must be enforced outside this query.
-- Database prefix is a second check, not proof of isolation or project identity.
BEGIN READ ONLY;
DO $where$
BEGIN
  IF pg_catalog.current_database() !~ '^wacrm_test_restore_[a-z0-9_]{1,30}$' THEN
    RAISE EXCEPTION 'Unexpected destination; this check is only for a named isolated restore target';
  END IF;
END
$where$;
WITH work AS (
 SELECT
   (SELECT count(*) FROM public.ai_agent_runs WHERE lease_expires_at>now() AND claimed_by IS NOT NULL) AS active_runs,
   (SELECT count(*) FROM public.ai_agent_runs WHERE status='claimed' AND (lease_expires_at IS NULL OR lease_expires_at<=now())) AS held_runs,
   (SELECT count(*) FROM public.ai_agent_task_outbound_messages WHERE status IN ('reserved','sending','requires_reconciliation')) AS open_outbound,
   (SELECT count(*) FROM public.accounts a LEFT JOIN public.ai_runtime_policies p ON p.account_id=a.id
    WHERE p.task_worker_enabled IS DISTINCT FROM false OR p.outbound_task_delivery_enabled IS DISTINCT FROM false) AS not_confirmed_off
), catalog AS (
 SELECT jsonb_object_agg(v.name,jsonb_build_object('present',c.oid IS NOT NULL,'rls',c.relrowsecurity,
  'authenticated_write',coalesce(has_any_column_privilege('authenticated',c.oid,'INSERT'),false)
    OR coalesce(has_any_column_privilege('authenticated',c.oid,'UPDATE'),false)
    OR coalesce(has_table_privilege('authenticated',c.oid,'DELETE'),false))) AS controls
 FROM (VALUES ('ai_runtime_policies'),('ai_agent_tasks'),('ai_agent_runs'),('ai_outreach_contact_controls')) v(name)
 LEFT JOIN pg_class c ON c.oid=to_regclass('public.'||v.name)
)
SELECT jsonb_build_object(
 'database',current_database(), 'observed_utc',timezone('UTC',now()),'pg_major',current_setting('server_version_num')::integer/10000,
 'ledger_count',(SELECT count(*) FROM supabase_migrations.schema_migrations),
 'ledger_tail',(SELECT max(version) FROM supabase_migrations.schema_migrations),
 'ledger_order_md5',(SELECT md5(coalesce(string_agg(version,',' ORDER BY version COLLATE "C"),'')) FROM supabase_migrations.schema_migrations),
 'control_catalog',(SELECT controls FROM catalog),
 'work_summary',(SELECT to_jsonb(work) FROM work),
 'external_operation_extensions',(SELECT coalesce(jsonb_agg(extname ORDER BY extname),'[]') FROM pg_extension WHERE extname IN ('pg_cron','pg_net','http','wrappers','postgres_fdw')),
 'runtime_side_effects_tested',false,
 'does_not_authorize_hosted_application',true
) AS restore_catalog_evidence;
ROLLBACK;
