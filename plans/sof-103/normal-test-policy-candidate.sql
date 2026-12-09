-- SOF-103: review-only candidate; local rollback CI only.
-- No activation API, seed rows, send permission, or changes to existing RPCs.
-- Future activation must be separately approved, pinned TEST and audited.
CREATE TABLE wacrm_internal.agent_task_normal_test_scope (
  account_id uuid NOT NULL REFERENCES public.accounts(id),
  slot smallint NOT NULL CHECK (slot BETWEEN 1 AND 3),
  task_id uuid NOT NULL REFERENCES public.ai_agent_tasks(id),
  target_id uuid NOT NULL REFERENCES public.ai_agent_task_targets(id),
  contact_id uuid NOT NULL,
  conversation_id uuid NOT NULL REFERENCES public.conversations(id),
  provider text NOT NULL DEFAULT 'openwa' CHECK(provider='openwa'),
  connection_id uuid NOT NULL,
  channel_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  approved_by uuid NOT NULL REFERENCES auth.users(id),
  approved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  PRIMARY KEY(account_id,slot),
  UNIQUE(account_id,task_id,target_id),
  UNIQUE(account_id,task_id,contact_id),
  FOREIGN KEY(account_id,contact_id) REFERENCES public.contacts(account_id,id),
  FOREIGN KEY(account_id,provider,channel_id,connection_id,membership_id)
    REFERENCES public.whatsapp_channel_memberships(account_id,provider,channel_id,connection_id,id),
  CHECK(expires_at>approved_at AND expires_at<=approved_at+interval '24 hours'),
  CHECK(revoked_at IS NULL OR revoked_at>=approved_at)
);
ALTER TABLE wacrm_internal.agent_task_normal_test_scope ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON wacrm_internal.agent_task_normal_test_scope FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON wacrm_internal.agent_task_normal_test_scope TO service_role;
CREATE POLICY task_normal_test_scope_read ON wacrm_internal.agent_task_normal_test_scope
  FOR SELECT TO service_role USING(true);
COMMENT ON TABLE wacrm_internal.agent_task_normal_test_scope IS
  'Review-only bounded TEST scope: max 3 slots per account, exact frozen task/target, no service-role writer. No active send caller.';

-- Read-only status for the evidence editor; no fingerprint or native identity returned.
CREATE FUNCTION public.agent_task_recipient_consent_status(
  p_account uuid,p_contact uuid,p_connection uuid,p_channel uuid,p_membership uuid,p_identity_fingerprint bytea
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=''
AS $fn$
DECLARE v_reason text; v_revision bigint;
BEGIN
  -- Share the writer's lock so reason and revision cannot disagree during a revoke/grant.
  IF p_account IS NULL THEN RETURN pg_catalog.jsonb_build_object('reason','recipient_identity_unverified'); END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('sof103-evidence:'||p_account::text));
  v_reason:=public.inspect_agent_task_recipient_consent(p_account,p_contact,p_connection,p_channel,p_membership,p_identity_fingerprint);
  IF v_reason='recipient_identity_unverified' THEN
    RETURN pg_catalog.jsonb_build_object('reason',v_reason);
  END IF;
  SELECT revision INTO v_revision FROM wacrm_internal.agent_task_recipient_consent_events
    WHERE account_id=p_account AND contact_id=p_contact AND connection_id=p_connection
      AND channel_id=p_channel AND membership_id=p_membership AND purpose='agent_task_explicit'
    ORDER BY revision DESC LIMIT 1;
  RETURN pg_catalog.jsonb_build_object('reason',v_reason,'revision',COALESCE(v_revision,0));
END $fn$;
REVOKE ALL ON FUNCTION public.agent_task_recipient_consent_status(uuid,uuid,uuid,uuid,uuid,bytea)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.agent_task_recipient_consent_status(uuid,uuid,uuid,uuid,uuid,bytea) TO service_role;

-- Hosted TEST already grants server-side reads; clean replay does not grant
-- every policy table. Grant only the exact columns needed by the invoker
-- predicate, to service_role alone. No new browser or write privileges.
GRANT SELECT(account_id,task_worker_enabled,outbound_task_delivery_enabled,kill_switch,multi_agent_enabled,recovery_worker_enabled)
  ON public.ai_runtime_policies TO service_role;
