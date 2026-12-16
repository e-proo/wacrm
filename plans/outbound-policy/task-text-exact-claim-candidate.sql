-- Review-only TEST entry point. This can lease one queued task ID, not a
-- tenant-wide queue. It neither starts a provider attempt nor grants one.
CREATE FUNCTION public.claim_exact_reviewed_task_text_v1(
  p_account uuid,p_actor uuid,p_task uuid,p_preview_digest text,p_text_digest text,p_worker text
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE
  t public.ai_agent_tasks%ROWTYPE;
  r wacrm_internal.bounded_task_text_reviews_v1%ROWTYPE;
  v_consent jsonb;
BEGIN
  IF p_account IS NULL OR p_actor IS NULL OR p_task IS NULL OR
    NOT COALESCE(p_preview_digest ~ '^[0-9a-f]{64}$' AND p_text_digest ~ '^[0-9a-f]{64}$'
      AND p_worker ~ '^[a-zA-Z0-9:_-]{1,96}$', false) THEN RETURN 'invalid_claim'; END IF;

  -- Serialize with W07 consent changes first, then recipient evidence. Never
  -- wait for a task row held by another process while these locks are held.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('w07-operational:'||p_account::text));
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('sof103-evidence:'||p_account::text));
  SELECT * INTO t FROM public.ai_agent_tasks WHERE account_id=p_account AND id=p_task FOR UPDATE NOWAIT;
  IF NOT FOUND OR t.status<>'queued' OR t.started_at IS NOT NULL OR t.claimed_by IS NOT NULL
    OR t.lease_expires_at IS NOT NULL OR t.attempt_count<>0 OR t.trigger_type<>'manual'
    OR t.channel<>'whatsapp' OR t.task_type<>'coverage.sourcing' OR t.task_type_version<>2
    OR t.scheduled_at IS NOT NULL OR t.available_at>pg_catalog.clock_timestamp() OR t.max_targets<>1
    OR t.max_attempts_per_target<>1 THEN RETURN 'task_not_fresh'; END IF;
  IF EXISTS (SELECT 1 FROM public.ai_agent_runs u WHERE u.account_id=p_account AND u.task_id=p_task)
    OR EXISTS (SELECT 1 FROM public.ai_agent_task_outbound_messages m WHERE m.account_id=p_account AND m.task_id=p_task)
    OR EXISTS (SELECT 1 FROM public.ai_agent_task_targets x WHERE x.account_id=p_account AND x.task_id=p_task)
    THEN RETURN 'task_not_fresh'; END IF;

  SELECT b.* INTO r FROM wacrm_internal.bounded_task_text_reviews_v1 b
  JOIN public.profiles owner_profile ON owner_profile.account_id=b.account_id AND owner_profile.user_id=b.actor_id
      AND owner_profile.account_role::text='owner'
  JOIN wacrm_internal.sof115_task_origin origin ON origin.account_id=b.account_id AND origin.task_id=b.task_id
    AND origin.origin_type='manual' AND origin.origin_ref IS NOT DISTINCT FROM t.trigger_ref
    AND origin.observed_at BETWEEN b.recorded_at-interval '15 minutes' AND b.recorded_at
  WHERE b.account_id=p_account AND b.actor_id=p_actor AND b.task_id=p_task AND b.preview_digest=p_preview_digest
    AND b.text_digest=p_text_digest AND b.expires_at>pg_catalog.clock_timestamp()
    AND b.execution_digest=wacrm_internal.bounded_task_execution_digest_v1(t);
  IF NOT FOUND OR (public.review_queued_agent_task_v1(p_account,p_actor,p_task,NULL)->>'scopeDigest')
      IS DISTINCT FROM r.task_digest THEN RETURN 'current_review_required'; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.whatsapp_openwa_consent_state consent
    JOIN public.whatsapp_openwa_policy_versions policy
      ON policy.is_current AND policy.version=consent.policy_version AND policy.digest=consent.policy_digest
    JOIN public.whatsapp_openwa_consent_audit decision
      ON decision.id=consent.accepted_event_id AND decision.account_id=consent.account_id
      AND decision.action='accept' AND decision.revision=consent.revision
      AND decision.policy_version=policy.version AND decision.policy_digest=policy.digest
    JOIN public.whatsapp_openwa_activation_state activation
      ON activation.account_id=consent.account_id AND activation.connection_id=r.connection_id
      AND activation.status='enabled' AND activation.consent_event_id=decision.id
    JOIN public.whatsapp_openwa_activation_audit activation_event
      ON activation_event.account_id=activation.account_id AND activation_event.connection_id=activation.connection_id
      AND activation_event.revision=activation.revision AND activation_event.new_status='enabled'
      AND activation_event.consent_event_id=decision.id
    JOIN public.whatsapp_connections connection ON connection.id=r.connection_id AND connection.account_id=consent.account_id
      AND connection.provider='openwa' AND connection.archived_at IS NULL
      AND connection.status IN ('ready','connected') AND connection.session_id IS NOT NULL
    WHERE consent.account_id=p_account AND consent.status='accepted' AND policy.digest=r.policy_digest
      -- Existing v1/v2 explicitly authorize manual sends only.
      AND policy.version='openwa-internal-test-v3-bounded-task'
  ) THEN RETURN 'current_w07_evidence_required'; END IF;

  IF NOT EXISTS (SELECT 1 FROM public.ai_runtime_policies p WHERE p.account_id=p_account
    AND p.task_worker_enabled IS TRUE AND p.outbound_task_delivery_enabled IS TRUE AND p.kill_switch IS FALSE
    AND p.multi_agent_enabled IS TRUE AND p.recovery_worker_enabled IS TRUE)
    THEN RETURN 'task_account_disabled'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.whatsapp_connection_guardrails g
    WHERE g.account_id=p_account AND g.connection_id=r.connection_id AND g.pilot_enabled IS FALSE
      AND g.manual_paused IS FALSE
      AND (g.circuit_open_until IS NULL OR g.circuit_open_until<=pg_catalog.clock_timestamp()))
    THEN RETURN 'task_connection_unavailable'; END IF;
  IF EXISTS (SELECT 1 FROM public.ai_outreach_contact_controls c WHERE c.account_id=p_account
    AND c.contact_id=r.contact_id AND c.channel='whatsapp' AND c.state IN ('opted_out','blocked')
    AND (c.suppressed_until IS NULL OR c.suppressed_until>pg_catalog.clock_timestamp()))
    THEN RETURN 'suppressed'; END IF;
  IF EXISTS (SELECT 1 FROM wacrm_internal.sof115_outreach_state s
    JOIN wacrm_internal.sof115_task_origin origin ON origin.account_id=s.account_id AND origin.task_id=p_task
    WHERE s.account_id=p_account AND s.contact_id=r.contact_id AND s.matched
      AND (s.released_at IS NULL OR origin.observed_at<=s.released_at))
    THEN RETURN 'suppressed'; END IF;

  v_consent:=public.agent_task_recipient_consent_status(
    p_account,r.contact_id,r.connection_id,r.channel_id,r.membership_id,r.identity_fingerprint);
  IF v_consent->>'reason' IS DISTINCT FROM 'recipient_consent_evidence_current'
    OR v_consent->>'revision' IS DISTINCT FROM r.consent_revision::text
    OR r.expires_at<=pg_catalog.clock_timestamp() THEN RETURN 'current_recipient_consent_required'; END IF;
  UPDATE public.ai_agent_tasks SET status='running',started_at=pg_catalog.clock_timestamp(),claimed_by=p_worker,
    lease_expires_at=pg_catalog.clock_timestamp()+interval '5 minutes',attempt_count=1
    WHERE id=p_task AND account_id=p_account;
  RETURN 'claimed_exact_task';
