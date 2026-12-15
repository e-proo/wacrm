-- SOF-114B REVIEW ONLY. Not an active migration; disposable CI only.
-- Preserve the authenticated SELECT/RLS contract and all service-role writes.
-- Tasks/Runs are state machines owned by existing WACRM services/RPCs.
-- No mutation of rows, defaults, policies, other tables or provider state.
GRANT SELECT ON TABLE public.ai_agent_tasks, public.ai_agent_runs TO authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.ai_agent_tasks, public.ai_agent_runs
  FROM PUBLIC, anon, authenticated;
DO $acl$
DECLARE c record;
BEGIN
  FOR c IN
    SELECT n.nspname, t.relname, a.attname
    FROM pg_catalog.pg_attribute a
    JOIN pg_catalog.pg_class t ON t.oid=a.attrelid
    JOIN pg_catalog.pg_namespace n ON n.oid=t.relnamespace
    WHERE n.nspname='public' AND t.relname IN ('ai_agent_tasks','ai_agent_runs')
      AND a.attnum>0 AND NOT a.attisdropped
  LOOP
    EXECUTE pg_catalog.format('REVOKE INSERT (%I), UPDATE (%I) ON TABLE %I.%I FROM PUBLIC, anon, authenticated',
      c.attname,c.attname,c.nspname,c.relname);
  END LOOP;
END
$acl$;
-- Existing RLS policies remain in place (defense in depth); no service grants removed.
-- Keep outreach controls untouched until a reviewed suppression/re-consent contract.
