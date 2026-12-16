-- Isolated review candidate. No provider, reservation, enqueue, or worker call.
-- This stable digest excludes execution state and timestamps that change on
-- claim. It includes the settings the owner saw and all inputs to the task.
CREATE FUNCTION wacrm_internal.bounded_task_execution_digest_v1(t public.ai_agent_tasks)
RETURNS text LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $fn$
  SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
    pg_catalog.jsonb_build_array(t.account_id,t.id,t.task_type,t.task_type_version,
      t.trigger_type,t.trigger_ref,t.channel,t.objective,t.task_context,t.target_policy,t.budget_policy,
      t.agent_id,t.agent_revision_id,t.max_targets,t.max_attempts_per_target,
      extract(epoch FROM t.scheduled_at))::text,'UTF8')),'hex');
$fn$;
REVOKE ALL ON FUNCTION wacrm_internal.bounded_task_execution_digest_v1(public.ai_agent_tasks)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION wacrm_internal.bounded_task_execution_digest_v1(public.ai_agent_tasks) TO service_role;

CREATE TABLE wacrm_internal.bounded_task_text_reviews_v1 (
  account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  task_id uuid NOT NULL REFERENCES public.ai_agent_tasks(id) ON DELETE CASCADE,
  actor_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  task_digest text NOT NULL CHECK (task_digest ~ '^[0-9a-f]{64}$'),
  execution_digest text NOT NULL CHECK (execution_digest ~ '^[0-9a-f]{64}$'),
  preview_digest text NOT NULL CHECK (preview_digest ~ '^[0-9a-f]{64}$'),
  text_digest text NOT NULL CHECK (text_digest ~ '^[0-9a-f]{64}$'),
  provider text NOT NULL DEFAULT 'openwa' CHECK (provider='openwa'),
  contact_id uuid NOT NULL,
  conversation_id uuid NOT NULL,
  connection_id uuid NOT NULL,
  channel_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  identity_fingerprint bytea NOT NULL CHECK (octet_length(identity_fingerprint)=32),
  policy_digest text NOT NULL CHECK (policy_digest ~ '^[0-9a-f]{64}$'),
  consent_revision bigint NOT NULL CHECK (consent_revision>0),
  recorded_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  CHECK (expires_at=recorded_at+interval '15 minutes'),
  PRIMARY KEY (account_id,task_id,actor_id,preview_digest)
);
ALTER TABLE wacrm_internal.bounded_task_text_reviews_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON wacrm_internal.bounded_task_text_reviews_v1 FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT, INSERT ON wacrm_internal.bounded_task_text_reviews_v1 TO service_role;
CREATE POLICY bounded_task_text_review_read ON wacrm_internal.bounded_task_text_reviews_v1 FOR SELECT TO service_role USING (true);
CREATE POLICY bounded_task_text_review_insert ON wacrm_internal.bounded_task_text_reviews_v1 FOR INSERT TO service_role WITH CHECK (true);

