-- REVIEW ONLY: install after task-origin-candidate.sql. The scoped proof
-- adds a veto; it is not a substitute for existing account, W07, consent,
-- session, quota or one-attempt checks. No shared suppression is modified.

CREATE FUNCTION wacrm_internal.sof115_task_text_binding_denial(p_account uuid,p_reservation uuid)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE v_decision text;
BEGIN
  v_decision:=public.preview_sof115_agent_task_text_v1(p_account,p_reservation);
  IF v_decision IN ('unchanged','new_text_work_only') THEN RETURN NULL; END IF;
  IF v_decision IN ('suppressed','old_work','old_or_unverified_occurrence') THEN RETURN 'suppressed'; END IF;
  RETURN 'recipient_consent_unavailable';
END $$;
REVOKE ALL ON FUNCTION wacrm_internal.sof115_task_text_binding_denial(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION wacrm_internal.sof115_task_text_binding_denial(uuid,uuid) TO service_role;

CREATE FUNCTION public.reserve_sof115_agent_task_text_fenced_v1(
  p_account_id uuid,p_run_id uuid,p_worker_id text,p_attempt integer,
  p_reservation_mode text,p_policy_key text,p_policy_version integer,p_message_kind text,
  p_candidate_text text,p_template_name text,p_template_language text,p_template_params jsonb,
  p_max_followups integer,p_minimum_interval_minutes integer,p_maximum_interval_minutes integer,p_stop_on_reply boolean,
  p_expected_provider text,p_connection uuid,p_channel uuid,p_membership uuid,p_identity_fingerprint bytea
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE v_result jsonb; v_reservation uuid; v_reason text; v_status text; v_veto boolean:=false;
BEGIN
  IF p_message_kind IS DISTINCT FROM 'text' THEN
    RETURN pg_catalog.jsonb_build_object('reserved',false,'reason','normal_test_stage_invalid');
  END IF;
  BEGIN
    -- Let the existing authority take Run/task/target/fence locks in its
    -- established order. A veto rolls back its provisional writes, not a
    -- pre-existing reservation. Neither earlier denials nor provider states
    -- are converted into permission or "confirmed unsent".
    v_result:=public.reserve_outbound_agent_run_fenced_v1(
      p_account_id,p_run_id,p_worker_id,p_attempt,p_reservation_mode,p_policy_key,p_policy_version,p_message_kind,
      p_candidate_text,p_template_name,p_template_language,p_template_params,p_max_followups,p_minimum_interval_minutes,
      p_maximum_interval_minutes,p_stop_on_reply,p_expected_provider,p_connection,p_channel,p_membership,p_identity_fingerprint);
    IF v_result->>'reserved' IS DISTINCT FROM 'true' THEN RETURN v_result; END IF;
    v_reservation:=(v_result->>'reservation_id')::uuid;
    SELECT m.status INTO v_status FROM public.ai_agent_task_outbound_messages m
      WHERE m.id=v_reservation AND m.account_id=p_account_id AND m.run_id=p_run_id AND m.message_kind='text';
    IF NOT FOUND THEN
      v_reason:='recipient_consent_unavailable';
    ELSIF v_status<>'reserved' THEN
      RETURN v_result;
    ELSE
      v_reason:=wacrm_internal.sof115_task_text_binding_denial(p_account_id,v_reservation);
    END IF;
    IF v_reason IS NULL THEN RETURN v_result; END IF;
    v_veto:=true;
    RAISE EXCEPTION USING ERRCODE='S1152',MESSAGE='sof115_reserve_veto';
  EXCEPTION WHEN SQLSTATE 'S1152' THEN
    IF NOT v_veto THEN RAISE; END IF;
    RETURN pg_catalog.jsonb_build_object('reserved',false,'reason',v_reason);
  END;
END $$;

CREATE FUNCTION public.claim_sof115_agent_task_text_v1(
  p_reservation_id uuid,p_worker_id text,p_lease_secs integer,p_normal boolean,
  p_channel uuid DEFAULT NULL,p_membership uuid DEFAULT NULL,p_identity_fingerprint bytea DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE r public.ai_agent_task_outbound_messages%ROWTYPE;
  v_result jsonb; v_reason text; v_veto boolean:=false;
BEGIN
  IF p_normal IS NULL OR
      (p_normal AND (p_channel IS NULL OR p_membership IS NULL OR p_identity_fingerprint IS NULL)) OR
      (NOT p_normal AND (p_channel IS NOT NULL OR p_membership IS NOT NULL OR p_identity_fingerprint IS NOT NULL)) THEN
    RETURN pg_catalog.jsonb_build_object('claimed',false,'reason','normal_test_stage_invalid');
  END IF;
  -- Preserve the existing reservation-first order. The outer row lock also
  -- protects the proven-unsent legacy cancellation after scope rollback.
  SELECT * INTO r FROM public.ai_agent_task_outbound_messages m
    WHERE m.id=p_reservation_id FOR UPDATE;
  IF NOT FOUND OR r.message_kind IS DISTINCT FROM 'text' THEN
    RETURN pg_catalog.jsonb_build_object('claimed',false,'reason','not_found');
  END IF;
  BEGIN
    IF p_normal THEN
      v_result:=public.claim_normal_test_agent_task_outbound_message_v1(
        p_reservation_id,p_worker_id,p_lease_secs,p_channel,p_membership,p_identity_fingerprint);
    ELSE
      v_result:=public.claim_bound_agent_task_outbound_message(p_reservation_id,p_worker_id,p_lease_secs);
    END IF;
    IF v_result->>'claimed' IS DISTINCT FROM 'true' THEN RETURN v_result; END IF;
    v_reason:=wacrm_internal.sof115_task_text_binding_denial(r.account_id,p_reservation_id);
    IF v_reason IS NULL THEN RETURN v_result; END IF;
    v_veto:=true;
    RAISE EXCEPTION USING ERRCODE='S1153',MESSAGE='sof115_claim_veto';
  EXCEPTION WHEN SQLSTATE 'S1153' THEN
    IF NOT v_veto THEN RAISE; END IF;
    -- Marked reservations are settled by their existing typed finalizer.
    -- An unmarked reservation can be cancelled only after the successful
    -- legacy claim was rolled back, and only on a confirmed policy denial.
    IF NOT p_normal AND v_reason='suppressed' AND r.status='reserved' THEN
      UPDATE public.ai_agent_task_outbound_messages SET status='cancelled',error_code='TARGET_SUPPRESSED'
      WHERE id=r.id AND account_id=r.account_id AND status='reserved';
      IF NOT FOUND THEN RAISE EXCEPTION 'sof115_terminalization_unconfirmed'; END IF;
    END IF;
    RETURN pg_catalog.jsonb_build_object('claimed',false,'reason',v_reason);
  END;
END $$;

REVOKE ALL ON FUNCTION
  public.reserve_sof115_agent_task_text_fenced_v1(uuid,uuid,text,integer,text,text,integer,text,text,text,text,jsonb,integer,integer,integer,boolean,text,uuid,uuid,uuid,bytea),
  public.claim_sof115_agent_task_text_v1(uuid,text,integer,boolean,uuid,uuid,bytea)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION
  public.reserve_sof115_agent_task_text_fenced_v1(uuid,uuid,text,integer,text,text,integer,text,text,text,text,jsonb,integer,integer,integer,boolean,text,uuid,uuid,uuid,bytea),
  public.claim_sof115_agent_task_text_v1(uuid,text,integer,boolean,uuid,uuid,bytea)
  TO service_role;

-- Last provider-boundary veto for unmarked, already-claimed Task text.
-- The provider's own gates still execute. This does not start a new lease,
-- settle any row, or apply to direct text/API, template, flow or broadcasts.
CREATE FUNCTION public.check_sof115_bound_task_text_dispatch_v1(
  p_account uuid,p_run uuid,p_reservation uuid,p_worker text,p_contact uuid,
  p_conversation uuid,p_connection uuid,p_provider text
) RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE r public.ai_agent_task_outbound_messages%ROWTYPE; v_reason text;
BEGIN
  IF p_account IS NULL OR p_worker IS NULL OR pg_catalog.btrim(p_worker)=''
    OR p_provider IS NULL OR p_provider NOT IN ('meta_cloud','openwa') THEN RETURN 'normal_test_stage_invalid'; END IF;
  SELECT * INTO r FROM public.ai_agent_task_outbound_messages m
    WHERE m.id=p_reservation AND m.account_id=p_account AND m.run_id=p_run AND m.claimed_by=p_worker
      AND m.connection_id=p_connection AND m.provider=p_provider AND m.status='sending' AND m.message_kind='text'
    FOR UPDATE;
  IF NOT FOUND OR r.lease_expires_at IS NULL OR r.lease_expires_at<=pg_catalog.clock_timestamp()
    OR NOT EXISTS(SELECT 1 FROM public.ai_agent_task_targets t WHERE t.id=r.task_target_id AND t.task_id=r.task_id
      AND t.account_id=p_account AND t.contact_id=p_contact AND t.conversation_id=p_conversation AND t.status='in_progress')
    THEN RETURN 'normal_test_stage_invalid'; END IF;
  IF NOT wacrm_internal.agent_task_outbound_cutover_enabled_v1(p_account) THEN RETURN 'account_outbound_disabled'; END IF;
  v_reason:=wacrm_internal.sof115_task_text_binding_denial(p_account,p_reservation);
  IF r.lease_expires_at<=pg_catalog.clock_timestamp() THEN RETURN 'normal_test_stage_invalid'; END IF;
  RETURN coalesce(v_reason,'continue_existing_transport');
END $$;
REVOKE ALL ON FUNCTION public.check_sof115_bound_task_text_dispatch_v1(uuid,uuid,uuid,text,uuid,uuid,uuid,text)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.check_sof115_bound_task_text_dispatch_v1(uuid,uuid,uuid,text,uuid,uuid,uuid,text)
  TO service_role;
