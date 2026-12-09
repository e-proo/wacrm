-- SOF-94 initial additive recipient proof store and atomic thread opener.
-- The follow-up 237 migration tightens the 24-hour proof lifecycle and exposes
-- the private routine through a service-role-only SECURITY INVOKER facade.

CREATE TABLE wacrm_internal.inbox_recipient_identity_proofs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL,
  contact_id uuid NOT NULL,
  provider text NOT NULL DEFAULT 'openwa' CHECK (provider = 'openwa'),
  channel_id uuid NOT NULL,
  connection_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  native_lid text NOT NULL CHECK (native_lid ~ '^[0-9]{5,20}@lid$'),
  phone_fingerprint bytea NOT NULL CHECK (octet_length(phone_fingerprint) = 32),
  fingerprint_key_version integer NOT NULL CHECK (fingerprint_key_version > 0),
  evidence_source text NOT NULL DEFAULT 'openwa_reverse_lid'
    CHECK (evidence_source = 'openwa_reverse_lid'),
  verified_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  verified_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT inbox_recipient_identity_proofs_expiry_check
    CHECK (expires_at > verified_at),
  CONSTRAINT inbox_recipient_identity_proofs_account_fk
    FOREIGN KEY (account_id) REFERENCES public.accounts(id) ON DELETE CASCADE,
  CONSTRAINT inbox_recipient_identity_proofs_contact_scope_fk
    FOREIGN KEY (account_id, contact_id)
    REFERENCES public.contacts(account_id, id) ON DELETE CASCADE,
  CONSTRAINT inbox_recipient_identity_proofs_membership_scope_fk
    FOREIGN KEY (account_id, provider, channel_id, connection_id, membership_id)
    REFERENCES public.whatsapp_channel_memberships
      (account_id, provider, channel_id, connection_id, id) ON DELETE RESTRICT
);

CREATE INDEX inbox_recipient_identity_proofs_lookup_idx
  ON wacrm_internal.inbox_recipient_identity_proofs
    (account_id, contact_id, channel_id, connection_id, membership_id, verified_at DESC);

CREATE INDEX inbox_recipient_identity_proofs_expiry_idx
  ON wacrm_internal.inbox_recipient_identity_proofs (expires_at)
  WHERE revoked_at IS NULL;

ALTER TABLE wacrm_internal.inbox_recipient_identity_proofs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE wacrm_internal.inbox_recipient_identity_proofs
  FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA wacrm_internal TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE
  ON TABLE wacrm_internal.inbox_recipient_identity_proofs TO service_role;

COMMENT ON TABLE wacrm_internal.inbox_recipient_identity_proofs IS
  'Server-only, account/contact/channel/connection/membership-scoped OpenWA reverse-LID evidence. Stores keyed HMAC-SHA256 only; never plaintext phone numbers.';

