-- SOF-96 result RPC is callable only by the server service role.
DO $smoke$
DECLARE
  v_public regprocedure := to_regprocedure(
    'public.inbox_open_thread_for_recipient_result(uuid,uuid,uuid,text,text,uuid,uuid,uuid)'
  );
  v_private regprocedure := to_regprocedure(
    'wacrm_internal.inbox_open_thread_for_recipient_result(uuid,uuid,uuid,text,text,uuid,uuid,uuid)'
  );
BEGIN
  IF v_public IS NULL OR v_private IS NULL THEN
    RAISE EXCEPTION 'SOF96_THREAD_RESULT_RPC_MISSING';
  END IF;
  IF has_function_privilege('anon', v_public, 'EXECUTE')
     OR has_function_privilege('authenticated', v_public, 'EXECUTE')
     OR has_function_privilege('anon', v_private, 'EXECUTE')
     OR has_function_privilege('authenticated', v_private, 'EXECUTE') THEN
    RAISE EXCEPTION 'SOF96_BROWSER_EXECUTE_GRANTED';
  END IF;
  IF NOT has_function_privilege('service_role', v_public, 'EXECUTE')
     OR NOT has_function_privilege('service_role', v_private, 'EXECUTE') THEN
    RAISE EXCEPTION 'SOF96_SERVICE_ROLE_EXECUTE_MISSING';
  END IF;
  RAISE NOTICE 'SOF96_THREAD_RESULT_RPC_SMOKE_OK: service role only; no contact/thread fixture created';
END
$smoke$;
