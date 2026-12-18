-- REVIEW ONLY. Additional veto for the existing marked Normal TEST text path.
-- Install after task-origin-candidate.sql. Keeps the existing SOF-104, W07,
-- reservation ownership, recipient and one-shot checks as the only authorities.
CREATE FUNCTION public.begin_sof115_normal_agent_task_text_dispatch_v1(
  p_account uuid,p_run uuid,p_reservation uuid,p_worker text,p_contact uuid,p_conversation uuid,
  p_connection uuid,p_channel uuid,p_membership uuid,p_identity_fingerprint bytea
) RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE v_prior text; v_scope text; v_veto boolean:=false;
BEGIN
  -- The existing authority acquires the reservation/policy/W07/evidence locks
  -- in its already-audited order. Keep its marker provisional until the
  -- Task-only veto has also executed inside the same evidence lock.
  BEGIN
    v_prior:=public.begin_normal_test_agent_task_dispatch_v1(p_account,p_run,p_reservation,p_worker,
      p_contact,p_conversation,p_connection,p_channel,p_membership,p_identity_fingerprint);
    IF v_prior IS DISTINCT FROM 'normal_test_dispatch_started' THEN RETURN v_prior; END IF;
    v_scope:=public.preview_sof115_agent_task_text_v1(p_account,p_reservation);
    IF v_scope IN ('unchanged','new_text_work_only') THEN RETURN v_prior; END IF;

    -- A proven veto must undo the existing start marker before committing.
    -- A caller must never retry if this transaction's outcome is unknown.
    v_veto:=true;
    RAISE EXCEPTION USING ERRCODE='S1151',MESSAGE='sof115_task_text_veto';
  EXCEPTION WHEN SQLSTATE 'S1151' THEN
    IF NOT v_veto THEN RAISE; END IF;
    RETURN CASE WHEN v_scope IN ('old_work','old_or_unverified_occurrence','suppressed')
      THEN 'suppressed' ELSE 'recipient_consent_unavailable' END;
  END;
END $$;
REVOKE ALL ON FUNCTION public.begin_sof115_normal_agent_task_text_dispatch_v1(uuid,uuid,uuid,text,uuid,uuid,uuid,uuid,uuid,bytea)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.begin_sof115_normal_agent_task_text_dispatch_v1(uuid,uuid,uuid,text,uuid,uuid,uuid,uuid,uuid,bytea)
  TO service_role;
