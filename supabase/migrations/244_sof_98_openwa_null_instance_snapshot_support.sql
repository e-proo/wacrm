-- SOF-98: OpenWA gateways expose session IDs but not a separate instance ID.
-- Treat NULL as an explicit, exact instance snapshot and invalidate the
-- membership epoch if the connection later gains or changes an instance ID.

COMMENT ON COLUMN wacrm_internal.inbox_recipient_identity_proofs.instance_snapshot IS
  'Exact provider instance ID snapshot. NULL is a supported explicit value when the OpenWA gateway does not expose an instance identifier; transitions to/from a value invalidate the membership epoch.';

CREATE OR REPLACE FUNCTION wacrm_internal.inbox_guard_recipient_identity_proof()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO 'pg_catalog'
AS $function$
DECLARE
  v_now timestamptz := clock_timestamp();
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.verified_at := v_now;

    IF NEW.expires_at <= v_now
       OR NEW.expires_at > v_now + interval '24 hours' THEN
      RAISE EXCEPTION 'INBOX_RECIPIENT_PROOF_EXPIRY' USING ERRCODE = '23514';
    END IF;

    IF NEW.channel_identity_snapshot IS NULL
       OR NEW.channel_identity_snapshot !~ '^e164:[1-9][0-9]{6,14}$' THEN
      RAISE EXCEPTION 'INBOX_RECIPIENT_PROOF_CHANNEL_IDENTITY_REQUIRED' USING ERRCODE = '23514';
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.account_id = NEW.account_id
        AND p.user_id = NEW.verified_by
        AND p.account_role::text IN ('owner', 'admin', 'agent')
    ) THEN
      RAISE EXCEPTION 'INBOX_RECIPIENT_PROOF_ACTOR' USING ERRCODE = '42501';
    END IF;

    -- Lock in the same parent-to-child order as the epoch invalidators:
    -- channel, connection, then membership. This avoids a channel-update /
    -- proof-write deadlock while preserving the exact identity snapshot.
    PERFORM 1
    FROM public.whatsapp_channels ch
    WHERE ch.account_id = NEW.account_id
      AND ch.provider = 'openwa'
      AND ch.id = NEW.channel_id
      AND ch.identity_key = NEW.channel_identity_snapshot
    FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'INBOX_RECIPIENT_PROOF_MEMBERSHIP_NOT_READY' USING ERRCODE = '42501';
    END IF;

    PERFORM 1
    FROM public.whatsapp_connections w
    WHERE w.account_id = NEW.account_id
      AND w.provider = 'openwa'
      AND w.id = NEW.connection_id
      AND w.session_id = NEW.session_snapshot
      AND w.instance_id IS NOT DISTINCT FROM NEW.instance_snapshot
      AND w.status IN ('ready', 'connected')
      AND w.archived_at IS NULL
      AND regexp_replace(coalesce(w.phone_identity, ''), '^[+]', '') =
          split_part(NEW.channel_identity_snapshot, ':', 2)
    FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'INBOX_RECIPIENT_PROOF_MEMBERSHIP_NOT_READY' USING ERRCODE = '42501';
    END IF;

    PERFORM 1
    FROM public.whatsapp_channel_memberships m
    WHERE m.account_id = NEW.account_id
      AND m.provider = 'openwa'
      AND m.channel_id = NEW.channel_id
      AND m.connection_id = NEW.connection_id
      AND m.id = NEW.membership_id
      AND m.valid_until IS NULL
      AND m.session_snapshot = NEW.session_snapshot
      AND m.instance_snapshot IS NOT DISTINCT FROM NEW.instance_snapshot
      AND EXISTS (
        SELECT 1 FROM public.inbox_read_ready_sessions(NEW.account_id) ready
        WHERE ready.channel_id = NEW.channel_id
          AND ready.connection_id = NEW.connection_id
      )
    FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'INBOX_RECIPIENT_PROOF_MEMBERSHIP_NOT_READY' USING ERRCODE = '42501';
    END IF;

    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF (to_jsonb(NEW) - 'revoked_at' - 'superseded_at')
       IS DISTINCT FROM
       (to_jsonb(OLD) - 'revoked_at' - 'superseded_at') THEN
      RAISE EXCEPTION 'INBOX_RECIPIENT_PROOF_IMMUTABLE' USING ERRCODE = '23514';
    END IF;

    IF OLD.revoked_at IS NOT NULL OR OLD.superseded_at IS NOT NULL
       OR (NEW.revoked_at IS NULL AND NEW.superseded_at IS NULL)
       OR (NEW.revoked_at IS NOT NULL AND NEW.superseded_at IS NOT NULL) THEN
      RAISE EXCEPTION 'INBOX_RECIPIENT_PROOF_TERMINAL' USING ERRCODE = '23514';
    END IF;

    NEW.revoked_at := CASE WHEN NEW.revoked_at IS NOT NULL THEN v_now ELSE NULL END;
    NEW.superseded_at := CASE WHEN NEW.superseded_at IS NOT NULL THEN v_now ELSE NULL END;
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'INBOX_RECIPIENT_PROOF_OPERATION' USING ERRCODE = '42501';
END;
$function$;

