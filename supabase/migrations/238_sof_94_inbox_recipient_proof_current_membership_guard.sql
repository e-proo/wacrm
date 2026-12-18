-- SOF-94: require a ready current OpenWA membership at proof insertion.
-- Evidence fields are immutable; proofs can only be revoked or superseded once.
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

    IF NOT EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.account_id = NEW.account_id
        AND p.user_id = NEW.verified_by
        AND p.account_role::text IN ('owner', 'admin', 'agent')
    ) THEN
      RAISE EXCEPTION 'INBOX_RECIPIENT_PROOF_ACTOR' USING ERRCODE = '42501';
    END IF;

    PERFORM 1
    FROM public.whatsapp_channel_memberships m
    JOIN public.whatsapp_connections w
      ON w.account_id = m.account_id
     AND w.provider = m.provider
     AND w.id = m.connection_id
    WHERE m.account_id = NEW.account_id
      AND m.provider = 'openwa'
      AND m.channel_id = NEW.channel_id
      AND m.connection_id = NEW.connection_id
      AND m.id = NEW.membership_id
      AND m.valid_until IS NULL
      AND w.archived_at IS NULL
      AND EXISTS (
        SELECT 1 FROM public.inbox_read_ready_sessions(NEW.account_id) ready
        WHERE ready.channel_id = NEW.channel_id
          AND ready.connection_id = NEW.connection_id
      )
    FOR SHARE OF m, w;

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

REVOKE ALL ON FUNCTION wacrm_internal.inbox_guard_recipient_identity_proof()
  FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS inbox_guard_recipient_identity_proof
  ON wacrm_internal.inbox_recipient_identity_proofs;
CREATE TRIGGER inbox_guard_recipient_identity_proof
  BEFORE INSERT OR UPDATE ON wacrm_internal.inbox_recipient_identity_proofs
  FOR EACH ROW EXECUTE FUNCTION wacrm_internal.inbox_guard_recipient_identity_proof();

REVOKE DELETE ON TABLE wacrm_internal.inbox_recipient_identity_proofs FROM service_role;

COMMENT ON FUNCTION wacrm_internal.inbox_guard_recipient_identity_proof() IS
  'Enforces current ready OpenWA membership and actor on proof creation; evidence is immutable and may only be revoked or superseded once.';
