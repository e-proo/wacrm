-- REFERENCE SNAPSHOT ONLY — NOT A SUPABASE CLI MIGRATION.
-- Supabase CLI migration history uses 14-digit timestamp prefixes. This
-- numeric file is retained for review/reference only; it is not applied by
-- `supabase db reset` or `supabase db push`. Do not infer TEST/Production
-- application from this file; use the timestamped ledger migrations instead.

-- SOF-103 evidence-only migration. CLI-created file 20261209002232 was renamed
-- to 245 to follow the mixed-version repository order (after 244).
-- No hosted deployment before clean replay and security review.
-- No seed, gate activation, provider call, Pilot grant copy, or authorization.
-- Evidence only: no existing reserve/claim/dispatch function reads this ledger.

CREATE TABLE wacrm_internal.agent_task_recipient_consent_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES public.accounts(id),
  contact_id uuid NOT NULL,
  provider text NOT NULL DEFAULT 'openwa' CHECK (provider = 'openwa'),
  connection_id uuid NOT NULL,
  channel_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  purpose text NOT NULL DEFAULT 'agent_task_explicit' CHECK (purpose = 'agent_task_explicit'),
  actor_id uuid NOT NULL REFERENCES auth.users(id),
  request_id uuid NOT NULL,
  revision bigint NOT NULL CHECK (revision > 0),
  action text NOT NULL CHECK (action IN ('grant','revoke')),
  source text,
  identity_fingerprint bytea,
  fingerprint_key_version integer,
  attested_at timestamptz,
  expires_at timestamptz,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT task_recipient_consent_contact_fk
    FOREIGN KEY (account_id,contact_id) REFERENCES public.contacts(account_id,id),
  CONSTRAINT task_recipient_consent_route_fk
    FOREIGN KEY (account_id,provider,channel_id,connection_id,membership_id)
    REFERENCES public.whatsapp_channel_memberships(account_id,provider,channel_id,connection_id,id),
  CONSTRAINT task_recipient_consent_request_unique UNIQUE (account_id,request_id),
  CONSTRAINT task_recipient_consent_revision_unique
    UNIQUE (account_id,contact_id,connection_id,membership_id,purpose,revision),
  CONSTRAINT task_recipient_consent_event_shape CHECK (
    (action='grant' AND source IS NOT NULL AND source='phone_call'
      AND identity_fingerprint IS NOT NULL AND octet_length(identity_fingerprint)=32
      AND fingerprint_key_version IS NOT NULL AND fingerprint_key_version=1
      AND attested_at IS NOT NULL AND expires_at IS NOT NULL
      AND attested_at<=recorded_at AND expires_at>recorded_at
      AND expires_at<=attested_at+interval '24 hours')
    OR
    (action='revoke' AND source IS NULL AND identity_fingerprint IS NULL
      AND fingerprint_key_version IS NULL AND attested_at IS NULL AND expires_at IS NULL)
  )
);
ALTER TABLE wacrm_internal.agent_task_recipient_consent_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON wacrm_internal.agent_task_recipient_consent_events
  FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT ON wacrm_internal.agent_task_recipient_consent_events TO service_role;
CREATE POLICY task_recipient_consent_service_read
  ON wacrm_internal.agent_task_recipient_consent_events FOR SELECT TO service_role USING (true);
CREATE POLICY task_recipient_consent_service_append
  ON wacrm_internal.agent_task_recipient_consent_events FOR INSERT TO service_role WITH CHECK (true);
COMMENT ON TABLE wacrm_internal.agent_task_recipient_consent_events IS
  'Independent evidence only; append-only for service role. Neither positive consent nor current membership alone permits sending. No raw phone or JID. Never backfill from Pilot.';

