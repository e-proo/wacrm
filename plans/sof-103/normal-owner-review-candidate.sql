-- Review-only owner decision evidence. No activation, no writes to execution scope.
-- Replayed only in disposable CI until independently reviewed and promoted.
CREATE TABLE wacrm_internal.agent_task_normal_owner_reviews (
  account_id uuid NOT NULL REFERENCES public.accounts(id),
  request_id uuid NOT NULL,
  actor_id uuid NOT NULL REFERENCES auth.users(id),
  task_id uuid NOT NULL REFERENCES public.ai_agent_tasks(id),
  target_id uuid NOT NULL REFERENCES public.ai_agent_task_targets(id),
  outbound_run_id uuid NOT NULL REFERENCES public.ai_agent_runs(id),
  contact_id uuid NOT NULL,
  conversation_id uuid NOT NULL REFERENCES public.conversations(id),
  provider text NOT NULL DEFAULT 'openwa' CHECK(provider='openwa'),
  connection_id uuid NOT NULL,
  channel_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  recipient_revision bigint NOT NULL CHECK(recipient_revision>0),
  w07_event_id uuid NOT NULL,
  w07_activation_revision bigint NOT NULL CHECK(w07_activation_revision>0),
  recorded_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY(account_id,request_id),
  FOREIGN KEY(account_id,contact_id) REFERENCES public.contacts(account_id,id),
  FOREIGN KEY(account_id,provider,channel_id,connection_id,membership_id)
    REFERENCES public.whatsapp_channel_memberships(account_id,provider,channel_id,connection_id,id),
  FOREIGN KEY(account_id,w07_event_id) REFERENCES public.whatsapp_openwa_consent_audit(account_id,id),
  CHECK(expires_at>recorded_at AND expires_at<=recorded_at+interval '1 hour')
);
ALTER TABLE wacrm_internal.agent_task_normal_owner_reviews ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON wacrm_internal.agent_task_normal_owner_reviews FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT ON wacrm_internal.agent_task_normal_owner_reviews TO service_role;
CREATE POLICY normal_owner_review_read ON wacrm_internal.agent_task_normal_owner_reviews FOR SELECT TO service_role USING(true);
CREATE POLICY normal_owner_review_append ON wacrm_internal.agent_task_normal_owner_reviews FOR INSERT TO service_role WITH CHECK(true);
COMMENT ON TABLE wacrm_internal.agent_task_normal_owner_reviews IS 'Append-only owner decision for human review; not consumed by reserve/claim/dispatch. No raw phone, JID, or fingerprint persisted.';