CREATE OR REPLACE FUNCTION wacrm_internal.inbox_record_recipient_identity_proof_v3(
  p_account uuid, p_actor uuid, p_contact uuid, p_channel uuid,
  p_connection uuid, p_membership uuid, p_native_lid text,
  p_phone_fingerprint bytea, p_fingerprint_key_version integer,
  p_session_snapshot text, p_instance_snapshot text,
  p_channel_identity_snapshot text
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
     OR p_fingerprint_key_version IS NULL OR p_fingerprint_key_version <= 0
     OR p_session_snapshot IS NULL OR length(btrim(p_session_snapshot)) NOT BETWEEN 1 AND 512
     OR (p_instance_snapshot IS NOT NULL AND length(btrim(p_instance_snapshot)) NOT BETWEEN 1 AND 512)
     OR p_channel_identity_snapshot IS NULL
     OR p_channel_identity_snapshot !~ '^e164:[1-9][0-9]{6,14}$' THEN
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

  -- Lock in the same parent-to-child order as the epoch invalidators.
  PERFORM 1
  FROM public.whatsapp_channels ch
  WHERE ch.account_id = p_account
    AND ch.provider = 'openwa'
    AND ch.id = p_channel
    AND ch.identity_key = p_channel_identity_snapshot
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'INBOX_RECIPIENT_PROOF_MEMBERSHIP_NOT_READY' USING ERRCODE = '42501';
  END IF;

  PERFORM 1
  FROM public.whatsapp_connections w
  WHERE w.account_id = p_account
    AND w.provider = 'openwa'
    AND w.id = p_connection
    AND w.session_id = p_session_snapshot
    AND w.instance_id IS NOT DISTINCT FROM p_instance_snapshot
    AND w.archived_at IS NULL
    AND w.status IN ('ready', 'connected')
    AND regexp_replace(coalesce(w.phone_identity, ''), '^[+]', '') =
        split_part(p_channel_identity_snapshot, ':', 2)
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'INBOX_RECIPIENT_PROOF_MEMBERSHIP_NOT_READY' USING ERRCODE = '42501';
  END IF;

  PERFORM 1
  FROM public.whatsapp_channel_memberships m
  WHERE m.account_id = p_account
    AND m.provider = 'openwa'
    AND m.channel_id = p_channel
    AND m.connection_id = p_connection
    AND m.id = p_membership
    AND m.valid_until IS NULL
    AND m.session_snapshot = p_session_snapshot
    AND m.instance_snapshot IS NOT DISTINCT FROM p_instance_snapshot
    AND EXISTS (
      SELECT 1 FROM public.inbox_read_ready_sessions(p_account) ready
      WHERE ready.channel_id = p_channel
        AND ready.connection_id = p_connection
    )
  FOR SHARE;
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
     AND v_contact_proof.fingerprint_key_version = p_fingerprint_key_version
     AND v_contact_proof.session_snapshot = p_session_snapshot
     AND v_contact_proof.instance_snapshot IS NOT DISTINCT FROM p_instance_snapshot
     AND v_contact_proof.channel_identity_snapshot = p_channel_identity_snapshot THEN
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
    verified_by, expires_at, session_snapshot, instance_snapshot,
    channel_identity_snapshot
  ) VALUES (
    p_account, p_contact, 'openwa', p_channel, p_connection, p_membership,
    p_native_lid, p_phone_fingerprint, p_fingerprint_key_version,
    'openwa_reverse_lid', p_actor, v_now + interval '24 hours',
    p_session_snapshot, p_instance_snapshot, p_channel_identity_snapshot
  )
  RETURNING id INTO v_id;

  RETURN v_id;
