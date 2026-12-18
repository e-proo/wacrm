-- REVIEW ONLY: one explicit occurrence, one top-level text step and existing contact.
-- No automatic trigger or old pending log is granted; no credentials or grants seeded.
CREATE TABLE wacrm_internal.reviewed_automation_text_occurrences_v1 (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
 rule_id uuid NOT NULL REFERENCES public.automations(id) ON DELETE CASCADE,
 step_id uuid NOT NULL REFERENCES public.automation_steps(id) ON DELETE CASCADE,
 log_id uuid NOT NULL UNIQUE REFERENCES public.automation_logs(id) ON DELETE CASCADE,
 contact_id uuid NOT NULL REFERENCES public.contacts(id) ON DELETE CASCADE,
 source_event_id uuid NOT NULL,
 source_kind text NOT NULL CHECK(source_kind='owner_test_exact_occurrence'),
 original_work_at timestamptz NOT NULL CHECK(isfinite(original_work_at)),
 UNIQUE(account_id,source_event_id)
);
-- Stable digest of the approved active rule and single exact current step.
CREATE FUNCTION wacrm_internal.reviewed_automation_text_rule_digest_v1(
 p_rule public.automations,p_step public.automation_steps
) RETURNS text LANGUAGE sql IMMUTABLE STRICT SET search_path='' AS $fn$
 SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
  pg_catalog.jsonb_build_array('wacrm-automation-text-rule-v1',
   (p_rule).id,(p_rule).account_id,(p_rule).user_id,(p_rule).is_active,(p_rule).trigger_type,(p_rule).trigger_config,
   extract(epoch FROM (p_rule).updated_at),(p_step).id,(p_step).automation_id,
   (p_step).parent_step_id,(p_step).branch,(p_step).position,(p_step).step_type,(p_step).step_config,
   extract(epoch FROM (p_step).created_at))::text,'UTF8')),'hex')
$fn$;
REVOKE ALL ON FUNCTION wacrm_internal.reviewed_automation_text_rule_digest_v1(public.automations,public.automation_steps)
 FROM PUBLIC,anon,authenticated,service_role;
