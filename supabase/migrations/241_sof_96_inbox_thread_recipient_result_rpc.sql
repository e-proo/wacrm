-- SOF-96: atomic contact-or-phone resolution result for Inbox thread creation.
-- Reuses SOF-94's transactional thread opener; this wrapper only owns contact
-- creation metadata and returns stable scope identifiers to the server route.

CREATE OR REPLACE FUNCTION wacrm_internal.inbox_open_thread_for_recipient_result(
  p_account uuid,
  p_actor uuid,
  p_contact uuid,
  p_phone text,
  p_name text,
  p_channel uuid,
  p_connection uuid,
  p_membership uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'wacrm_internal'
AS $function$
DECLARE
  v_contact uuid;
  v_thread uuid;
  v_conversation uuid;
  v_phone_digits text;
  v_contact_created boolean := false;
BEGIN
  IF p_account IS NULL OR p_actor IS NULL OR p_channel IS NULL
     OR p_connection IS NULL OR p_membership IS NULL THEN
    RAISE EXCEPTION 'INBOX_RECIPIENT_REQUIRED_SCOPE' USING ERRCODE = '22023';
  END IF;
  IF (p_contact IS NULL) = (p_phone IS NULL) THEN
    RAISE EXCEPTION 'INBOX_RECIPIENT_EXACTLY_ONE_TARGET' USING ERRCODE = '22023';
  END IF;
  IF p_name IS NOT NULL AND length(btrim(p_name)) > 120 THEN
    RAISE EXCEPTION 'INBOX_RECIPIENT_NAME_INVALID' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles pr
    WHERE pr.account_id = p_account AND pr.user_id = p_actor
      AND pr.account_role::text IN ('owner', 'admin', 'agent')
  ) THEN
    RAISE EXCEPTION 'INBOX_RECIPIENT_ACTOR' USING ERRCODE = '42501';
  END IF;

  IF p_contact IS NOT NULL THEN
    v_contact := p_contact;
  ELSE
    IF p_phone !~ '^\+?[1-9][0-9]{6,14}$' THEN
      RAISE EXCEPTION 'INBOX_RECIPIENT_PHONE_INVALID' USING ERRCODE = '22023';
    END IF;
    v_phone_digits := regexp_replace(p_phone, '[^0-9]', '', 'g');

    -- Serialize same-account phone resolution; the unique index remains the
    -- final concurrency guard for contacts created through other entry points.
    PERFORM pg_advisory_xact_lock(
      hashtextextended(p_account::text || ':inbox-recipient:' || v_phone_digits, 0)
    );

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

      IF v_contact IS NOT NULL THEN
        v_contact_created := true;
      ELSE
        SELECT c.id INTO STRICT v_contact
        FROM public.contacts c
        WHERE c.account_id = p_account AND c.phone_normalized = v_phone_digits;
      END IF;
    END IF;
  END IF;

  -- The existing SOF-94 RPC remains the single owner of conversation/thread
  -- creation, active membership checks, readiness and idempotency.
  v_thread := wacrm_internal.inbox_open_thread_for_recipient(
    p_account, p_actor, v_contact, NULL, NULL,
    p_channel, p_connection, p_membership
  );

  SELECT t.conversation_id INTO v_conversation
  FROM public.inbox_threads t
  WHERE t.account_id = p_account AND t.id = v_thread AND t.channel_id = p_channel;
  IF v_conversation IS NULL THEN
    RAISE EXCEPTION 'INBOX_RECIPIENT_THREAD_RESULT_MISSING' USING ERRCODE = 'P0002';
  END IF;

  RETURN jsonb_build_object(
    'contact_id', v_contact,
    'conversation_id', v_conversation,
    'thread_id', v_thread,
    'contact_resolution', CASE WHEN v_contact_created THEN 'created' ELSE 'reused' END
  );
END;
$function$;

REVOKE ALL ON FUNCTION wacrm_internal.inbox_open_thread_for_recipient_result(
  uuid, uuid, uuid, text, text, uuid, uuid, uuid
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION wacrm_internal.inbox_open_thread_for_recipient_result(
  uuid, uuid, uuid, text, text, uuid, uuid, uuid
) TO service_role;

CREATE OR REPLACE FUNCTION public.inbox_open_thread_for_recipient_result(
  p_account uuid,
  p_actor uuid,
  p_contact uuid,
  p_phone text,
  p_name text,
  p_channel uuid,
  p_connection uuid,
  p_membership uuid
)
RETURNS jsonb
LANGUAGE sql
SECURITY INVOKER
SET search_path TO 'pg_catalog', 'public', 'wacrm_internal'
AS $wrapper$
  SELECT wacrm_internal.inbox_open_thread_for_recipient_result(
    p_account, p_actor, p_contact, p_phone, p_name,
    p_channel, p_connection, p_membership
  );
$wrapper$;

REVOKE ALL ON FUNCTION public.inbox_open_thread_for_recipient_result(
  uuid, uuid, uuid, text, text, uuid, uuid, uuid
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.inbox_open_thread_for_recipient_result(
  uuid, uuid, uuid, text, text, uuid, uuid, uuid
) TO service_role;

COMMENT ON FUNCTION public.inbox_open_thread_for_recipient_result(
  uuid, uuid, uuid, text, text, uuid, uuid, uuid
) IS 'Service-role-only contact-or-phone Inbox opener. Reuses SOF-94 atomic thread creation and returns scoped IDs plus created/reused contact resolution; never sends messages.';
