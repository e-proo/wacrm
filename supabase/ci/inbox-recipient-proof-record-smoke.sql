-- SOF-95/SOF-98 proof recorder and channel-identity security smoke; no provider calls or persistent data writes.
DO $smoke$
DECLARE
  v_function regprocedure := to_regprocedure(
    'public.inbox_record_recipient_identity_proof_v3(uuid,uuid,uuid,uuid,uuid,uuid,text,bytea,integer,text,text,text)'
  );
  v_function_v2 regprocedure := to_regprocedure(
    'public.inbox_record_recipient_identity_proof_v2(uuid,uuid,uuid,uuid,uuid,uuid,text,bytea,integer,text,text)'
  );
  v_private_function_v2 regprocedure := to_regprocedure(
    'wacrm_internal.inbox_record_recipient_identity_proof_v2(uuid,uuid,uuid,uuid,uuid,uuid,text,bytea,integer,text,text)'
  );
  v_private_resolver regprocedure := to_regprocedure(
    'wacrm_internal.inbox_resolve_recipient_identity_proof(uuid,uuid,uuid,uuid,uuid,bytea,integer,text,text)'
  );
  v_private_writer regprocedure := to_regprocedure(
    'wacrm_internal.inbox_record_recipient_identity_proof_v3(uuid,uuid,uuid,uuid,uuid,uuid,text,bytea,integer,text,text,text)'
  );
  v_guard regprocedure := to_regprocedure('wacrm_internal.inbox_guard_recipient_identity_proof()');
  v_invalidator regprocedure := to_regprocedure('wacrm_internal.inbox_invalidate_route()');
  v_guard_def text;
  v_resolver_def text;
  v_writer_def text;
  v_invalidator_def text;
  v_resolver regprocedure := to_regprocedure(
    'public.inbox_resolve_recipient_identity_proof(uuid,uuid,uuid,uuid,uuid,bytea,integer,text,text)'
  );
  v_legacy regprocedure := to_regprocedure(
    'public.inbox_record_recipient_identity_proof(uuid,uuid,uuid,uuid,uuid,uuid,text,bytea,integer)'
  );
  v_table constant text := 'wacrm_internal.inbox_recipient_identity_proofs';
BEGIN
  IF v_function IS NULL OR v_function_v2 IS NULL OR v_private_function_v2 IS NULL
     OR v_resolver IS NULL OR v_private_resolver IS NULL OR v_private_writer IS NULL
     OR v_guard IS NULL OR v_invalidator IS NULL OR v_legacy IS NULL THEN
    RAISE EXCEPTION 'SOF98_PROOF_RPC_MISSING';
  END IF;
  IF has_function_privilege('anon', v_function, 'EXECUTE')
     OR has_function_privilege('authenticated', v_function, 'EXECUTE')
     OR has_function_privilege('anon', v_resolver, 'EXECUTE')
     OR has_function_privilege('authenticated', v_resolver, 'EXECUTE') THEN
    RAISE EXCEPTION 'SOF98_PROOF_BROWSER_EXECUTE_GRANTED';
  END IF;
  IF NOT has_function_privilege('service_role', v_function, 'EXECUTE')
     OR NOT has_function_privilege('service_role', v_resolver, 'EXECUTE')
     OR has_function_privilege('service_role', v_function_v2, 'EXECUTE')
     OR has_function_privilege('service_role', v_private_function_v2, 'EXECUTE') THEN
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
    SELECT 1 FROM pg_constraint
    WHERE conrelid = v_table::regclass
      AND conname = 'inbox_recipient_identity_proofs_channel_identity_snapshot_check'
  ) THEN
    RAISE EXCEPTION 'SOF98_CHANNEL_IDENTITY_SNAPSHOT_CONSTRAINT_MISSING';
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
  SELECT pg_get_functiondef(v_private_writer) INTO v_writer_def;
  SELECT pg_get_functiondef(v_invalidator) INTO v_invalidator_def;
  IF position('NEW.channel_identity_snapshot' in v_guard_def) = 0
     OR position('ch.identity_key = NEW.channel_identity_snapshot' in v_guard_def) = 0 THEN
    RAISE EXCEPTION 'SOF98_CHANNEL_IDENTITY_INSERT_GUARD_MISSING';
  END IF;
  IF position('p.channel_identity_snapshot = ch.identity_key' in v_resolver_def) = 0 THEN
    RAISE EXCEPTION 'SOF98_CHANNEL_IDENTITY_RESOLVER_GUARD_MISSING';
  END IF;
  IF position('w.instance_id IS NOT DISTINCT FROM p_instance_snapshot' in v_writer_def) = 0
     OR position('m.instance_snapshot IS NOT DISTINCT FROM p_instance_snapshot' in v_writer_def) = 0
     OR position('w.instance_id IS NOT DISTINCT FROM NEW.instance_snapshot' in v_guard_def) = 0
     OR position('m.instance_snapshot IS NOT DISTINCT FROM NEW.instance_snapshot' in v_guard_def) = 0
     OR position('p.instance_snapshot IS NOT DISTINCT FROM p_instance_snapshot' in v_resolver_def) = 0 THEN
    RAISE EXCEPTION 'SOF98_NULL_INSTANCE_SNAPSHOT_NOT_BOUND_EXACTLY';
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
  RAISE NOTICE 'SOF95_98_PROOF_RESOLVER_SMOKE_OK: exact session, nullable-instance and channel identity snapshots; identity changes close membership and revoke proofs; service-role only';
