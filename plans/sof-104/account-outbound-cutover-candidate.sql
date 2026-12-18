-- SOF-104 SQL body. The Migrations workflow copies this content into a
-- timestamped migration created by the pinned `supabase migration new` CLI.
-- This source template is not applied directly to hosted TEST or Production.

GRANT SELECT (account_id, outbound_task_delivery_enabled)
  ON public.ai_runtime_policies TO service_role;
GRANT SELECT (account_id, scope_type, scope_key, is_enabled)
  ON public.ai_agent_scope_controls TO service_role;

-- Direct policy writers serialize on a second, account-local advisory key.
-- They never take the cutover RPC's first key from inside a row trigger.
-- This lets the invoker observe a committed policy without FOR SHARE or
-- UPDATE privileges. Shipping the candidate does not change any write grant.
CREATE OR REPLACE FUNCTION wacrm_internal.fence_agent_task_outbound_policy_write_v1()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $fn$
DECLARE
  v_old_account uuid;
  v_new_account uuid;
  v_account uuid;
BEGIN
  IF TG_RELID = 'public.ai_runtime_policies'::pg_catalog.regclass THEN
    IF TG_OP = 'UPDATE' AND OLD.account_id IS NOT DISTINCT FROM NEW.account_id
      AND OLD.outbound_task_delivery_enabled IS NOT DISTINCT FROM NEW.outbound_task_delivery_enabled
    THEN RETURN NULL; END IF;
    IF TG_OP <> 'INSERT' THEN v_old_account := OLD.account_id; END IF;
    IF TG_OP <> 'DELETE' THEN v_new_account := NEW.account_id; END IF;
  ELSIF TG_RELID = 'public.ai_agent_scope_controls'::pg_catalog.regclass THEN
    IF TG_OP = 'UPDATE' AND OLD.account_id IS NOT DISTINCT FROM NEW.account_id
      AND OLD.scope_type IS NOT DISTINCT FROM NEW.scope_type
      AND OLD.scope_key IS NOT DISTINCT FROM NEW.scope_key
      AND OLD.is_enabled IS NOT DISTINCT FROM NEW.is_enabled
    THEN RETURN NULL; END IF;
    IF TG_OP <> 'INSERT' THEN
      IF OLD.scope_type = 'channel' AND OLD.scope_key = 'whatsapp'
      THEN v_old_account := OLD.account_id; END IF;
    END IF;
    IF TG_OP <> 'DELETE' THEN
      IF NEW.scope_type = 'channel' AND NEW.scope_key = 'whatsapp'
      THEN v_new_account := NEW.account_id; END IF;
    END IF;
  ELSE
    RAISE EXCEPTION 'SOF104_UNEXPECTED_POLICY_FENCE_RELATION';
  END IF;

  -- Key moves serialize both affected accounts in deterministic UUID order.
  FOR v_account IN
    SELECT DISTINCT a.account_id
    FROM (VALUES (v_old_account), (v_new_account)) AS a(account_id)
    WHERE a.account_id IS NOT NULL
    ORDER BY a.account_id
  LOOP
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(v_account::text || ':agent-task-outbound-policy', 6519)
    );
  END LOOP;
  RETURN NULL; -- ignored by AFTER ROW triggers
END
$fn$;

REVOKE ALL ON FUNCTION wacrm_internal.fence_agent_task_outbound_policy_write_v1()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER sof104_fence_runtime_outbound_policy_write
  AFTER INSERT OR UPDATE OR DELETE ON public.ai_runtime_policies
  FOR EACH ROW EXECUTE FUNCTION wacrm_internal.fence_agent_task_outbound_policy_write_v1();
CREATE TRIGGER sof104_fence_whatsapp_outbound_scope_write
  AFTER INSERT OR UPDATE OR DELETE ON public.ai_agent_scope_controls
  FOR EACH ROW EXECUTE FUNCTION wacrm_internal.fence_agent_task_outbound_policy_write_v1();

CREATE OR REPLACE FUNCTION wacrm_internal.agent_task_outbound_cutover_enabled_v1(p_account_id uuid)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $fn$
DECLARE
  v_outbound_enabled boolean;
  v_scope_enabled boolean;
