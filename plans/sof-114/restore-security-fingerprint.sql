-- Logical restore security contract; hashes only, scoped to WACRM and core
-- Auth/Storage/ledger schemas. Normalized ACL tuples preserve grantor, grantee,
-- privilege and grant option; NULL default ACL uses the real PostgreSQL default.
-- Does not compare role passwords, cluster-level roles or database settings.
WITH ns AS (
 SELECT oid,nspname,nspowner,nspacl FROM pg_namespace
 WHERE nspname IN ('public','auth','storage','wacrm_internal','supabase_migrations')
), objects AS (
 SELECT 'schema'::text AS kind,nspname AS identity,nspowner AS owner,
   coalesce(nspacl,acldefault('n',nspowner)) AS acl FROM ns
 UNION ALL
 SELECT 'relation',format('%I.%I',n.nspname,c.relname),c.relowner,
   coalesce(c.relacl,acldefault(CASE WHEN c.relkind='S' THEN 's'::"char" ELSE 'r'::"char" END,c.relowner))
 FROM pg_class c JOIN ns n ON n.oid=c.relnamespace
 WHERE c.relkind IN ('r','p','v','m','S','f')
 UNION ALL
 SELECT 'column',format('%I.%I.%I',n.nspname,c.relname,a.attname),c.relowner,
   coalesce(a.attacl,'{}'::aclitem[])
 FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN ns n ON n.oid=c.relnamespace
 WHERE c.relkind IN ('r','p','v','m','f') AND a.attnum>0 AND NOT a.attisdropped
 UNION ALL
 SELECT 'function',format('%I.%I(%s)',n.nspname,p.proname,pg_get_function_identity_arguments(p.oid)),p.proowner,
   coalesce(p.proacl,acldefault('f',p.proowner))
 FROM pg_proc p JOIN ns n ON n.oid=p.pronamespace
), normalized AS (
 SELECT o.kind,o.identity,pg_get_userbyid(o.owner) AS owner,
   (SELECT coalesce(jsonb_agg(jsonb_build_array(pg_get_userbyid(g.grantor),
      CASE WHEN g.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(g.grantee) END,
      g.privilege_type,g.is_grantable)
      ORDER BY pg_get_userbyid(g.grantor),g.grantee,g.privilege_type,g.is_grantable),'[]'::jsonb)
    -- PostgreSQL rejects zero-dimensional empty arrays in aclexplode;
    -- NULL yields zero rows, preserving the explicit empty grant set.
    FROM aclexplode(CASE WHEN cardinality(o.acl)>0 THEN o.acl ELSE NULL::aclitem[] END) g) AS grants
 FROM objects o
)
SELECT md5(jsonb_agg(to_jsonb(n) ORDER BY kind,identity)::text) FROM normalized n;
