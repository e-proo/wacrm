-- SOF-95: server-only, current-membership proof recording RPC.
-- The proof table and lifecycle constraints were introduced by SOF-94.
CREATE OR REPLACE FUNCTION wacrm_internal.inbox_record_recipient_identity_proof(
  p_account uuid, p_actor uuid, p_contact uuid, p_channel uuid,
  p_connection uuid, p_membership uuid, p_native_lid text,
  p_phone_fingerprint bytea, p_fingerprint_key_version integer
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'wacrm_internal'
AS $function$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_contact_proof wacrm_internal.inbox_recipient_identity_proofs%ROWTYPE;
  v_lid_proof wacrm_internal.inbox_recipient_identity_proofs%ROWTYPE;
  v_id uuid;
BEGIN
  IF p_account IS NULL OR p_actor IS NULL OR p_contact IS NULL
     OR p_channel IS NULL OR p_connection IS NULL OR p_membership IS NULL
     OR p_native_lid IS NULL OR p_native_lid !~ '^[0-9]{5,20}@lid$'
     OR p_phone_fingerprint IS NULL OR octet_length(p_phone_fingerprint) <> 32
     OR p_fingerprint_key_version IS NULL OR p_fingerprint_key_version <= 0 THEN
    RAISE EXCEPTION 'INBOX_RECIPIENT_PROOF_INVALID_INPUT' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.account_id = p_account AND p.user_id = p_actor
      AND p.account_role::text IN ('owner', 'admin', 'agent')
  ) THEN
    RAISE EXCEPTION 'INBOX_RECIPIENT_PROOF_ACTOR' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.contacts c
    WHERE c.account_id = p_account AND c.id = p_contact
  ) THEN
    RAISE EXCEPTION 'INBOX_RECIPIENT_PROOF_CONTACT_SCOPE' USING ERRCODE = '42501';
  END IF;

  PERFORM 1
  FROM public.whatsapp_channel_memberships m
  JOIN public.whatsapp_connections w
    ON w.account_id = m.account_id AND w.provider = m.provider AND w.id = m.connection_id
  WHERE m.account_id = p_account AND m.provider = 'openwa'
    AND m.channel_id = p_channel AND m.connection_id = p_connection
    AND m.id = p_membership AND m.valid_until IS NULL
    AND w.archived_at IS NULL AND w.status IN ('ready', 'connected')
    AND EXISTS (
      SELECT 1 FROM public.inbox_read_ready_sessions(p_account) ready
      WHERE ready.channel_id = p_channel AND ready.connection_id = p_connection
    )
  FOR SHARE OF m, w;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'INBOX_RECIPIENT_PROOF_MEMBERSHIP_NOT_READY' USING ERRCODE = '42501';
  END IF;

  SELECT p.* INTO v_contact_proof
  FROM wacrm_internal.inbox_recipient_identity_proofs p
  WHERE p.account_id = p_account AND p.contact_id = p_contact
    AND p.channel_id = p_channel AND p.connection_id = p_connection
    AND p.membership_id = p_membership
    AND p.revoked_at IS NULL AND p.superseded_at IS NULL
  FOR UPDATE;

  SELECT p.* INTO v_lid_proof
  FROM wacrm_internal.inbox_recipient_identity_proofs p
  WHERE p.account_id = p_account AND p.channel_id = p_channel
    AND p.connection_id = p_connection AND p.membership_id = p_membership
    AND p.native_lid = p_native_lid
    AND p.revoked_at IS NULL AND p.superseded_at IS NULL
  FOR UPDATE;

  IF v_lid_proof.id IS NOT NULL
     AND v_lid_proof.contact_id <> p_contact
     AND v_lid_proof.expires_at > v_now THEN
    RAISE EXCEPTION 'INBOX_RECIPIENT_PROOF_CONFLICT' USING ERRCODE = '23505';
  END IF;

  IF v_contact_proof.id IS NOT NULL
     AND v_contact_proof.expires_at > v_now
     AND v_contact_proof.native_lid = p_native_lid
     AND v_contact_proof.phone_fingerprint = p_phone_fingerprint
     AND v_contact_proof.fingerprint_key_version = p_fingerprint_key_version THEN
    RETURN v_contact_proof.id;
  END IF;

  IF v_contact_proof.id IS NOT NULL THEN
    UPDATE wacrm_internal.inbox_recipient_identity_proofs
    SET superseded_at = v_now
    WHERE id = v_contact_proof.id
      AND revoked_at IS NULL AND superseded_at IS NULL;
  END IF;

  IF v_lid_proof.id IS NOT NULL
     AND (v_contact_proof.id IS NULL OR v_lid_proof.id <> v_contact_proof.id) THEN
    UPDATE wacrm_internal.inbox_recipient_identity_proofs
    SET superseded_at = v_now
    WHERE id = v_lid_proof.id
      AND revoked_at IS NULL AND superseded_at IS NULL;
  END IF;

  INSERT INTO wacrm_internal.inbox_recipient_identity_proofs (
    account_id, contact_id, provider, channel_id, connection_id, membership_id,
    native_lid, phone_fingerprint, fingerprint_key_version, evidence_source,
    verified_by, expires_at
  ) VALUES (
    p_account, p_contact, 'openwa', p_channel, p_connection, p_membership,
    p_native_lid, p_phone_fingerprint, p_fingerprint_key_version,
    'openwa_reverse_lid', p_actor, v_now + interval '24 hours'
  )
  RETURNING id INTO v_id;
  RETURN v_id;