BEGIN
  -- The policy reads must see the transaction that released the writer key.
  IF p_account_id IS NULL OR pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RETURN false;
  END IF;

  -- Exact account lock used by set_ai_agent_task_test_cutover_mode.
  -- Lock order: account cutover -> policy writer fence. Do not take row locks
  -- on policy tables: a direct writer may already hold those while waiting.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_account_id::text || ':agent-task-cutover', 6518)
  );
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_account_id::text || ':agent-task-outbound-policy', 6519)
  );

  SELECT policy.outbound_task_delivery_enabled
    INTO v_outbound_enabled
  FROM public.ai_runtime_policies AS policy
  WHERE policy.account_id = p_account_id;

  IF NOT FOUND OR v_outbound_enabled IS DISTINCT FROM true THEN
    RETURN false;
  END IF;

  SELECT scope.is_enabled
    INTO v_scope_enabled
  FROM public.ai_agent_scope_controls AS scope
  WHERE scope.account_id = p_account_id
    AND scope.scope_type = 'channel'
    AND scope.scope_key = 'whatsapp';

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  RETURN v_scope_enabled IS TRUE;
END
$fn$;

REVOKE ALL ON FUNCTION wacrm_internal.agent_task_outbound_cutover_enabled_v1(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION wacrm_internal.agent_task_outbound_cutover_enabled_v1(uuid)
  TO service_role;
COMMENT ON FUNCTION wacrm_internal.agent_task_outbound_cutover_enabled_v1(uuid)
  IS 'SOF-104: serialize final Agent Task transport ownership/dispatch with account cutover and policy writers; fail closed on missing or disabled policy.';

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

  -- Account cutover is the final legacy transport-ownership fence.
  if not wacrm_internal.agent_task_outbound_cutover_enabled_v1(v_row.account_id) then
    update public.ai_agent_task_outbound_messages
    set status='cancelled',
        claimed_by=null,
        lease_expires_at=null,
        error_code='ACCOUNT_OUTBOUND_DISABLED',
        error_detail='Account outbound cutover is disabled.'
    where id=v_row.id and account_id=v_row.account_id and status='reserved';

    return jsonb_build_object('claimed',false,'reason','account_outbound_disabled');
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

CREATE OR REPLACE FUNCTION public.claim_normal_test_agent_task_outbound_message_v1(p_reservation_id uuid, p_worker_id text, p_lease_secs integer, p_channel uuid, p_membership uuid, p_identity_fingerprint bytea)
 RETURNS jsonb
 LANGUAGE plpgsql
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

  -- Normal TEST shares the same account cutover linearization point.
  if not wacrm_internal.agent_task_outbound_cutover_enabled_v1(v_row.account_id) then
    return jsonb_build_object('claimed',false,'reason','account_outbound_disabled');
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

CREATE OR REPLACE FUNCTION public.begin_normal_test_agent_task_dispatch_v1(p_account uuid, p_run uuid, p_reservation uuid, p_worker text, p_contact uuid, p_conversation uuid, p_connection uuid, p_channel uuid, p_membership uuid, p_identity_fingerprint bytea)
 RETURNS text
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
 v_reason text;
 v_revision bigint;
 v_owner public.whatsapp_openwa_consent_state%ROWTYPE;
 v_activation public.whatsapp_openwa_activation_state%ROWTYPE;
BEGIN
 IF p_account IS NULL OR p_run IS NULL OR p_reservation IS NULL
   OR p_worker IS NULL OR pg_catalog.btrim(p_worker)=''
   OR p_connection IS NULL OR p_channel IS NULL OR p_membership IS NULL
 THEN RETURN 'normal_test_stage_invalid'; END IF;

 PERFORM 1 FROM public.ai_agent_task_outbound_messages
  WHERE id=p_reservation AND account_id=p_account AND run_id=p_run
    AND provider='openwa' AND connection_id=p_connection AND status='sending'
  FOR UPDATE;
 IF NOT FOUND THEN RETURN 'normal_test_stage_invalid'; END IF;

 -- The account cutover must win before W07/evidence locks or provider dispatch.
 IF NOT wacrm_internal.agent_task_outbound_cutover_enabled_v1(p_account) THEN
   RETURN 'account_outbound_disabled';
 END IF;

 -- Shared W07 linearization point. All W07 writers take this lock before
 -- mutating consent or per-session activation.
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('w07-operational:'||p_account::text));
 SELECT * INTO v_owner FROM public.whatsapp_openwa_consent_state
 WHERE account_id=p_account AND status='accepted';
 IF NOT FOUND OR v_owner.accepted_event_id IS NULL THEN
   RETURN 'w07_owner_consent_required';
 END IF;

 IF NOT EXISTS (
   SELECT 1 FROM public.whatsapp_openwa_policy_versions p
   JOIN public.whatsapp_openwa_consent_audit e
     ON e.account_id=p_account AND e.id=v_owner.accepted_event_id
    AND e.action='accept' AND e.revision=v_owner.revision
    AND e.policy_version=p.version AND e.policy_digest=p.digest
   WHERE p.version=v_owner.policy_version AND p.digest=v_owner.policy_digest AND p.is_current IS TRUE
 ) THEN RETURN 'w07_policy_not_current'; END IF;

 SELECT * INTO v_activation FROM public.whatsapp_openwa_activation_state
 WHERE account_id=p_account AND connection_id=p_connection
   AND status='enabled' AND consent_event_id=v_owner.accepted_event_id;
 IF NOT FOUND OR NOT EXISTS (
   SELECT 1 FROM public.whatsapp_openwa_activation_audit a
   WHERE a.account_id=p_account AND a.connection_id=p_connection
     AND a.revision=v_activation.revision AND a.new_status='enabled'
     AND a.consent_event_id=v_owner.accepted_event_id
 ) THEN RETURN 'w07_session_not_enabled'; END IF;

 IF NOT EXISTS (
   SELECT 1 FROM public.whatsapp_connections c
   WHERE c.id=p_connection AND c.account_id=p_account AND c.provider='openwa'
     AND c.archived_at IS NULL AND c.status IN ('ready','connected') AND c.session_id IS NOT NULL
 ) THEN RETURN 'w07_session_not_ready'; END IF;

 -- Established SOF-103 lock order: W07 operational, then recipient evidence.
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('sof103-evidence:'||p_account::text));
 v_reason:=public.preview_agent_task_normal_test_stage(
   'dispatch',p_account,p_run,p_reservation,p_worker,p_contact,p_conversation,
   p_connection,p_channel,p_membership,p_identity_fingerprint);
 IF v_reason IS DISTINCT FROM 'normal_test_scope_evidence_current' THEN RETURN v_reason; END IF;

 v_revision:=(public.agent_task_recipient_consent_status(
   p_account,p_contact,p_connection,p_channel,p_membership,p_identity_fingerprint
 )->>'revision')::bigint;
 UPDATE wacrm_internal.agent_task_normal_test_reservations m
 SET dispatch_started_at=pg_catalog.clock_timestamp()
 WHERE m.reservation_id=p_reservation AND m.account_id=p_account
   AND m.channel_id=p_channel AND m.membership_id=p_membership
   AND m.consent_revision=v_revision AND m.dispatch_started_at IS NULL;
 IF NOT FOUND THEN RETURN 'normal_test_consent_revision_changed_or_dispatch_started'; END IF;
 RETURN 'normal_test_dispatch_started';
