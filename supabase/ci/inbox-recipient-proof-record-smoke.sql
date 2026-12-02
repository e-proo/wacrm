-- SOF-95 proof recorder security-surface smoke; no provider calls or data writes.
DO $smoke$
DECLARE
  v_function regprocedure := to_regprocedure(
    'public.inbox_record_recipient_identity_proof_v3(uuid,uuid,uuid,uuid,uuid,uuid,text,bytea,integer,text,text,text)'
  );
  v_function_v2 regprocedure := to_regprocedure(
    'public.inbox_record_recipient_identity_proof_v2(uuid,uuid,uuid,uuid,uuid,uuid,text,bytea,integer,text,text)'
  );
  v_private_resolver regprocedure := to_regprocedure(
    'wacrm_internal.inbox_resolve_recipient_identity_proof(uuid,uuid,uuid,uuid,uuid,bytea,integer,text,text)'
  );
  v_guard regprocedure := to_regprocedure('wacrm_internal.inbox_guard_recipient_identity_proof()');
  v_invalidator regprocedure := to_regprocedure('wacrm_internal.inbox_invalidate_route()');
  v_guard_def text;
  v_resolver_def text;
  v_invalidator_def text;
  v_resolver regprocedure := to_regprocedure(
    'public.inbox_resolve_recipient_identity_proof(uuid,uuid,uuid,uuid,uuid,bytea,integer,text,text)'
  );
  v_legacy regprocedure := to_regprocedure(
    'public.inbox_record_recipient_identity_proof(uuid,uuid,uuid,uuid,uuid,uuid,text,bytea,integer)'
  );
  v_table constant text := 'wacrm_internal.inbox_recipient_identity_proofs';
BEGIN
  IF v_function IS NULL OR v_function_v2 IS NULL OR v_resolver IS NULL
     OR v_private_resolver IS NULL OR v_guard IS NULL OR v_invalidator IS NULL
     OR v_legacy IS NULL THEN RAISE EXCEPTION 'SOF98_PROOF_RPC_MISSING'; END IF;
  IF has_function_privilege('anon', v_function, 'EXECUTE')
     OR has_function_privilege('authenticated', v_function, 'EXECUTE')
     OR has_function_privilege('anon', v_resolver, 'EXECUTE')
     OR has_function_privilege('authenticated', v_resolver, 'EXECUTE') THEN
    RAISE EXCEPTION 'SOF98_PROOF_BROWSER_EXECUTE_GRANTED';
  END IF;
  IF NOT has_function_privilege('service_role', v_function, 'EXECUTE')
     OR NOT has_function_privilege('service_role', v_resolver, 'EXECUTE')
     OR has_function_privilege('service_role', v_function_v2, 'EXECUTE') THEN
    RAISE EXCEPTION 'SOF98_PROOF_SERVICE_ROLE_EXECUTE_MISSING_OR_LEGACY_WRITER_ACTIVE';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'wacrm_internal'
      AND table_name = 'inbox_recipient_identity_proofs'
      AND column_name = 'channel_identity_snapshot'
  ) THEN
    RAISE EXCEPTION 'SOF98_CHANNEL_IDENTITY_SNAPSHOT_COLUMN_MISSING';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid = 'public.whatsapp_channels'::regclass
      AND tgname = 'inbox_channel_identity_epoch_invalidate'
      AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'SOF98_CHANNEL_IDENTITY_EPOCH_TRIGGER_MISSING';
  END IF;
  SELECT pg_get_functiondef(v_guard) INTO v_guard_def;
  SELECT pg_get_functiondef(v_private_resolver) INTO v_resolver_def;
  SELECT pg_get_functiondef(v_invalidator) INTO v_invalidator_def;
  IF position('NEW.channel_identity_snapshot' in v_guard_def) = 0
     OR position('ch.identity_key = NEW.channel_identity_snapshot' in v_guard_def) = 0 THEN
    RAISE EXCEPTION 'SOF98_CHANNEL_IDENTITY_INSERT_GUARD_MISSING';
  END IF;
  IF position('p.channel_identity_snapshot = ch.identity_key' in v_resolver_def) = 0 THEN
    RAISE EXCEPTION 'SOF98_CHANNEL_IDENTITY_RESOLVER_GUARD_MISSING';
  END IF;
  IF position('TG_TABLE_NAME = ''whatsapp_channels''' in v_invalidator_def) = 0
     OR position('UPDATE public.whatsapp_channel_memberships' in v_invalidator_def) = 0
     OR position('UPDATE wacrm_internal.inbox_recipient_identity_proofs' in v_invalidator_def) = 0 THEN
    RAISE EXCEPTION 'SOF98_CHANNEL_IDENTITY_EPOCH_INVALIDATION_MISSING';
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
  RAISE NOTICE 'SOF95_98_PROOF_RESOLVER_SMOKE_OK: exact session/instance/channel identity snapshots; identity changes close membership and revoke proofs; service-role only';
END
$smoke$;
