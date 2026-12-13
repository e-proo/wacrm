-- REFERENCE SNAPSHOT ONLY — NOT A SUPABASE CLI MIGRATION.
-- Supabase CLI migration history uses 14-digit timestamp prefixes. This
-- numeric file is retained for review/reference only; it is not applied by
-- `supabase db reset` or `supabase db push`. Do not infer TEST/Production
-- application from this file; use the timestamped ledger migrations instead.

-- SOF-103: official additive normal-mode execution schema (default OFF).
-- Scope remains empty; no enrollment writer, runtime switch or W07 activation.
-- Preserve legacy signatures; deny fallback for any explicitly enrolled run.
-- Bounded normal-mode scope; service_role can read but cannot enroll.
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

-- SOF-103 versioned execution; no rows are seeded by this migration.
-- No seeds or activation. Copied current hosted reserve/claim bodies (170/current schema),
-- with explicit normal-only evidence check; original budget and lifecycle checks remain.
CREATE TABLE wacrm_internal.agent_task_normal_test_reservations (
  reservation_id uuid PRIMARY KEY REFERENCES public.ai_agent_task_outbound_messages(id),
  account_id uuid NOT NULL,
  task_id uuid NOT NULL,
  target_id uuid NOT NULL,
  channel_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  consent_revision bigint NOT NULL CHECK(consent_revision>0),
  dispatch_started_at timestamptz,
  UNIQUE(account_id,task_id,target_id),
  FOREIGN KEY(account_id,task_id,target_id) REFERENCES wacrm_internal.agent_task_normal_test_scope(account_id,task_id,target_id)
);
ALTER TABLE wacrm_internal.agent_task_normal_test_reservations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON wacrm_internal.agent_task_normal_test_reservations FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT ON wacrm_internal.agent_task_normal_test_reservations TO service_role;
GRANT UPDATE(dispatch_started_at) ON wacrm_internal.agent_task_normal_test_reservations TO service_role;
CREATE POLICY normal_test_reservation_read ON wacrm_internal.agent_task_normal_test_reservations FOR SELECT TO service_role USING(true);
CREATE POLICY normal_test_reservation_insert ON wacrm_internal.agent_task_normal_test_reservations FOR INSERT TO service_role WITH CHECK(true);
CREATE POLICY normal_test_reservation_dispatch ON wacrm_internal.agent_task_normal_test_reservations FOR UPDATE TO service_role USING(true) WITH CHECK(true);

-- Deliberately selects even expired/revoked scopes; a selected normal run cannot
-- silently fall back to legacy while the deployment switch is on.
CREATE FUNCTION public.agent_task_normal_test_selected(p_account uuid,p_run uuid) RETURNS boolean
LANGUAGE sql SECURITY INVOKER SET search_path='' AS $$
 SELECT EXISTS(SELECT 1 FROM wacrm_internal.agent_task_normal_test_scope s
  JOIN public.ai_agent_runs r ON r.account_id=s.account_id AND r.task_id=s.task_id AND r.task_target_id=s.target_id
  WHERE r.id=p_run AND r.account_id=p_account AND r.run_mode='outbound')
