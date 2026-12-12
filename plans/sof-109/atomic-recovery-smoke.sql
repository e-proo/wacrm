begin;

-- Rollback-only audit fault injection on disposable database.
CREATE FUNCTION pg_temp.sof109_fail_recovery_audit() RETURNS trigger LANGUAGE plpgsql AS $fault$
BEGIN
  IF NEW.actor_id IN ('recovery-sweep','agent-loop') AND current_setting('wacrm.sof109_fail_audit',true)='on' THEN
    RAISE EXCEPTION 'sof109_injected_audit_failure';
  END IF;
  RETURN NEW;
END
$fault$;
CREATE TRIGGER sof109_test_audit_failure BEFORE INSERT ON public.ai_agent_run_events
  FOR EACH ROW EXECUTE FUNCTION pg_temp.sof109_fail_recovery_audit();

do $$
declare
  v_user uuid;
  v_account uuid;
  v_connection uuid := gen_random_uuid();
  v_agent uuid := gen_random_uuid();
  v_revision uuid := gen_random_uuid();
  v_task uuid := gen_random_uuid();

  v_contact_safe uuid := gen_random_uuid();
  v_contact_ambiguous uuid := gen_random_uuid();
  v_conv_safe uuid := gen_random_uuid();
  v_conv_ambiguous uuid := gen_random_uuid();
  v_target_safe uuid := gen_random_uuid();
  v_target_ambiguous uuid := gen_random_uuid();

  v_run_safe uuid;
  v_run_retry uuid;
  v_run_ambiguous uuid;
  v_reservation_safe uuid;
  v_reservation_retry uuid;
  v_reservation_ambiguous uuid;
  v_local_message uuid := gen_random_uuid();
  v_result jsonb;
  v_sweep jsonb;
  v_expiry timestamptz;
  v_recovery_outcome text;
  v_observed_status text;
  v_observed_error text;
  v_observed_completed boolean;
  v_observed_events bigint;
  v_events bigint;
  v_other_account uuid;
  v_legacy uuid;
  v_fenced uuid;
  v_generation integer;
  v_finished boolean;
  v_message uuid;
  v_inbound uuid;
  v_reply_run uuid;
  v_reply_inbound uuid:=gen_random_uuid();
  v_reply_message uuid:=gen_random_uuid();
  v_old_generation integer;
  v_new_generation integer;
  v_budget_error text;
  v_task_events bigint;
  v_rpc text;
  v_out_fenced uuid;
  v_out_reserved uuid;
  v_out_terminal uuid;
  v_wa_fixture uuid:=gen_random_uuid();
  v_reserved_id uuid;