END
$smoke$;


-- Dynamic TEST-only regression: if an active OpenWA membership fixture exists,
-- changing the channel own-number identity must close the membership and
-- revoke active proofs. The nested exception block rolls every mutation back.
DO $channel_epoch_smoke$
DECLARE
  v_account uuid;
  v_channel uuid;
  v_old_identity text;
  v_new_identity text;
  v_memberships_before bigint;
  v_proofs_before bigint;
  v_digit integer;
BEGIN
  SELECT ch.account_id, ch.id, ch.identity_key
    INTO v_account, v_channel, v_old_identity
  FROM public.whatsapp_channels ch
  JOIN public.whatsapp_channel_memberships m
    ON m.account_id=ch.account_id AND m.provider=ch.provider AND m.channel_id=ch.id
  WHERE ch.provider='openwa' AND m.valid_until IS NULL
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE NOTICE 'SOF98_CHANNEL_EPOCH_DYNAMIC_SMOKE_SKIPPED: no active OpenWA membership fixture';
    RETURN;
  END IF;

  SELECT count(*) INTO v_memberships_before
  FROM public.whatsapp_channel_memberships
  WHERE account_id=v_account AND provider='openwa' AND channel_id=v_channel AND valid_until IS NULL;
  SELECT count(*) INTO v_proofs_before
  FROM wacrm_internal.inbox_recipient_identity_proofs
  WHERE account_id=v_account AND provider='openwa' AND channel_id=v_channel
    AND revoked_at IS NULL AND superseded_at IS NULL;

  FOR v_digit IN 0..9 LOOP
    v_new_identity := left(v_old_identity, length(v_old_identity)-1) || v_digit::text;
    EXIT WHEN v_new_identity <> v_old_identity
      AND NOT EXISTS (
        SELECT 1 FROM public.whatsapp_channels other
        WHERE other.account_id=v_account AND other.provider='openwa'
          AND other.id<>v_channel AND other.identity_key=v_new_identity
      );
  END LOOP;

  IF v_new_identity IS NULL OR v_new_identity=v_old_identity
     OR EXISTS (
       SELECT 1 FROM public.whatsapp_channels other
       WHERE other.account_id=v_account AND other.provider='openwa'
         AND other.id<>v_channel AND other.identity_key=v_new_identity
     ) THEN
    RAISE NOTICE 'SOF98_CHANNEL_EPOCH_DYNAMIC_SMOKE_SKIPPED: no unique temporary identity available';
    RETURN;
  END IF;

  BEGIN
    UPDATE public.whatsapp_channels
    SET identity_key=v_new_identity
    WHERE account_id=v_account AND provider='openwa' AND id=v_channel;

    IF EXISTS (
      SELECT 1 FROM public.whatsapp_channel_memberships
      WHERE account_id=v_account AND provider='openwa' AND channel_id=v_channel AND valid_until IS NULL
    ) THEN
      RAISE EXCEPTION 'SOF98_CHANNEL_CHANGE_DID_NOT_CLOSE_MEMBERSHIP';
    END IF;
    IF EXISTS (
      SELECT 1 FROM wacrm_internal.inbox_recipient_identity_proofs
      WHERE account_id=v_account AND provider='openwa' AND channel_id=v_channel
        AND revoked_at IS NULL AND superseded_at IS NULL
    ) THEN
      RAISE EXCEPTION 'SOF98_CHANNEL_CHANGE_DID_NOT_REVOKE_PROOFS';
    END IF;

    RAISE EXCEPTION 'SOF98_EXPECTED_ROLLBACK';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'SOF98_EXPECTED_ROLLBACK' THEN RAISE; END IF;
  END;

  IF (SELECT identity_key FROM public.whatsapp_channels
      WHERE account_id=v_account AND provider='openwa' AND id=v_channel) <> v_old_identity THEN
    RAISE EXCEPTION 'SOF98_ROLLBACK_DID_NOT_RESTORE_CHANNEL_IDENTITY';
  END IF;
  IF (SELECT count(*) FROM public.whatsapp_channel_memberships
      WHERE account_id=v_account AND provider='openwa' AND channel_id=v_channel AND valid_until IS NULL) <> v_memberships_before THEN
    RAISE EXCEPTION 'SOF98_ROLLBACK_DID_NOT_RESTORE_MEMBERSHIPS';
  END IF;
  IF (SELECT count(*) FROM wacrm_internal.inbox_recipient_identity_proofs
      WHERE account_id=v_account AND provider='openwa' AND channel_id=v_channel
        AND revoked_at IS NULL AND superseded_at IS NULL) <> v_proofs_before THEN
    RAISE EXCEPTION 'SOF98_ROLLBACK_DID_NOT_RESTORE_PROOFS';
  END IF;

  RAISE NOTICE 'SOF98_CHANNEL_EPOCH_DYNAMIC_SMOKE_OK: membership closed, proofs revoked, rollback restored state';
