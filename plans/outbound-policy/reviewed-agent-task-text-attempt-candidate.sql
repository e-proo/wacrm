-- REVIEW ONLY; exact single-recipient task or schedule-occurrence text.
-- Initial scope: a verified OpenWA phone recipient, no LID or template. Actual
-- activation needs a separately approved W07 version and genuine grant writer.
CREATE TABLE wacrm_internal.reviewed_task_text_grants_v1 (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 path text NOT NULL CHECK(path IN ('agent','scheduled')),
 account_id uuid NOT NULL,
 owner_id uuid NOT NULL,
 task_id uuid NOT NULL,
 run_id uuid NOT NULL,
 reservation_id uuid NOT NULL UNIQUE REFERENCES public.ai_agent_task_outbound_messages(id) ON DELETE CASCADE,
 occurrence_id uuid REFERENCES public.ai_agent_task_trigger_firings(id),
 origin_digest text NOT NULL CHECK(origin_digest ~ '^[a-f0-9]{64}$'),
 policy_digest text NOT NULL CHECK(policy_digest ~ '^[a-f0-9]{64}$'),
 payload_digest text NOT NULL CHECK(payload_digest ~ '^[a-f0-9]{64}$'),
 contact_id uuid NOT NULL,
 conversation_id uuid NOT NULL,
 connection_id uuid NOT NULL,
 channel_id uuid NOT NULL,
 membership_id uuid NOT NULL,
 phone_digits text NOT NULL CHECK(phone_digits ~ '^[1-9][0-9]{6,14}$'),
 identity_fingerprint bytea NOT NULL CHECK(octet_length(identity_fingerprint)=32),
 consent_revision bigint NOT NULL CHECK(consent_revision>0),
 recorded_at timestamptz NOT NULL,
 expires_at timestamptz NOT NULL CHECK(expires_at>recorded_at AND expires_at<=recorded_at+interval '15 minutes'),
 revoked_at timestamptz,
 started_at timestamptz,
 CHECK((path='scheduled')=(occurrence_id IS NOT NULL))
);
ALTER TABLE wacrm_internal.reviewed_task_text_grants_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON wacrm_internal.reviewed_task_text_grants_v1 FROM PUBLIC,anon,authenticated,service_role;