EXCEPTION WHEN lock_not_available THEN
  RETURN 'task_claim_busy';
END $fn$;
REVOKE ALL ON FUNCTION public.claim_exact_reviewed_task_text_v1(uuid,uuid,uuid,text,text,text)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.claim_exact_reviewed_task_text_v1(uuid,uuid,uuid,text,text,text)
  TO service_role;

-- Materialize the only selected contact and the first run atomically. A
-- blocked/failed target rolls the exact task lease back with the transaction.
-- No general worker or provider call is used.
CREATE FUNCTION public.prepare_exact_reviewed_task_text_v1(
  p_account uuid,p_actor uuid,p_task uuid,p_preview_digest text,p_text_digest text,p_worker text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE
  r wacrm_internal.bounded_task_text_reviews_v1%ROWTYPE;
  v_result text; v_target uuid; v_run uuid; v_slot smallint; v_abort boolean:=false;
BEGIN
  BEGIN
    v_result:=public.claim_exact_reviewed_task_text_v1(p_account,p_actor,p_task,p_preview_digest,p_text_digest,p_worker);
    IF v_result IS DISTINCT FROM 'claimed_exact_task' THEN RETURN pg_catalog.jsonb_build_object('code',v_result); END IF;
    SELECT * INTO STRICT r FROM wacrm_internal.bounded_task_text_reviews_v1
      WHERE account_id=p_account AND task_id=p_task AND actor_id=p_actor AND preview_digest=p_preview_digest;
    SELECT n::smallint INTO v_slot FROM pg_catalog.generate_series(1,3) n
      WHERE NOT EXISTS (SELECT 1 FROM wacrm_internal.agent_task_normal_test_scope s WHERE s.account_id=p_account AND s.slot=n)
      ORDER BY n LIMIT 1;
    IF v_slot IS NULL THEN
      v_abort:=true; v_result:='bounded_slot_unavailable';
      RAISE EXCEPTION USING ERRCODE='WBR02',MESSAGE='bounded task preparation denied';
    END IF;
    INSERT INTO public.ai_agent_task_targets(
      account_id,task_id,contact_id,counterparty_role,status,conversation_id,attempt_count,idempotency_key)
      VALUES(p_account,p_task,r.contact_id,'supplier','eligible',r.conversation_id,0,'bounded-task-target:'||p_task::text)
      RETURNING id INTO v_target;
    IF public.claim_next_agent_task_target(p_task,p_worker,120) IS DISTINCT FROM v_target THEN
      v_abort:=true; v_result:='bounded_target_unavailable';
      RAISE EXCEPTION USING ERRCODE='WBR02',MESSAGE='bounded task preparation denied';
    END IF;
    v_run:=public.create_claimed_agent_task_execution(p_task,v_target,p_worker);
    INSERT INTO wacrm_internal.agent_task_normal_test_scope(
      account_id,slot,task_id,target_id,contact_id,conversation_id,connection_id,channel_id,membership_id,approved_by,expires_at)
      VALUES(p_account,v_slot,p_task,v_target,r.contact_id,r.conversation_id,r.connection_id,r.channel_id,r.membership_id,p_actor,r.expires_at);
    RETURN pg_catalog.jsonb_build_object('code','prepared_exact_task','runId',v_run,'targetId',v_target,'sendAuthorized',false);
  EXCEPTION WHEN SQLSTATE 'WBR02' THEN
    IF NOT v_abort THEN RAISE; END IF;
    RETURN pg_catalog.jsonb_build_object('code',v_result);
  END;
END $fn$;
REVOKE ALL ON FUNCTION public.prepare_exact_reviewed_task_text_v1(uuid,uuid,uuid,text,text,text)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.prepare_exact_reviewed_task_text_v1(uuid,uuid,uuid,text,text,text)
  TO service_role;
