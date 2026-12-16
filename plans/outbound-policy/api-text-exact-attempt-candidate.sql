-- REVIEW ONLY: bounded public API text, pre-existing TEST contact. No grants seeded.
-- Dependencies: active OpenWA api policy, exact opt-in evidence acquisition,
-- SOF-115 suppression projection, provider review boundary.
CREATE TABLE wacrm_internal.reviewed_api_text_consents_v1 (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
 contact_id uuid NOT NULL REFERENCES public.contacts(id) ON DELETE CASCADE,
 connection_id uuid NOT NULL REFERENCES public.whatsapp_connections(id) ON DELETE CASCADE,
 e164 text NOT NULL CHECK (e164 ~ '^[+][1-9][0-9]{7,14}$'),
 purpose text NOT NULL CHECK (purpose = 'api_text_once'),
 evidence_ref uuid NOT NULL UNIQUE,
 verified_at timestamptz NOT NULL,
 expires_at timestamptz NOT NULL CHECK (expires_at > verified_at),
 revoked_at timestamptz
);
CREATE TABLE wacrm_internal.reviewed_api_text_grants_v1 (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
 owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 api_key_id uuid NOT NULL REFERENCES public.api_keys(id) ON DELETE CASCADE,
 contact_id uuid NOT NULL REFERENCES public.contacts(id) ON DELETE CASCADE,
 conversation_id uuid NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
 connection_id uuid NOT NULL REFERENCES public.whatsapp_connections(id) ON DELETE CASCADE,
 session_snapshot text NOT NULL,
 instance_snapshot text NOT NULL,
 consent_id uuid NOT NULL REFERENCES wacrm_internal.reviewed_api_text_consents_v1(id) ON DELETE CASCADE,
 attempt_key text NOT NULL,
 e164 text NOT NULL CHECK (e164 ~ '^[+][1-9][0-9]{7,14}$'),
 policy_digest text NOT NULL CHECK (policy_digest ~ '^[0-9a-f]{64}$'),
 payload_digest text NOT NULL CHECK (payload_digest ~ '^[0-9a-f]{64}$'),
 approved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 expires_at timestamptz NOT NULL,
 revoked_at timestamptz,
 UNIQUE(account_id,api_key_id,attempt_key),
 CHECK (attempt_key ~ '^api:[0-9a-f-]{36}:[A-Za-z0-9._:-]{1,128}$' AND
        split_part(attempt_key,':',2)=api_key_id::text),
 CHECK (expires_at > approved_at AND expires_at <= approved_at + interval '15 minutes')
);
CREATE TABLE wacrm_internal.reviewed_api_text_attempts_v1 (
 grant_id uuid PRIMARY KEY REFERENCES wacrm_internal.reviewed_api_text_grants_v1(id) ON DELETE CASCADE,
 message_id uuid UNIQUE REFERENCES public.messages(id) ON DELETE SET NULL,
 started_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE wacrm_internal.reviewed_api_text_consents_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE wacrm_internal.reviewed_api_text_grants_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE wacrm_internal.reviewed_api_text_attempts_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON wacrm_internal.reviewed_api_text_consents_v1,wacrm_internal.reviewed_api_text_grants_v1,
 wacrm_internal.reviewed_api_text_attempts_v1 FROM PUBLIC,anon,authenticated,service_role;

CREATE VIEW wacrm_internal.reviewed_api_text_current_v1 AS
 SELECT g.*, k.expires_at AS key_expires_at,p.expires_at AS consent_expires_at
 FROM wacrm_internal.reviewed_api_text_grants_v1 g
 JOIN wacrm_internal.reviewed_api_text_consents_v1 p ON p.id=g.consent_id AND p.account_id=g.account_id
   AND p.contact_id=g.contact_id AND p.connection_id=g.connection_id AND p.e164=g.e164
 JOIN public.profiles o ON o.account_id=g.account_id AND o.user_id=g.owner_id AND o.account_role::text='owner'
 JOIN public.api_keys k ON k.account_id=g.account_id AND k.id=g.api_key_id
 JOIN public.contacts c ON c.account_id=g.account_id AND c.id=g.contact_id
 JOIN public.conversations v ON v.account_id=g.account_id AND v.id=g.conversation_id AND v.contact_id=g.contact_id
 JOIN public.whatsapp_connections w ON w.account_id=g.account_id AND w.id=g.connection_id
 JOIN public.whatsapp_openwa_policy_versions policy ON policy.is_current AND policy.digest=g.policy_digest
   AND policy.version='openwa-internal-test-v4-all-path-review'
 JOIN public.whatsapp_openwa_consent_state wc ON wc.account_id=g.account_id AND wc.status='accepted'
   AND wc.policy_version=policy.version AND wc.policy_digest=policy.digest
 JOIN public.whatsapp_openwa_activation_state wa ON wa.account_id=g.account_id AND wa.connection_id=g.connection_id
   AND wa.status='enabled' AND wa.consent_event_id=wc.accepted_event_id
 JOIN public.whatsapp_openwa_consent_audit ev ON ev.account_id=g.account_id AND ev.id=wc.accepted_event_id
   AND ev.action='accept' AND ev.revision=wc.revision AND ev.policy_version=policy.version AND ev.policy_digest=policy.digest
 JOIN public.whatsapp_openwa_activation_audit aa ON aa.account_id=g.account_id AND aa.connection_id=g.connection_id
   AND aa.revision=wa.revision AND aa.new_status='enabled' AND aa.consent_event_id=wc.accepted_event_id
 WHERE g.revoked_at IS NULL AND p.revoked_at IS NULL AND p.verified_at<=g.approved_at
   AND k.revoked_at IS NULL AND 'messages:send'=ANY(k.scopes)
   AND w.provider='openwa' AND w.archived_at IS NULL AND w.status IN ('ready','connected')
   AND w.session_id=g.session_snapshot AND w.instance_id=g.instance_snapshot
   AND c.phone IN (g.e164,substr(g.e164,2))
   AND g.expires_at > clock_timestamp() AND p.expires_at > clock_timestamp()
   AND (k.expires_at IS NULL OR k.expires_at > clock_timestamp());
REVOKE ALL ON wacrm_internal.reviewed_api_text_current_v1 FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION wacrm_internal.inspect_reviewed_api_outbound_attempt_v1(
 p_account_id uuid,p_key_id uuid,p_attempt_key text,p_e164 text,p_payload_digest text
) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path='' AS $fn$
 SELECT pg_catalog.jsonb_build_object(
  'approvalId',g.id,'contactId',g.contact_id,'conversationId',g.conversation_id,'connectionId',g.connection_id)
 FROM wacrm_internal.reviewed_api_text_current_v1 g
 WHERE g.account_id=p_account_id AND g.api_key_id=p_key_id AND g.attempt_key=p_attempt_key
   AND g.e164=p_e164 AND g.payload_digest=p_payload_digest
   AND NOT EXISTS (SELECT 1 FROM wacrm_internal.reviewed_api_text_attempts_v1 a WHERE a.grant_id=g.id)
   AND public.check_whatsapp_outreach_dispatch_v1(g.account_id,g.contact_id,g.approved_at) IS TRUE
$fn$;

CREATE FUNCTION wacrm_internal.begin_reviewed_api_outbound_attempt_v1(
 p_path text,p_approval_id uuid,p_account_id uuid,p_connection_id uuid,
 p_provider text,p_recipient text,p_attempt_key text,p_payload_digest text
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE g wacrm_internal.reviewed_api_text_current_v1%ROWTYPE; v_message uuid;
BEGIN
 IF p_path IS DISTINCT FROM 'api' OR p_provider IS DISTINCT FROM 'openwa' OR p_account_id IS NULL THEN
   RETURN false;
 END IF;
 -- W07 first, then suppression evidence, matching the existing task finalizer.
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('w07-operational:'||p_account_id::text));
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('sof103-evidence:'||p_account_id::text));
 SELECT * INTO g FROM wacrm_internal.reviewed_api_text_current_v1 current_grant
 WHERE current_grant.id=p_approval_id AND current_grant.account_id=p_account_id
   AND current_grant.connection_id=p_connection_id AND current_grant.attempt_key=p_attempt_key
   AND current_grant.payload_digest=p_payload_digest
   AND p_recipient IN (substr(current_grant.e164,2),substr(current_grant.e164,2)||'@c.us')
 FOR SHARE OF current_grant NOWAIT;
 IF NOT FOUND THEN RETURN false; END IF;
 IF public.check_whatsapp_outreach_dispatch_v1(g.account_id,g.contact_id,g.approved_at) IS DISTINCT FROM true
    OR g.expires_at<=pg_catalog.clock_timestamp() OR g.consent_expires_at<=pg_catalog.clock_timestamp()
    OR g.key_expires_at<=pg_catalog.clock_timestamp() THEN RETURN false; END IF;
 SELECT m.id INTO v_message FROM public.messages m WHERE m.conversation_id=g.conversation_id
   AND m.outbound_idempotency_key=g.attempt_key AND m.connection_id=g.connection_id AND m.provider=p_provider
   AND m.status='sending' AND m.provider_message_id IS NULL AND m.sender_type='agent' AND m.content_type='text'
   AND m.reply_to_message_id IS NULL AND m.content_text IS NOT NULL
   AND pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
     '["wacrm-reviewed-outbound-content-v1",null,{"kind":"text","text":'||pg_catalog.to_json(m.content_text)::text||'}]',
     'UTF8')),'hex')=g.payload_digest FOR SHARE NOWAIT;
 IF NOT FOUND THEN RETURN false; END IF;
 INSERT INTO wacrm_internal.reviewed_api_text_attempts_v1(grant_id,message_id) VALUES(g.id,v_message)
 ON CONFLICT DO NOTHING;
 RETURN FOUND;