-- Caller must hold the exact reservation lock first, then W07 and evidence
-- locks, matching SOF-103. Other editor rows are only acquired with NOWAIT.
CREATE FUNCTION wacrm_internal.reviewed_task_text_allowed_v1(p_id uuid)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE g wacrm_internal.reviewed_task_text_grants_v1%ROWTYPE; r public.ai_agent_task_outbound_messages%ROWTYPE; v jsonb;
BEGIN
 SELECT * INTO g FROM wacrm_internal.reviewed_task_text_grants_v1 t
 WHERE t.id=p_id AND t.started_at IS NULL AND t.revoked_at IS NULL FOR UPDATE NOWAIT;
 IF NOT FOUND THEN RETURN false; END IF;
 SELECT * INTO r FROM public.ai_agent_task_outbound_messages m
 WHERE m.id=g.reservation_id AND m.account_id=g.account_id AND m.task_id=g.task_id AND m.run_id=g.run_id
   AND m.provider='openwa' AND m.connection_id=g.connection_id AND m.message_kind='text'
   AND m.candidate_text IS NOT NULL AND m.attempt_number=1;
 IF NOT FOUND OR g.expires_at<=pg_catalog.clock_timestamp() OR
    pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
      '["wacrm-reviewed-outbound-content-v1",null,{"kind":"text","text":'||pg_catalog.to_json(r.candidate_text)::text||'}]',
      'UTF8')),'hex') IS DISTINCT FROM g.payload_digest THEN RETURN false; END IF;
 PERFORM 1 FROM public.ai_agent_tasks t WHERE t.account_id=g.account_id AND t.id=g.task_id
   AND t.status='running' AND t.max_targets=1 AND t.max_attempts_per_target=1 FOR SHARE NOWAIT;
 IF NOT FOUND THEN RETURN false; END IF;
 IF g.path='scheduled' THEN
   PERFORM 1 FROM public.ai_agent_task_trigger_firings f
    JOIN public.ai_agent_task_triggers s ON s.account_id=f.account_id AND s.id=f.trigger_id
    WHERE f.account_id=g.account_id AND f.id=g.occurrence_id AND f.task_id=g.task_id FOR SHARE OF f,s NOWAIT;
   IF NOT FOUND THEN RETURN false; END IF;
 END IF;
 IF g.origin_digest IS DISTINCT FROM wacrm_internal.reviewed_task_occurrence_digest_v1(g.account_id,g.task_id,g.path,g.occurrence_id)
 THEN RETURN false; END IF;
 PERFORM 1 FROM public.ai_agent_task_targets t
 JOIN public.conversations v ON v.account_id=t.account_id AND v.id=t.conversation_id AND v.contact_id=t.contact_id
 JOIN public.contacts c ON c.account_id=t.account_id AND c.id=t.contact_id
 JOIN public.profiles p ON p.account_id=t.account_id AND p.user_id=g.owner_id AND p.account_role::text='owner'
 WHERE t.account_id=g.account_id AND t.task_id=g.task_id AND t.id=r.task_target_id AND t.status='in_progress'
   AND t.contact_id=g.contact_id AND t.conversation_id=g.conversation_id AND c.phone_normalized=g.phone_digits
 FOR SHARE OF t,v,c,p NOWAIT;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM 1 FROM public.whatsapp_openwa_policy_versions w
 JOIN public.whatsapp_openwa_consent_state cs ON cs.account_id=g.account_id AND cs.status='accepted'
   AND cs.policy_version=w.version AND cs.policy_digest=w.digest
 JOIN public.whatsapp_openwa_consent_audit e ON e.account_id=cs.account_id AND e.id=cs.accepted_event_id
   AND e.action='accept' AND e.revision=cs.revision AND e.policy_digest=w.digest AND e.policy_version=w.version
 JOIN public.whatsapp_openwa_activation_state sa ON sa.account_id=cs.account_id AND sa.connection_id=g.connection_id
   AND sa.status='enabled' AND sa.consent_event_id=e.id
 JOIN public.whatsapp_openwa_activation_audit ae ON ae.account_id=sa.account_id AND ae.connection_id=sa.connection_id
   AND ae.revision=sa.revision AND ae.new_status='enabled' AND ae.consent_event_id=e.id
 JOIN public.whatsapp_connections conn ON conn.account_id=g.account_id AND conn.id=g.connection_id
   AND conn.provider='openwa' AND conn.archived_at IS NULL AND conn.status IN ('ready','connected')
   AND conn.session_id IS NOT NULL
 JOIN wacrm_internal.sof115_task_origin ot ON ot.account_id=g.account_id AND ot.task_id=g.task_id
   AND ot.observed_at>=w.approved_at
 WHERE w.is_current AND w.version='openwa-internal-test-v4-all-path-review' AND w.digest=g.policy_digest
   AND (g.path='agent' OR EXISTS(SELECT 1 FROM wacrm_internal.sof115_firing_origin fo
     WHERE fo.account_id=g.account_id AND fo.firing_id=g.occurrence_id AND fo.due_at>=w.approved_at))
 FOR SHARE OF w,conn NOWAIT;
 IF NOT FOUND THEN RETURN false; END IF;
 v:=public.agent_task_recipient_consent_status(g.account_id,g.contact_id,g.connection_id,g.channel_id,g.membership_id,g.identity_fingerprint);
 RETURN v->>'reason'='recipient_consent_evidence_current' AND v->>'revision'=g.consent_revision::text
   AND public.preview_sof115_agent_task_text_v1(g.account_id,r.id) IN ('unchanged','new_text_work_only')
   AND g.expires_at>pg_catalog.clock_timestamp();