CREATE TABLE wacrm_internal.reviewed_automation_text_consents_v1 (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
 contact_id uuid NOT NULL REFERENCES public.contacts(id) ON DELETE CASCADE,
 connection_id uuid NOT NULL REFERENCES public.whatsapp_connections(id) ON DELETE CASCADE,
 e164 text NOT NULL CHECK (e164 ~ '^[+][1-9][0-9]{7,14}$'),
 purpose text NOT NULL CHECK (purpose = 'automation_text_once'),
 evidence_ref uuid NOT NULL UNIQUE,
 verified_at timestamptz NOT NULL,
 expires_at timestamptz NOT NULL CHECK (expires_at > verified_at),
 revoked_at timestamptz
);
CREATE TABLE wacrm_internal.reviewed_automation_text_grants_v1 (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
 owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 occurrence_id uuid NOT NULL UNIQUE REFERENCES wacrm_internal.reviewed_automation_text_occurrences_v1(id) ON DELETE CASCADE,
 rule_step_digest text NOT NULL CHECK(rule_step_digest ~ '^[0-9a-f]{64}$'),
 contact_id uuid NOT NULL REFERENCES public.contacts(id) ON DELETE CASCADE,
 conversation_id uuid NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
 connection_id uuid NOT NULL REFERENCES public.whatsapp_connections(id) ON DELETE CASCADE,
 session_snapshot text NOT NULL,
 instance_snapshot text NOT NULL,
 consent_id uuid NOT NULL REFERENCES wacrm_internal.reviewed_automation_text_consents_v1(id) ON DELETE CASCADE,
 attempt_key text NOT NULL,
 e164 text NOT NULL CHECK (e164 ~ '^[+][1-9][0-9]{7,14}$'),
 policy_digest text NOT NULL CHECK (policy_digest ~ '^[0-9a-f]{64}$'),
 payload_digest text NOT NULL CHECK (payload_digest ~ '^[0-9a-f]{64}$'),
 approved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 expires_at timestamptz NOT NULL,
 revoked_at timestamptz,
 UNIQUE(account_id,attempt_key),
 CHECK (attempt_key ~ '^automation:[0-9a-f-]{36}:[0-9a-f-]{36}$'),
 CHECK (expires_at > approved_at AND expires_at <= approved_at + interval '15 minutes')
);
CREATE TABLE wacrm_internal.reviewed_automation_text_attempts_v1 (
 grant_id uuid PRIMARY KEY REFERENCES wacrm_internal.reviewed_automation_text_grants_v1(id) ON DELETE CASCADE,
 message_id uuid UNIQUE REFERENCES public.messages(id) ON DELETE SET NULL,
 started_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE wacrm_internal.reviewed_automation_text_occurrences_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE wacrm_internal.reviewed_automation_text_consents_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE wacrm_internal.reviewed_automation_text_grants_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE wacrm_internal.reviewed_automation_text_attempts_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON wacrm_internal.reviewed_automation_text_occurrences_v1,wacrm_internal.reviewed_automation_text_consents_v1,wacrm_internal.reviewed_automation_text_grants_v1,
 wacrm_internal.reviewed_automation_text_attempts_v1 FROM PUBLIC,anon,authenticated,service_role;

CREATE VIEW wacrm_internal.reviewed_automation_text_current_v1 AS
 SELECT g.*,oc.rule_id,oc.step_id,oc.log_id,oc.original_work_at,p.expires_at AS consent_expires_at
 FROM wacrm_internal.reviewed_automation_text_grants_v1 g
 JOIN wacrm_internal.reviewed_automation_text_consents_v1 p ON p.id=g.consent_id AND p.account_id=g.account_id
   AND p.contact_id=g.contact_id AND p.connection_id=g.connection_id AND p.e164=g.e164
 JOIN public.profiles o ON o.account_id=g.account_id AND o.user_id=g.owner_id AND o.account_role::text='owner'
 JOIN wacrm_internal.reviewed_automation_text_occurrences_v1 oc ON oc.id=g.occurrence_id
   AND oc.account_id=g.account_id AND oc.contact_id=g.contact_id
 JOIN public.automations r ON r.id=oc.rule_id AND r.account_id=g.account_id
 JOIN public.automation_steps s ON s.automation_id=r.id AND s.id=oc.step_id
 JOIN public.automation_logs l ON l.id=oc.log_id AND l.account_id=g.account_id
   AND l.automation_id=r.id AND l.contact_id=g.contact_id AND l.user_id=r.user_id
   AND l.created_at=oc.original_work_at AND l.trigger_event=r.trigger_type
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
   AND r.is_active AND s.parent_step_id IS NULL AND s.branch IS NULL AND s.step_type='send_message'
   AND NOT EXISTS(SELECT 1 FROM public.automation_steps other WHERE other.automation_id=r.id AND other.id<>s.id)
   AND l.status='failed' AND l.steps_executed='[]'::jsonb AND l.error_message IS NULL
   AND oc.original_work_at<=g.approved_at AND g.approved_at<oc.original_work_at+interval '15 minutes'
   AND p.verified_at<=oc.original_work_at AND ev.recorded_at<=oc.original_work_at AND aa.recorded_at<=oc.original_work_at
   AND g.attempt_key='automation:'||oc.log_id::text||':'||oc.step_id::text
   AND g.rule_step_digest=wacrm_internal.reviewed_automation_text_rule_digest_v1(r,s)
   AND w.provider='openwa' AND w.archived_at IS NULL AND w.status IN ('ready','connected')
   AND w.session_id=g.session_snapshot AND w.instance_id=g.instance_snapshot
   AND c.phone IN (g.e164,substr(g.e164,2))
   AND g.expires_at > clock_timestamp() AND p.expires_at > clock_timestamp();
REVOKE ALL ON wacrm_internal.reviewed_automation_text_current_v1 FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION wacrm_internal.inspect_reviewed_automation_outbound_attempt_v1(
 p_account_id uuid,p_rule_id uuid,p_step_id uuid,p_log_id uuid,p_contact_id uuid,
 p_attempt_key text,p_payload_digest text
) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path='' AS $fn$
 SELECT pg_catalog.jsonb_build_object(
  'approvalId',g.id,'contactId',g.contact_id,'conversationId',g.conversation_id,'connectionId',g.connection_id)
 FROM wacrm_internal.reviewed_automation_text_current_v1 g
 WHERE g.account_id=p_account_id AND g.rule_id=p_rule_id AND g.step_id=p_step_id
   AND g.log_id=p_log_id AND g.contact_id=p_contact_id
   AND g.attempt_key=p_attempt_key AND g.payload_digest=p_payload_digest
   AND NOT EXISTS (SELECT 1 FROM wacrm_internal.reviewed_automation_text_attempts_v1 a WHERE a.grant_id=g.id)
   AND public.check_whatsapp_outreach_dispatch_v1(g.account_id,g.contact_id,g.original_work_at) IS TRUE
$fn$;

CREATE FUNCTION wacrm_internal.begin_reviewed_automation_outbound_attempt_v1(
 p_path text,p_approval_id uuid,p_account_id uuid,p_connection_id uuid,
 p_provider text,p_recipient text,p_attempt_key text,p_payload_digest text
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE g wacrm_internal.reviewed_automation_text_current_v1%ROWTYPE; v_message uuid; v_rule uuid;
BEGIN
 IF p_path IS DISTINCT FROM 'automation' OR p_provider IS DISTINCT FROM 'openwa' OR p_account_id IS NULL THEN
   RETURN false;
 END IF;
 -- W07 first, then suppression evidence, matching the existing task finalizer.
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('w07-operational:'||p_account_id::text));
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('sof103-evidence:'||p_account_id::text));
 -- Parent FOR UPDATE fences concurrent sibling inserts via automation_id FK.
 SELECT r.id INTO v_rule
 FROM wacrm_internal.reviewed_automation_text_grants_v1 q
 JOIN wacrm_internal.reviewed_automation_text_occurrences_v1 o ON o.id=q.occurrence_id AND o.account_id=q.account_id
 JOIN public.automations r ON r.id=o.rule_id AND r.account_id=q.account_id
 WHERE q.id=p_approval_id AND q.account_id=p_account_id
 FOR UPDATE OF r NOWAIT;
 IF NOT FOUND THEN RETURN false; END IF;
 SELECT * INTO g FROM wacrm_internal.reviewed_automation_text_current_v1 current_grant
 WHERE current_grant.id=p_approval_id AND current_grant.account_id=p_account_id
   AND current_grant.rule_id=v_rule AND current_grant.connection_id=p_connection_id AND current_grant.attempt_key=p_attempt_key
   AND current_grant.payload_digest=p_payload_digest
   AND p_recipient IN (substr(current_grant.e164,2),substr(current_grant.e164,2)||'@c.us')
 FOR SHARE OF current_grant NOWAIT;
 IF NOT FOUND THEN RETURN false; END IF;
 IF public.check_whatsapp_outreach_dispatch_v1(g.account_id,g.contact_id,g.original_work_at) IS DISTINCT FROM true
    OR g.expires_at<=pg_catalog.clock_timestamp() OR g.consent_expires_at<=pg_catalog.clock_timestamp() THEN RETURN false; END IF;
 SELECT m.id INTO v_message FROM public.messages m WHERE m.conversation_id=g.conversation_id
   AND m.outbound_idempotency_key=g.attempt_key AND m.engine_idempotency_key=g.attempt_key AND m.connection_id=g.connection_id AND m.provider=p_provider
   AND m.status='sending' AND m.provider_message_id IS NULL AND m.sender_type='bot' AND m.content_type='text'
   AND m.reply_to_message_id IS NULL AND m.content_text IS NOT NULL
   AND pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
     '["wacrm-reviewed-outbound-content-v1",null,{"kind":"text","text":'||pg_catalog.to_json(m.content_text)::text||'}]',
     'UTF8')),'hex')=g.payload_digest FOR SHARE NOWAIT;
 IF NOT FOUND THEN RETURN false; END IF;
 INSERT INTO wacrm_internal.reviewed_automation_text_attempts_v1(grant_id,message_id) VALUES(g.id,v_message)
 ON CONFLICT DO NOTHING;
 RETURN FOUND;