begin
  select profile.user_id,profile.account_id
    into strict v_user,v_account
  from public.profiles as profile
  where profile.user_id='00000000-0000-4000-8000-000000001141';

  insert into public.ai_provider_connections(
    id,account_id,name,preset_id,protocol,api_root,
    encrypted_api_key,connection_fingerprint,status
  ) values (
    v_connection,v_account,
    'Phase17 Recovery '||substr(v_connection::text,1,8),
    'phase17-recovery','openai','https://example.test/v1',
    'encrypted-phase17-recovery',
    'phase17-recovery-'||v_connection::text,'verified'
  );

  insert into public.ai_agents(
    id,account_id,slug,name,purpose,status
  ) values (
    v_agent,v_account,
    'phase17-recovery-'||substr(v_agent::text,1,8),
    'Phase 17 Recovery Agent','custom','active'
  );

  insert into public.ai_agent_revisions(
    id,account_id,agent_id,revision_number,status,
    provider_connection_id,model
  ) values (
    v_revision,v_account,v_agent,1,'published',
    v_connection,'phase17-recovery-model'
  );

  update public.ai_agents
  set published_revision_id=v_revision
  where id=v_agent;

  insert into public.contacts(
    id,user_id,account_id,phone,name
  ) values
    (
      v_contact_safe,v_user,v_account,
      '+96775'||right(replace(v_contact_safe::text,'-',''),7),
      'Phase 17 Recovery Safe'
    ),
    (
      v_contact_ambiguous,v_user,v_account,
      '+96776'||right(replace(v_contact_ambiguous::text,'-',''),7),
      'Phase 17 Recovery Ambiguous'
    );

  insert into public.conversations(
    id,user_id,account_id,contact_id,status
  ) values
    (v_conv_safe,v_user,v_account,v_contact_safe,'open'),
    (v_conv_ambiguous,v_user,v_account,v_contact_ambiguous,'open');

  insert into public.messages(
    conversation_id,sender_type,content_type,content_text,status,created_at
  ) values
    (
      v_conv_safe,'customer','text',
      'Recovery safe recent inbound','sent',now()
    ),
    (
      v_conv_ambiguous,'customer','text',
      'Recovery ambiguous recent inbound','sent',now()
    );

  insert into public.ai_runtime_policies(
    account_id,multi_agent_enabled,recovery_worker_enabled,
    outbound_task_delivery_enabled,kill_switch,task_worker_enabled,
    max_runs_per_minute,updated_by
  ) values (
    v_account,true,true,true,false,false,100,v_user
  )
  on conflict (account_id) do update set
    multi_agent_enabled=true,
    recovery_worker_enabled=true,
    outbound_task_delivery_enabled=true,
    kill_switch=false,
    task_worker_enabled=false,
    max_runs_per_minute=100,
    updated_by=v_user;

  insert into public.ai_agent_tasks(
    id,account_id,task_type,task_type_version,
    agent_id,agent_revision_id,trigger_type,status,
    objective,task_context,target_policy,channel,
    max_targets,max_attempts_per_target,budget_policy,
    idempotency_key,correlation_id,created_by,started_at
  ) values (
    v_task,v_account,'services.promotion',1,
    v_agent,v_revision,'manual','running',
    'Phase 17 crash recovery',
    '{}'::jsonb,'{}'::jsonb,'whatsapp',
    5,4,'{}'::jsonb,
    'phase17-recovery-task-'||v_task::text,
    'phase17-recovery-correlation-'||v_task::text,
    v_user,now()
  );

  insert into public.ai_agent_task_targets(
    id,account_id,task_id,contact_id,counterparty_role,status,
    conversation_id,attempt_count,idempotency_key
  ) values
    (
      v_target_safe,v_account,v_task,v_contact_safe,
      'service_customer','in_progress',v_conv_safe,1,
      'phase17-recovery-target-safe-'||v_target_safe::text
    ),
    (
      v_target_ambiguous,v_account,v_task,v_contact_ambiguous,
      'service_customer','in_progress',v_conv_ambiguous,1,
      'phase17-recovery-target-ambiguous-'||v_target_ambiguous::text
    );

  -- Crash after the worker has claimed the Agent Run (model/tool phase).
  v_run_safe:=public.create_agent_execution(
    v_account,v_conv_safe,null,
    v_agent,v_revision,v_connection,
    null,'phase17 recovery safe','customer','outbound',
    v_task,v_target_safe,'task_target','attempt:1','service_customer',
    'phase17-recovery-safe-run-'||v_task::text
  );

  -- The durable account pause must fence task-backed run claims at the RPC,
  -- not only through the worker's earlier application-level policy read.
  if public.claim_agent_run(v_run_safe,'phase17-worker-paused',30) IS NOT NULL then
    raise exception 'Paused account allowed an outbound Agent Run claim';
  end if;

  update public.ai_runtime_policies
  set task_worker_enabled=true
  where account_id=v_account;

  if public.claim_agent_run(v_run_safe,'phase17-worker-a',30)<>'claimed' then
    raise exception 'Initial run claim failed after explicit unpause';
  end if;

  -- The fixture is derived from the existing Phase 17 smoke, not a live task.
  SELECT account_id INTO STRICT v_other_account FROM public.profiles
    WHERE user_id='00000000-0000-4000-8000-000000001142';
  IF v_other_account=v_account THEN RAISE EXCEPTION 'Missing separate account fixture'; END IF;

  SELECT lease_expires_at INTO STRICT v_expiry FROM public.ai_agent_runs WHERE id=v_run_safe AND account_id=v_account;
  IF public.recover_expired_agent_run_v1(v_account,v_run_safe,1,'phase17-worker-a',v_expiry,now()+interval '1 day') IS NOT NULL THEN
    RAISE EXCEPTION 'Future cutoff recovered active lease';
  END IF;
  UPDATE public.ai_agent_runs SET lease_expires_at=now()-interval '1 minute' WHERE id=v_run_safe AND account_id=v_account RETURNING lease_expires_at INTO v_expiry;
  SELECT count(*) INTO v_events FROM public.ai_agent_run_events WHERE account_id=v_account AND run_id=v_run_safe;
  IF public.recover_expired_agent_run_v1(v_other_account,v_run_safe,1,'phase17-worker-a',v_expiry,now()) IS NOT NULL
     OR public.recover_expired_agent_run_v1(v_account,v_run_safe,2,'phase17-worker-a',v_expiry,now()) IS NOT NULL
     OR public.recover_expired_agent_run_v1(v_account,v_run_safe,1,'other-worker',v_expiry,now()) IS NOT NULL
     OR public.recover_expired_agent_run_v1(v_account,v_run_safe,1,'phase17-worker-a',v_expiry-interval '1 second',now()) IS NOT NULL THEN
    RAISE EXCEPTION 'CAS or account fence failed';
  END IF;

  PERFORM set_config('wacrm.sof109_fail_audit','on',true);
  BEGIN
    PERFORM public.recover_expired_agent_run_v1(v_account,v_run_safe,1,'phase17-worker-a',v_expiry,now());
    RAISE EXCEPTION 'Expected injected failure did not happen';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'sof109_injected_audit_failure' THEN RAISE; END IF;
  END;
  PERFORM set_config('wacrm.sof109_fail_audit','off',true);
  IF NOT EXISTS (SELECT 1 FROM public.ai_agent_runs WHERE account_id=v_account AND id=v_run_safe AND status='claimed' AND attempt_count=1 AND claimed_by='phase17-worker-a' AND lease_expires_at=v_expiry)
     OR (SELECT count(*) FROM public.ai_agent_run_events WHERE account_id=v_account AND run_id=v_run_safe)<>v_events THEN
    RAISE EXCEPTION 'Audit failure did not roll back recovery';
  END IF;

  -- Execute the successful transition under the actual service role.
  SET LOCAL ROLE service_role;
  IF public.recover_expired_agent_run_v1(v_account,v_run_safe,1,'phase17-worker-a',v_expiry,now()) IS DISTINCT FROM 'queued' THEN
    RAISE EXCEPTION 'Service recovery failed';
  END IF;
  RESET ROLE;
  IF NOT EXISTS (SELECT 1 FROM public.ai_agent_runs WHERE account_id=v_account AND id=v_run_safe AND status='queued' AND attempt_count=1 AND claimed_by IS NULL AND lease_expires_at IS NULL)
     OR (SELECT count(*) FROM public.ai_agent_run_events WHERE account_id=v_account AND run_id=v_run_safe)<>v_events+1
     OR NOT EXISTS (SELECT 1 FROM public.ai_agent_run_events WHERE account_id=v_account AND run_id=v_run_safe AND actor_id='recovery-sweep' AND payload->>'reason'='lease_expired') THEN
    RAISE EXCEPTION 'Atomic transition or event missing';
  END IF;
  -- A mutating VOLATILE function and snapshot reads must be separate statements.
  -- A single OR expression with subqueries can observe the pre-call snapshot.
  v_recovery_outcome := public.recover_expired_agent_run_v1(v_account,v_run_safe,1,'phase17-worker-a',v_expiry,now());
  IF v_recovery_outcome IS NOT NULL THEN
    RAISE EXCEPTION 'Duplicate recovery returned unexpected outcome: %',v_recovery_outcome;
  END IF;
  SELECT count(*) INTO v_observed_events FROM public.ai_agent_run_events WHERE account_id=v_account AND run_id=v_run_safe;
  IF v_observed_events<>v_events+1 THEN
    RAISE EXCEPTION 'Duplicate recovery changed audit: expected %, got %',v_events+1,v_observed_events;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ai_agent_runs WHERE account_id=v_account AND id=v_run_safe AND status='queued' AND attempt_count=1 AND claimed_by IS NULL AND lease_expires_at IS NULL) THEN
    RAISE EXCEPTION 'Duplicate recovery changed state';
  END IF;

  -- Exhausted retry budget is terminal, using the same existing error code.
  UPDATE public.ai_agent_runs SET status='claimed',attempt_count=10,claimed_by=NULL,lease_expires_at=v_expiry WHERE id=v_run_safe AND account_id=v_account;
  SET LOCAL ROLE service_role;
  v_recovery_outcome := public.recover_expired_agent_run_v1(v_account,v_run_safe,10,NULL,v_expiry,now());
  RESET ROLE;
  IF v_recovery_outcome IS DISTINCT FROM 'failed' THEN
    RAISE EXCEPTION 'Exhausted recovery RPC outcome: expected failed, got %',v_recovery_outcome;
  END IF;
  SELECT status,error_code,completed_at IS NOT NULL
    INTO STRICT v_observed_status,v_observed_error,v_observed_completed
    FROM public.ai_agent_runs WHERE id=v_run_safe AND account_id=v_account;
  IF v_observed_status IS DISTINCT FROM 'failed'
     OR v_observed_error IS DISTINCT FROM 'LEASE_LOST_MAX_ATTEMPTS'
     OR v_observed_completed IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Exhausted recovery state mismatch: status %, error %, completed %',v_observed_status,v_observed_error,v_observed_completed;
  END IF;
  SELECT count(*) INTO v_observed_events FROM public.ai_agent_run_events WHERE account_id=v_account AND run_id=v_run_safe;
  IF v_observed_events<>v_events+2 THEN
    RAISE EXCEPTION 'Exhausted recovery audit count: expected %, got %',v_events+2,v_observed_events;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ai_agent_run_events WHERE account_id=v_account AND run_id=v_run_safe AND actor_id='recovery-sweep' AND event_type='failed' AND payload->>'reason'='lease_expired' AND payload->>'attempt'='10') THEN
    RAISE EXCEPTION 'Exhausted recovery terminal audit missing';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ai_agent_runs WHERE account_id=v_account AND id=v_run_safe AND attempt_count=10 AND claimed_by IS NULL AND lease_expires_at IS NULL) THEN
    RAISE EXCEPTION 'Exhausted recovery did not clear lease or preserve attempt';
  END IF;
  RAISE NOTICE 'SOF-109 exhausted recovery outcome, state and terminal audit passed';

  SELECT id INTO STRICT v_inbound FROM public.messages WHERE conversation_id=v_conv_safe;
  v_legacy:=public.create_agent_run(v_account,v_conv_safe,v_inbound,v_agent,v_revision,v_connection,NULL,'sof109-atomic','customer');
  IF public.claim_agent_run(v_legacy,'sof109-legacy',30) IS DISTINCT FROM 'claimed' THEN RAISE EXCEPTION 'Legacy claim fixture failed'; END IF;
  UPDATE public.ai_agent_runs SET lease_expires_at=v_expiry WHERE id=v_legacy AND account_id=v_account;
  IF public.recover_expired_agent_run_v1(v_account,v_legacy,1,'sof109-legacy',v_expiry,now()) IS NOT NULL THEN
    RAISE EXCEPTION 'Legacy inbound escaped review fence';
  END IF;
  IF has_function_privilege('authenticated','public.recover_expired_agent_run_v1(uuid,uuid,integer,text,timestamptz,timestamptz)','EXECUTE')
     OR has_function_privilege('anon','public.recover_expired_agent_run_v1(uuid,uuid,integer,text,timestamptz,timestamptz)','EXECUTE')
     OR NOT has_function_privilege('service_role','public.recover_expired_agent_run_v1(uuid,uuid,integer,text,timestamptz,timestamptz)','EXECUTE') THEN
    RAISE EXCEPTION 'Recovery RPC ACL mismatch';
  END IF;
  RAISE NOTICE 'SOF-109 atomic recovery CAS, service ACL, audit rollback and replay denial passed';
  -- Separate fresh inbound fixture: existing legacy held row stays untouched.
  SELECT id INTO STRICT v_inbound FROM public.messages WHERE conversation_id=v_conv_ambiguous;
  v_fenced:=public.create_agent_run(v_account,v_conv_ambiguous,v_inbound,v_agent,v_revision,v_connection,NULL,'sof109-fencing','customer');
  SET LOCAL ROLE service_role;
  IF public.claim_inbound_agent_run_v1(v_other_account,v_fenced,'fenced-owner',300) IS NOT NULL
     OR public.claim_inbound_agent_run_v1(v_account,v_run_safe,'fenced-owner',300) IS NOT NULL THEN
    RAISE EXCEPTION 'Inbound claim crossed account or mode';
  END IF;
  v_generation:=public.claim_inbound_agent_run_v1(v_account,v_fenced,'fenced-owner',300);
  IF v_generation IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'Unexpected inbound claim generation: %',v_generation; END IF;
  IF public.is_inbound_agent_run_claim_current_v1(v_account,v_fenced,'fenced-owner',v_generation) IS DISTINCT FROM true
     OR public.is_inbound_agent_run_claim_current_v1(v_other_account,v_fenced,'fenced-owner',v_generation)
     OR public.is_inbound_agent_run_claim_current_v1(v_account,v_fenced,'fenced-owner',v_generation+1) THEN
    RAISE EXCEPTION 'Inbound current-claim check failed';
  END IF;
  RESET ROLE;
  SELECT count(*) INTO v_events FROM public.ai_agent_run_events WHERE account_id=v_account AND run_id=v_fenced;
  -- Wrong account, owner, generation, cross-conversation message and expiry must not mutate or audit.
  IF public.finish_inbound_agent_run_v1(v_other_account,v_fenced,'fenced-owner',v_generation,'failed','fixture',NULL,NULL,NULL)
     OR public.finish_inbound_agent_run_v1(v_account,v_fenced,'other-owner',v_generation,'failed','fixture',NULL,NULL,NULL)
     OR public.finish_inbound_agent_run_v1(v_account,v_fenced,'fenced-owner',v_generation+1,'failed','fixture',NULL,NULL,NULL) THEN
    RAISE EXCEPTION 'Stale or cross-account inbound settlement accepted';
  END IF;
  SELECT id INTO STRICT v_message FROM public.messages WHERE conversation_id=v_conv_safe;
  IF public.finish_inbound_agent_run_v1(v_account,v_fenced,'fenced-owner',v_generation,'succeeded',NULL,v_message,1,2) THEN
    RAISE EXCEPTION 'Cross-conversation settlement accepted';
  END IF;
  UPDATE public.ai_agent_runs SET lease_expires_at=now()-interval '1 minute' WHERE account_id=v_account AND id=v_fenced;
  IF public.is_inbound_agent_run_claim_current_v1(v_account,v_fenced,'fenced-owner',v_generation)
     OR public.finish_inbound_agent_run_v1(v_account,v_fenced,'fenced-owner',v_generation,'failed','fixture',NULL,NULL,NULL) THEN
    RAISE EXCEPTION 'Expired inbound generation accepted';
  END IF;
  IF (SELECT count(*) FROM public.ai_agent_run_events WHERE account_id=v_account AND run_id=v_fenced)<>v_events
     OR NOT EXISTS (SELECT 1 FROM public.ai_agent_runs WHERE account_id=v_account AND id=v_fenced AND status='claimed' AND attempt_count=v_generation) THEN
    RAISE EXCEPTION 'Denied inbound settlement changed state or audit';
  END IF;
  -- Restore fixture lease only, not a production retry mechanism.
  UPDATE public.ai_agent_runs SET lease_expires_at=clock_timestamp()+interval '5 minutes' WHERE account_id=v_account AND id=v_fenced;
  INSERT INTO public.messages(id,conversation_id,sender_type,content_type,content_text,status,ai_agent_run_id)
    VALUES(v_local_message,v_conv_ambiguous,'bot','text','Synthetic fenced message','sent',v_fenced);
  PERFORM set_config('wacrm.sof109_fail_audit','on',true);
  BEGIN
    PERFORM public.finish_inbound_agent_run_v1(v_account,v_fenced,'fenced-owner',v_generation,'succeeded',NULL,v_local_message,1,2);
    RAISE EXCEPTION 'Expected settlement audit failure did not happen';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM<>'sof109_injected_audit_failure' THEN RAISE; END IF;
  END;
  PERFORM set_config('wacrm.sof109_fail_audit','off',true);
  IF NOT EXISTS (SELECT 1 FROM public.ai_agent_runs WHERE id=v_fenced AND account_id=v_account AND status='claimed' AND outbound_message_id IS NULL)
     OR (SELECT count(*) FROM public.ai_agent_run_events WHERE account_id=v_account AND run_id=v_fenced)<>v_events THEN
    RAISE EXCEPTION 'Inbound settlement audit failure did not roll back';
  END IF;
  SET LOCAL ROLE service_role;
  v_finished:=public.finish_inbound_agent_run_v1(v_account,v_fenced,'fenced-owner',v_generation,'succeeded',NULL,v_local_message,1,2);
  RESET ROLE;
  IF v_finished IS DISTINCT FROM true THEN RAISE EXCEPTION 'Inbound settlement failed'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ai_agent_runs WHERE id=v_fenced AND account_id=v_account AND status='succeeded' AND outbound_message_id=v_local_message AND input_tokens=1 AND output_tokens=2 AND claimed_by IS NULL AND lease_expires_at IS NULL)
     OR (SELECT count(*) FROM public.ai_agent_run_events WHERE account_id=v_account AND run_id=v_fenced)<>v_events+1
     OR NOT EXISTS (SELECT 1 FROM public.ai_agent_run_events WHERE account_id=v_account AND run_id=v_fenced AND event_type='succeeded' AND payload->>'attempt'=v_generation::text) THEN
    RAISE EXCEPTION 'Inbound settlement state/audit mismatch';
  END IF;
  v_finished:=public.finish_inbound_agent_run_v1(v_account,v_fenced,'fenced-owner',v_generation,'failed','fixture',NULL,NULL,NULL);
  IF v_finished IS DISTINCT FROM false THEN RAISE EXCEPTION 'Terminal inbound run was changed'; END IF;
  IF has_function_privilege('authenticated','public.claim_inbound_agent_run_v1(uuid,uuid,text,integer)','EXECUTE')
     OR has_function_privilege('anon','public.claim_inbound_agent_run_v1(uuid,uuid,text,integer)','EXECUTE')
     OR has_function_privilege('authenticated','public.is_inbound_agent_run_claim_current_v1(uuid,uuid,text,integer)','EXECUTE')
     OR has_function_privilege('anon','public.is_inbound_agent_run_claim_current_v1(uuid,uuid,text,integer)','EXECUTE')
     OR has_function_privilege('authenticated','public.finish_inbound_agent_run_v1(uuid,uuid,text,integer,text,text,uuid,integer,integer)','EXECUTE')
     OR has_function_privilege('anon','public.finish_inbound_agent_run_v1(uuid,uuid,text,integer,text,text,uuid,integer,integer)','EXECUTE') THEN
    RAISE EXCEPTION 'Inbound generation RPC ACL regression';
  END IF;
  RAISE NOTICE 'SOF-109 inbound generation claim, settlement CAS, ACL and audit rollback passed';
  -- Actual Task reply correlation and same-worker generation change. No sends.
  UPDATE public.ai_agent_task_targets SET status='awaiting_reply',last_outbound_message_id=v_local_message
    WHERE account_id=v_account AND task_id=v_task AND id=v_target_ambiguous;
  INSERT INTO public.messages(id,conversation_id,sender_type,content_type,content_text,status,reply_to_message_id)
    VALUES(v_reply_inbound,v_conv_ambiguous,'customer','text','Synthetic Task reply','delivered',v_local_message);
  v_result:=public.correlate_agent_task_inbound_reply(v_account,v_conv_ambiguous,v_reply_inbound,v_local_message,false);
  IF v_result->>'status' IS DISTINCT FROM 'matched' THEN RAISE EXCEPTION 'Task reply fixture correlation failed: %',v_result->>'status'; END IF;
  v_reply_run:=(v_result->>'run_id')::uuid;
  SET LOCAL ROLE service_role;
  v_old_generation:=public.claim_inbound_agent_run_v1(v_account,v_reply_run,'reused-worker-name',300);
  IF v_old_generation IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'Task reply initial claim failed'; END IF;
  v_budget_error:=public.reserve_agent_run_budget_fenced_v1(v_account,v_reply_run,'reused-worker-name',v_old_generation,'inbound',10,20);
  RESET ROLE;
  IF v_budget_error IS NOT NULL THEN RAISE EXCEPTION 'Task reply initial budget denied: %',v_budget_error; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ai_runtime_budget_reservations WHERE account_id=v_account AND run_id=v_reply_run AND estimated_input_tokens=10 AND estimated_output_tokens=20) THEN
    RAISE EXCEPTION 'Initial generation reservation missing';
  END IF;
  UPDATE public.ai_agent_runs SET lease_expires_at=now()-interval '1 minute' WHERE account_id=v_account AND id=v_reply_run;
  IF public.release_agent_run_budget_fenced_v1(v_account,v_reply_run,'reused-worker-name',v_old_generation,'inbound') THEN
    RAISE EXCEPTION 'Expired generation released budget';
  END IF;
  SET LOCAL ROLE service_role;
  v_new_generation:=public.claim_inbound_agent_run_v1(v_account,v_reply_run,'reused-worker-name',300);
  IF v_new_generation IS DISTINCT FROM v_old_generation+1 THEN RAISE EXCEPTION 'Task reply reclaim contract changed'; END IF;
  v_budget_error:=public.reserve_agent_run_budget_fenced_v1(v_account,v_reply_run,'reused-worker-name',v_new_generation,'inbound',30,40);
  RESET ROLE;
  IF v_budget_error IS NOT NULL THEN RAISE EXCEPTION 'New generation budget denied: %',v_budget_error; END IF;
  v_budget_error:=public.reserve_agent_run_budget_fenced_v1(v_account,v_reply_run,'reused-worker-name',v_old_generation,'inbound',99,99);
  IF v_budget_error IS DISTINCT FROM 'AGENT_RUN_CLAIM_LOST' THEN RAISE EXCEPTION 'Stale generation reserved budget'; END IF;
  IF public.release_agent_run_budget_fenced_v1(v_account,v_reply_run,'reused-worker-name',v_old_generation,'inbound')
     OR public.release_agent_run_budget_fenced_v1(v_other_account,v_reply_run,'reused-worker-name',v_new_generation,'inbound') THEN
    RAISE EXCEPTION 'Stale or cross-account budget release accepted';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ai_runtime_budget_reservations WHERE account_id=v_account AND run_id=v_reply_run AND estimated_input_tokens=30 AND estimated_output_tokens=40) THEN
    RAISE EXCEPTION 'New generation budget changed by stale worker';
  END IF;
  INSERT INTO public.messages(id,conversation_id,sender_type,content_type,content_text,status,ai_agent_run_id)
    VALUES(v_reply_message,v_conv_ambiguous,'bot','text','Synthetic Task response','sent',v_reply_run);
  SELECT count(*) INTO v_task_events FROM public.ai_agent_task_events WHERE account_id=v_account AND run_id=v_reply_run;
  IF public.record_agent_task_target_outcome_fenced_v1(v_account,v_reply_run,'reused-worker-name',v_old_generation,'declined','stale')
     OR public.complete_agent_task_reply_turn_fenced_v1(v_account,v_reply_run,'reused-worker-name',v_old_generation,v_reply_message)
     OR public.record_agent_task_target_outcome_fenced_v1(v_other_account,v_reply_run,'reused-worker-name',v_new_generation,'declined','wrong account')
     OR public.complete_agent_task_reply_turn_fenced_v1(v_account,v_reply_run,'wrong-owner',v_new_generation,v_reply_message) THEN
    RAISE EXCEPTION 'Stale or cross-account Task reply mutation accepted';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ai_agent_task_targets WHERE account_id=v_account AND id=v_target_ambiguous AND status='replied')
     OR (SELECT count(*) FROM public.ai_agent_task_events WHERE account_id=v_account AND run_id=v_reply_run)<>v_task_events THEN
    RAISE EXCEPTION 'Denied Task reply changed target or audit';
  END IF;
  SET LOCAL ROLE service_role;
  v_finished:=public.complete_agent_task_reply_turn_fenced_v1(v_account,v_reply_run,'reused-worker-name',v_new_generation,v_reply_message);
  RESET ROLE;
  IF v_finished IS DISTINCT FROM true THEN RAISE EXCEPTION 'Current Task reply completion denied'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ai_agent_task_targets WHERE account_id=v_account AND id=v_target_ambiguous AND status='awaiting_reply' AND last_outbound_message_id=v_reply_message)
     OR (SELECT count(*) FROM public.ai_agent_task_events WHERE account_id=v_account AND run_id=v_reply_run)<>v_task_events+1 THEN
    RAISE EXCEPTION 'Current reply state/audit regression';
  END IF;
  SET LOCAL ROLE service_role;
  v_finished:=public.record_agent_task_target_outcome_fenced_v1(v_account,v_reply_run,'reused-worker-name',v_new_generation,'declined','synthetic outcome');
  RESET ROLE;
  IF v_finished IS DISTINCT FROM true THEN RAISE EXCEPTION 'Current Task outcome denied'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ai_agent_task_targets WHERE account_id=v_account AND id=v_target_ambiguous AND status='completed')
     OR (SELECT count(*) FROM public.ai_agent_task_events WHERE account_id=v_account AND run_id=v_reply_run)<>v_task_events+2 THEN
    RAISE EXCEPTION 'Current outcome state/audit regression';
  END IF;
  -- Existing terminal target semantics: completing an already terminal target
  -- is a no-op and cannot resurrect it.
  v_finished:=public.complete_agent_task_reply_turn_fenced_v1(v_account,v_reply_run,'reused-worker-name',v_new_generation,v_reply_message);
  IF v_finished IS DISTINCT FROM true THEN RAISE EXCEPTION 'Terminal target idempotent contract changed'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ai_agent_task_targets WHERE account_id=v_account AND id=v_target_ambiguous AND status='completed')
     OR (SELECT count(*) FROM public.ai_agent_task_events WHERE account_id=v_account AND run_id=v_reply_run)<>v_task_events+2 THEN
    RAISE EXCEPTION 'Terminal target resurrected or duplicated audit';
  END IF;
  SET LOCAL ROLE service_role;
  v_finished:=public.release_agent_run_budget_fenced_v1(v_account,v_reply_run,'reused-worker-name',v_new_generation,'inbound');
  RESET ROLE;
  IF v_finished IS DISTINCT FROM true THEN RAISE EXCEPTION 'Current budget release denied'; END IF;
  IF EXISTS (SELECT 1 FROM public.ai_runtime_budget_reservations WHERE account_id=v_account AND run_id=v_reply_run) THEN
    RAISE EXCEPTION 'Current reservation not released';
  END IF;
  FOREACH v_rpc IN ARRAY ARRAY[
    'public.reserve_agent_run_budget_fenced_v1(uuid,uuid,text,integer,text,integer,integer)',
    'public.release_agent_run_budget_fenced_v1(uuid,uuid,text,integer,text)',
    'public.record_agent_task_target_outcome_fenced_v1(uuid,uuid,text,integer,text,text)',
    'public.complete_agent_task_reply_turn_fenced_v1(uuid,uuid,text,integer,uuid)'
  ] LOOP
    IF has_function_privilege('anon',v_rpc,'EXECUTE') OR has_function_privilege('authenticated',v_rpc,'EXECUTE')
       OR NOT has_function_privilege('service_role',v_rpc,'EXECUTE') THEN RAISE EXCEPTION 'Fenced effect ACL mismatch: %',v_rpc; END IF;
  END LOOP;
  RAISE NOTICE 'SOF-109 Task reply and budget generation fencing passed';
  -- Fenced outbound claim, same worker name/new generation, known-unsent
  -- failure, provider-bound reservation and preservation of transport ownership.
  v_out_fenced:=public.create_agent_execution(v_account,v_conv_safe,NULL,v_agent,v_revision,v_connection,NULL,
    'sof109 outbound generation','customer','outbound',v_task,v_target_safe,'task_target','attempt:1','service_customer',
    'sof109-outbound-fenced-'||v_task::text);
  SET LOCAL ROLE service_role;
  IF public.claim_outbound_agent_run_v1(v_other_account,v_out_fenced,'out-worker',300) IS NOT NULL
     OR public.claim_outbound_agent_run_v1(v_account,v_reply_run,'out-worker',300) IS NOT NULL THEN
    RAISE EXCEPTION 'Outbound claim crossed account or mode';
  END IF;
  v_old_generation:=public.claim_outbound_agent_run_v1(v_account,v_out_fenced,'out-worker',300);
  RESET ROLE;
  IF v_old_generation IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'Outbound initial generation missing'; END IF;
  SET LOCAL ROLE service_role;
  v_budget_error:=public.reserve_agent_run_budget_fenced_v1(v_account,v_out_fenced,'out-worker',v_old_generation,'outbound',10,20);
  RESET ROLE;
  IF v_budget_error IS NOT NULL THEN RAISE EXCEPTION 'Outbound initial budget denied: %',v_budget_error; END IF;
  UPDATE public.ai_agent_runs SET lease_expires_at=now()-interval '1 minute' WHERE account_id=v_account AND id=v_out_fenced;
  SET LOCAL ROLE service_role;
  v_new_generation:=public.claim_outbound_agent_run_v1(v_account,v_out_fenced,'out-worker',300);
  RESET ROLE;
  IF v_new_generation IS DISTINCT FROM 2 THEN RAISE EXCEPTION 'Outbound reclaim changed'; END IF;
  SET LOCAL ROLE service_role;
  v_budget_error:=public.reserve_agent_run_budget_fenced_v1(v_account,v_out_fenced,'out-worker',v_new_generation,'outbound',30,40);
  RESET ROLE;
  IF v_budget_error IS NOT NULL THEN RAISE EXCEPTION 'Outbound new generation budget denied: %',v_budget_error; END IF;
  v_budget_error:=public.reserve_agent_run_budget_fenced_v1(v_account,v_out_fenced,'out-worker',v_old_generation,'outbound',99,99);
  IF v_budget_error IS DISTINCT FROM 'AGENT_RUN_CLAIM_LOST' THEN RAISE EXCEPTION 'Outbound stale reserve escaped fence'; END IF;
  v_budget_error:=public.reserve_agent_run_budget_fenced_v1(v_account,v_out_fenced,'out-worker',v_new_generation,'inbound',99,99);
  IF v_budget_error IS DISTINCT FROM 'AGENT_RUN_CLAIM_LOST' THEN RAISE EXCEPTION 'Wrong mode budget reserve accepted'; END IF;
  IF public.release_agent_run_budget_fenced_v1(v_account,v_out_fenced,'out-worker',v_old_generation,'outbound')
     OR public.release_agent_run_budget_fenced_v1(v_account,v_out_fenced,'out-worker',v_new_generation,'inbound')
     OR public.release_agent_run_budget_fenced_v1(v_other_account,v_out_fenced,'out-worker',v_new_generation,'outbound') THEN
    RAISE EXCEPTION 'Outbound stale, wrong-mode or cross-account budget release accepted';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ai_runtime_budget_reservations WHERE account_id=v_account AND run_id=v_out_fenced AND estimated_input_tokens=30 AND estimated_output_tokens=40) THEN
    RAISE EXCEPTION 'Outbound new generation budget changed';
  END IF;
  SET LOCAL ROLE service_role;
  v_finished:=public.release_agent_run_budget_fenced_v1(v_account,v_out_fenced,'out-worker',v_new_generation,'outbound');
  RESET ROLE;
  IF v_finished IS DISTINCT FROM true THEN RAISE EXCEPTION 'Outbound current budget release denied'; END IF;
  IF EXISTS (SELECT 1 FROM public.ai_runtime_budget_reservations WHERE account_id=v_account AND run_id=v_out_fenced) THEN
    RAISE EXCEPTION 'Outbound budget release not persisted';
  END IF;
  RAISE NOTICE 'SOF-109 shared inbound/outbound budget generation fence passed';
  SELECT count(*) INTO v_task_events FROM public.ai_agent_task_events WHERE account_id=v_account AND run_id=v_out_fenced;
  IF public.is_outbound_agent_run_claim_current_v1(v_account,v_out_fenced,'out-worker',v_old_generation)
     OR NOT public.is_outbound_agent_run_claim_current_v1(v_account,v_out_fenced,'out-worker',v_new_generation) THEN
    RAISE EXCEPTION 'Outbound generation checkpoint mismatch';
  END IF;
  v_result:=public.reserve_outbound_agent_run_fenced_v1(v_account,v_out_fenced,'out-worker',v_old_generation,
    'bound','services.promotion_message',1,'text','Synthetic stale text',NULL,NULL,'[]'::jsonb,3,0,1440,true,NULL,NULL,NULL,NULL,NULL);
  IF v_result->>'reason' IS DISTINCT FROM 'claim_lost' THEN RAISE EXCEPTION 'Stale outbound reservation not denied'; END IF;
  v_result:=public.reserve_outbound_agent_run_fenced_v1(v_other_account,v_out_fenced,'out-worker',v_new_generation,
    'expected_provider','services.promotion_message',1,'text','Synthetic foreign text',NULL,NULL,'[]'::jsonb,3,0,1440,true,'meta_cloud',NULL,NULL,NULL,NULL);
  IF v_result->>'reason' IS DISTINCT FROM 'claim_lost' THEN RAISE EXCEPTION 'Cross-account outbound reservation not denied'; END IF;
  v_result:=public.reserve_outbound_agent_run_fenced_v1(v_account,v_out_fenced,'out-worker',v_old_generation,
    'normal_test','services.promotion_message',1,'text','Synthetic stale normal text',NULL,NULL,'[]'::jsonb,3,0,1440,true,NULL,
    gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),decode('00','hex'));
  IF v_result->>'reason' IS DISTINCT FROM 'claim_lost' THEN RAISE EXCEPTION 'Normal TEST reservation escaped generation fence'; END IF;
  IF public.fail_agent_task_outbound_run_fenced_v1(v_account,v_out_fenced,'out-worker',v_old_generation,'STALE',60) IS DISTINCT FROM 'claim_lost'
     OR public.fail_agent_task_outbound_run_fenced_v1(v_other_account,v_out_fenced,'out-worker',v_new_generation,'FOREIGN',60) IS DISTINCT FROM 'claim_lost' THEN
    RAISE EXCEPTION 'Stale or cross-account outbound failure accepted';
  END IF;
  IF (SELECT count(*) FROM public.ai_agent_task_events WHERE account_id=v_account AND run_id=v_out_fenced)<>v_task_events
     OR NOT EXISTS (SELECT 1 FROM public.ai_agent_runs WHERE account_id=v_account AND id=v_out_fenced AND status='claimed' AND attempt_count=2)
     OR NOT EXISTS (SELECT 1 FROM public.ai_agent_task_targets WHERE account_id=v_account AND id=v_target_safe AND status='in_progress')
     OR EXISTS (SELECT 1 FROM public.ai_agent_task_outbound_messages WHERE account_id=v_account AND run_id=v_out_fenced) THEN
    RAISE EXCEPTION 'Denied outbound generation changed durable state';
  END IF;
  SET LOCAL ROLE service_role;
  v_recovery_outcome:=public.fail_agent_task_outbound_run_fenced_v1(v_account,v_out_fenced,'out-worker',v_new_generation,'FIXTURE_UNSENT',60);
  RESET ROLE;
  IF v_recovery_outcome IS DISTINCT FROM 'queued' THEN RAISE EXCEPTION 'Current known-unsent failure denied: %',v_recovery_outcome; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ai_agent_runs WHERE id=v_out_fenced AND account_id=v_account AND status='failed' AND error_code='FIXTURE_UNSENT')
     OR NOT EXISTS (SELECT 1 FROM public.ai_agent_task_targets WHERE account_id=v_account AND id=v_target_safe AND status='queued')
     OR (SELECT count(*) FROM public.ai_agent_task_events WHERE account_id=v_account AND run_id=v_out_fenced)<>v_task_events+1 THEN
    RAISE EXCEPTION 'Current outbound failure state/audit mismatch';
  END IF;
  v_recovery_outcome:=public.fail_agent_task_outbound_run_fenced_v1(v_account,v_out_fenced,'out-worker',v_new_generation,'DUPLICATE',60);
  IF v_recovery_outcome IS DISTINCT FROM 'claim_lost' THEN RAISE EXCEPTION 'Terminal outbound run accepted duplicate failure'; END IF;
  IF (SELECT count(*) FROM public.ai_agent_task_events WHERE account_id=v_account AND run_id=v_out_fenced)<>v_task_events+1 THEN
    RAISE EXCEPTION 'Duplicate outbound failure appended audit';
  END IF;

  -- New synthetic run and actual Meta-bound reservation, without provider IO.
  INSERT INTO public.whatsapp_connections(id,account_id,provider,status,session_id)
    VALUES(v_wa_fixture,v_account,'meta_cloud','connected',NULL);
  UPDATE public.ai_agent_tasks SET target_policy=jsonb_build_object('whatsappConnectionId',v_wa_fixture::text)
    WHERE account_id=v_account AND id=v_task;
  UPDATE public.ai_agent_task_targets SET status='in_progress',attempt_count=2,next_action_at=NULL
    WHERE account_id=v_account AND id=v_target_safe;
  INSERT INTO public.messages(conversation_id,sender_type,content_type,content_text,status,provider,connection_id,created_at)
    VALUES(v_conv_safe,'customer','text','Synthetic recent Meta inbound','delivered','meta_cloud',v_wa_fixture,now());
  v_out_reserved:=public.create_agent_execution(v_account,v_conv_safe,NULL,v_agent,v_revision,v_connection,NULL,
    'sof109 outbound reservation','customer','outbound',v_task,v_target_safe,'task_target','attempt:2','service_customer',
    'sof109-outbound-reserved-'||v_task::text);
  SET LOCAL ROLE service_role;
  v_new_generation:=public.claim_outbound_agent_run_v1(v_account,v_out_reserved,'out-worker',300);
  IF v_new_generation IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'Reserved run claim failed'; END IF;
  v_result:=public.reserve_outbound_agent_run_fenced_v1(v_account,v_out_reserved,'out-worker',v_new_generation,
    'expected_provider','services.promotion_message',1,'text','Synthetic outbound reservation',NULL,NULL,'[]'::jsonb,3,0,1440,true,'meta_cloud',NULL,NULL,NULL,NULL);
  RESET ROLE;
  IF (v_result->>'reserved')::boolean IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Current fenced reservation denied: %',v_result->>'reason';
  END IF;
  v_reserved_id:=(v_result->>'reservation_id')::uuid;
  IF NOT EXISTS (SELECT 1 FROM public.ai_agent_task_outbound_messages WHERE account_id=v_account AND id=v_reserved_id AND run_id=v_out_reserved AND status='reserved' AND provider='meta_cloud' AND connection_id=v_wa_fixture) THEN
    RAISE EXCEPTION 'Fenced reservation lost transport binding';
  END IF;
  v_recovery_outcome:=public.fail_agent_task_outbound_run_fenced_v1(v_account,v_out_reserved,'out-worker',v_new_generation,'RESERVED_FAILURE',60);
  IF v_recovery_outcome IS DISTINCT FROM 'reconciliation_required' THEN RAISE EXCEPTION 'Existing reservation was not held: %',v_recovery_outcome; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ai_agent_task_outbound_messages WHERE account_id=v_account AND id=v_reserved_id AND status='reserved')
     OR NOT EXISTS (SELECT 1 FROM public.ai_agent_runs WHERE account_id=v_account AND id=v_out_reserved AND status='claimed')
     OR NOT EXISTS (SELECT 1 FROM public.ai_agent_task_targets WHERE account_id=v_account AND id=v_target_safe AND status='in_progress') THEN
    RAISE EXCEPTION 'Failure overwrote transport-owned state';
  END IF;

  v_out_terminal:=public.create_agent_execution(v_account,v_conv_ambiguous,NULL,v_agent,v_revision,v_connection,NULL,
    'sof109 terminal target','customer','outbound',v_task,v_target_ambiguous,'task_target','attempt:1','service_customer',
    'sof109-outbound-terminal-'||v_task::text);
  v_new_generation:=public.claim_outbound_agent_run_v1(v_account,v_out_terminal,'out-worker',300);
  IF v_new_generation IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'Terminal target claim fixture failed'; END IF;
  v_recovery_outcome:=public.fail_agent_task_outbound_run_fenced_v1(v_account,v_out_terminal,'out-worker',v_new_generation,'STALE_TARGET',60);
  IF v_recovery_outcome IS DISTINCT FROM 'target_not_in_progress'
     OR NOT EXISTS (SELECT 1 FROM public.ai_agent_task_targets WHERE account_id=v_account AND id=v_target_ambiguous AND status='completed') THEN
    RAISE EXCEPTION 'Failure resurrected terminal target';
  END IF;
  FOREACH v_rpc IN ARRAY ARRAY[
    'public.claim_outbound_agent_run_v1(uuid,uuid,text,integer)',
    'public.is_outbound_agent_run_claim_current_v1(uuid,uuid,text,integer)',
    'public.reserve_outbound_agent_run_fenced_v1(uuid,uuid,text,integer,text,text,integer,text,text,text,text,jsonb,integer,integer,integer,boolean,text,uuid,uuid,uuid,bytea)',
    'public.fail_agent_task_outbound_run_fenced_v1(uuid,uuid,text,integer,text,integer)'
  ] LOOP
    IF has_function_privilege('anon',v_rpc,'EXECUTE') OR has_function_privilege('authenticated',v_rpc,'EXECUTE')
       OR NOT has_function_privilege('service_role',v_rpc,'EXECUTE') THEN RAISE EXCEPTION 'Outbound fenced effect ACL mismatch: %',v_rpc; END IF;
  END LOOP;
  RAISE NOTICE 'SOF-109 outbound generation reservation/failure fencing and transport ownership passed';



END
$$;
ROLLBACK;
