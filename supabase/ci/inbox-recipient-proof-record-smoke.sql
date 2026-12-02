-- SOF-95 proof recorder security-surface smoke; no provider calls or data writes.
DO $smoke$
DECLARE
  v_function regprocedure := to_regprocedure(
    'public.inbox_record_recipient_identity_proof_v2(uuid,uuid,uuid,uuid,uuid,uuid,text,bytea,integer,text,text)'
  );
  v_resolver regprocedure := to_regprocedure(
    'public.inbox_resolve_recipient_identity_proof(uuid,uuid,uuid,uuid,uuid,bytea,integer,text,text)'
  );
  v_legacy regprocedure := to_regprocedure(
    'public.inbox_record_recipient_identity_proof(uuid,uuid,uuid,uuid,uuid,uuid,text,bytea,integer)'
  );
  v_table constant text := 'wacrm_internal.inbox_recipient_identity_proofs';
BEGIN
  IF v_function IS NULL OR v_resolver IS NULL OR v_legacy IS NULL THEN RAISE EXCEPTION 'SOF98_PROOF_RPC_MISSING'; END IF;
  IF has_function_privilege('anon', v_function, 'EXECUTE')
     OR has_function_privilege('authenticated', v_function, 'EXECUTE')
     OR has_function_privilege('anon', v_resolver, 'EXECUTE')
     OR has_function_privilege('authenticated', v_resolver, 'EXECUTE') THEN
    RAISE EXCEPTION 'SOF98_PROOF_BROWSER_EXECUTE_GRANTED';
  END IF;
  IF NOT has_function_privilege('service_role', v_function, 'EXECUTE')
     OR NOT has_function_privilege('service_role', v_resolver, 'EXECUTE') THEN
    RAISE EXCEPTION 'SOF98_PROOF_SERVICE_ROLE_EXECUTE_MISSING';
  END IF;
  IF has_function_privilege('service_role', v_legacy, 'EXECUTE') THEN
    RAISE EXCEPTION 'SOF98_LEGACY_SNAPSHOTLESS_WRITER_STILL_EXECUTABLE';
  END IF;
  IF public.inbox_resolve_recipient_identity_proof(NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'SOF98_NULL_SCOPE_RESOLVED_PROOF';
  END IF;
  IF has_table_privilege('anon', v_table, 'SELECT')
     OR has_table_privilege('authenticated', v_table, 'SELECT')
     OR has_table_privilege('anon', v_table, 'INSERT')
     OR has_table_privilege('authenticated', v_table, 'INSERT') THEN
    RAISE EXCEPTION 'SOF95_PROOF_TABLE_BROWSER_ACCESS_GRANTED';
  END IF;
  RAISE NOTICE 'SOF95_98_PROOF_RESOLVER_SMOKE_OK: exact session/instance snapshots; service-role only; browser roles denied';
END
$smoke$;