EXCEPTION WHEN lock_not_available THEN
 RETURN false;
END $fn$;
REVOKE ALL ON FUNCTION wacrm_internal.inspect_reviewed_automation_outbound_attempt_v1(uuid,uuid,uuid,uuid,uuid,text,text),
 wacrm_internal.begin_reviewed_automation_outbound_attempt_v1(text,uuid,uuid,uuid,text,text,text,text)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION wacrm_internal.inspect_reviewed_automation_outbound_attempt_v1(uuid,uuid,uuid,uuid,uuid,text,text),
 wacrm_internal.begin_reviewed_automation_outbound_attempt_v1(text,uuid,uuid,uuid,text,text,text,text) TO service_role;

CREATE FUNCTION public.inspect_reviewed_automation_outbound_attempt_v1(
 p_account_id uuid,p_rule_id uuid,p_step_id uuid,p_log_id uuid,p_contact_id uuid,
 p_attempt_key text,p_payload_digest text
) RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path='' AS $fn$
 SELECT wacrm_internal.inspect_reviewed_automation_outbound_attempt_v1(
   p_account_id,p_rule_id,p_step_id,p_log_id,p_contact_id,p_attempt_key,p_payload_digest)
$fn$;
CREATE FUNCTION public.begin_reviewed_automation_outbound_attempt_v1(
 p_path text,p_approval_id uuid,p_account_id uuid,p_connection_id uuid,
 p_provider text,p_recipient text,p_attempt_key text,p_payload_digest text
) RETURNS boolean LANGUAGE sql SECURITY INVOKER SET search_path='' AS $fn$
 SELECT wacrm_internal.begin_reviewed_automation_outbound_attempt_v1(
   p_path,p_approval_id,p_account_id,p_connection_id,p_provider,p_recipient,p_attempt_key,p_payload_digest)