CREATE FUNCTION public.record_agent_task_normal_owner_review(
 p_account uuid,p_actor uuid,p_request uuid,p_task uuid,p_target uuid,p_contact uuid,p_conversation uuid,
 p_connection uuid,p_channel uuid,p_membership uuid,p_identity_fingerprint bytea,
 p_recipient_revision bigint,p_w07_event uuid,p_w07_activation_revision bigint
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $fn$
DECLARE v_now timestamptz; v_expiry timestamptz; v_old wacrm_internal.agent_task_normal_owner_reviews%ROWTYPE;
 v_status jsonb; v_runs uuid[];
BEGIN
 IF p_account IS NULL OR p_actor IS NULL OR p_request IS NULL OR p_task IS NULL OR p_target IS NULL
 OR p_contact IS NULL OR p_conversation IS NULL OR p_connection IS NULL OR p_channel IS NULL OR p_membership IS NULL
 OR p_identity_fingerprint IS NULL OR pg_catalog.octet_length(p_identity_fingerprint)<>32
 OR p_recipient_revision IS NULL OR p_recipient_revision<1 OR p_w07_event IS NULL
 OR p_w07_activation_revision IS NULL OR p_w07_activation_revision<1
 THEN RETURN pg_catalog.jsonb_build_object('recorded',false,'reason','invalid_request'); END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('w07-operational:'||p_account::text));
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('sof103-evidence:'||p_account::text));
 v_now:=pg_catalog.clock_timestamp();
 IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE account_id=p_account AND user_id=p_actor AND account_role::text='owner')
 THEN RETURN pg_catalog.jsonb_build_object('recorded',false,'reason','owner_required'); END IF;
 -- Bind evidence to an actual queued attempt, not just to the target. A
 -- replacement or ambiguous queue entry must never inherit a prior review.
 SELECT pg_catalog.array_agg(q.id) INTO v_runs FROM (
   SELECT r.id FROM public.ai_agent_runs r
   WHERE r.account_id=p_account AND r.task_id=p_task AND r.task_target_id=p_target
   AND r.run_mode='outbound' AND r.status='queued'
   LIMIT 2
 ) q;
 IF pg_catalog.cardinality(v_runs) IS DISTINCT FROM 1
 THEN RETURN pg_catalog.jsonb_build_object('recorded',false,'reason','target_not_materialized'); END IF;
 SELECT * INTO v_old FROM wacrm_internal.agent_task_normal_owner_reviews WHERE account_id=p_account AND request_id=p_request;
 IF FOUND THEN
   IF v_old.actor_id=p_actor AND v_old.task_id=p_task AND v_old.target_id=p_target AND v_old.contact_id=p_contact
   AND v_old.outbound_run_id=v_runs[1] AND v_old.expires_at>v_now
   AND v_old.conversation_id=p_conversation AND v_old.connection_id=p_connection AND v_old.channel_id=p_channel
   AND v_old.membership_id=p_membership AND v_old.recipient_revision=p_recipient_revision AND v_old.w07_event_id=p_w07_event
   AND v_old.w07_activation_revision=p_w07_activation_revision
   THEN RETURN pg_catalog.jsonb_build_object('recorded',true,'idempotent',true,'expiresAt',v_old.expires_at); END IF;
   RETURN pg_catalog.jsonb_build_object('recorded',false,'reason','request_conflict');
 END IF;
 IF NOT EXISTS(SELECT 1 FROM public.ai_runtime_policies WHERE account_id=p_account AND task_worker_enabled IS FALSE AND kill_switch IS FALSE)
 OR EXISTS(SELECT 1 FROM public.ai_agent_runs WHERE account_id=p_account AND run_mode='outbound' AND status IN ('claimed','running'))
 OR EXISTS(SELECT 1 FROM public.ai_agent_task_outbound_messages WHERE account_id=p_account AND status IN ('reserved','sending','requires_reconciliation'))
 THEN RETURN pg_catalog.jsonb_build_object('recorded',false,'reason','stop_and_drain_required'); END IF;
 IF NOT EXISTS(SELECT 1 FROM public.ai_agent_tasks t
 JOIN public.ai_agent_task_targets x ON x.account_id=t.account_id AND x.task_id=t.id
 JOIN public.conversations c ON c.account_id=x.account_id AND c.id=x.conversation_id AND c.contact_id=x.contact_id
 WHERE t.account_id=p_account AND t.id=p_task AND x.id=p_target AND x.contact_id=p_contact AND c.id=p_conversation
 AND t.task_type='coverage.sourcing' AND t.task_type_version=2 AND t.trigger_type='manual' AND t.channel='whatsapp'
 AND t.status IN ('running','paused') AND t.max_targets BETWEEN 1 AND 3 AND t.max_attempts_per_target=1
 AND t.target_policy->>'whatsappConnectionId'=p_connection::text
 AND ((t.target_policy->>'selectedContactId'=p_contact::text AND NOT (t.target_policy ? 'selectedContactIds'))
 OR (NOT (t.target_policy ? 'selectedContactId') AND pg_catalog.jsonb_typeof(t.target_policy->'selectedContactIds')='array'
 AND pg_catalog.jsonb_array_length(t.target_policy->'selectedContactIds') BETWEEN 1 AND 3
 AND t.target_policy->'selectedContactIds' ? p_contact::text))
 AND x.status='in_progress' AND x.attempt_count=1)
 THEN RETURN pg_catalog.jsonb_build_object('recorded',false,'reason','target_not_materialized'); END IF;
 IF NOT EXISTS(SELECT 1 FROM public.whatsapp_connection_guardrails g WHERE g.account_id=p_account AND g.connection_id=p_connection
 AND g.pilot_enabled IS FALSE AND g.manual_paused IS FALSE AND (g.circuit_open_until IS NULL OR g.circuit_open_until<=v_now))
 THEN RETURN pg_catalog.jsonb_build_object('recorded',false,'reason','session_restricted'); END IF;
 IF NOT EXISTS(SELECT 1 FROM public.whatsapp_openwa_consent_state s
 JOIN public.whatsapp_openwa_policy_versions v ON v.version=s.policy_version AND v.digest=s.policy_digest AND v.is_current
 JOIN public.whatsapp_openwa_consent_audit e ON e.account_id=s.account_id AND e.id=s.accepted_event_id
 JOIN public.whatsapp_openwa_activation_state a ON a.account_id=s.account_id AND a.consent_event_id=s.accepted_event_id
 WHERE s.account_id=p_account AND s.status='accepted' AND e.action='accept' AND e.policy_version=v.version AND e.policy_digest=v.digest
 AND s.accepted_event_id=p_w07_event AND a.connection_id=p_connection AND a.status='enabled' AND a.revision=p_w07_activation_revision)
 THEN RETURN pg_catalog.jsonb_build_object('recorded',false,'reason','w07_approval_required'); END IF;
 v_status:=public.agent_task_recipient_consent_status(p_account,p_contact,p_connection,p_channel,p_membership,p_identity_fingerprint);
 IF v_status->>'reason' IS DISTINCT FROM 'recipient_consent_evidence_current' OR (v_status->>'revision')::bigint IS DISTINCT FROM p_recipient_revision
 THEN RETURN pg_catalog.jsonb_build_object('recorded',false,'reason','recipient_evidence_changed'); END IF;
 SELECT least(v_now+interval '1 hour',expires_at) INTO v_expiry FROM wacrm_internal.agent_task_recipient_consent_events
 WHERE account_id=p_account AND contact_id=p_contact AND connection_id=p_connection AND channel_id=p_channel
 AND membership_id=p_membership AND purpose='agent_task_explicit' AND revision=p_recipient_revision;
 IF v_expiry IS NULL OR v_expiry<=v_now THEN RETURN pg_catalog.jsonb_build_object('recorded',false,'reason','recipient_evidence_changed'); END IF;
 -- Do not admit more than three unexpired distinct owner-reviewed targets per account.
 IF EXISTS(SELECT 1 FROM wacrm_internal.agent_task_normal_owner_reviews WHERE account_id=p_account AND target_id=p_target AND expires_at>v_now)
 OR (SELECT count(*) FROM wacrm_internal.agent_task_normal_owner_reviews WHERE account_id=p_account AND expires_at>v_now)>=3
 THEN RETURN pg_catalog.jsonb_build_object('recorded',false,'reason','review_limit_or_existing'); END IF;
 INSERT INTO wacrm_internal.agent_task_normal_owner_reviews(account_id,request_id,actor_id,task_id,target_id,outbound_run_id,contact_id,conversation_id,
 connection_id,channel_id,membership_id,recipient_revision,w07_event_id,w07_activation_revision,recorded_at,expires_at)
 VALUES(p_account,p_request,p_actor,p_task,p_target,v_runs[1],p_contact,p_conversation,p_connection,p_channel,p_membership,p_recipient_revision,
 p_w07_event,p_w07_activation_revision,v_now,v_expiry);
 RETURN pg_catalog.jsonb_build_object('recorded',true,'expiresAt',v_expiry);
END $fn$;
REVOKE ALL ON FUNCTION public.record_agent_task_normal_owner_review(uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,bytea,bigint,uuid,bigint)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.record_agent_task_normal_owner_review(uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,bytea,bigint,uuid,bigint) TO service_role;