END
$function$;

CREATE OR REPLACE FUNCTION public.inspect_ai_agent_task_test_cutover_readiness(p_account_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_policy public.ai_runtime_policies%rowtype;
  v_scope public.ai_agent_scope_controls%rowtype;
  v_mode text := 'disabled';
  v_blockers text[] := '{}'::text[];
  v_enabled_triggers bigint := 0;
  v_pending_trigger_firings bigint := 0;
  v_nonterminal_tasks bigint := 0;
  v_reserved_messages bigint := 0;
  v_sending_messages bigint := 0;
  v_reconciliation_messages bigint := 0;
  v_open_whatsapp_circuits bigint := 0;
begin
  select *
    into v_policy
  from public.ai_runtime_policies
  where account_id=p_account_id;

  select *
    into v_scope
  from public.ai_agent_scope_controls
  where account_id=p_account_id
    and scope_type='channel'
    and scope_key='whatsapp';

  if v_policy.account_id is null then
    v_blockers:=array_append(v_blockers,'RUNTIME_POLICY_MISSING');
  else
    if v_policy.kill_switch then
      v_blockers:=array_append(v_blockers,'KILL_SWITCH_ENABLED');
    end if;
    if not v_policy.multi_agent_enabled then
      v_blockers:=array_append(v_blockers,'MULTI_AGENT_DISABLED');
    end if;
    if not v_policy.recovery_worker_enabled then
      v_blockers:=array_append(v_blockers,'RECOVERY_WORKER_DISABLED');
    end if;
    if not v_policy.native_tools_enabled then
      v_blockers:=array_append(v_blockers,'NATIVE_TOOLS_DISABLED');
    end if;
    if not v_policy.proposal_tools_enabled then
      v_blockers:=array_append(v_blockers,'PROPOSAL_TOOLS_DISABLED');
    end if;

    if v_policy.daily_message_budget is null
       or v_policy.daily_message_budget < 1
       or v_policy.daily_message_budget > 50 then
      v_blockers:=array_append(
        v_blockers,
        'ACCOUNT_DAILY_MESSAGE_BUDGET_NOT_PILOT_BOUNDED'
      );
    end if;
  end if;

  if v_scope.id is null then
    v_blockers:=array_append(v_blockers,'WHATSAPP_SCOPE_CONTROL_MISSING');
  else
    if v_scope.daily_run_limit is null
       or v_scope.daily_run_limit < 1
       or v_scope.daily_run_limit > 10 then
      v_blockers:=array_append(
        v_blockers,
        'WHATSAPP_DAILY_RUN_LIMIT_NOT_PILOT_BOUNDED'
      );
    end if;

    if v_scope.daily_target_limit is null
       or v_scope.daily_target_limit < 1
       or v_scope.daily_target_limit > 10 then
      v_blockers:=array_append(
        v_blockers,
        'WHATSAPP_DAILY_TARGET_LIMIT_NOT_PILOT_BOUNDED'
      );
    end if;

    if v_scope.daily_message_limit is null
       or v_scope.daily_message_limit < 1
       or v_scope.daily_message_limit > 20 then
      v_blockers:=array_append(
        v_blockers,
        'WHATSAPP_DAILY_MESSAGE_LIMIT_NOT_PILOT_BOUNDED'
      );
    end if;
  end if;

  if v_policy.account_id is not null and v_scope.id is not null then
    if v_policy.outbound_task_delivery_enabled and v_scope.is_enabled then
      v_mode:='pilot';
    elsif not v_policy.outbound_task_delivery_enabled and not v_scope.is_enabled then
      v_mode:='disabled';
    else
      v_mode:='inconsistent';
      v_blockers:=array_append(
        v_blockers,
        'OUTBOUND_FLAG_CHANNEL_SCOPE_MISMATCH'
      );
    end if;
  elsif v_policy.account_id is not null and v_policy.outbound_task_delivery_enabled then
    v_mode:='inconsistent';
    v_blockers:=array_append(
      v_blockers,
      'OUTBOUND_ENABLED_WITHOUT_WHATSAPP_SCOPE'
    );
  end if;

  select count(*)
    into v_enabled_triggers
  from public.ai_agent_task_triggers
  where account_id=p_account_id
    and status='enabled';

  if v_enabled_triggers>0 then
    v_blockers:=array_append(
      v_blockers,
      'ENABLED_AUTOMATIC_TRIGGERS_PRESENT'
    );
  end if;

  select count(*)
    into v_pending_trigger_firings
  from public.ai_agent_task_trigger_firings
  where account_id=p_account_id
    and status in ('pending','claimed','failed');

  if v_pending_trigger_firings>0 then
    v_blockers:=array_append(
      v_blockers,
      'NONTERMINAL_TRIGGER_FIRINGS_PRESENT'
    );
  end if;

  select count(*)
    into v_nonterminal_tasks
  from public.ai_agent_tasks
  where account_id=p_account_id
    and status in (
      'validating','scheduled','queued','running','paused'
    );

  if v_nonterminal_tasks>0 then
    v_blockers:=array_append(
      v_blockers,
      'NONTERMINAL_AGENT_TASKS_PRESENT'
    );
  end if;

  select
    count(*) filter (where status='reserved'),
    count(*) filter (where status='sending'),
    count(*) filter (where status='requires_reconciliation')
    into v_reserved_messages,v_sending_messages,v_reconciliation_messages
  from public.ai_agent_task_outbound_messages
  where account_id=p_account_id;

  if v_reserved_messages>0 then
    v_blockers:=array_append(v_blockers,'OUTBOUND_RESERVATIONS_PENDING');
  end if;

  if v_sending_messages>0 then
    v_blockers:=array_append(
      v_blockers,
      'OUTBOUND_TRANSPORT_IN_FLIGHT'
    );
  end if;

  if v_reconciliation_messages>0 then
    v_blockers:=array_append(
      v_blockers,
      'OUTBOUND_RECONCILIATION_REQUIRED'
    );
  end if;

  select count(*)
    into v_open_whatsapp_circuits
  from public.ai_agent_circuit_breakers
  where account_id=p_account_id
    and scope_type='channel'
    and scope_key='whatsapp'
    and state='open'
    and (blocked_until is null or blocked_until>now());

  if v_open_whatsapp_circuits>0 then
    v_blockers:=array_append(
      v_blockers,
      'WHATSAPP_CHANNEL_CIRCUIT_OPEN'
    );
  end if;

  return jsonb_build_object(
    'account_id',p_account_id,
    'mode',v_mode,
    'ready',cardinality(v_blockers)=0,
    'blockers',to_jsonb(v_blockers),
    'runtime',jsonb_build_object(
      'multi_agent_enabled',coalesce(v_policy.multi_agent_enabled,false),
      'native_tools_enabled',coalesce(v_policy.native_tools_enabled,false),
      'proposal_tools_enabled',coalesce(v_policy.proposal_tools_enabled,false),
      'recovery_worker_enabled',coalesce(v_policy.recovery_worker_enabled,false),
      'outbound_task_delivery_enabled',
        coalesce(v_policy.outbound_task_delivery_enabled,false),
      'kill_switch',coalesce(v_policy.kill_switch,false),
      'daily_message_budget',v_policy.daily_message_budget
    ),
    'whatsapp_scope',jsonb_build_object(
      'exists',v_scope.id is not null,
      'enabled',coalesce(v_scope.is_enabled,false),
      'daily_run_limit',v_scope.daily_run_limit,
      'daily_target_limit',v_scope.daily_target_limit,
      'daily_message_limit',v_scope.daily_message_limit
    ),
    'counts',jsonb_build_object(
      'enabled_triggers',v_enabled_triggers,
      'nonterminal_trigger_firings',v_pending_trigger_firings,
      'nonterminal_tasks',v_nonterminal_tasks,
      'reserved_messages',v_reserved_messages,
      'sending_messages',v_sending_messages,
      'reconciliation_messages',v_reconciliation_messages,
      'open_whatsapp_circuits',v_open_whatsapp_circuits
    )
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.finalize_normal_test_agent_task_preclaim_denial_v1(p_account_id uuid, p_reservation_id uuid, p_worker_id text, p_reason_code text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
 v_outbound public.ai_agent_task_outbound_messages%ROWTYPE;
 v_run public.ai_agent_runs%ROWTYPE;
 v_task public.ai_agent_tasks%ROWTYPE;
 v_target public.ai_agent_task_targets%ROWTYPE;
BEGIN
 IF p_account_id IS NULL OR p_reservation_id IS NULL
   OR p_worker_id IS NULL OR pg_catalog.btrim(p_worker_id)=''
   OR p_reason_code IS NULL OR p_reason_code NOT IN (
     'normal_test_policy_not_enabled','normal_test_stage_invalid',
     'normal_test_session_restricted','normal_test_account_restricted',
     'recipient_consent_required','recipient_consent_expired','recipient_consent_revoked',
     'recipient_identity_unverified','recipient_consent_unavailable',
     'normal_test_consent_revision_changed','suppressed','connection_unbound',
     'connection_preflight_failed','runtime_circuit_open',
     'account_outbound_disabled'
   )
 THEN RETURN 'invalid_request'; END IF;

 -- Same row-lock order as the post-claim finalizer and normal claim:
 -- reservation -> Run -> Task -> Target.
 SELECT * INTO v_outbound FROM public.ai_agent_task_outbound_messages
 WHERE id=p_reservation_id AND account_id=p_account_id FOR UPDATE;
 IF NOT FOUND THEN RETURN 'not_found'; END IF;

 IF v_outbound.provider IS DISTINCT FROM 'openwa'
   OR NOT EXISTS (
     SELECT 1 FROM wacrm_internal.agent_task_normal_test_reservations m
     WHERE m.reservation_id=v_outbound.id AND m.account_id=p_account_id
       AND m.task_id=v_outbound.task_id AND m.target_id=v_outbound.task_target_id
       AND m.dispatch_started_at IS NULL
   )
 THEN RETURN 'not_normal_test_reservation'; END IF;

 IF v_outbound.status IN ('sending','requires_reconciliation','sent','delivered') THEN RETURN 'claim_already_started'; END IF;
 IF v_outbound.status IN ('failed','cancelled','delivered') THEN RETURN 'already_terminal'; END IF;
 IF v_outbound.status IS DISTINCT FROM 'reserved' THEN RETURN 'state_changed'; END IF;

 SELECT * INTO v_run FROM public.ai_agent_runs
 WHERE id=v_outbound.run_id AND account_id=p_account_id
   AND task_id=v_outbound.task_id AND task_target_id=v_outbound.task_target_id
 FOR UPDATE;
 IF NOT FOUND OR v_run.run_mode IS DISTINCT FROM 'outbound'
   OR v_run.status IS DISTINCT FROM 'claimed' OR v_run.claimed_by IS DISTINCT FROM p_worker_id
 THEN RETURN 'run_state_changed'; END IF;

 SELECT * INTO v_task FROM public.ai_agent_tasks
 WHERE id=v_outbound.task_id AND account_id=p_account_id FOR UPDATE;
 IF NOT FOUND OR v_task.status IS DISTINCT FROM 'running' THEN RETURN 'task_state_changed'; END IF;

 SELECT * INTO v_target FROM public.ai_agent_task_targets
 WHERE id=v_outbound.task_target_id AND account_id=p_account_id AND task_id=v_outbound.task_id
 FOR UPDATE;
 IF NOT FOUND OR v_target.status IS DISTINCT FROM 'in_progress' OR v_target.attempt_count<1
 THEN RETURN 'target_state_changed'; END IF;

 UPDATE public.ai_agent_task_outbound_messages
 SET status='failed',claimed_by=NULL,lease_expires_at=NULL,
     error_code='NORMAL_TEST_PRECLAIM_DENIED',error_detail=left(p_reason_code,120)
 WHERE id=v_outbound.id AND account_id=p_account_id AND status='reserved';
 IF NOT FOUND THEN RETURN 'state_changed'; END IF;

 UPDATE public.ai_agent_runs
 SET status='failed',completed_at=pg_catalog.clock_timestamp(),claimed_by=NULL,
     lease_expires_at=NULL,error_code='NORMAL_TEST_PRECLAIM_DENIED'
 WHERE id=v_run.id AND account_id=p_account_id AND status='claimed' AND claimed_by=p_worker_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'NORMAL_TEST_PRECLAIM_RUN_TRANSITION_FAILED'; END IF;

 UPDATE public.ai_agent_task_targets
 SET status='exhausted',completed_at=COALESCE(completed_at,pg_catalog.clock_timestamp()),
     next_action_at=NULL,available_at=pg_catalog.clock_timestamp(),
     failure_code='NORMAL_TEST_PRECLAIM_DENIED'
 WHERE id=v_target.id AND account_id=p_account_id AND task_id=v_task.id AND status='in_progress';
 IF NOT FOUND THEN RAISE EXCEPTION 'NORMAL_TEST_PRECLAIM_TARGET_TRANSITION_FAILED'; END IF;

 PERFORM public.append_agent_task_event(
   p_account_id,v_task.id,v_target.id,v_run.id,'message.pre_dispatch_denied','service',p_worker_id,
   pg_catalog.jsonb_build_object('reservation_id',v_outbound.id,'reason_code',p_reason_code,
     'denial_stage','preclaim','provider_dispatch_attempted',false,'retry_allowed',false)
 );
 RETURN 'finalized';
END
$function$;

