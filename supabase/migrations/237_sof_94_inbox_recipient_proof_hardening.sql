-- SOF-94 corrective hardening. Migration 236 is immutable.
ALTER TABLE wacrm_internal.inbox_recipient_identity_proofs
  ADD COLUMN superseded_at timestamptz;

ALTER TABLE wacrm_internal.inbox_recipient_identity_proofs
  ADD CONSTRAINT inbox_recipient_identity_proofs_max_age_check
    CHECK (expires_at <= verified_at + interval '24 hours'),
  ADD CONSTRAINT inbox_recipient_identity_proofs_terminal_state_check
    CHECK (NOT (revoked_at IS NOT NULL AND superseded_at IS NOT NULL));

CREATE UNIQUE INDEX inbox_recipient_identity_proofs_one_current_contact_scope_uidx
  ON wacrm_internal.inbox_recipient_identity_proofs
    (account_id, contact_id, channel_id, connection_id, membership_id)
  WHERE revoked_at IS NULL AND superseded_at IS NULL;

CREATE UNIQUE INDEX inbox_recipient_identity_proofs_one_current_lid_scope_uidx
  ON wacrm_internal.inbox_recipient_identity_proofs
    (account_id, channel_id, connection_id, membership_id, native_lid)
  WHERE revoked_at IS NULL AND superseded_at IS NULL;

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
    SELECT 1 FROM public.profiles pr
    WHERE pr.account_id = p_account AND pr.user_id = p_actor
      AND pr.account_role::text IN ('owner', 'admin', 'agent')
  ) THEN
    RAISE EXCEPTION 'INBOX_RECIPIENT_ACTOR' USING ERRCODE = '42501';
  END IF;

  IF (p_contact IS NULL) = (p_phone IS NULL) THEN
    RAISE EXCEPTION 'INBOX_RECIPIENT_EXACTLY_ONE_TARGET' USING ERRCODE = '22023';
  END IF;

  SELECT ch.provider INTO v_provider
  FROM public.whatsapp_channels ch
  JOIN public.whatsapp_channel_memberships m
    ON m.account_id = ch.account_id AND m.provider = ch.provider AND m.channel_id = ch.id
  JOIN public.whatsapp_connections w
    ON w.account_id = m.account_id AND w.provider = m.provider AND w.id = m.connection_id
  WHERE ch.account_id = p_account AND ch.id = p_channel
    AND m.id = p_membership AND m.connection_id = p_connection
    AND m.valid_until IS NULL AND w.archived_at IS NULL
  FOR SHARE OF m, w;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'INBOX_RECIPIENT_MEMBERSHIP_SCOPE' USING ERRCODE = '42501';
  END IF;

  IF p_contact IS NOT NULL THEN
    SELECT c.id INTO v_contact
    FROM public.contacts c
    WHERE c.account_id = p_account AND c.id = p_contact
      AND regexp_replace(c.phone, '[^0-9]', '', 'g') ~ '^[1-9][0-9]{6,14}$';
    IF NOT FOUND THEN
      RAISE EXCEPTION 'INBOX_RECIPIENT_CONTACT_SCOPE_OR_PHONE' USING ERRCODE = '42501';
    END IF;
  ELSE
    IF p_phone !~ '^\+?[1-9][0-9]{6,14}$' THEN
      RAISE EXCEPTION 'INBOX_RECIPIENT_PHONE_INVALID' USING ERRCODE = '22023';
    END IF;
    v_phone_digits := regexp_replace(p_phone, '[^0-9]', '', 'g');

    SELECT c.id INTO v_contact
    FROM public.contacts c
    WHERE c.account_id = p_account AND c.phone_normalized = v_phone_digits
    LIMIT 1;

    IF v_contact IS NULL THEN
      INSERT INTO public.contacts(user_id, account_id, phone, name)
      VALUES (p_actor, p_account, '+' || v_phone_digits, NULLIF(btrim(p_name), ''))
      ON CONFLICT (account_id, phone_normalized)
        WHERE phone_normalized <> ''
      DO NOTHING
      RETURNING id INTO v_contact;

      IF v_contact IS NULL THEN
        SELECT c.id INTO STRICT v_contact
        FROM public.contacts c
        WHERE c.account_id = p_account AND c.phone_normalized = v_phone_digits;
      END IF;
    END IF;
  END IF;

  INSERT INTO public.conversations(user_id, account_id, contact_id, status, unread_count)
  VALUES (p_actor, p_account, v_contact, 'pending', 0)
  ON CONFLICT (account_id, contact_id) DO NOTHING;

  SELECT c.id INTO STRICT v_conversation
  FROM public.conversations c
  WHERE c.account_id = p_account AND c.contact_id = v_contact;

  INSERT INTO public.inbox_threads(account_id, conversation_id, channel_id, provider)
  VALUES (p_account, v_conversation, p_channel, v_provider)
  ON CONFLICT (account_id, conversation_id, channel_id) DO NOTHING;

  SELECT t.id INTO STRICT v_thread
  FROM public.inbox_threads t
  WHERE t.account_id = p_account
    AND t.conversation_id = v_conversation
    AND t.channel_id = p_channel;

  v_policy := public.inbox_policy_context(
    p_account, p_actor, v_thread, p_channel, p_connection
  );

  -- Recipient may be NULL for an unresolved historical LID. Opening remains
  -- read-only; the existing send policy independently requires a recipient.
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

CREATE OR REPLACE FUNCTION public.inbox_open_thread_for_recipient(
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
LANGUAGE sql
SECURITY INVOKER
SET search_path TO 'pg_catalog', 'public', 'wacrm_internal'
AS $wrapper$
  SELECT wacrm_internal.inbox_open_thread_for_recipient(
    p_account, p_actor, p_contact, p_phone, p_name,
    p_channel, p_connection, p_membership
  );
$wrapper$;

REVOKE ALL ON FUNCTION public.inbox_open_thread_for_recipient(
  uuid, uuid, uuid, text, text, uuid, uuid, uuid
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.inbox_open_thread_for_recipient(
  uuid, uuid, uuid, text, text, uuid, uuid, uuid
) TO service_role;

COMMENT ON FUNCTION public.inbox_open_thread_for_recipient(
  uuid, uuid, uuid, text, text, uuid, uuid, uuid
) IS 'Service-role-only transactional recipient thread opener. Accepts existing contact or unambiguous international phone; never sends a message and permits unresolved OpenWA recipient threads in read-only state.';