EXCEPTION WHEN lock_not_available THEN
 RETURN false;
END $fn$;
REVOKE ALL ON FUNCTION wacrm_internal.inspect_reviewed_api_outbound_attempt_v1(uuid,uuid,text,text,text),
 wacrm_internal.begin_reviewed_api_outbound_attempt_v1(text,uuid,uuid,uuid,text,text,text,text)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION wacrm_internal.inspect_reviewed_api_outbound_attempt_v1(uuid,uuid,text,text,text),
 wacrm_internal.begin_reviewed_api_outbound_attempt_v1(text,uuid,uuid,uuid,text,text,text,text) TO service_role;

CREATE FUNCTION public.inspect_reviewed_api_outbound_attempt_v1(
 p_account_id uuid,p_key_id uuid,p_attempt_key text,p_e164 text,p_payload_digest text
) RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path='' AS $fn$
 SELECT wacrm_internal.inspect_reviewed_api_outbound_attempt_v1(
   p_account_id,p_key_id,p_attempt_key,p_e164,p_payload_digest)
$fn$;
CREATE FUNCTION public.begin_reviewed_api_outbound_attempt_v1(
 p_path text,p_approval_id uuid,p_account_id uuid,p_connection_id uuid,
 p_provider text,p_recipient text,p_attempt_key text,p_payload_digest text
) RETURNS boolean LANGUAGE sql SECURITY INVOKER SET search_path='' AS $fn$
 SELECT wacrm_internal.begin_reviewed_api_outbound_attempt_v1(
   p_path,p_approval_id,p_account_id,p_connection_id,p_provider,p_recipient,p_attempt_key,p_payload_digest)
$fn$;
REVOKE ALL ON FUNCTION public.inspect_reviewed_api_outbound_attempt_v1(uuid,uuid,text,text,text),
 public.begin_reviewed_api_outbound_attempt_v1(text,uuid,uuid,uuid,text,text,text,text)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.inspect_reviewed_api_outbound_attempt_v1(uuid,uuid,text,text,text),
 public.begin_reviewed_api_outbound_attempt_v1(text,uuid,uuid,uuid,text,text,text,text) TO service_role;

