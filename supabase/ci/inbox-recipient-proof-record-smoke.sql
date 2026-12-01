-- SOF-95 proof recorder security-surface smoke; no provider calls or data writes.
DO $smoke$
DECLARE
  v_function regprocedure := to_regprocedure(
    'public.inbox_record_recipient_identity_proof(uuid,uuid,uuid,uuid,uuid,uuid,text,bytea,integer)'
  );
  v_table constant text := 'wacrm_internal.inbox_recipient_identity_proofs';
BEGIN
  IF v_function IS NULL THEN RAISE EXCEPTION 'SOF95_PROOF_RECORDER_FUNCTION_MISSING'; END IF;
  IF has_function_privilege('anon', v_function, 'EXECUTE')
     OR has_function_privilege('authenticated', v_function, 'EXECUTE') THEN
    RAISE EXCEPTION 'SOF95_PROOF_RECORDER_BROWSER_EXECUTE_GRANTED';
  END IF;
  IF NOT has_function_privilege('service_role', v_function, 'EXECUTE') THEN
    RAISE EXCEPTION 'SOF95_PROOF_RECORDER_SERVICE_ROLE_EXECUTE_MISSING';
  END IF;
  IF has_table_privilege('anon', v_table, 'SELECT')
     OR has_table_privilege('authenticated', v_table, 'SELECT')
     OR has_table_privilege('anon', v_table, 'INSERT')
     OR has_table_privilege('authenticated', v_table, 'INSERT') THEN
    RAISE EXCEPTION 'SOF95_PROOF_TABLE_BROWSER_ACCESS_GRANTED';
  END IF;
  RAISE NOTICE 'SOF95_PROOF_RECORDER_SMOKE_OK: service-role RPC only; browser roles denied; no provider call or row mutation';
END
$smoke$;