END $fn$;
REVOKE ALL ON FUNCTION wacrm_internal.reviewed_task_text_allowed_v1(uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION wacrm_internal.claim_reviewed_agent_outbound_reservation_v1(
 p_reservation_id uuid,p_worker_id text,p_lease_secs integer,p_approval_id uuid,p_path text,
 p_account_id uuid,p_task_id uuid,p_run_id uuid,p_occurrence_id uuid,p_payload_digest text,
 p_channel uuid,p_membership uuid,p_identity_fingerprint bytea
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE deny constant jsonb:='{"claimed":false,"reason":"outbound_policy_task_authority_unavailable"}';
 g wacrm_internal.reviewed_task_text_grants_v1%ROWTYPE; normal boolean;
BEGIN
 PERFORM 1 FROM public.ai_agent_task_outbound_messages m WHERE m.id=p_reservation_id AND m.account_id=p_account_id
    AND m.task_id=p_task_id AND m.run_id=p_run_id AND m.status='reserved' FOR UPDATE NOWAIT;
 IF NOT FOUND THEN RETURN deny; END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('w07-operational:'||p_account_id::text));
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('sof103-evidence:'||p_account_id::text));
 SELECT * INTO g FROM wacrm_internal.reviewed_task_text_grants_v1 t WHERE t.id=p_approval_id
  AND t.account_id=p_account_id AND t.reservation_id=p_reservation_id AND t.path=p_path
  AND t.occurrence_id IS NOT DISTINCT FROM p_occurrence_id AND t.payload_digest=p_payload_digest
  AND t.channel_id=p_channel AND t.membership_id=p_membership AND t.identity_fingerprint=p_identity_fingerprint;
 IF NOT FOUND OR wacrm_internal.reviewed_task_text_allowed_v1(g.id) IS DISTINCT FROM true THEN RETURN deny; END IF;
 SELECT EXISTS(SELECT 1 FROM wacrm_internal.agent_task_normal_test_reservations n
  WHERE n.account_id=g.account_id AND n.reservation_id=g.reservation_id) INTO normal;
 -- The previous Normal TEST scope is intentionally manual-only.
 IF normal AND g.path<>'agent' THEN RETURN deny; END IF;
 RETURN public.claim_sof115_agent_task_text_v1(g.reservation_id,p_worker_id,p_lease_secs,normal,
  CASE WHEN normal THEN g.channel_id END,CASE WHEN normal THEN g.membership_id END,
  CASE WHEN normal THEN g.identity_fingerprint END);
EXCEPTION WHEN lock_not_available THEN RETURN deny;
END $fn$;