EXCEPTION
  WHEN unique_violation THEN
    RAISE EXCEPTION 'INBOX_RECIPIENT_PROOF_CONFLICT' USING ERRCODE = '23505';
END;
$function$;

REVOKE ALL ON FUNCTION wacrm_internal.inbox_record_recipient_identity_proof(
  uuid, uuid, uuid, uuid, uuid, uuid, text, bytea, integer
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION wacrm_internal.inbox_record_recipient_identity_proof(
  uuid, uuid, uuid, uuid, uuid, uuid, text, bytea, integer
) TO service_role;

CREATE OR REPLACE FUNCTION public.inbox_record_recipient_identity_proof(
  p_account uuid, p_actor uuid, p_contact uuid, p_channel uuid,
  p_connection uuid, p_membership uuid, p_native_lid text,
  p_phone_fingerprint bytea, p_fingerprint_key_version integer
)
RETURNS uuid
LANGUAGE sql
SECURITY INVOKER
SET search_path TO 'pg_catalog', 'public', 'wacrm_internal'
AS $wrapper$
  SELECT wacrm_internal.inbox_record_recipient_identity_proof(
    p_account, p_actor, p_contact, p_channel, p_connection, p_membership,
    p_native_lid, p_phone_fingerprint, p_fingerprint_key_version
  );
$wrapper$;

REVOKE ALL ON FUNCTION public.inbox_record_recipient_identity_proof(
  uuid, uuid, uuid, uuid, uuid, uuid, text, bytea, integer
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.inbox_record_recipient_identity_proof(
  uuid, uuid, uuid, uuid, uuid, uuid, text, bytea, integer
) TO service_role;

COMMENT ON FUNCTION public.inbox_record_recipient_identity_proof(
  uuid, uuid, uuid, uuid, uuid, uuid, text, bytea, integer
) IS 'Service-role-only, current OpenWA membership-scoped reverse-LID proof recorder. Stores only keyed HMAC fingerprints and expires proofs within 24 hours.';

     OR p_phone_fingerprint IS NULL OR octet_length(p_phone_fingerprint) <> 32
     OR p_fingerprint_key_version IS NULL OR p_fingerprint_key_version <= 0 THEN
    RAISE EXCEPTION 'INBOX_RECIPIENT_PROOF_INVALID_INPUT' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.account_id = p_account AND p.user_id = p_actor
      AND p.account_role::text IN ('owner', 'admin', 'agent')
  ) THEN
    RAISE EXCEPTION 'INBOX_RECIPIENT_PROOF_ACTOR' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.contacts c
    WHERE c.account_id = p_account AND c.id = p_contact
  ) THEN
    RAISE EXCEPTION 'INBOX_RECIPIENT_PROOF_CONTACT_SCOPE' USING ERRCODE = '42501';
  END IF;

  PERFORM 1
  FROM public.whatsapp_channel_memberships m
  JOIN public.whatsapp_connections w
    ON w.account_id = m.account_id AND w.provider = m.provider AND w.id = m.connection_id
  WHERE m.account_id = p_account AND m.provider = 'openwa'
    AND m.channel_id = p_channel AND m.connection_id = p_connection
    AND m.id = p_membership AND m.valid_until IS NULL
    AND w.archived_at IS NULL AND w.status IN ('ready', 'connected')
    AND EXISTS (
      SELECT 1 FROM public.inbox_read_ready_sessions(p_account) ready
      WHERE ready.channel_id = p_channel AND ready.connection_id = p_connection
    )
  FOR SHARE OF m, w;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'INBOX_RECIPIENT_PROOF_MEMBERSHIP_NOT_READY' USING ERRCODE = '42501';
  END IF;

  SELECT p.* INTO v_contact_proof
  FROM wacrm_internal.inbox_recipient_identity_proofs p
  WHERE p.account_id = p_account AND p.contact_id = p_contact
    AND p.channel_id = p_channel AND p.connection_id = p_connection
    AND p.membership_id = p_membership
    AND p.revoked_at IS NULL AND p.superseded_at IS NULL
  FOR UPDATE;

  SELECT p.* INTO v_lid_proof
  FROM wacrm_internal.inbox_recipient_identity_proofs p
  WHERE p.account_id = p_account AND p.channel_id = p_channel
    AND p.connection_id = p_connection AND p.membership_id = p_membership
    AND p.native_lid = p_native_lid
    AND p.revoked_at IS NULL AND p.superseded_at IS NULL
  FOR UPDATE;

  IF v_lid_proof.id IS NOT NULL
     AND v_lid_proof.contact_id <> p_contact
     AND v_lid_proof.expires_at > v_now THEN
    RAISE EXCEPTION 'INBOX_RECIPIENT_PROOF_CONFLICT' USING ERRCODE = '23505';
  END IF;

  IF v_contact_proof.id IS NOT NULL
     AND v_contact_proof.expires_at > v_now
     AND v_contact_proof.native_lid = p_native_lid
     AND v_contact_proof.phone_fingerprint = p_phone_fingerprint
     AND v_contact_proof.fingerprint_key_version = p_fingerprint_key_version THEN
    RETURN v_contact_proof.id;
  END IF;

  IF v_contact_proof.id IS NOT NULL THEN
    UPDATE wacrm_internal.inbox_recipient_identity_proofs
    SET superseded_at = v_now
    WHERE id = v_contact_proof.id
      AND revoked_at IS NULL AND superseded_at IS NULL;
  END IF;

  IF v_lid_proof.id IS NOT NULL
     AND (v_contact_proof.id IS NULL OR v_lid_proof.id <> v_contact_proof.id) THEN
    UPDATE wacrm_internal.inbox_recipient_identity_proofs
    SET superseded_at = v_now
    WHERE id = v_lid_proof.id
      AND revoked_at IS NULL AND superseded_at IS NULL;
  END IF;

  INSERT INTO wacrm_internal.inbox_recipient_identity_proofs (
    account_id, contact_id, provider, channel_id, connection_id, membership_id,
    native_lid, phone_fingerprint, fingerprint_key_version, evidence_source,
    verified_by, expires_at
  ) VALUES (
    p_account, p_contact, 'openwa', p_channel, p_connection, p_membership,
    p_native_lid, p_phone_fingerprint, p_fingerprint_key_version,
    'openwa_reverse_lid', p_actor, v_now + interval '24 hours'
  )
  RETURNING id INTO v_id;
  RETURN v_id;