-- Trusted server caller must derive actor from verified auth and fingerprint
-- from the canonical current membership resolver, NOT from request JSON.
-- SECURITY INVOKER intentionally mirrors W07; this does not grant browser access.
-- First release must add explicit pinned TEST writer gate in the server route,
-- validated SQL admission gate and final dispatch fence before use.
CREATE FUNCTION public.record_agent_task_recipient_consent(
  p_account uuid,p_contact uuid,p_connection uuid,p_channel uuid,p_membership uuid,
  p_actor uuid,p_action text,p_request uuid,p_expected_revision bigint,
  p_identity_fingerprint bytea,p_attested_at timestamptz,p_expires_at timestamptz
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=''
AS $fn$
DECLARE
  v_previous wacrm_internal.agent_task_recipient_consent_events%ROWTYPE;
  v_request wacrm_internal.agent_task_recipient_consent_events%ROWTYPE;
  v_revision bigint;
  v_now timestamptz;
BEGIN
  IF p_account IS NULL OR p_contact IS NULL OR p_connection IS NULL
    OR p_channel IS NULL OR p_membership IS NULL OR p_actor IS NULL OR p_request IS NULL
    OR p_expected_revision IS NULL OR p_expected_revision<0 OR p_expected_revision>=2147483647
    OR p_action IS NULL OR p_action NOT IN ('grant','revoke')
    OR (p_action='grant' AND (p_identity_fingerprint IS NULL
      OR pg_catalog.octet_length(p_identity_fingerprint)<>32
      OR p_attested_at IS NULL OR p_expires_at IS NULL))
    OR (p_action='revoke' AND (p_identity_fingerprint IS NOT NULL
      OR p_attested_at IS NOT NULL OR p_expires_at IS NOT NULL))
  THEN RETURN pg_catalog.jsonb_build_object('updated',false,'reason','invalid_request'); END IF;

  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.account_id=p_account
    AND p.user_id=p_actor AND p.account_role::text IN ('owner','admin'))
  THEN RETURN pg_catalog.jsonb_build_object('updated',false,'reason','actor_forbidden'); END IF;

  -- Serialize request identity and revisions per account (hash collisions can
  -- only serialize unrelated evidence writes). No provider I/O under this lock.
  -- Repeat role check after waiting.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('sof103-evidence:'||p_account::text));
  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.account_id=p_account
    AND p.user_id=p_actor AND p.account_role::text IN ('owner','admin'))
  THEN RETURN pg_catalog.jsonb_build_object('updated',false,'reason','actor_forbidden'); END IF;

  SELECT * INTO v_request FROM wacrm_internal.agent_task_recipient_consent_events
    WHERE account_id=p_account AND request_id=p_request;
  IF FOUND THEN
    IF v_request.contact_id=p_contact AND v_request.connection_id=p_connection
       AND v_request.channel_id=p_channel AND v_request.membership_id=p_membership
       AND v_request.actor_id=p_actor AND v_request.action=p_action
       AND v_request.revision=p_expected_revision+1
       AND v_request.identity_fingerprint IS NOT DISTINCT FROM p_identity_fingerprint
       AND v_request.attested_at IS NOT DISTINCT FROM p_attested_at
       AND v_request.expires_at IS NOT DISTINCT FROM p_expires_at
    THEN RETURN pg_catalog.jsonb_build_object('updated',false,'idempotent',true,'revision',v_request.revision); END IF;
    RETURN pg_catalog.jsonb_build_object('updated',false,'reason','request_conflict');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.contacts c WHERE c.account_id=p_account AND c.id=p_contact)
    OR NOT EXISTS (SELECT 1 FROM public.whatsapp_channel_memberships m
      WHERE m.account_id=p_account AND m.provider='openwa' AND m.channel_id=p_channel
        AND m.connection_id=p_connection AND m.id=p_membership)
  THEN RETURN pg_catalog.jsonb_build_object('updated',false,'reason','scope_mismatch'); END IF;

  SELECT * INTO v_previous FROM wacrm_internal.agent_task_recipient_consent_events
    WHERE account_id=p_account AND contact_id=p_contact AND connection_id=p_connection
      AND membership_id=p_membership AND purpose='agent_task_explicit'
    ORDER BY revision DESC LIMIT 1;
  v_revision:=COALESCE(v_previous.revision,0);
  IF v_revision<>p_expected_revision
  THEN RETURN pg_catalog.jsonb_build_object('updated',false,'reason','revision_conflict','revision',v_revision); END IF;

  v_now:=pg_catalog.clock_timestamp();
  IF p_action='grant' THEN
    -- Never grant against archived/disconnected or superseded route membership.
    IF NOT EXISTS (SELECT 1 FROM public.whatsapp_channel_memberships m
      JOIN public.whatsapp_connections c
        ON c.account_id=m.account_id AND c.provider=m.provider AND c.id=m.connection_id
      WHERE m.account_id=p_account AND m.provider='openwa' AND m.channel_id=p_channel
        AND m.connection_id=p_connection AND m.id=p_membership AND m.valid_until IS NULL
        AND m.valid_from<=v_now AND c.archived_at IS NULL AND c.status IN ('ready','connected')
        AND c.session_id IS NOT NULL AND m.session_snapshot=c.session_id
        AND m.instance_snapshot IS NOT DISTINCT FROM c.instance_id)
    THEN RETURN pg_catalog.jsonb_build_object('updated',false,'reason','route_not_current'); END IF;
    IF p_attested_at>v_now OR p_expires_at<=v_now OR p_expires_at>p_attested_at+interval '24 hours'
    THEN RETURN pg_catalog.jsonb_build_object('updated',false,'reason','consent_time_invalid'); END IF;
  ELSE
    -- Revocation remains possible for an old route; never requires readiness.
    IF v_previous.action IS DISTINCT FROM 'grant'
    THEN RETURN pg_catalog.jsonb_build_object('updated',false,'reason','consent_not_active'); END IF;
  END IF;

  INSERT INTO wacrm_internal.agent_task_recipient_consent_events
    (account_id,contact_id,connection_id,channel_id,membership_id,actor_id,request_id,
     revision,action,source,identity_fingerprint,fingerprint_key_version,attested_at,expires_at,recorded_at)
  VALUES (p_account,p_contact,p_connection,p_channel,p_membership,p_actor,p_request,
    v_revision+1,p_action,CASE WHEN p_action='grant' THEN 'phone_call' END,
    p_identity_fingerprint,CASE WHEN p_action='grant' THEN 1 END,p_attested_at,p_expires_at,v_now);
  RETURN pg_catalog.jsonb_build_object('updated',true,'revision',v_revision+1,'action',p_action);