CREATE FUNCTION wacrm_internal.begin_reviewed_task_outbound_attempt_v1(
 p_path text,p_approval_id uuid,p_account_id uuid,p_connection_id uuid,p_provider text,
 p_recipient text,p_attempt_key text,p_payload_digest text
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE g wacrm_internal.reviewed_task_text_grants_v1%ROWTYPE; r public.ai_agent_task_outbound_messages%ROWTYPE; normal boolean;
BEGIN
 IF p_provider IS DISTINCT FROM 'openwa' OR p_path IS NULL OR p_path NOT IN ('agent','scheduled') THEN RETURN false; END IF;
 SELECT * INTO g FROM wacrm_internal.reviewed_task_text_grants_v1 t WHERE t.id=p_approval_id
  AND t.account_id=p_account_id AND t.path=p_path AND t.connection_id=p_connection_id
  AND t.payload_digest=p_payload_digest AND p_recipient IN (t.phone_digits,t.phone_digits||'@c.us');
 IF NOT FOUND THEN RETURN false; END IF;
 SELECT * INTO r FROM public.ai_agent_task_outbound_messages m WHERE m.id=g.reservation_id AND m.account_id=g.account_id
   AND m.idempotency_key=p_attempt_key AND m.status='sending' AND m.claimed_by IS NOT NULL FOR UPDATE NOWAIT;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('w07-operational:'||p_account_id::text));
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('sof103-evidence:'||p_account_id::text));
 IF wacrm_internal.reviewed_task_text_allowed_v1(g.id) IS DISTINCT FROM true THEN RETURN false; END IF;
 PERFORM 1 FROM public.messages m WHERE m.conversation_id=g.conversation_id
   AND m.connection_id=g.connection_id AND m.provider='openwa'
   AND m.outbound_idempotency_key=p_attempt_key AND m.sender_type='bot'
   AND m.status='sending' AND m.provider_message_id IS NULL AND m.content_type='text'
   AND m.reply_to_message_id IS NULL AND m.content_text=r.candidate_text FOR SHARE NOWAIT;
 IF NOT FOUND THEN RETURN false; END IF;
 SELECT EXISTS(SELECT 1 FROM wacrm_internal.agent_task_normal_test_reservations n
  WHERE n.account_id=g.account_id AND n.reservation_id=g.reservation_id) INTO normal;
 IF normal THEN
   IF g.path<>'agent' OR public.begin_sof115_normal_agent_task_text_dispatch_v1(g.account_id,g.run_id,r.id,r.claimed_by,
     g.contact_id,g.conversation_id,g.connection_id,g.channel_id,g.membership_id,g.identity_fingerprint)
     IS DISTINCT FROM 'normal_test_dispatch_started' THEN RETURN false; END IF;
 ELSIF public.check_sof115_bound_task_text_dispatch_v1(g.account_id,g.run_id,r.id,r.claimed_by,g.contact_id,
    g.conversation_id,g.connection_id,p_provider) IS DISTINCT FROM 'continue_existing_transport' THEN RETURN false;
 END IF;
 UPDATE wacrm_internal.reviewed_task_text_grants_v1 SET started_at=pg_catalog.clock_timestamp()
 WHERE id=g.id AND started_at IS NULL;
 IF NOT FOUND THEN RAISE EXCEPTION 'reviewed task dispatch state unconfirmed'; END IF;
 RETURN true;
EXCEPTION WHEN lock_not_available THEN RETURN false;
END $fn$;

REVOKE ALL ON FUNCTION wacrm_internal.claim_reviewed_agent_outbound_reservation_v1(uuid,text,integer,uuid,text,uuid,uuid,uuid,uuid,text,uuid,uuid,bytea),
 wacrm_internal.begin_reviewed_task_outbound_attempt_v1(text,uuid,uuid,uuid,text,text,text,text)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION wacrm_internal.claim_reviewed_agent_outbound_reservation_v1(uuid,text,integer,uuid,text,uuid,uuid,uuid,uuid,text,uuid,uuid,bytea),
 wacrm_internal.begin_reviewed_task_outbound_attempt_v1(text,uuid,uuid,uuid,text,text,text,text) TO service_role;

CREATE FUNCTION public.claim_reviewed_agent_outbound_reservation_v1(
 p_reservation_id uuid,p_worker_id text,p_lease_secs integer,p_approval_id uuid,p_path text,
 p_account_id uuid,p_task_id uuid,p_run_id uuid,p_occurrence_id uuid,p_payload_digest text,
 p_channel uuid,p_membership uuid,p_identity_fingerprint bytea
) RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path='' AS $fn$
 SELECT wacrm_internal.claim_reviewed_agent_outbound_reservation_v1(p_reservation_id,p_worker_id,p_lease_secs,
  p_approval_id,p_path,p_account_id,p_task_id,p_run_id,p_occurrence_id,p_payload_digest,p_channel,p_membership,p_identity_fingerprint)