CREATE FUNCTION public.record_bounded_task_text_review_v1(
  p_account uuid,p_actor uuid,p_task uuid,p_task_digest text,p_preview_digest text,p_text_digest text,
  p_contact uuid,p_conversation uuid,p_connection uuid,p_channel uuid,p_membership uuid,
  p_identity_fingerprint bytea,p_policy_digest text,p_consent_revision bigint
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $fn$
DECLARE v_scope jsonb; v_consent jsonb; v_recorded timestamptz; v_expires timestamptz; v_now timestamptz; v_execution text;
BEGIN
  IF NOT COALESCE(p_task_digest ~ '^[0-9a-f]{64}$' AND p_preview_digest ~ '^[0-9a-f]{64}$'
      AND p_text_digest ~ '^[0-9a-f]{64}$' AND p_policy_digest ~ '^[0-9a-f]{64}$'
      AND p_consent_revision>0 AND pg_catalog.octet_length(p_identity_fingerprint)=32,false) THEN
    RETURN pg_catalog.jsonb_build_object('code','invalid_review');
  END IF;

  v_scope:=public.review_queued_agent_task_v1(p_account,p_actor,p_task,NULL);
  IF v_scope->>'scopeDigest' IS DISTINCT FROM p_task_digest THEN
    RETURN pg_catalog.jsonb_build_object('code','review_changed');
  END IF;
  SELECT wacrm_internal.bounded_task_execution_digest_v1(t) INTO v_execution
    FROM public.ai_agent_tasks t
    JOIN public.conversations c ON c.id=p_conversation AND c.account_id=t.account_id AND c.contact_id=p_contact
    WHERE t.id=p_task AND t.account_id=p_account AND t.started_at IS NULL AND t.target_policy->>'whatsappConnectionId'=p_connection::text
      AND COALESCE(t.target_policy->'selectedContactIds'->>0,t.target_policy->>'selectedContactId')=p_contact::text;
  IF NOT FOUND THEN RETURN pg_catalog.jsonb_build_object('code','review_changed'); END IF;
  v_consent:=public.agent_task_recipient_consent_status(p_account,p_contact,p_connection,p_channel,p_membership,p_identity_fingerprint);
  IF v_consent->>'reason' IS DISTINCT FROM 'recipient_consent_evidence_current'
    OR v_consent->>'revision' IS DISTINCT FROM p_consent_revision::text THEN
    RETURN pg_catalog.jsonb_build_object('code','recipient_consent_changed');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.whatsapp_openwa_policy_versions WHERE is_current AND digest=p_policy_digest)
    THEN RETURN pg_catalog.jsonb_build_object('code','policy_changed'); END IF;
  -- Recheck after the consent lock. A later edit invalidates this immutable
  -- evidence; a future dispatcher must independently verify the live scope.
  IF (public.review_queued_agent_task_v1(p_account,p_actor,p_task,NULL)->>'scopeDigest') IS DISTINCT FROM p_task_digest
    THEN RETURN pg_catalog.jsonb_build_object('code','review_changed'); END IF;
  v_now:=pg_catalog.clock_timestamp();
  INSERT INTO wacrm_internal.bounded_task_text_reviews_v1(
    account_id,task_id,actor_id,task_digest,execution_digest,preview_digest,text_digest,contact_id,conversation_id,connection_id,
    channel_id,membership_id,identity_fingerprint,policy_digest,consent_revision,recorded_at,expires_at)
  VALUES(p_account,p_task,p_actor,p_task_digest,v_execution,p_preview_digest,p_text_digest,p_contact,p_conversation,p_connection,
    p_channel,p_membership,p_identity_fingerprint,p_policy_digest,p_consent_revision,v_now,v_now+interval '15 minutes')
  ON CONFLICT (account_id,task_id,actor_id,preview_digest) DO NOTHING;
  SELECT r.recorded_at,r.expires_at INTO v_recorded,v_expires
    FROM wacrm_internal.bounded_task_text_reviews_v1 r
    WHERE r.account_id=p_account AND r.task_id=p_task AND r.actor_id=p_actor AND r.preview_digest=p_preview_digest
      AND r.task_digest=p_task_digest AND r.execution_digest=v_execution AND r.text_digest=p_text_digest AND r.contact_id=p_contact
      AND r.conversation_id=p_conversation AND r.connection_id=p_connection AND r.channel_id=p_channel
      AND r.membership_id=p_membership AND r.identity_fingerprint=p_identity_fingerprint
      AND r.policy_digest=p_policy_digest AND r.consent_revision=p_consent_revision;
  IF NOT FOUND THEN RETURN pg_catalog.jsonb_build_object('code','review_changed'); END IF;
  IF v_expires<=v_now THEN RETURN pg_catalog.jsonb_build_object('code','review_expired'); END IF;
  RETURN pg_catalog.jsonb_build_object('recorded',true,'recordedAt',v_recorded,'expiresAt',v_expires,'sendAuthorized',false);
END $fn$;

REVOKE ALL ON FUNCTION public.record_bounded_task_text_review_v1(uuid,uuid,uuid,text,text,text,uuid,uuid,uuid,uuid,uuid,bytea,text,bigint)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.record_bounded_task_text_review_v1(uuid,uuid,uuid,text,text,text,uuid,uuid,uuid,uuid,uuid,bytea,text,bigint)
  TO service_role;