$$;
REVOKE ALL ON FUNCTION public.agent_task_normal_test_selected(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.agent_task_normal_test_selected(uuid,uuid) TO service_role;

CREATE FUNCTION public.agent_task_normal_test_reservation_marked(p_account uuid,p_reservation uuid) RETURNS boolean
LANGUAGE sql SECURITY INVOKER SET search_path='' AS $$
 SELECT EXISTS(SELECT 1 FROM wacrm_internal.agent_task_normal_test_reservations m
  WHERE m.account_id=p_account AND m.reservation_id=p_reservation)
$$;
REVOKE ALL ON FUNCTION public.agent_task_normal_test_reservation_marked(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.agent_task_normal_test_reservation_marked(uuid,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.reserve_normal_test_agent_task_outbound_message_v1(p_run_id uuid, p_policy_key text, p_policy_version integer, p_message_kind text, p_candidate_text text, p_template_name text, p_template_language text, p_template_params jsonb, p_max_followups integer, p_minimum_interval_minutes integer, p_maximum_interval_minutes integer, p_stop_on_reply boolean, p_connection uuid, p_channel uuid, p_membership uuid, p_identity_fingerprint bytea)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY INVOKER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_run public.ai_agent_runs%rowtype;
  v_task public.ai_agent_tasks%rowtype;
  v_target public.ai_agent_task_targets%rowtype;
  v_existing public.ai_agent_task_outbound_messages%rowtype;
  v_last_inbound_at timestamptz;
  v_session_active boolean;
  v_last_sent_at timestamptz;
  v_followup_number integer;
  v_reservation_id uuid;
  v_idempotency_key text;
  v_params jsonb:=coalesce(p_template_params,'[]'::jsonb);
  -- The Run's provider_connection_id is an AI MODEL provider identifier.
  -- For explicit OpenWA telephone consent, use ONLY the WhatsApp transport
  -- connection explicitly frozen on this account-scoped Task.
  v_reason text;
  v_revision bigint;
begin
  if length(btrim(coalesce(p_policy_key,'')))=0 then
    raise exception 'AGENT_OUTBOUND_POLICY_KEY_REQUIRED';
  end if;
  if p_policy_version is null or p_policy_version<1 then
    raise exception 'AGENT_OUTBOUND_POLICY_VERSION_INVALID';
  end if;
  if p_message_kind not in ('text','template') then
    raise exception 'AGENT_OUTBOUND_MESSAGE_KIND_INVALID';
  end if;
  if p_max_followups is null or p_max_followups<0 or p_max_followups>100 then
    raise exception 'AGENT_OUTBOUND_MAX_FOLLOWUPS_INVALID';
  end if;
  if p_minimum_interval_minutes is null
     or p_minimum_interval_minutes<0
     or p_maximum_interval_minutes is null
     or p_maximum_interval_minutes<p_minimum_interval_minutes
     or p_maximum_interval_minutes>525600 then
    raise exception 'AGENT_OUTBOUND_FOLLOWUP_INTERVAL_INVALID';
  end if;
  if jsonb_typeof(v_params)<>'array' then
    raise exception 'AGENT_OUTBOUND_TEMPLATE_PARAMS_INVALID';
  end if;

  select * into v_run
  from public.ai_agent_runs
  where id=p_run_id
  for update;

  if v_run.id is null
     or v_run.run_mode<>'outbound'
     or v_run.status<>'claimed'
     or v_run.task_id is null
     or v_run.task_target_id is null then
    return jsonb_build_object('reserved',false,'reason','run_not_outbound');
  end if;

  select * into v_task
  from public.ai_agent_tasks
  where id=v_run.task_id
    and account_id=v_run.account_id
  for update;

  if v_task.id is null or v_task.status<>'running' then
    return jsonb_build_object('reserved',false,'reason','task_not_running');
  end if;

  select * into v_target
  from public.ai_agent_task_targets
  where id=v_run.task_target_id
    and account_id=v_run.account_id
    and task_id=v_run.task_id
  for update;

  if v_target.id is null or v_target.status<>'in_progress' then
    return jsonb_build_object('reserved',false,'reason','target_not_in_progress');
  end if;

  -- Lock the same account evidence revision as the writer. The exact scope
  -- and current session are checked even if the run already has a reservation.
  if p_message_kind is distinct from 'text' then
    return jsonb_build_object('reserved',false,'reason','normal_test_stage_invalid');
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('sof103-evidence:'||v_run.account_id::text));
  v_reason:=public.preview_agent_task_normal_test_stage('reserve',v_run.account_id,v_run.id,NULL,NULL,
    v_target.contact_id,v_target.conversation_id,p_connection,p_channel,p_membership,p_identity_fingerprint);
  if v_reason is distinct from 'normal_test_scope_evidence_current' then
    return jsonb_build_object('reserved',false,'reason',v_reason);
  end if;
  v_revision:=(public.agent_task_recipient_consent_status(v_run.account_id,v_target.contact_id,p_connection,p_channel,p_membership,p_identity_fingerprint)->>'revision')::bigint;
  if v_revision is null or v_revision<1 then
    return jsonb_build_object('reserved',false,'reason','recipient_consent_unavailable');
  end if;

  select * into v_existing
  from public.ai_agent_task_outbound_messages
  where run_id=v_run.id
  limit 1;

  if v_existing.id is not null then
    if not exists(select 1 from wacrm_internal.agent_task_normal_test_reservations m
      where m.reservation_id=v_existing.id and m.account_id=v_run.account_id and m.task_id=v_task.id
        and m.target_id=v_target.id and m.channel_id=p_channel and m.membership_id=p_membership
        and m.consent_revision=v_revision)
      or v_existing.provider is distinct from 'openwa' or v_existing.connection_id is distinct from p_connection
    then return jsonb_build_object('reserved',false,'reason','normal_test_reservation_mismatch'); end if;
    return jsonb_build_object(
      'reserved',true,
      'reason','existing',
      'reservation_id',v_existing.id,
      'status',v_existing.status,
      'message_kind',v_existing.message_kind,
      'session_window_active',v_existing.session_window_active
    );
  end if;

  if exists (
    select 1
    from public.ai_outreach_contact_controls as control
    where control.account_id=v_run.account_id
      and control.contact_id=v_target.contact_id
      and control.channel=v_task.channel
      and control.state in ('opted_out','blocked')
      and (control.suppressed_until is null or control.suppressed_until>now())
  ) then
    return jsonb_build_object('reserved',false,'reason','suppressed');
  end if;

  if p_stop_on_reply and v_target.replied_at is not null then
    return jsonb_build_object('reserved',false,'reason','reply_stop');
  end if;

  v_followup_number:=greatest(v_target.attempt_count-1,0);
  if v_followup_number>p_max_followups then
    return jsonb_build_object('reserved',false,'reason','followup_limit');
  end if;

  select max(sent_at) into v_last_sent_at
  from public.ai_agent_task_outbound_messages
  where account_id=v_run.account_id
    and task_id=v_run.task_id
    and task_target_id=v_run.task_target_id
    and status='sent';

  if v_last_sent_at is not null then
    if now()<v_last_sent_at+make_interval(mins=>p_minimum_interval_minutes) then
      return jsonb_build_object('reserved',false,'reason','followup_too_early');
    end if;
    if p_maximum_interval_minutes>0
       and now()>v_last_sent_at+make_interval(mins=>p_maximum_interval_minutes) then
      return jsonb_build_object('reserved',false,'reason','followup_window_expired');
    end if;
  end if;

  select max(message.created_at) into v_last_inbound_at
  from public.messages as message
  where message.conversation_id=v_target.conversation_id
    and message.sender_type='customer' and message.connection_id=p_connection and message.provider='openwa';

  v_session_active:=(
    v_last_inbound_at is not null
    and v_last_inbound_at>=now()-interval '24 hours'
  );

  if p_message_kind='text' then
    if length(btrim(coalesce(p_candidate_text,'')))=0 then
      raise exception 'AGENT_OUTBOUND_TEXT_REQUIRED';
    end if;
    -- Current independent consent is mandatory above even with inbound history.

  else
    if length(btrim(coalesce(p_template_name,'')))=0
       or length(btrim(coalesce(p_template_language,'')))=0 then
      raise exception 'AGENT_OUTBOUND_TEMPLATE_REQUIRED';
    end if;

    if not exists (
      select 1
      from public.message_templates as template
      where template.account_id=v_run.account_id
        and template.name=p_template_name
        and lower(coalesce(template.language,''))=lower(p_template_language)
        and upper(coalesce(template.status,''))='APPROVED'
    ) then
      return jsonb_build_object('reserved',false,'reason','template_not_approved');
    end if;
  end if;

  v_idempotency_key:=
    'task:'||v_run.task_id::text||
    ':target:'||v_run.task_target_id::text||
    ':attempt:'||v_target.attempt_count::text;

  insert into public.ai_agent_task_outbound_messages (
    account_id,task_id,task_target_id,run_id,attempt_number,
    policy_key,policy_version,message_kind,candidate_text,
    template_name,template_language,template_params,
    session_window_active,session_last_inbound_at,status,idempotency_key,provider,connection_id
  ) values (
    v_run.account_id,v_run.task_id,v_run.task_target_id,v_run.id,
    v_target.attempt_count,p_policy_key,p_policy_version,p_message_kind,
    case when p_message_kind='text' then btrim(p_candidate_text) else p_candidate_text end,
    case when p_message_kind='template' then p_template_name else null end,
    case when p_message_kind='template' then p_template_language else null end,
    v_params,v_session_active,v_last_inbound_at,'reserved',v_idempotency_key,'openwa',p_connection
  )
  on conflict (idempotency_key) do nothing
  returning id into v_reservation_id;

  if v_reservation_id is null then
    return jsonb_build_object('reserved',false,'reason','normal_test_reservation_conflict');
  end if;
  insert into wacrm_internal.agent_task_normal_test_reservations
    (reservation_id,account_id,task_id,target_id,channel_id,membership_id,consent_revision)
    values(v_reservation_id,v_run.account_id,v_task.id,v_target.id,p_channel,p_membership,v_revision);

  perform public.append_agent_task_event(
    v_run.account_id,v_run.task_id,v_run.task_target_id,v_run.id,
    'message.reserved','service',p_policy_key,
    jsonb_build_object(
      'reservation_id',v_reservation_id,
      'message_kind',p_message_kind,
      'attempt',v_target.attempt_count,
      'session_window_active',v_session_active,
      'policy_version',p_policy_version
    )
  );

  return jsonb_build_object(
    'reserved',true,
    'reason','reserved',
    'reservation_id',v_reservation_id,
    'status','reserved',
    'message_kind',p_message_kind,
    'session_window_active',v_session_active,
    'idempotency_key',v_idempotency_key
  );
end;
$function$;
REVOKE ALL ON FUNCTION public.reserve_normal_test_agent_task_outbound_message_v1(uuid,text,integer,text,text,text,text,jsonb,integer,integer,integer,boolean,uuid,uuid,uuid,bytea) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.reserve_normal_test_agent_task_outbound_message_v1(uuid,text,integer,text,text,text,text,jsonb,integer,integer,integer,boolean,uuid,uuid,uuid,bytea) TO service_role;

CREATE OR REPLACE FUNCTION public.claim_normal_test_agent_task_outbound_message_v1(p_reservation_id uuid, p_worker_id text, p_lease_secs integer, p_channel uuid,p_membership uuid,p_identity_fingerprint bytea)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY INVOKER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_row public.ai_agent_task_outbound_messages%rowtype;
  v_task public.ai_agent_tasks%rowtype;
  v_target public.ai_agent_task_targets%rowtype;
  v_reason text;
  v_revision bigint;
begin
  if length(btrim(coalesce(p_worker_id,'')))=0 then
    raise exception 'AGENT_OUTBOUND_WORKER_ID_REQUIRED';
  end if;
  if p_lease_secs is null or p_lease_secs<1 or p_lease_secs>3600 then
    raise exception 'AGENT_OUTBOUND_LEASE_INVALID';
  end if;

  select * into v_row
  from public.ai_agent_task_outbound_messages
  where id=p_reservation_id
  for update;

  if v_row.id is null then
    return jsonb_build_object('claimed',false,'reason','not_found');
  end if;

  if not exists(select 1 from wacrm_internal.agent_task_normal_test_reservations m
    where m.reservation_id=v_row.id and m.account_id=v_row.account_id and m.task_id=v_row.task_id
      and m.target_id=v_row.task_target_id and m.channel_id=p_channel and m.membership_id=p_membership)
  then return jsonb_build_object('claimed',false,'reason','normal_test_reservation_mismatch'); end if;

  if v_row.status='sent' then
    return jsonb_build_object(
      'claimed',false,'reason','already_sent',
      'local_message_id',v_row.local_message_id,
      'whatsapp_message_id',v_row.whatsapp_message_id
    );
  end if;

  if v_row.status in ('sending','requires_reconciliation') then
    return jsonb_build_object('claimed',false,'reason','reconciliation_required');
  end if;

  if v_row.status<>'reserved' then
    return jsonb_build_object('claimed',false,'reason',v_row.status);
  end if;

  select * into v_task
  from public.ai_agent_tasks
  where id=v_row.task_id
    and account_id=v_row.account_id
  for update;

  if v_task.status='cancelled' then
    update public.ai_agent_task_outbound_messages
    set status='cancelled',error_code='TASK_CANCELLED'
    where id=v_row.id;

    return jsonb_build_object('claimed',false,'reason','task_cancelled');
  end if;

  if v_task.id is null or v_task.status<>'running' then
    return jsonb_build_object('claimed',false,'reason','task_not_running');
  end if;

  select * into v_target
  from public.ai_agent_task_targets
  where id=v_row.task_target_id
    and account_id=v_row.account_id
    and task_id=v_row.task_id
  for update;

  if v_target.id is null or v_target.status<>'in_progress' then
    return jsonb_build_object('claimed',false,'reason','target_not_in_progress');
  end if;

  if exists (
    select 1
    from public.ai_outreach_contact_controls as control
    where control.account_id=v_row.account_id
      and control.contact_id=v_target.contact_id
      and control.channel=v_task.channel
      and control.state in ('opted_out','blocked')
      and (control.suppressed_until is null or control.suppressed_until>now())
  ) then
    update public.ai_agent_task_outbound_messages
    set status='cancelled',error_code='TARGET_SUPPRESSED'
    where id=v_row.id;

    return jsonb_build_object('claimed',false,'reason','suppressed');
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('sof103-evidence:'||v_row.account_id::text));
  if not exists(select 1 from public.ai_agent_runs r where r.id=v_row.run_id
    and r.account_id=v_row.account_id and r.status='claimed' and r.claimed_by=p_worker_id
    and r.lease_expires_at>clock_timestamp())
  then return jsonb_build_object('claimed',false,'reason','normal_test_stage_invalid'); end if;
  v_reason:=public.preview_agent_task_normal_test_stage('claim',v_row.account_id,v_row.run_id,v_row.id,NULL,
    v_target.contact_id,v_target.conversation_id,v_row.connection_id,p_channel,p_membership,p_identity_fingerprint);
  if v_reason is distinct from 'normal_test_scope_evidence_current' then
    return jsonb_build_object('claimed',false,'reason',v_reason);
  end if;
  v_revision:=(public.agent_task_recipient_consent_status(v_row.account_id,v_target.contact_id,v_row.connection_id,p_channel,p_membership,p_identity_fingerprint)->>'revision')::bigint;
  if not exists(select 1 from wacrm_internal.agent_task_normal_test_reservations m
    where m.reservation_id=v_row.id and m.consent_revision=v_revision and m.dispatch_started_at is null)
  then return jsonb_build_object('claimed',false,'reason','normal_test_consent_revision_changed'); end if;

  update public.ai_agent_task_outbound_messages
  set status='sending',
      claimed_by=p_worker_id,
      lease_expires_at=now()+make_interval(secs=>p_lease_secs)
  where id=v_row.id;

  return jsonb_build_object(
    'claimed',true,
    'reason','claimed',
    'reservation_id',v_row.id
  );
end;
$function$;
REVOKE ALL ON FUNCTION public.claim_normal_test_agent_task_outbound_message_v1(uuid,text,integer,uuid,uuid,bytea) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.claim_normal_test_agent_task_outbound_message_v1(uuid,text,integer,uuid,uuid,bytea) TO service_role;

CREATE OR REPLACE FUNCTION public.claim_agent_task_outbound_message(p_reservation_id uuid, p_worker_id text, p_lease_secs integer DEFAULT 120)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_row public.ai_agent_task_outbound_messages%rowtype;
  v_task public.ai_agent_tasks%rowtype;
  v_target public.ai_agent_task_targets%rowtype;
  v_last_inbound_at timestamptz;
begin
  if length(btrim(coalesce(p_worker_id,'')))=0 then
    raise exception 'AGENT_OUTBOUND_WORKER_ID_REQUIRED';
  end if;
  if p_lease_secs<1 or p_lease_secs>3600 then
    raise exception 'AGENT_OUTBOUND_LEASE_INVALID';
  end if;

  select * into v_row
  from public.ai_agent_task_outbound_messages
  where id=p_reservation_id
  for update;

  if v_row.id is null then
    return jsonb_build_object('claimed',false,'reason','not_found');
  end if;

  -- Marked normal reservations must never be claimed through the legacy path.
  if v_row.status='reserved' and (exists(select 1 from wacrm_internal.agent_task_normal_test_reservations m
    where m.reservation_id=v_row.id)
    or public.agent_task_normal_test_selected(v_row.account_id,v_row.run_id))
  then return jsonb_build_object('claimed',false,'reason','normal_test_claim_required'); end if;

  if v_row.status='sent' then
    return jsonb_build_object(
      'claimed',false,'reason','already_sent',
      'local_message_id',v_row.local_message_id,
      'whatsapp_message_id',v_row.whatsapp_message_id
    );
  end if;

  if v_row.status in ('sending','requires_reconciliation') then
    return jsonb_build_object('claimed',false,'reason','reconciliation_required');
  end if;

  if v_row.status<>'reserved' then
    return jsonb_build_object('claimed',false,'reason',v_row.status);
  end if;

  select * into v_task
  from public.ai_agent_tasks
  where id=v_row.task_id
    and account_id=v_row.account_id
  for update;

  if v_task.status='cancelled' then
    update public.ai_agent_task_outbound_messages
    set status='cancelled',error_code='TASK_CANCELLED'
    where id=v_row.id;

    return jsonb_build_object('claimed',false,'reason','task_cancelled');
  end if;

  if v_task.id is null or v_task.status<>'running' then
    return jsonb_build_object('claimed',false,'reason','task_not_running');
  end if;

  select * into v_target
  from public.ai_agent_task_targets
  where id=v_row.task_target_id
    and account_id=v_row.account_id
    and task_id=v_row.task_id
  for update;

  if v_target.id is null or v_target.status<>'in_progress' then
    return jsonb_build_object('claimed',false,'reason','target_not_in_progress');
  end if;

  if exists (
    select 1
    from public.ai_outreach_contact_controls as control
    where control.account_id=v_row.account_id
      and control.contact_id=v_target.contact_id
      and control.channel=v_task.channel
      and control.state in ('opted_out','blocked')
      and (control.suppressed_until is null or control.suppressed_until>now())
  ) then
    update public.ai_agent_task_outbound_messages
    set status='cancelled',error_code='TARGET_SUPPRESSED'
    where id=v_row.id;

    return jsonb_build_object('claimed',false,'reason','suppressed');
  end if;

  if v_row.message_kind='text' then
    select max(message.created_at) into v_last_inbound_at
    from public.messages as message
    where message.conversation_id=v_target.conversation_id
      and message.sender_type='customer';

    if (v_last_inbound_at is null
       or v_last_inbound_at<now()-interval '24 hours')
       and not public.openwa_agent_phone_call_authorized(
         v_row.account_id, v_row.connection_id,
         v_target.contact_id, v_target.conversation_id
       ) then
      update public.ai_agent_task_outbound_messages
      set status='failed',error_code='SESSION_WINDOW_CLOSED'
      where id=v_row.id;

      return jsonb_build_object('claimed',false,'reason','template_required');
    end if;
  elsif not exists (
    select 1
    from public.message_templates as template
    where template.account_id=v_row.account_id
      and template.name=v_row.template_name
      and lower(coalesce(template.language,''))=lower(v_row.template_language)
      and upper(coalesce(template.status,''))='APPROVED'
  ) then
    update public.ai_agent_task_outbound_messages
    set status='failed',error_code='TEMPLATE_NOT_APPROVED'
    where id=v_row.id;

    return jsonb_build_object('claimed',false,'reason','template_not_approved');
  end if;

  update public.ai_agent_task_outbound_messages
  set status='sending',
      claimed_by=p_worker_id,
      lease_expires_at=now()+make_interval(secs=>p_lease_secs)
  where id=v_row.id;

  return jsonb_build_object(
    'claimed',true,
    'reason','claimed',
    'reservation_id',v_row.id
  );
end;
$function$;


-- One-shot final fence: serialized with consent grant/revoke and exact worker lease.
-- Returns only a reason; provider I/O remains outside SQL. A committed start is
-- never retried automatically if the process crashes before/after provider I/O.
CREATE FUNCTION public.begin_normal_test_agent_task_dispatch_v1(
 p_account uuid,p_run uuid,p_reservation uuid,p_worker text,p_contact uuid,p_conversation uuid,
 p_connection uuid,p_channel uuid,p_membership uuid,p_identity_fingerprint bytea
) RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path=''
AS $fn$
DECLARE v_reason text; v_revision bigint;
BEGIN
 PERFORM 1 FROM public.ai_agent_task_outbound_messages WHERE id=p_reservation AND account_id=p_account FOR UPDATE;
 IF NOT FOUND THEN RETURN 'normal_test_stage_invalid'; END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('sof103-evidence:'||p_account::text));
 v_reason:=public.preview_agent_task_normal_test_stage('dispatch',p_account,p_run,p_reservation,p_worker,p_contact,p_conversation,
   p_connection,p_channel,p_membership,p_identity_fingerprint);
 IF v_reason IS DISTINCT FROM 'normal_test_scope_evidence_current' THEN RETURN v_reason; END IF;
 v_revision:=(public.agent_task_recipient_consent_status(p_account,p_contact,p_connection,p_channel,p_membership,p_identity_fingerprint)->>'revision')::bigint;
 UPDATE wacrm_internal.agent_task_normal_test_reservations m SET dispatch_started_at=pg_catalog.clock_timestamp()
 WHERE m.reservation_id=p_reservation AND m.account_id=p_account AND m.channel_id=p_channel
   AND m.membership_id=p_membership AND m.consent_revision=v_revision AND m.dispatch_started_at IS NULL;
 IF NOT FOUND THEN RETURN 'normal_test_consent_revision_changed_or_dispatch_started'; END IF;
 RETURN 'normal_test_dispatch_started';
