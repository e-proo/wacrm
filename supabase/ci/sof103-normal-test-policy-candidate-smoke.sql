-- No-send acceptance test of installed migration 246, disposable local CI only.
\set ON_ERROR_STOP on
BEGIN;
\ir sof103-recipient-consent-fixture.sql
DO $acl$
DECLARE t text:='wacrm_internal.agent_task_normal_test_scope';
 f text:='public.preview_agent_task_normal_test_scope(uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,bytea)';
 s text:='public.agent_task_recipient_consent_status(uuid,uuid,uuid,uuid,uuid,bytea)';
BEGIN
 IF has_function_privilege('anon','public.preview_agent_task_normal_test_stage(text,uuid,uuid,uuid,text,uuid,uuid,uuid,uuid,uuid,bytea)','EXECUTE')
 OR has_function_privilege('authenticated','public.preview_agent_task_normal_test_stage(text,uuid,uuid,uuid,text,uuid,uuid,uuid,uuid,uuid,bytea)','EXECUTE')
 OR NOT has_function_privilege('service_role','public.preview_agent_task_normal_test_stage(text,uuid,uuid,uuid,text,uuid,uuid,uuid,uuid,uuid,bytea)','EXECUTE')
 THEN RAISE EXCEPTION 'stage preview ACL'; END IF;
 IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid=to_regclass(t))
 OR has_table_privilege('anon',t,'SELECT,INSERT,UPDATE,DELETE')
 OR has_table_privilege('authenticated',t,'SELECT,INSERT,UPDATE,DELETE')
 OR has_table_privilege('service_role',t,'INSERT,UPDATE,DELETE,TRUNCATE')
 OR NOT has_table_privilege('service_role',t,'SELECT')
 OR has_function_privilege('anon',f,'EXECUTE') OR has_function_privilege('authenticated',f,'EXECUTE')
 OR NOT has_function_privilege('service_role',f,'EXECUTE')
 OR has_function_privilege('anon',s,'EXECUTE') OR has_function_privilege('authenticated',s,'EXECUTE')
 OR NOT has_function_privilege('service_role',s,'EXECUTE')
 THEN RAISE EXCEPTION 'SOF103 candidate scope ACL'; END IF;
END $acl$;
SET LOCAL ROLE service_role;
DO $cases$
DECLARE a uuid:=current_setting('sof103.a')::uuid;
 c uuid:=current_setting('sof103.contact_a')::uuid;
 conn uuid:=current_setting('sof103.conn_a')::uuid;
 ch uuid:=current_setting('sof103.channel_a')::uuid;
 m uuid:=current_setting('sof103.member_a')::uuid;
 actor uuid:=current_setting('sof103.owner_a')::uuid;
 cv uuid:=current_setting('sof103.conversation_a')::uuid;
 fp bytea:=decode(repeat('a',64),'hex'); r jsonb;
BEGIN
 r:=public.agent_task_recipient_consent_status(a,c,conn,ch,m,fp);
 IF r IS DISTINCT FROM '{"reason":"recipient_consent_required","revision":0}'::jsonb THEN RAISE EXCEPTION 'empty status mismatch: %',r; END IF;
 r:=public.record_agent_task_recipient_consent(a,c,conn,ch,m,actor,'grant',gen_random_uuid(),0,fp,clock_timestamp()-interval '1 minute',clock_timestamp()+interval '10 minutes');
 IF r->>'updated' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'fixture grant failed'; END IF;
 r:=public.agent_task_recipient_consent_status(a,c,conn,ch,m,fp);
 IF r IS DISTINCT FROM '{"reason":"recipient_consent_evidence_current","revision":1}'::jsonb THEN RAISE EXCEPTION 'current status mismatch'; END IF;
 IF public.preview_agent_task_normal_test_scope(a,gen_random_uuid(),gen_random_uuid(),c,cv,conn,ch,m,fp) IS DISTINCT FROM 'normal_test_policy_not_enabled'
 THEN RAISE EXCEPTION 'evidence alone opened bounded gate'; END IF;
 IF public.preview_agent_task_normal_test_stage('dispatch',a,gen_random_uuid(),gen_random_uuid(),'worker',c,cv,conn,ch,m,fp)
 IS DISTINCT FROM 'normal_test_stage_invalid' THEN RAISE EXCEPTION 'unbound dispatch accepted'; END IF;
 IF public.openwa_agent_phone_call_authorized(a,conn,c,cv) IS DISTINCT FROM false THEN RAISE EXCEPTION 'legacy policy changed'; END IF;
 r:=public.agent_task_recipient_consent_status(a,current_setting('sof103.contact_b')::uuid,conn,ch,m,fp);
 IF r IS DISTINCT FROM '{"reason":"recipient_identity_unverified"}'::jsonb THEN RAISE EXCEPTION 'foreign status leaked'; END IF;
 r:=public.record_agent_task_recipient_consent(a,c,conn,ch,m,actor,'revoke',gen_random_uuid(),1,NULL,NULL,NULL);
 IF r->>'updated' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'revoke failed'; END IF;
 r:=public.agent_task_recipient_consent_status(a,c,conn,ch,m,fp);
 IF r IS DISTINCT FROM '{"reason":"recipient_consent_revoked","revision":2}'::jsonb THEN RAISE EXCEPTION 'revoked status mismatch'; END IF;