END
$channel_epoch_smoke$;


-- Dynamic TEST-only regression: NULL is an exact OpenWA instance snapshot
-- when the gateway does not expose instanceId. A later NULL -> value transition
-- must close the membership and make the old proof unresolvable. Roll back all
-- synthetic proof and connection changes before leaving this smoke.
DO $null_instance_epoch_smoke$
DECLARE
  v_account uuid;
  v_channel uuid;
  v_connection uuid;
  v_membership uuid;
  v_contact uuid;
  v_actor uuid;
  v_session text;
  v_instance text;
  v_channel_identity text;
  v_lid text := '987654321012345@lid';
  v_proof uuid;
  v_fingerprint bytea := decode(repeat('ab', 32), 'hex');
  v_resolved_lid text;
  v_proofs_before bigint;
BEGIN
  SELECT ch.account_id, ch.id, w.id, m.id, c.id, p.user_id,
         m.session_snapshot, m.instance_snapshot, ch.identity_key
    INTO v_account, v_channel, v_connection, v_membership, v_contact, v_actor,
         v_session, v_instance, v_channel_identity
  FROM public.whatsapp_channels ch
  JOIN public.whatsapp_channel_memberships m
    ON m.account_id=ch.account_id AND m.provider=ch.provider AND m.channel_id=ch.id
  JOIN public.whatsapp_connections w
    ON w.account_id=m.account_id AND w.provider=m.provider AND w.id=m.connection_id
  JOIN public.contacts c ON c.account_id=ch.account_id
  JOIN public.profiles p
    ON p.account_id=ch.account_id AND p.account_role::text IN ('owner','admin','agent')
  WHERE ch.provider='openwa' AND m.valid_until IS NULL
    AND w.status IN ('ready','connected') AND w.archived_at IS NULL
  LIMIT 1;

  IF NOT FOUND OR v_instance IS NOT NULL THEN
    RAISE NOTICE 'SOF98_NULL_INSTANCE_DYNAMIC_SMOKE_SKIPPED: no active null-instance OpenWA fixture';
    RETURN;
  END IF;
  IF v_session IS NULL OR v_channel_identity !~ '^e164:[1-9][0-9]{6,14}$' THEN
    RAISE EXCEPTION 'SOF98_NULL_INSTANCE_SCOPE_INVALID';
  END IF;
  IF EXISTS (
    SELECT 1 FROM wacrm_internal.inbox_recipient_identity_proofs
    WHERE account_id=v_account AND channel_id=v_channel AND connection_id=v_connection
      AND membership_id=v_membership AND revoked_at IS NULL AND superseded_at IS NULL
  ) OR EXISTS (
    SELECT 1 FROM wacrm_internal.inbox_recipient_identity_proofs
    WHERE account_id=v_account AND channel_id=v_channel AND connection_id=v_connection
      AND membership_id=v_membership AND native_lid=v_lid
      AND revoked_at IS NULL AND superseded_at IS NULL
  ) THEN
    RAISE NOTICE 'SOF98_NULL_INSTANCE_DYNAMIC_SMOKE_SKIPPED: existing active proof fixture';
    RETURN;
  END IF;

  SELECT count(*) INTO v_proofs_before FROM wacrm_internal.inbox_recipient_identity_proofs;

  BEGIN
    v_proof := public.inbox_record_recipient_identity_proof_v3(
      v_account, v_actor, v_contact, v_channel, v_connection, v_membership,
      v_lid, v_fingerprint, 1, v_session, v_instance, v_channel_identity
    );

    v_resolved_lid := public.inbox_resolve_recipient_identity_proof(
      v_account, v_contact, v_channel, v_connection, v_membership,
      v_fingerprint, 1, v_session, v_instance
    );
    IF v_resolved_lid IS DISTINCT FROM v_lid THEN
      RAISE EXCEPTION 'SOF98_NULL_INSTANCE_PROOF_DID_NOT_RESOLVE';
    END IF;

    UPDATE public.whatsapp_connections
    SET instance_id='sof98-null-instance-epoch-probe'
    WHERE account_id=v_account AND provider='openwa' AND id=v_connection;

    IF NOT EXISTS (
      SELECT 1 FROM public.whatsapp_channel_memberships
      WHERE id=v_membership AND valid_until IS NOT NULL
    ) THEN
      RAISE EXCEPTION 'SOF98_INSTANCE_TRANSITION_DID_NOT_CLOSE_MEMBERSHIP';
    END IF;

    v_resolved_lid := public.inbox_resolve_recipient_identity_proof(
      v_account, v_contact, v_channel, v_connection, v_membership,
      v_fingerprint, 1, v_session, v_instance
    );
    IF v_resolved_lid IS NOT NULL THEN
      RAISE EXCEPTION 'SOF98_STALE_NULL_INSTANCE_PROOF_STILL_RESOLVES';
    END IF;

    RAISE EXCEPTION 'SOF98_EXPECTED_NULL_INSTANCE_ROLLBACK';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'SOF98_EXPECTED_NULL_INSTANCE_ROLLBACK' THEN RAISE; END IF;
  END;

  IF (SELECT instance_id FROM public.whatsapp_connections
      WHERE account_id=v_account AND provider='openwa' AND id=v_connection) IS NOT NULL THEN
    RAISE EXCEPTION 'SOF98_NULL_INSTANCE_ROLLBACK_DID_NOT_RESTORE_CONNECTION';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.whatsapp_channel_memberships
    WHERE id=v_membership AND valid_until IS NULL
  ) THEN
    RAISE EXCEPTION 'SOF98_NULL_INSTANCE_ROLLBACK_DID_NOT_RESTORE_MEMBERSHIP';
  END IF;
  IF (SELECT count(*) FROM wacrm_internal.inbox_recipient_identity_proofs) <> v_proofs_before THEN
    RAISE EXCEPTION 'SOF98_NULL_INSTANCE_ROLLBACK_LEFT_PROOF';
  END IF;

  RAISE NOTICE 'SOF98_NULL_INSTANCE_SNAPSHOT_ROLLBACK_SMOKE_OK: null snapshot resolves; instance transition closes membership; rollback restores state';
END
$null_instance_epoch_smoke$;