$fn$;
CREATE FUNCTION public.begin_reviewed_agent_outbound_attempt_v1(p_path text,p_approval_id uuid,p_account_id uuid,
 p_connection_id uuid,p_provider text,p_recipient text,p_attempt_key text,p_payload_digest text
) RETURNS boolean LANGUAGE sql SECURITY INVOKER SET search_path='' AS $fn$
 SELECT p_path='agent' AND wacrm_internal.begin_reviewed_task_outbound_attempt_v1('agent',p_approval_id,p_account_id,
  p_connection_id,p_provider,p_recipient,p_attempt_key,p_payload_digest)
$fn$;
CREATE FUNCTION public.begin_reviewed_scheduled_outbound_attempt_v1(p_path text,p_approval_id uuid,p_account_id uuid,
 p_connection_id uuid,p_provider text,p_recipient text,p_attempt_key text,p_payload_digest text
) RETURNS boolean LANGUAGE sql SECURITY INVOKER SET search_path='' AS $fn$
 SELECT p_path='scheduled' AND wacrm_internal.begin_reviewed_task_outbound_attempt_v1('scheduled',p_approval_id,p_account_id,
  p_connection_id,p_provider,p_recipient,p_attempt_key,p_payload_digest)
$fn$;
REVOKE ALL ON FUNCTION public.claim_reviewed_agent_outbound_reservation_v1(uuid,text,integer,uuid,text,uuid,uuid,uuid,uuid,text,uuid,uuid,bytea),
 public.begin_reviewed_agent_outbound_attempt_v1(text,uuid,uuid,uuid,text,text,text,text),
 public.begin_reviewed_scheduled_outbound_attempt_v1(text,uuid,uuid,uuid,text,text,text,text)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.claim_reviewed_agent_outbound_reservation_v1(uuid,text,integer,uuid,text,uuid,uuid,uuid,uuid,text,uuid,uuid,bytea),
 public.begin_reviewed_agent_outbound_attempt_v1(text,uuid,uuid,uuid,text,text,text,text),
 public.begin_reviewed_scheduled_outbound_attempt_v1(text,uuid,uuid,uuid,text,text,text,text) TO service_role;

-- Owner-only exact handoff. Inspection is not a lease or an approval. The
-- claim and last-provider fence still verify the durable grant independently.
CREATE FUNCTION public.inspect_reviewed_task_delivery_v1(
 p_account uuid,p_actor uuid,p_task uuid,p_reservation uuid,p_payload_digest text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE g wacrm_internal.reviewed_task_text_grants_v1%ROWTYPE;
BEGIN
 PERFORM 1 FROM public.ai_agent_task_outbound_messages m
 WHERE m.id=p_reservation AND m.account_id=p_account AND m.task_id=p_task AND m.status='reserved'
 FOR UPDATE NOWAIT;
 IF NOT FOUND THEN RETURN NULL; END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('w07-operational:'||p_account::text));
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('sof103-evidence:'||p_account::text));
 SELECT t.* INTO g FROM wacrm_internal.reviewed_task_text_grants_v1 t
  WHERE t.reservation_id=p_reservation AND t.account_id=p_account AND t.task_id=p_task
  AND t.owner_id=p_actor AND t.payload_digest=p_payload_digest;
 IF NOT FOUND OR wacrm_internal.reviewed_task_text_allowed_v1(g.id) IS DISTINCT FROM TRUE THEN
  RETURN NULL;
 END IF;
 RETURN pg_catalog.jsonb_build_object('approvalId',g.id,'runId',g.run_id,'path',g.path,'occurrenceId',g.occurrence_id);
EXCEPTION WHEN lock_not_available THEN RETURN NULL;
END $fn$;
REVOKE ALL ON FUNCTION public.inspect_reviewed_task_delivery_v1(uuid,uuid,uuid,uuid,text)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.inspect_reviewed_task_delivery_v1(uuid,uuid,uuid,uuid,text) TO service_role;