$fn$;
REVOKE ALL ON FUNCTION public.inspect_reviewed_automation_outbound_attempt_v1(uuid,uuid,uuid,uuid,uuid,text,text),
 public.begin_reviewed_automation_outbound_attempt_v1(text,uuid,uuid,uuid,text,text,text,text)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.inspect_reviewed_automation_outbound_attempt_v1(uuid,uuid,uuid,uuid,uuid,text,text),
 public.begin_reviewed_automation_outbound_attempt_v1(text,uuid,uuid,uuid,text,text,text,text) TO service_role;

-- Explicit same-owner resume. Never read trigger context or synthesize a log.
-- Only static text with the original granted wire digest may be resumed.
CREATE FUNCTION wacrm_internal.load_reviewed_automation_text_resume_v1(
 p_account_id uuid,p_owner_id uuid,p_log_id uuid
) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path='' AS $fn$
 WITH exact AS (
  SELECT g.*,s.step_config->>'text' AS wire
  FROM wacrm_internal.reviewed_automation_text_current_v1 g
  JOIN public.automation_steps s ON s.id=g.step_id AND s.automation_id=g.rule_id
  WHERE g.account_id=p_account_id AND g.owner_id=p_owner_id AND g.log_id=p_log_id
    AND pg_catalog.jsonb_typeof(s.step_config->'text')='string'
 )
 SELECT pg_catalog.jsonb_build_object(
  'approvalId',g.id,'contactId',g.contact_id,'conversationId',g.conversation_id,
  'connectionId',g.connection_id,'stepId',g.step_id,'text',g.wire,'payloadDigest',g.payload_digest)
 FROM exact g
 WHERE g.wire IS NOT NULL AND length(g.wire) BETWEEN 1 AND 4096 AND pg_catalog.btrim(g.wire)<>''
   AND g.payload_digest=pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
     '["wacrm-reviewed-outbound-content-v1",null,{"kind":"text","text":'||pg_catalog.to_json(g.wire)::text||'}]',
     'UTF8')),'hex')
   AND wacrm_internal.inspect_reviewed_automation_outbound_attempt_v1(
       g.account_id,g.rule_id,g.step_id,g.log_id,g.contact_id,g.attempt_key,g.payload_digest) IS NOT NULL