GRANT SELECT(account_id,contact_id,channel,state,suppressed_until)
  ON public.ai_outreach_contact_controls TO service_role;

-- Advisory scope decision only: never interpret as a send grant.
-- Existing caps/reservations, W07, transport checks and attempt ownership remain authoritative.
CREATE FUNCTION public.preview_agent_task_normal_test_scope(
  p_account uuid,p_task uuid,p_target uuid,p_contact uuid,p_conversation uuid,
  p_connection uuid,p_channel uuid,p_membership uuid,p_identity_fingerprint bytea
) RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path=''
AS $fn$
DECLARE v_now timestamptz:=pg_catalog.clock_timestamp(); v_evidence text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM wacrm_internal.agent_task_normal_test_scope s
    JOIN public.profiles p ON p.account_id=s.account_id AND p.user_id=s.approved_by AND p.account_role::text='owner'
    JOIN public.ai_agent_tasks t ON t.id=s.task_id AND t.account_id=s.account_id
    JOIN public.ai_agent_task_targets x ON x.id=s.target_id AND x.task_id=t.id AND x.account_id=t.account_id
    JOIN public.conversations c ON c.id=x.conversation_id AND c.account_id=x.account_id AND c.contact_id=x.contact_id
    WHERE s.account_id=p_account AND s.task_id=p_task AND s.target_id=p_target
      AND s.contact_id=p_contact AND s.conversation_id=p_conversation AND s.connection_id=p_connection
      AND s.channel_id=p_channel AND s.membership_id=p_membership
      AND s.revoked_at IS NULL AND s.approved_at<=v_now AND s.expires_at>v_now
      AND t.trigger_type='manual' AND t.channel='whatsapp' AND t.status='running'
      AND t.max_targets BETWEEN 1 AND 3 AND t.max_attempts_per_target=1
      AND t.target_policy->>'whatsappConnectionId'=p_connection::text
      AND (t.target_policy->>'selectedContactId'=p_contact::text
        OR (pg_catalog.jsonb_typeof(t.target_policy->'selectedContactIds')='array'
          AND t.target_policy->'selectedContactIds' ? p_contact::text))
      AND x.contact_id=p_contact AND x.conversation_id=p_conversation
      AND x.status='in_progress' AND x.attempt_count=1
  ) THEN RETURN 'normal_test_policy_not_enabled'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.whatsapp_connection_guardrails g
    WHERE g.account_id=p_account AND g.connection_id=p_connection
      AND g.pilot_enabled IS FALSE AND g.manual_paused IS FALSE
      AND (g.circuit_open_until IS NULL OR g.circuit_open_until<=v_now))
  THEN RETURN 'normal_test_session_restricted'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ai_runtime_policies p WHERE p.account_id=p_account
      AND p.task_worker_enabled IS TRUE AND p.outbound_task_delivery_enabled IS TRUE AND p.kill_switch IS FALSE
      AND p.multi_agent_enabled IS TRUE AND p.recovery_worker_enabled IS TRUE)
  THEN RETURN 'normal_test_account_restricted'; END IF;
  IF EXISTS(SELECT 1 FROM public.ai_outreach_contact_controls c
    WHERE c.account_id=p_account AND c.contact_id=p_contact AND c.channel='whatsapp'
      AND c.state IN ('opted_out','blocked') AND (c.suppressed_until IS NULL OR c.suppressed_until>v_now))
  THEN RETURN 'suppressed'; END IF;
  v_evidence:=public.inspect_agent_task_recipient_consent(p_account,p_contact,p_connection,p_channel,p_membership,p_identity_fingerprint);
  IF v_evidence IS DISTINCT FROM 'recipient_consent_evidence_current' THEN RETURN COALESCE(v_evidence,'recipient_consent_unavailable'); END IF;
  RETURN 'normal_test_scope_evidence_current';
END $fn$;
REVOKE ALL ON FUNCTION public.preview_agent_task_normal_test_scope(uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,bytea)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.preview_agent_task_normal_test_scope(uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,bytea) TO service_role;

