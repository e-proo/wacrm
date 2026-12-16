-- REVIEW ONLY: assumes the W07 / Normal TEST / SOF-115 finalizer is installed.
-- No new worker, route enrollment or provider call. The scoped caller supplies
-- the digest of the actual adapter text (not an earlier draft or raw request).
CREATE TABLE wacrm_internal.bounded_task_text_review_attempts_v1 (
  account_id uuid NOT NULL,
  task_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  preview_digest text NOT NULL,
  reservation_id uuid NOT NULL UNIQUE REFERENCES public.ai_agent_task_outbound_messages(id) ON DELETE CASCADE,
  consumed_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  PRIMARY KEY (account_id,task_id),
  FOREIGN KEY (account_id,task_id,actor_id,preview_digest)
    REFERENCES wacrm_internal.bounded_task_text_reviews_v1(account_id,task_id,actor_id,preview_digest) ON DELETE CASCADE
);
ALTER TABLE wacrm_internal.bounded_task_text_review_attempts_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON wacrm_internal.bounded_task_text_review_attempts_v1 FROM PUBLIC,anon,authenticated,service_role;
GRANT INSERT ON wacrm_internal.bounded_task_text_review_attempts_v1 TO service_role;
CREATE POLICY bounded_task_text_review_attempt_insert
  ON wacrm_internal.bounded_task_text_review_attempts_v1 FOR INSERT TO service_role WITH CHECK (true);

-- Exact row lock without granting clients or service_role direct task UPDATE.
-- NOWAIT avoids lock-order inversion with an editor in another transaction.
CREATE FUNCTION wacrm_internal.lock_bounded_task_execution_digest_v1(p_account uuid,p_task uuid,p_reviewed_at timestamptz)
RETURNS text LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
  SELECT wacrm_internal.bounded_task_execution_digest_v1(t)
  FROM public.ai_agent_tasks t
  WHERE t.id=p_task AND t.account_id=p_account AND t.status='running'
    AND t.started_at>=p_reviewed_at
  FOR SHARE OF t NOWAIT;
$fn$;
REVOKE ALL ON FUNCTION wacrm_internal.lock_bounded_task_execution_digest_v1(uuid,uuid,timestamptz)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION wacrm_internal.lock_bounded_task_execution_digest_v1(uuid,uuid,timestamptz) TO service_role;

CREATE FUNCTION public.begin_bounded_reviewed_task_text_dispatch_v1(
  p_account uuid,p_run uuid,p_reservation uuid,p_worker text,p_contact uuid,p_conversation uuid,
  p_connection uuid,p_channel uuid,p_membership uuid,p_identity_fingerprint bytea,
  p_preview_digest text,p_wire_digest text
) RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $fn$
DECLARE v_review wacrm_internal.bounded_task_text_reviews_v1%ROWTYPE; v_prior text; v_current_consent jsonb; v_veto boolean:=false;
BEGIN
  IF NOT COALESCE(p_preview_digest ~ '^[0-9a-f]{64}$' AND p_wire_digest ~ '^[0-9a-f]{64}$',false)
    THEN RETURN 'bounded_text_review_required'; END IF;
  BEGIN
    -- Preserve the existing finalizer and evidence lock order. Its marker is
    -- provisional and rolls back on any later mismatch in this subtransaction.
    v_prior:=public.begin_sof115_normal_agent_task_text_dispatch_v1(
      p_account,p_run,p_reservation,p_worker,p_contact,p_conversation,p_connection,p_channel,p_membership,p_identity_fingerprint);
    IF v_prior IS DISTINCT FROM 'normal_test_dispatch_started' THEN RETURN v_prior; END IF;
    SELECT r.* INTO v_review
      FROM wacrm_internal.bounded_task_text_reviews_v1 r
      JOIN public.ai_agent_task_outbound_messages m ON m.account_id=r.account_id AND m.task_id=r.task_id
      JOIN public.profiles o ON o.account_id=r.account_id AND o.user_id=r.actor_id AND o.account_role::text='owner'
      JOIN public.whatsapp_openwa_policy_versions w ON w.is_current AND w.digest=r.policy_digest
      WHERE m.id=p_reservation AND m.run_id=p_run AND m.claimed_by=p_worker
        AND m.status='sending' AND m.message_kind='text' AND m.attempt_number=1
        AND m.provider='openwa' AND m.connection_id=p_connection
        AND r.account_id=p_account AND r.contact_id=p_contact AND r.conversation_id=p_conversation
        AND r.connection_id=p_connection AND r.channel_id=p_channel AND r.membership_id=p_membership
        AND r.identity_fingerprint=p_identity_fingerprint AND r.preview_digest=p_preview_digest
        AND r.text_digest=p_wire_digest AND r.recorded_at<=m.created_at AND r.expires_at>pg_catalog.clock_timestamp()
        AND p_wire_digest=pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(m.candidate_text,'UTF8')),'hex')
      ORDER BY r.recorded_at ASC,r.actor_id ASC LIMIT 1;
    IF NOT FOUND THEN
      v_veto:=true;
      RAISE EXCEPTION USING ERRCODE='WBR01',MESSAGE='bounded task text proof missing or changed';
    END IF;
    v_current_consent:=public.agent_task_recipient_consent_status(p_account,p_contact,p_connection,p_channel,p_membership,p_identity_fingerprint);
    IF wacrm_internal.lock_bounded_task_execution_digest_v1(p_account,v_review.task_id,v_review.recorded_at)
        IS DISTINCT FROM v_review.execution_digest
      OR v_current_consent->>'reason' IS DISTINCT FROM 'recipient_consent_evidence_current'
      OR v_current_consent->>'revision' IS DISTINCT FROM v_review.consent_revision::text
      OR v_review.expires_at<=pg_catalog.clock_timestamp() THEN
      v_veto:=true;
      RAISE EXCEPTION USING ERRCODE='WBR01',MESSAGE='bounded task text proof missing or changed';
    END IF;

    INSERT INTO wacrm_internal.bounded_task_text_review_attempts_v1(account_id,task_id,actor_id,preview_digest,reservation_id)
      VALUES(p_account,v_review.task_id,v_review.actor_id,p_preview_digest,p_reservation)
      ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN
      v_veto:=true;
      RAISE EXCEPTION USING ERRCODE='WBR01',MESSAGE='bounded task text attempt already used';
    END IF;
    RETURN v_prior;
  EXCEPTION WHEN SQLSTATE 'WBR01' THEN
    IF NOT v_veto THEN RAISE; END IF;
    RETURN 'bounded_text_review_mismatch_or_used';
  END;
END $fn$;
REVOKE ALL ON FUNCTION public.begin_bounded_reviewed_task_text_dispatch_v1(uuid,uuid,uuid,text,uuid,uuid,uuid,uuid,uuid,bytea,text,text)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.begin_bounded_reviewed_task_text_dispatch_v1(uuid,uuid,uuid,text,uuid,uuid,uuid,uuid,uuid,bytea,text,text)
  TO service_role;