EXCEPTION
  WHEN unique_violation THEN
    RAISE EXCEPTION 'INBOX_RECIPIENT_PROOF_CONFLICT' USING ERRCODE = '23505';
END;
$function$;

REVOKE ALL ON FUNCTION wacrm_internal.inbox_record_recipient_identity_proof(
  uuid, uuid, uuid, uuid, uuid, uuid, text, bytea, integer
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION wacrm_internal.inbox_record_recipient_identity_proof(
  uuid, uuid, uuid, uuid, uuid, uuid, text, bytea, integer
) TO service_role;

CREATE OR REPLACE FUNCTION public.inbox_record_recipient_identity_proof(
  p_account uuid, p_actor uuid, p_contact uuid, p_channel uuid,
  p_connection uuid, p_membership uuid, p_native_lid text,
  p_phone_fingerprint bytea, p_fingerprint_key_version integer
)
RETURNS uuid
LANGUAGE sql
SECURITY INVOKER
SET search_path TO 'pg_catalog', 'public', 'wacrm_internal'
AS $wrapper$
  SELECT wacrm_internal.inbox_record_recipient_identity_proof(
    p_account, p_actor, p_contact, p_channel, p_connection, p_membership,
    p_native_lid, p_phone_fingerprint, p_fingerprint_key_version
  );
$wrapper$;

REVOKE ALL ON FUNCTION public.inbox_record_recipient_identity_proof(
  uuid, uuid, uuid, uuid, uuid, uuid, text, bytea, integer
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.inbox_record_recipient_identity_proof(
  uuid, uuid, uuid, uuid, uuid, uuid, text, bytea, integer
) TO service_role;

COMMENT ON FUNCTION public.inbox_record_recipient_identity_proof(
  uuid, uuid, uuid, uuid, uuid, uuid, text, bytea, integer
) IS 'Service-role-only, current OpenWA membership-scoped reverse-LID proof recorder. Stores only keyed HMAC fingerprints and expires proofs within 24 hours.';