-- Stage contract for future atomic reserve/claim and adapter fence. No mutation,
-- no outbound permission. A positive result must never replace the existing RPC.
CREATE FUNCTION public.preview_agent_task_normal_test_stage(
  p_stage text,p_account uuid,p_run uuid,p_reservation uuid,p_worker text,
  p_contact uuid,p_conversation uuid,p_connection uuid,p_channel uuid,p_membership uuid,p_identity_fingerprint bytea
) RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path=''
AS $fn$
DECLARE
  v_run public.ai_agent_runs%ROWTYPE;
  v_target public.ai_agent_task_targets%ROWTYPE;
  v_outbound public.ai_agent_task_outbound_messages%ROWTYPE;
  v_now timestamptz:=pg_catalog.clock_timestamp();
BEGIN
  IF p_stage IS NULL OR p_stage NOT IN ('preclaim','reserve','claim','dispatch') OR p_account IS NULL OR p_run IS NULL
  THEN RETURN 'normal_test_stage_invalid'; END IF;
  SELECT * INTO v_run FROM public.ai_agent_runs
    WHERE id=p_run AND account_id=p_account AND run_mode='outbound';
  IF NOT FOUND OR v_run.task_id IS NULL OR v_run.task_target_id IS NULL
  THEN RETURN 'normal_test_stage_invalid'; END IF;
  IF p_stage='preclaim' AND v_run.status IS DISTINCT FROM 'queued'
     OR p_stage<>'preclaim' AND (v_run.status IS DISTINCT FROM 'claimed'
       OR v_run.lease_expires_at IS NULL OR v_run.lease_expires_at<=v_now
       OR v_run.claimed_by IS NULL)
     OR p_stage='dispatch' AND v_run.claimed_by IS DISTINCT FROM p_worker
  THEN RETURN 'normal_test_stage_invalid'; END IF;
  SELECT * INTO v_target FROM public.ai_agent_task_targets WHERE id=v_run.task_target_id
    AND task_id=v_run.task_id AND account_id=p_account;
  IF NOT FOUND OR v_target.contact_id IS DISTINCT FROM p_contact
    OR v_target.conversation_id IS DISTINCT FROM p_conversation
  THEN RETURN 'normal_test_stage_invalid'; END IF;
  IF p_stage IN ('preclaim','reserve') THEN
    IF p_reservation IS NOT NULL OR p_worker IS NOT NULL THEN RETURN 'normal_test_stage_invalid'; END IF;
  ELSE
    SELECT * INTO v_outbound FROM public.ai_agent_task_outbound_messages
      WHERE id=p_reservation AND run_id=p_run AND account_id=p_account
        AND task_id=v_run.task_id AND task_target_id=v_run.task_target_id
        AND provider='openwa' AND connection_id=p_connection AND message_kind='text'
        AND attempt_number=1;
    IF NOT FOUND THEN RETURN 'normal_test_stage_invalid'; END IF;
    IF p_stage='claim' AND (v_outbound.status IS DISTINCT FROM 'reserved' OR p_worker IS NOT NULL)
    THEN RETURN 'normal_test_stage_invalid'; END IF;
    IF p_stage='dispatch' AND (v_outbound.status IS DISTINCT FROM 'sending'
      OR p_worker IS NULL OR pg_catalog.btrim(p_worker)=''
      OR v_outbound.claimed_by IS DISTINCT FROM p_worker
      OR v_outbound.lease_expires_at IS NULL OR v_outbound.lease_expires_at<=v_now)
    THEN RETURN 'normal_test_stage_invalid'; END IF;
  END IF;
  RETURN public.preview_agent_task_normal_test_scope(p_account,v_run.task_id,v_run.task_target_id,p_contact,
    p_conversation,p_connection,p_channel,p_membership,p_identity_fingerprint);
END $fn$;
REVOKE ALL ON FUNCTION public.preview_agent_task_normal_test_stage(text,uuid,uuid,uuid,text,uuid,uuid,uuid,uuid,uuid,bytea)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.preview_agent_task_normal_test_stage(text,uuid,uuid,uuid,text,uuid,uuid,uuid,uuid,uuid,bytea) TO service_role;