END $cases$;
RESET ROLE;

-- Synthetic positive preview with exact frozen task and reservation. No provider I/O.
DO $stage_cases$
DECLARE
 a uuid:=current_setting('sof103.a')::uuid;
 c uuid:=current_setting('sof103.contact_a')::uuid;
 conn uuid:=current_setting('sof103.conn_a')::uuid;
 ch uuid:=current_setting('sof103.channel_a')::uuid;
 m uuid:=current_setting('sof103.member_a')::uuid;
 actor uuid:=current_setting('sof103.owner_a')::uuid;
 cv uuid:=current_setting('sof103.conversation_a')::uuid;
 fp bytea:=decode(repeat('a',64),'hex');
 model_conn uuid:=gen_random_uuid(); agent uuid:=gen_random_uuid(); rev uuid:=gen_random_uuid();
 task uuid:=gen_random_uuid(); target uuid:=gen_random_uuid(); run uuid; reservation uuid:=gen_random_uuid();
 result jsonb;
BEGIN
 INSERT INTO public.ai_provider_connections(id,account_id,name,preset_id,protocol,api_root,encrypted_api_key,connection_fingerprint,status)
 VALUES(model_conn,a,'SOF103 synthetic model','sof103-ci','openai','https://example.test/v1','synthetic-ci-key','sof103-ci-'||model_conn::text,'verified');
 INSERT INTO public.ai_agents(id,account_id,slug,name,purpose,status)
 VALUES(agent,a,'sof103-'||substr(agent::text,1,8),'SOF103 synthetic agent','custom','active');
 INSERT INTO public.ai_agent_revisions(id,account_id,agent_id,revision_number,status,provider_connection_id,model)
 VALUES(rev,a,agent,1,'published',model_conn,'synthetic-model');
 UPDATE public.ai_agents SET published_revision_id=rev WHERE id=agent;
 INSERT INTO public.ai_runtime_policies(account_id,multi_agent_enabled,admin_plane_enabled,native_tools_enabled,
  proposal_tools_enabled,recovery_worker_enabled,outbound_task_delivery_enabled,kill_switch,task_worker_enabled,max_runs_per_minute,daily_message_budget,updated_by)
 VALUES(a,true,true,true,true,true,true,false,true,100,10,actor)
 ON CONFLICT(account_id) DO UPDATE SET multi_agent_enabled=true,admin_plane_enabled=true,native_tools_enabled=true,
  proposal_tools_enabled=true,recovery_worker_enabled=true,outbound_task_delivery_enabled=true,kill_switch=false,task_worker_enabled=true,
  max_runs_per_minute=100,daily_message_budget=10,updated_by=actor;
 INSERT INTO public.whatsapp_connection_guardrails(connection_id,account_id,pilot_enabled,manual_paused,circuit_open_until)
 VALUES(conn,a,false,false,NULL)
 ON CONFLICT(connection_id) DO UPDATE SET pilot_enabled=false,manual_paused=false,circuit_open_until=NULL;
 INSERT INTO public.ai_agent_tasks(id,account_id,task_type,task_type_version,agent_id,agent_revision_id,trigger_type,status,
  objective,task_context,target_policy,channel,max_targets,max_attempts_per_target,budget_policy,idempotency_key,correlation_id,created_by)
 VALUES(task,a,'coverage.sourcing',1,agent,rev,'manual','running','Synthetic SOF103 fixture','{}',
  jsonb_build_object('whatsappConnectionId',conn::text,'selectedContactIds',jsonb_build_array(c::text)),
  'whatsapp',1,1,'{}','sof103-task-'||task::text,'sof103-correlation-'||task::text,actor);
 INSERT INTO public.ai_agent_task_targets(id,account_id,task_id,contact_id,counterparty_role,status,conversation_id,attempt_count,idempotency_key)
 VALUES(target,a,task,c,'supplier','in_progress',cv,1,'sof103-target-'||target::text);
 run:=public.create_agent_execution(a,cv,NULL,agent,rev,model_conn,NULL,'SOF103 synthetic','customer','outbound',
   task,target,'task_target','attempt:1','supplier','sof103-run-'||task::text);
 result:=public.record_agent_task_recipient_consent(a,c,conn,ch,m,actor,'grant',gen_random_uuid(),2,fp,
  clock_timestamp()-interval '1 minute',clock_timestamp()+interval '10 minutes');
 IF result->>'updated' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'stage fixture grant failed: %',result; END IF;
 -- Only the privileged disposable test creates the scope. Service role has read-only access.
 INSERT INTO wacrm_internal.agent_task_normal_test_scope(account_id,slot,task_id,target_id,contact_id,conversation_id,
  connection_id,channel_id,membership_id,approved_by,expires_at)
 VALUES(a,1,task,target,c,cv,conn,ch,m,actor,clock_timestamp()+interval '10 minutes');
 IF public.preview_agent_task_normal_test_stage('preclaim',a,run,NULL,NULL,c,cv,conn,ch,m,fp)
  IS DISTINCT FROM 'normal_test_scope_evidence_current' THEN RAISE EXCEPTION 'exact preclaim preview failed'; END IF;
 IF public.claim_agent_run(run,'sof103-ci-worker',300)<>'claimed' THEN RAISE EXCEPTION 'run fixture claim failed'; END IF;
 IF public.preview_agent_task_normal_test_stage('reserve',a,run,NULL,NULL,c,cv,conn,ch,m,fp)
  IS DISTINCT FROM 'normal_test_scope_evidence_current' THEN RAISE EXCEPTION 'exact reserve preview failed'; END IF;
 -- The current authoritative RPC still denies a closed window: preview is not permission.
 IF public.openwa_agent_phone_call_authorized(a,conn,c,cv) IS DISTINCT FROM false THEN RAISE EXCEPTION 'legacy helper bypass'; END IF;
 -- Real versioned SQL execution with the ordinary budget trigger, no provider I/O.
 SET LOCAL ROLE service_role;
 IF public.agent_task_normal_test_selected(a,run) IS DISTINCT FROM true THEN RAISE EXCEPTION 'normal selection missing'; END IF;
 result:=public.reserve_agent_task_outbound_message(run,'coverage.sourcing_message',1,'text','synthetic legacy attempt',NULL,NULL,'[]',0,60,1440,true);
 IF result->>'reason' IS DISTINCT FROM 'normal_test_reserve_required' THEN RAISE EXCEPTION 'legacy reserve fallback accepted: %',result; END IF;
 result:=public.reserve_normal_test_agent_task_outbound_message_v1(run,'coverage.sourcing_message',1,'text',
   'synthetic no-send fixture',NULL,NULL,'[]',0,60,1440,true,conn,ch,m,fp);
 IF result->>'reserved' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'normal reserve failed: %',result; END IF;
 reservation:=(result->>'reservation_id')::uuid;
 IF public.agent_task_normal_test_reservation_marked(a,reservation) IS DISTINCT FROM true THEN RAISE EXCEPTION 'marker missing'; END IF;
 result:=public.reserve_normal_test_agent_task_outbound_message_v1(run,'coverage.sourcing_message',1,'text',
   'synthetic no-send fixture',NULL,NULL,'[]',0,60,1440,true,conn,ch,m,fp);
 IF result->>'reason' IS DISTINCT FROM 'existing' OR result->>'reservation_id' IS DISTINCT FROM reservation::text
 THEN RAISE EXCEPTION 'normal reserve not idempotent: %',result; END IF;
 result:=public.claim_agent_task_outbound_message(reservation,'legacy-worker',180);
 IF result->>'reason' IS DISTINCT FROM 'normal_test_claim_required' THEN RAISE EXCEPTION 'legacy claimed normal marker: %',result; END IF;
 -- Renewal after reserve cannot authorize the already-frozen attempt.
 BEGIN
   result:=public.record_agent_task_recipient_consent(a,c,conn,ch,m,actor,'grant',gen_random_uuid(),3,fp,
     clock_timestamp()-interval '1 minute',clock_timestamp()+interval '10 minutes');
   IF result->>'updated' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'renewal fixture failed'; END IF;
   result:=public.claim_normal_test_agent_task_outbound_message_v1(reservation,'sof103-ci-worker',180,ch,m,fp);
   IF result->>'reason' IS DISTINCT FROM 'normal_test_consent_revision_changed' THEN RAISE EXCEPTION 'changed revision claimed: %',result; END IF;
   RAISE EXCEPTION USING ERRCODE='ZX001',MESSAGE='rollback renewal fixture';
 EXCEPTION WHEN SQLSTATE 'ZX001' THEN NULL;
 END;
 result:=public.claim_normal_test_agent_task_outbound_message_v1(reservation,'sof103-ci-worker',180,ch,m,fp);
 IF result->>'claimed' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'normal claim failed: %',result; END IF;
 IF public.begin_normal_test_agent_task_dispatch_v1(a,run,reservation,'foreign-worker',c,cv,conn,ch,m,fp)
  IS DISTINCT FROM 'normal_test_stage_invalid' THEN RAISE EXCEPTION 'foreign worker dispatched'; END IF;
 IF public.begin_normal_test_agent_task_dispatch_v1(a,run,reservation,'sof103-ci-worker',c,cv,conn,ch,m,fp)
  IS DISTINCT FROM 'normal_test_dispatch_started' THEN RAISE EXCEPTION 'normal dispatch fence failed'; END IF;
 IF public.begin_normal_test_agent_task_dispatch_v1(a,run,reservation,'sof103-ci-worker',c,cv,conn,ch,m,fp)
  IS DISTINCT FROM 'normal_test_consent_revision_changed_or_dispatch_started' THEN RAISE EXCEPTION 'duplicate dispatch admitted'; END IF;
 RESET ROLE;
 IF (SELECT count(*) FROM wacrm_internal.agent_task_normal_test_reservations WHERE account_id=a)<>1
 THEN RAISE EXCEPTION 'duplicate marker'; END IF;
 IF public.preview_agent_task_normal_test_stage('dispatch',a,run,reservation,'sof103-ci-worker',c,cv,conn,ch,m,fp)
  IS DISTINCT FROM 'normal_test_scope_evidence_current' THEN RAISE EXCEPTION 'exact dispatch preview failed'; END IF;
 IF public.preview_agent_task_normal_test_stage('dispatch',a,run,reservation,'foreign-worker',c,cv,conn,ch,m,fp)
  IS DISTINCT FROM 'normal_test_stage_invalid' THEN RAISE EXCEPTION 'foreign worker preview accepted'; END IF;
 UPDATE public.whatsapp_connection_guardrails SET pilot_enabled=true WHERE connection_id=conn;
 IF public.preview_agent_task_normal_test_stage('dispatch',a,run,reservation,'sof103-ci-worker',c,cv,conn,ch,m,fp)
  IS DISTINCT FROM 'normal_test_session_restricted' THEN RAISE EXCEPTION 'normal path survived Pilot transition'; END IF;
 UPDATE public.whatsapp_connection_guardrails SET pilot_enabled=false WHERE connection_id=conn;
 UPDATE public.ai_runtime_policies SET task_worker_enabled=false WHERE account_id=a;
 IF public.preview_agent_task_normal_test_stage('dispatch',a,run,reservation,'sof103-ci-worker',c,cv,conn,ch,m,fp)
  IS DISTINCT FROM 'normal_test_account_restricted' THEN RAISE EXCEPTION 'normal path survived worker stop'; END IF;
 UPDATE public.ai_runtime_policies SET task_worker_enabled=true WHERE account_id=a;
 result:=public.record_agent_task_recipient_consent(a,c,conn,ch,m,actor,'revoke',gen_random_uuid(),3,NULL,NULL,NULL);
 IF result->>'updated' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'stage fixture revoke failed'; END IF;
 IF public.preview_agent_task_normal_test_stage('dispatch',a,run,reservation,'sof103-ci-worker',c,cv,conn,ch,m,fp)
  IS DISTINCT FROM 'recipient_consent_revoked' THEN RAISE EXCEPTION 'normal path survived recipient revoke'; END IF;
 UPDATE public.ai_agent_task_outbound_messages SET lease_expires_at=clock_timestamp()-interval '1 second' WHERE id=reservation;
 IF public.preview_agent_task_normal_test_stage('dispatch',a,run,reservation,'sof103-ci-worker',c,cv,conn,ch,m,fp)
  IS DISTINCT FROM 'normal_test_stage_invalid' THEN RAISE EXCEPTION 'expired lease preview accepted'; END IF;
 UPDATE wacrm_internal.agent_task_normal_test_scope SET revoked_at=clock_timestamp() WHERE account_id=a AND slot=1;
 IF public.preview_agent_task_normal_test_scope(a,task,target,c,cv,conn,ch,m,fp)
  IS DISTINCT FROM 'normal_test_policy_not_enabled' THEN RAISE EXCEPTION 'revoked scope accepted'; END IF;
END $stage_cases$;
ROLLBACK;
