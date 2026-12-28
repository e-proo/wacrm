-- SOF-114D review-only: preserve target lifecycle behind existing RPCs.
-- No active migration. Only ai_agent_task_targets ACL changes; no data changes.
GRANT SELECT ON public.ai_agent_task_targets TO authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.ai_agent_task_targets FROM PUBLIC,anon,authenticated;
DO $acl$
DECLARE c record;
BEGIN
  FOR c IN SELECT attname FROM pg_catalog.pg_attribute
    WHERE attrelid='public.ai_agent_task_targets'::regclass AND attnum>0 AND NOT attisdropped
  LOOP
    EXECUTE pg_catalog.format('REVOKE INSERT (%I),UPDATE (%I) ON public.ai_agent_task_targets FROM PUBLIC,anon,authenticated',c.attname,c.attname);
  END LOOP;
END
$acl$;
