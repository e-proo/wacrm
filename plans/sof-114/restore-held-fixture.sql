-- Disposable CI restore drill ONLY: committed synthetic data, never hosted.
BEGIN;
DO $test$
DECLARE
  v_user uuid := '00000000-0000-4000-8000-000000001141';
  v_account uuid;
  v_connection uuid := gen_random_uuid();
  v_agent uuid := gen_random_uuid();
  v_revision uuid := gen_random_uuid();
  v_contact uuid := gen_random_uuid();
  v_conversation uuid := gen_random_uuid();
  v_message uuid := gen_random_uuid();
  v_run uuid;
  v_event_count bigint;
  v_stop_result jsonb;
  v_control_events bigint;
BEGIN
  SELECT account_id INTO STRICT v_account FROM public.profiles WHERE user_id=v_user;
  INSERT INTO public.ai_provider_connections(id,account_id,name,preset_id,protocol,api_root,encrypted_api_key,connection_fingerprint,status)
    VALUES(v_connection,v_account,'SOF109 recovery review','sof109-recovery','openai','https://example.test/v1','fixture-only','sof109-'||v_connection::text,'verified');
  INSERT INTO public.ai_agents(id,account_id,slug,name,purpose,status)
    VALUES(v_agent,v_account,'sof109-recovery-'||v_agent::text,'SOF109 recovery','custom','active');
  INSERT INTO public.ai_agent_revisions(id,account_id,agent_id,revision_number,status,provider_connection_id,model)
    VALUES(v_revision,v_account,v_agent,1,'published',v_connection,'fixture-only');
  UPDATE public.ai_agents SET published_revision_id=v_revision WHERE id=v_agent AND account_id=v_account;
  INSERT INTO public.contacts(id,user_id,account_id,phone,name)
    VALUES(v_contact,v_user,v_account,'+15550109115','Synthetic recovery contact');
  INSERT INTO public.conversations(id,user_id,account_id,contact_id,status)
    VALUES(v_conversation,v_user,v_account,v_contact,'open');
  INSERT INTO public.messages(id,conversation_id,sender_type,content_type,content_text,status)
    VALUES(v_message,v_conversation,'customer','text','Synthetic recovery message','sent');
  v_run:=public.create_agent_run(v_account,v_conversation,v_message,v_agent,v_revision,v_connection,NULL,'recovery-review','customer');
  IF v_run IS NULL OR public.claim_agent_run(v_run,'sof109-first',30) IS DISTINCT FROM 'claimed' THEN
    RAISE EXCEPTION 'Legacy inbound first claim failed';
  END IF;
  IF public.claim_agent_run(v_run,'sof109-active-replay',30) IS NOT NULL THEN
    RAISE EXCEPTION 'Active claim was replayable';
  END IF;
  UPDATE public.ai_agent_runs SET lease_expires_at=now()-interval '1 second' WHERE id=v_run AND account_id=v_account;
  SELECT count(*) INTO v_event_count FROM public.ai_agent_run_events WHERE run_id=v_run AND account_id=v_account;
  IF public.claim_agent_run(v_run,'sof109-expired-replay',30) IS NOT NULL THEN
    RAISE EXCEPTION 'Expired legacy inbound claim was replayable';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ai_agent_runs WHERE id=v_run AND account_id=v_account AND status='claimed' AND attempt_count=1 AND claimed_by='sof109-first') THEN
    RAISE EXCEPTION 'Denied reclaim changed ownership or attempt';
  END IF;
  -- The tracked STOP RPC is update-only, not a policy initializer.
  -- Explicitly exercise missing-row denial, then seed an already disabled
  -- policy for this synthetic tenant. Never depend on the enabled default.
  IF EXISTS (SELECT 1 FROM public.ai_runtime_policies WHERE account_id=v_account) THEN
    RAISE EXCEPTION 'Unexpected existing restore fixture runtime policy';
  END IF;
  SELECT count(*) INTO v_control_events FROM public.ai_agent_task_worker_control_events
    WHERE account_id=v_account;
  v_stop_result := public.set_agent_task_worker_enabled(v_account,v_user,false);
  IF v_stop_result IS DISTINCT FROM '{"updated":false,"reason":"runtime_policy_missing"}'::jsonb THEN
    RAISE EXCEPTION 'Missing-policy STOP contract changed';
  END IF;
  IF (SELECT count(*) FROM public.ai_agent_task_worker_control_events WHERE account_id=v_account) <> v_control_events THEN
    RAISE EXCEPTION 'Missing-policy STOP created an audit event';
  END IF;
  INSERT INTO public.ai_runtime_policies(account_id,task_worker_enabled,outbound_task_delivery_enabled)
    VALUES(v_account,false,false);
  v_stop_result := public.set_agent_task_worker_enabled(v_account,v_user,false);
  IF v_stop_result IS DISTINCT FROM '{"updated":true,"enabled":false}'::jsonb THEN
    RAISE EXCEPTION 'Restore fixture STOP was not confirmed';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ai_runtime_policies WHERE account_id=v_account AND NOT task_worker_enabled AND NOT outbound_task_delivery_enabled AND updated_by=v_user) THEN
    RAISE EXCEPTION 'Restore fixture must have disabled execution flags';
  END IF;
  IF (SELECT count(*) FROM public.ai_agent_task_worker_control_events WHERE account_id=v_account) <> v_control_events+1
     OR NOT EXISTS (SELECT 1 FROM public.ai_agent_task_worker_control_events WHERE account_id=v_account AND NOT enabled AND changed_by=v_user) THEN
    RAISE EXCEPTION 'Restore fixture STOP audit mismatch';
  END IF;
END
$test$;
COMMIT;