CREATE OR REPLACE FUNCTION wacrm_internal.inbox_open_thread_for_recipient(
  p_account uuid,
  p_actor uuid,
  p_contact uuid,
  p_phone text,
  p_name text,
  p_channel uuid,
  p_connection uuid,
  p_membership uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'wacrm_internal'
AS $function$
DECLARE
  v_provider text;
  v_contact uuid;
  v_conversation uuid;
  v_thread uuid;
  v_phone_digits text;
  v_policy jsonb;
BEGIN
  IF p_account IS NULL OR p_actor IS NULL OR p_channel IS NULL
     OR p_connection IS NULL OR p_membership IS NULL THEN
    RAISE EXCEPTION 'INBOX_RECIPIENT_REQUIRED_SCOPE' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.profiles pr
    WHERE pr.account_id = p_account
      AND pr.user_id = p_actor
      AND pr.account_role::text IN ('owner', 'admin', 'agent')
  ) THEN
    RAISE EXCEPTION 'INBOX_RECIPIENT_ACTOR' USING ERRCODE = '42501';
  END IF;

  IF (p_contact IS NULL) = (p_phone IS NULL) THEN
    RAISE EXCEPTION 'INBOX_RECIPIENT_EXACTLY_ONE_TARGET' USING ERRCODE = '22023';
  END IF;

  -- Derive provider from the account-scoped channel; never trust caller input.
  SELECT ch.provider
    INTO v_provider
  FROM public.whatsapp_channels ch
  JOIN public.whatsapp_channel_memberships m
    ON m.account_id = ch.account_id
   AND m.provider = ch.provider
   AND m.channel_id = ch.id
  JOIN public.whatsapp_connections w
    ON w.account_id = m.account_id
   AND w.provider = m.provider
   AND w.id = m.connection_id
  WHERE ch.account_id = p_account
    AND ch.id = p_channel
    AND m.id = p_membership
    AND m.connection_id = p_connection
    AND m.valid_until IS NULL
    AND w.archived_at IS NULL
  FOR SHARE OF m, w;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'INBOX_RECIPIENT_MEMBERSHIP_SCOPE' USING ERRCODE = '42501';
  END IF;

  IF p_contact IS NOT NULL THEN
    SELECT c.id INTO v_contact
    FROM public.contacts c
    WHERE c.account_id = p_account
      AND c.id = p_contact;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'INBOX_RECIPIENT_CONTACT_SCOPE' USING ERRCODE = '42501';
    END IF;
  ELSE
    IF p_phone !~ '^\+[1-9][0-9]{6,14}$' THEN
      RAISE EXCEPTION 'INBOX_RECIPIENT_PHONE_INVALID' USING ERRCODE = '22023';
    END IF;
    v_phone_digits := substring(p_phone FROM 2);

    SELECT c.id INTO v_contact
    FROM public.contacts c
    WHERE c.account_id = p_account
      AND c.phone_normalized = v_phone_digits
    LIMIT 1;

    IF v_contact IS NULL THEN
      INSERT INTO public.contacts(user_id, account_id, phone, name)
      VALUES (p_actor, p_account, v_phone_digits, NULLIF(btrim(p_name), ''))
      ON CONFLICT (account_id, phone_normalized)
        WHERE phone_normalized <> ''
      DO NOTHING
      RETURNING id INTO v_contact;

      -- Re-resolve after a concurrent insert won the account/phone unique race.
      IF v_contact IS NULL THEN
        SELECT c.id INTO STRICT v_contact
        FROM public.contacts c
        WHERE c.account_id = p_account
          AND c.phone_normalized = v_phone_digits;
      END IF;
    END IF;
  END IF;

  INSERT INTO public.conversations(user_id, account_id, contact_id, status, unread_count)
  VALUES (p_actor, p_account, v_contact, 'pending', 0)
  ON CONFLICT (account_id, contact_id) DO NOTHING;

  SELECT c.id INTO STRICT v_conversation
  FROM public.conversations c
  WHERE c.account_id = p_account
    AND c.contact_id = v_contact;

  INSERT INTO public.inbox_threads(account_id, conversation_id, channel_id, provider)
  VALUES (p_account, v_conversation, p_channel, v_provider)
  ON CONFLICT (account_id, conversation_id, channel_id) DO NOTHING;

  SELECT t.id INTO STRICT v_thread
  FROM public.inbox_threads t
  WHERE t.account_id = p_account
    AND t.conversation_id = v_conversation
    AND t.channel_id = p_channel;

  -- Read-only thread creation is allowed without a resolved native recipient.
  -- Sending remains independently guarded by the existing dispatch policy.
  v_policy := public.inbox_policy_context(
    p_account, p_actor, v_thread, p_channel, p_connection
  );

  IF v_policy IS NULL
     OR v_policy->>'membership_id' IS DISTINCT FROM p_membership::text
     OR v_policy->>'ready' IS DISTINCT FROM 'true'
     OR v_policy->>'can_operate' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'INBOX_RECIPIENT_NOT_READY' USING ERRCODE = '42501';
  END IF;

  RETURN v_thread;
END;
$function$;

REVOKE ALL ON FUNCTION wacrm_internal.inbox_open_thread_for_recipient(
  uuid, uuid, uuid, text, text, uuid, uuid, uuid
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION wacrm_internal.inbox_open_thread_for_recipient(
  uuid, uuid, uuid, text, text, uuid, uuid, uuid
) TO service_role;