END $fn$;
REVOKE ALL ON FUNCTION public.begin_normal_test_agent_task_dispatch_v1(uuid,uuid,uuid,text,uuid,uuid,uuid,uuid,uuid,bytea)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.begin_normal_test_agent_task_dispatch_v1(uuid,uuid,uuid,text,uuid,uuid,uuid,uuid,uuid,bytea) TO service_role;

-- Legacy reserve retains its full original policy, with sticky normal-mode denial.
CREATE OR REPLACE FUNCTION public.reserve_agent_task_outbound_message(p_run_id uuid, p_policy_key text, p_policy_version integer, p_message_kind text, p_candidate_text text, p_template_name text, p_template_language text, p_template_params jsonb, p_max_followups integer, p_minimum_interval_minutes integer, p_maximum_interval_minutes integer, p_stop_on_reply boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_run public.ai_agent_runs%rowtype;
  v_task public.ai_agent_tasks%rowtype;
  v_target public.ai_agent_task_targets%rowtype;
  v_existing public.ai_agent_task_outbound_messages%rowtype;
  v_last_inbound_at timestamptz;
  v_session_active boolean;
  v_last_sent_at timestamptz;
  v_followup_number integer;
  v_reservation_id uuid;
  v_idempotency_key text;
  v_params jsonb:=coalesce(p_template_params,'[]'::jsonb);
  -- The Run's provider_connection_id is an AI MODEL provider identifier.
  -- For explicit OpenWA telephone consent, use ONLY the WhatsApp transport
  -- connection explicitly frozen on this account-scoped Task.
  v_selected_whatsapp_connection uuid;
begin
  if length(btrim(coalesce(p_policy_key,'')))=0 then
    raise exception 'AGENT_OUTBOUND_POLICY_KEY_REQUIRED';
  end if;
  if p_policy_version is null or p_policy_version<1 then
    raise exception 'AGENT_OUTBOUND_POLICY_VERSION_INVALID';
  end if;
  if p_message_kind not in ('text','template') then
    raise exception 'AGENT_OUTBOUND_MESSAGE_KIND_INVALID';
  end if;
  if p_max_followups is null or p_max_followups<0 or p_max_followups>100 then
    raise exception 'AGENT_OUTBOUND_MAX_FOLLOWUPS_INVALID';
  end if;
  if p_minimum_interval_minutes is null
     or p_minimum_interval_minutes<0
     or p_maximum_interval_minutes is null
     or p_maximum_interval_minutes<p_minimum_interval_minutes
     or p_maximum_interval_minutes>525600 then
    raise exception 'AGENT_OUTBOUND_FOLLOWUP_INTERVAL_INVALID';
  end if;
  if jsonb_typeof(v_params)<>'array' then
    raise exception 'AGENT_OUTBOUND_TEMPLATE_PARAMS_INVALID';
  end if;

  select * into v_run
  from public.ai_agent_runs
  where id=p_run_id
  for update;

  if v_run.id is null
     or v_run.run_mode<>'outbound'
     or v_run.status<>'claimed'
     or v_run.task_id is null
     or v_run.task_target_id is null then
    return jsonb_build_object('reserved',false,'reason','run_not_outbound');
  end if;

  -- A bounded normal-mode scope is sticky even if deployment flags are off.
  -- Expired/revoked scopes may not fall back to recent inbound or Pilot.
  if public.agent_task_normal_test_selected(v_run.account_id,v_run.id) then
    return jsonb_build_object('reserved',false,'reason','normal_test_reserve_required');
  end if;

  select * into v_task
  from public.ai_agent_tasks
  where id=v_run.task_id
    and account_id=v_run.account_id
  for update;

  if v_task.id is null or v_task.status<>'running' then
    return jsonb_build_object('reserved',false,'reason','task_not_running');
  end if;

  select * into v_target
  from public.ai_agent_task_targets
  where id=v_run.task_target_id
    and account_id=v_run.account_id
    and task_id=v_run.task_id
  for update;

  if v_target.id is null or v_target.status<>'in_progress' then
    return jsonb_build_object('reserved',false,'reason','target_not_in_progress');
  end if;

  select * into v_existing
  from public.ai_agent_task_outbound_messages
  where run_id=v_run.id
  limit 1;

  if v_existing.id is not null then
    return jsonb_build_object(
      'reserved',true,
      'reason','existing',
      'reservation_id',v_existing.id,
      'status',v_existing.status,
      'message_kind',v_existing.message_kind,
      'session_window_active',v_existing.session_window_active
    );
  end if;

  if exists (
    select 1
    from public.ai_outreach_contact_controls as control
    where control.account_id=v_run.account_id
      and control.contact_id=v_target.contact_id
      and control.channel=v_task.channel
      and control.state in ('opted_out','blocked')
      and (control.suppressed_until is null or control.suppressed_until>now())
  ) then
    return jsonb_build_object('reserved',false,'reason','suppressed');
  end if;

  if p_stop_on_reply and v_target.replied_at is not null then
    return jsonb_build_object('reserved',false,'reason','reply_stop');
  end if;

  v_followup_number:=greatest(v_target.attempt_count-1,0);
  if v_followup_number>p_max_followups then
    return jsonb_build_object('reserved',false,'reason','followup_limit');
  end if;

  select max(sent_at) into v_last_sent_at
  from public.ai_agent_task_outbound_messages
  where account_id=v_run.account_id
    and task_id=v_run.task_id
    and task_target_id=v_run.task_target_id
    and status='sent';

  if v_last_sent_at is not null then
    if now()<v_last_sent_at+make_interval(mins=>p_minimum_interval_minutes) then
      return jsonb_build_object('reserved',false,'reason','followup_too_early');
    end if;
    if p_maximum_interval_minutes>0
       and now()>v_last_sent_at+make_interval(mins=>p_maximum_interval_minutes) then
      return jsonb_build_object('reserved',false,'reason','followup_window_expired');
    end if;
  end if;

  select max(message.created_at) into v_last_inbound_at
  from public.messages as message
  where message.conversation_id=v_target.conversation_id
    and message.sender_type='customer';

  v_session_active:=(
    v_last_inbound_at is not null
    and v_last_inbound_at>=now()-interval '24 hours'
  );

  if p_message_kind='text' then
    if length(btrim(coalesce(p_candidate_text,'')))=0 then
      raise exception 'AGENT_OUTBOUND_TEXT_REQUIRED';
    end if;
    if not v_session_active then
      -- Keep Meta's 24h/template rule unchanged. Only a pinned, account-
      -- scoped OpenWA session may satisfy this alternate TEST consent path.
      -- The helper checks session state, tenant, exact recipient hash, expiry,
      -- phone-call attestation, Pilot pause and circuit safety again.
      if jsonb_typeof(v_task.target_policy->'whatsappConnectionId')='string' then
        begin
          v_selected_whatsapp_connection :=
            (v_task.target_policy->>'whatsappConnectionId')::uuid;
        exception when invalid_text_representation then
          v_selected_whatsapp_connection:=NULL;
        end;
      end if;

      if v_selected_whatsapp_connection is null
         or not public.openwa_agent_phone_call_authorized(
           v_run.account_id, v_selected_whatsapp_connection,
           v_target.contact_id, v_target.conversation_id
         ) then
        return jsonb_build_object('reserved',false,'reason','template_required');
      end if;
    end if;
  else
    if length(btrim(coalesce(p_template_name,'')))=0
       or length(btrim(coalesce(p_template_language,'')))=0 then
      raise exception 'AGENT_OUTBOUND_TEMPLATE_REQUIRED';
    end if;

    if not exists (
      select 1
      from public.message_templates as template
      where template.account_id=v_run.account_id
        and template.name=p_template_name
        and lower(coalesce(template.language,''))=lower(p_template_language)
        and upper(coalesce(template.status,''))='APPROVED'
    ) then
      return jsonb_build_object('reserved',false,'reason','template_not_approved');
    end if;
  end if;

  v_idempotency_key:=
    'task:'||v_run.task_id::text||
    ':target:'||v_run.task_target_id::text||
    ':attempt:'||v_target.attempt_count::text;

  insert into public.ai_agent_task_outbound_messages (
    account_id,task_id,task_target_id,run_id,attempt_number,
    policy_key,policy_version,message_kind,candidate_text,
    template_name,template_language,template_params,
    session_window_active,session_last_inbound_at,status,idempotency_key
  ) values (
    v_run.account_id,v_run.task_id,v_run.task_target_id,v_run.id,
    v_target.attempt_count,p_policy_key,p_policy_version,p_message_kind,
    case when p_message_kind='text' then btrim(p_candidate_text) else p_candidate_text end,
    case when p_message_kind='template' then p_template_name else null end,
    case when p_message_kind='template' then p_template_language else null end,
    v_params,v_session_active,v_last_inbound_at,'reserved',v_idempotency_key
  )
  on conflict (idempotency_key) do nothing
  returning id into v_reservation_id;

  if v_reservation_id is null then
    select id into v_reservation_id
    from public.ai_agent_task_outbound_messages
    where idempotency_key=v_idempotency_key;
  end if;

  perform public.append_agent_task_event(
    v_run.account_id,v_run.task_id,v_run.task_target_id,v_run.id,
    'message.reserved','service',p_policy_key,
    jsonb_build_object(
      'reservation_id',v_reservation_id,
      'message_kind',p_message_kind,
      'attempt',v_target.attempt_count,
      'session_window_active',v_session_active,
      'policy_version',p_policy_version
    )
  );

  return jsonb_build_object(
    'reserved',true,
    'reason','reserved',
    'reservation_id',v_reservation_id,
    'status','reserved',
    'message_kind',p_message_kind,
    'session_window_active',v_session_active,
    'idempotency_key',v_idempotency_key
  );
end;
$function$;