END $fn$;
REVOKE ALL ON FUNCTION public.record_agent_task_recipient_consent(uuid,uuid,uuid,uuid,uuid,uuid,text,uuid,bigint,bytea,timestamptz,timestamptz)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.record_agent_task_recipient_consent(uuid,uuid,uuid,uuid,uuid,uuid,text,uuid,bigint,bytea,timestamptz,timestamptz)
  TO service_role;

-- Evidence classification only. Never use this result as send authorization.
-- Caller must recompute the HMAC from trusted current canonical identity.
CREATE FUNCTION public.inspect_agent_task_recipient_consent(
  p_account uuid,p_contact uuid,p_connection uuid,p_channel uuid,p_membership uuid,
  p_identity_fingerprint bytea
) RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path=''
AS $fn$
DECLARE
  v_event wacrm_internal.agent_task_recipient_consent_events%ROWTYPE;
  v_now timestamptz:=pg_catalog.clock_timestamp();
BEGIN
  IF p_account IS NULL OR p_contact IS NULL OR p_connection IS NULL
    OR p_channel IS NULL OR p_membership IS NULL OR p_identity_fingerprint IS NULL
    OR pg_catalog.octet_length(p_identity_fingerprint)<>32
  THEN RETURN 'recipient_identity_unverified'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.contacts c
      WHERE c.account_id=p_account AND c.id=p_contact)
    OR NOT EXISTS (SELECT 1 FROM public.whatsapp_channel_memberships m
      JOIN public.whatsapp_connections c
        ON c.account_id=m.account_id AND c.provider=m.provider AND c.id=m.connection_id
      WHERE m.account_id=p_account AND m.provider='openwa' AND m.channel_id=p_channel
        AND m.connection_id=p_connection AND m.id=p_membership AND m.valid_until IS NULL
        AND m.valid_from<=v_now AND c.archived_at IS NULL AND c.status IN ('ready','connected')
        AND c.session_id IS NOT NULL AND m.session_snapshot=c.session_id
        AND m.instance_snapshot IS NOT DISTINCT FROM c.instance_id)
  THEN RETURN 'recipient_identity_unverified'; END IF;
  SELECT * INTO v_event FROM wacrm_internal.agent_task_recipient_consent_events
    WHERE account_id=p_account AND contact_id=p_contact AND provider='openwa'
      AND connection_id=p_connection AND channel_id=p_channel AND membership_id=p_membership
      AND purpose='agent_task_explicit'
    ORDER BY revision DESC LIMIT 1;
  IF NOT FOUND THEN RETURN 'recipient_consent_required'; END IF;
  IF v_event.action='revoke' THEN RETURN 'recipient_consent_revoked'; END IF;
  IF v_event.action IS DISTINCT FROM 'grant'
    OR v_event.fingerprint_key_version IS DISTINCT FROM 1
    OR v_event.identity_fingerprint IS DISTINCT FROM p_identity_fingerprint
    OR v_event.attested_at IS NULL OR v_event.attested_at>v_now
  THEN RETURN 'recipient_identity_unverified'; END IF;
  IF v_event.expires_at IS NULL OR v_event.expires_at<=v_now
  THEN RETURN 'recipient_consent_expired'; END IF;
  RETURN 'recipient_consent_evidence_current';
END $fn$;
REVOKE ALL ON FUNCTION public.inspect_agent_task_recipient_consent(uuid,uuid,uuid,uuid,uuid,bytea)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.inspect_agent_task_recipient_consent(uuid,uuid,uuid,uuid,uuid,bytea)
  TO service_role;