$fn$;

CREATE FUNCTION public.load_reviewed_automation_text_resume_v1(
 p_account_id uuid,p_owner_id uuid,p_log_id uuid
) RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path='' AS $fn$
 SELECT wacrm_internal.load_reviewed_automation_text_resume_v1(p_account_id,p_owner_id,p_log_id)
$fn$;

REVOKE ALL ON FUNCTION wacrm_internal.load_reviewed_automation_text_resume_v1(uuid,uuid,uuid),
 public.load_reviewed_automation_text_resume_v1(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION wacrm_internal.load_reviewed_automation_text_resume_v1(uuid,uuid,uuid),
 public.load_reviewed_automation_text_resume_v1(uuid,uuid,uuid) TO service_role;

-- Reflect success on the original log only when the consumed grant's durable
-- message actually has a provider receipt. This does not grant or retry sends.
CREATE FUNCTION wacrm_internal.finish_reviewed_automation_text_resume_v1(
 p_account_id uuid,p_owner_id uuid,p_log_id uuid,p_approval_id uuid,p_message_id uuid
) RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path='' AS $fn$
 WITH receipt AS (
  SELECT o.rule_id,o.step_id,o.log_id,g.contact_id
  FROM wacrm_internal.reviewed_automation_text_grants_v1 g
  JOIN wacrm_internal.reviewed_automation_text_occurrences_v1 o ON o.id=g.occurrence_id
    AND o.account_id=g.account_id AND o.contact_id=g.contact_id
  JOIN wacrm_internal.reviewed_automation_text_attempts_v1 a ON a.grant_id=g.id
  JOIN public.messages m ON m.id=a.message_id AND m.id=p_message_id
    AND m.conversation_id=g.conversation_id AND m.connection_id=g.connection_id
    AND m.outbound_idempotency_key=g.attempt_key AND m.engine_idempotency_key=g.attempt_key
    AND m.provider='openwa' AND m.status='sent' AND m.provider_message_id IS NOT NULL
  WHERE g.account_id=p_account_id AND g.owner_id=p_owner_id AND g.id=p_approval_id AND o.log_id=p_log_id
 ), finalized AS (
  UPDATE public.automation_logs l SET status='success',
    steps_executed=pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
     'step_id',r.step_id,'step_type','send_message','status','success','detail','reviewed message sent'))
  FROM receipt r
  WHERE l.id=r.log_id AND l.account_id=p_account_id AND l.automation_id=r.rule_id AND l.contact_id=r.contact_id
    AND l.status='failed' AND l.error_message IS NULL AND l.steps_executed='[]'::jsonb
  RETURNING l.id
 )
 SELECT EXISTS(SELECT 1 FROM finalized)
$fn$;

CREATE FUNCTION public.finish_reviewed_automation_text_resume_v1(
 p_account_id uuid,p_owner_id uuid,p_log_id uuid,p_approval_id uuid,p_message_id uuid
) RETURNS boolean LANGUAGE sql SECURITY INVOKER SET search_path='' AS $fn$
 SELECT wacrm_internal.finish_reviewed_automation_text_resume_v1(
  p_account_id,p_owner_id,p_log_id,p_approval_id,p_message_id)
$fn$;

REVOKE ALL ON FUNCTION wacrm_internal.finish_reviewed_automation_text_resume_v1(uuid,uuid,uuid,uuid,uuid),
 public.finish_reviewed_automation_text_resume_v1(uuid,uuid,uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION wacrm_internal.finish_reviewed_automation_text_resume_v1(uuid,uuid,uuid,uuid,uuid),
 public.finish_reviewed_automation_text_resume_v1(uuid,uuid,uuid,uuid,uuid) TO service_role;
