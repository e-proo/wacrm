-- Disposable CI audit only. Run after canonical local reset, never on hosted.
\set ON_ERROR_STOP on
BEGIN;
CREATE TEMP TABLE sch6_table_before AS
SELECT c.oid,c.relname,c.relacl,c.relrowsecurity,c.relforcerowsecurity
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname='public' AND c.relkind IN ('r','p');
CREATE TEMP TABLE sch6_column_before AS
SELECT a.attrelid,a.attnum,a.attname,a.attacl,has_column_privilege('service_role',a.attrelid,a.attnum,'SELECT') AS prior_effective_read
FROM pg_attribute a JOIN sch6_table_before b ON b.oid=a.attrelid
WHERE a.attnum>0 AND NOT a.attisdropped;
CREATE TEMP TABLE sch6_policy_before AS
SELECT p.oid,p.polname,p.polrelid,p.polcmd,p.polpermissive,p.polroles,p.polqual::text,p.polwithcheck::text
FROM pg_policy p JOIN sch6_table_before b ON b.oid=p.polrelid;
-- The candidate itself contains a transaction wrapper. The shell removes
-- only its exact BEGIN/COMMIT lines so this audit always ends in ROLLBACK.
\i /tmp/sch6-audit-candidate-body.sql

CREATE TEMP TABLE sch6_acl_diff AS
SELECT b.relname AS table_name,a.attname AS column_name, after_acl.grantor, after_acl.grantee,
       after_acl.privilege_type,after_acl.is_grantable,ac.prior_effective_read
FROM pg_attribute a JOIN sch6_column_before ac ON ac.attrelid=a.attrelid AND ac.attnum=a.attnum
JOIN sch6_table_before b ON b.oid=a.attrelid
CROSS JOIN LATERAL aclexplode(a.attacl) after_acl
WHERE a.attacl IS DISTINCT FROM ac.attacl
  AND NOT EXISTS (SELECT 1 FROM aclexplode(ac.attacl) bef WHERE bef=after_acl);

DO $audit$
DECLARE service_oid oid := 'service_role'::regrole;
  by_table jsonb;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM sch6_acl_diff WHERE table_name='ai_runtime_policies' AND column_name='native_tools_enabled')
  THEN RAISE EXCEPTION 'BASELINE_MISSING_GRANT_NOT_REPRODUCED'; END IF;
  SELECT jsonb_object_agg(table_name,n) INTO by_table FROM (SELECT table_name,count(*) n FROM sch6_acl_diff GROUP BY table_name) t;
  IF by_table IS DISTINCT FROM '{"ai_agent_revisions":7,"ai_agent_tool_grants":5,"ai_agents":4,"ai_runtime_policies":8,"coverage_offers":7,"coverage_regions":3,"coverage_requests":10,"services":3}'::jsonb
     OR EXISTS(SELECT 1 FROM sch6_acl_diff WHERE prior_effective_read)
  THEN RAISE EXCEPTION 'MINIMIZED_READ_DELTA_DIFFERS_FROM_MEASURED_BASELINE'; END IF;
  IF EXISTS(SELECT 1 FROM sch6_acl_diff WHERE grantee<>service_oid OR privilege_type<>'SELECT' OR is_grantable)
  THEN RAISE EXCEPTION 'UNEXPECTED_PRIVILEGE_OR_ROLE'; END IF;
  IF EXISTS(SELECT 1 FROM sch6_table_before b JOIN pg_class c ON c.oid=b.oid WHERE
     c.relacl IS DISTINCT FROM b.relacl OR c.relrowsecurity IS DISTINCT FROM b.relrowsecurity OR c.relforcerowsecurity IS DISTINCT FROM b.relforcerowsecurity)
  THEN RAISE EXCEPTION 'TABLE_ACL_OR_RLS_CHANGED'; END IF;
  IF EXISTS(SELECT * FROM sch6_policy_before EXCEPT SELECT p.oid,p.polname,p.polrelid,p.polcmd,p.polpermissive,p.polroles,p.polqual::text,p.polwithcheck::text
     FROM pg_policy p JOIN sch6_table_before b ON b.oid=p.polrelid)
  THEN RAISE EXCEPTION 'AN_EXISTING_RLS_POLICY_CHANGED'; END IF;
  IF (SELECT count(*) FROM sch6_policy_before) <> (SELECT count(*) FROM pg_policy p JOIN sch6_table_before b ON b.oid=p.polrelid)
  THEN RAISE EXCEPTION 'RLS_POLICY_COUNT_CHANGED'; END IF;
  IF EXISTS(SELECT 1 FROM sch6_column_before ac JOIN pg_attribute a ON a.attrelid=ac.attrelid AND a.attnum=ac.attnum
     CROSS JOIN LATERAL aclexplode(ac.attacl) bef WHERE a.attacl IS DISTINCT FROM ac.attacl
     AND NOT EXISTS (SELECT 1 FROM aclexplode(a.attacl) aft WHERE aft=bef))
  THEN RAISE EXCEPTION 'EXISTING_COLUMN_GRANT_REMOVED'; END IF;
END
$audit$;

SELECT 'SCH6 ACL AUDIT: column SELECT only, service_role only, no grant option; table ACLs and all RLS unchanged' AS result;
SELECT table_name,count(*) AS direct_grants_added,
       count(*) FILTER(WHERE NOT prior_effective_read) AS newly_readable,
       string_agg(column_name,', ' ORDER BY column_name) FILTER(WHERE NOT prior_effective_read) AS newly_readable_columns
FROM sch6_acl_diff GROUP BY table_name ORDER BY table_name;
ROLLBACK;