EXCEPTION
  WHEN unique_violation THEN
    RAISE EXCEPTION 'INBOX_RECIPIENT_PROOF_CONFLICT' USING ERRCODE = '23505';
END;
$function$;

CREATE OR REPLACE FUNCTION wacrm_internal.inbox_resolve_recipient_identity_proof(
  p_account uuid, p_contact uuid, p_channel uuid, p_connection uuid,
  p_membership uuid, p_phone_fingerprint bytea, p_fingerprint_key_version integer,
  p_session_snapshot text, p_instance_snapshot text
)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'wacrm_internal'
AS $function$
DECLARE
  v_lid text;
BEGIN
  IF p_account IS NULL OR p_contact IS NULL OR p_channel IS NULL
     OR p_connection IS NULL OR p_membership IS NULL
     OR p_phone_fingerprint IS NULL OR octet_length(p_phone_fingerprint) <> 32
     OR p_fingerprint_key_version IS NULL OR p_fingerprint_key_version <= 0
     OR p_session_snapshot IS NULL THEN
    RETURN NULL;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.whatsapp_channel_memberships m
    JOIN public.whatsapp_connections w
      ON w.account_id = m.account_id AND w.provider = m.provider AND w.id = m.connection_id
    JOIN public.whatsapp_channels ch
      ON ch.account_id = m.account_id AND ch.provider = m.provider AND ch.id = m.channel_id
    WHERE m.account_id = p_account AND m.provider = 'openwa'
      AND m.channel_id = p_channel AND m.connection_id = p_connection
      AND m.id = p_membership AND m.valid_until IS NULL
      AND m.session_snapshot = p_session_snapshot
      AND m.instance_snapshot IS NOT DISTINCT FROM p_instance_snapshot
      AND w.session_id = p_session_snapshot AND w.instance_id IS NOT DISTINCT FROM p_instance_snapshot
      AND w.archived_at IS NULL AND w.status IN ('ready', 'connected')
      AND ch.identity_key ~ '^e164:[1-9][0-9]{6,14}$'
      AND regexp_replace(coalesce(w.phone_identity, ''), '^[+]', '') = split_part(ch.identity_key, ':', 2)
      AND EXISTS (
        SELECT 1 FROM public.inbox_read_ready_sessions(p_account) ready
        WHERE ready.channel_id = p_channel AND ready.connection_id = p_connection
      )
  ) THEN
    RETURN NULL;
  END IF;

  SELECT p.native_lid INTO v_lid
  FROM wacrm_internal.inbox_recipient_identity_proofs p
  JOIN public.whatsapp_channels ch
    ON ch.account_id = p.account_id
   AND ch.provider = p.provider
   AND ch.id = p.channel_id
  WHERE p.account_id = p_account AND p.contact_id = p_contact
    AND p.provider = 'openwa' AND p.channel_id = p_channel
    AND p.connection_id = p_connection AND p.membership_id = p_membership
    AND p.phone_fingerprint = p_phone_fingerprint
    AND p.fingerprint_key_version = p_fingerprint_key_version
    AND p.session_snapshot = p_session_snapshot
    AND p.instance_snapshot IS NOT DISTINCT FROM p_instance_snapshot
    AND p.channel_identity_snapshot = ch.identity_key
    AND p.expires_at > statement_timestamp()
    AND p.revoked_at IS NULL AND p.superseded_at IS NULL
  ORDER BY p.verified_at DESC, p.id DESC
  LIMIT 1;

  RETURN v_lid;
END;
$function$;

COMMENT ON FUNCTION public.inbox_resolve_recipient_identity_proof(
  uuid, uuid, uuid, uuid, uuid, bytea, integer, text, text
) IS 'Service-role-only resolver for current OpenWA membership, session, nullable-exact instance snapshot and channel-own-number-scoped LID proofs; exact phone fingerprint, expiry, revocation and epoch are required.';
