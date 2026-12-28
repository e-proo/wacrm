-- Read-only ACL normalization regression. No objects, roles or grants changed.
WITH roles AS (
 SELECT (SELECT oid FROM pg_roles WHERE rolname='postgres') AS owner,
        (SELECT oid FROM pg_roles WHERE rolname='authenticated') AS reader
), items AS (
 SELECT owner,reader,
        makeaclitem(reader,owner,'SELECT',false) AS a,
        makeaclitem(reader,owner,'UPDATE',true) AS b
 FROM roles
), inputs(label,acl) AS (
 SELECT 'null'::text,NULL::aclitem[] FROM items
 UNION ALL SELECT 'empty','{}'::aclitem[] FROM items
 UNION ALL SELECT 'default',acldefault('r',owner) FROM items
 UNION ALL SELECT 'forward',ARRAY[a,b] FROM items
 UNION ALL SELECT 'reverse',ARRAY[b,a] FROM items
), normalized AS (
 SELECT i.label,coalesce((SELECT jsonb_agg(
   jsonb_build_array(g.grantor,g.grantee,g.privilege_type,g.is_grantable)
   ORDER BY g.grantor,g.grantee,g.privilege_type,g.is_grantable)
   FROM aclexplode(CASE WHEN cardinality(i.acl)>0 THEN i.acl ELSE NULL::aclitem[] END) g),'[]'::jsonb) AS grants
 FROM inputs i
), expected AS (
 SELECT jsonb_build_array(jsonb_build_array(owner,reader,'SELECT',false),
                          jsonb_build_array(owner,reader,'UPDATE',true)) AS grants
 FROM items
)
SELECT (SELECT grants='[]'::jsonb FROM normalized WHERE label='null')
   AND (SELECT grants='[]'::jsonb FROM normalized WHERE label='empty')
   AND (SELECT jsonb_array_length(grants)>0 FROM normalized WHERE label='default')
   AND (SELECT grants FROM normalized WHERE label='forward')=(SELECT grants FROM expected)
   AND (SELECT grants FROM normalized WHERE label='reverse')=(SELECT grants FROM expected);
