-- Disposable CI only. Synthetic owner review, never activates a scope or sends.
\set ON_ERROR_STOP on
BEGIN;
\ir ../../plans/sof-103/normal-owner-review-candidate.sql
\ir sof103-recipient-consent-fixture.sql
DO $acl$
DECLARE t text:='wacrm_internal.agent_task_normal_owner_reviews';
 f text:='public.record_agent_task_normal_owner_review(uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,bytea,bigint,uuid,bigint)';
BEGIN
 IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid=to_regclass(t))
 OR has_table_privilege('anon',t,'SELECT,INSERT,UPDATE,DELETE')
 OR has_table_privilege('authenticated',t,'SELECT,INSERT,UPDATE,DELETE')
 OR has_table_privilege('service_role',t,'UPDATE,DELETE,TRUNCATE')
 OR NOT has_table_privilege('service_role',t,'SELECT') OR NOT has_table_privilege('service_role',t,'INSERT')
 OR has_function_privilege('anon',f,'EXECUTE') OR has_function_privilege('authenticated',f,'EXECUTE')
 OR NOT has_function_privilege('service_role',f,'EXECUTE')
 OR (SELECT prosecdef FROM pg_proc WHERE oid=to_regprocedure(f))
 OR has_table_privilege('service_role','wacrm_internal.agent_task_normal_test_scope','INSERT,UPDATE,DELETE')
 THEN RAISE EXCEPTION 'owner review ACL'; END IF;
END $acl$;
-- Earlier CI race fixtures may leave a synthetic current policy. Isolate it
-- only inside this transaction; the outer ROLLBACK restores the prior state.
UPDATE public.whatsapp_openwa_policy_versions SET is_current=false WHERE is_current;
INSERT INTO public.whatsapp_openwa_policy_versions(version,digest,approved_at,approval_ref,is_current)
VALUES('sof103-review-ci',repeat('a',64),clock_timestamp(),'synthetic rollback only',true);
DO $owner_cases$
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
 task uuid:=gen_random_uuid(); target uuid:=gen_random_uuid(); run uuid; req uuid:=gen_random_uuid(); w07 uuid;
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
 VALUES(a,true,true,true,true,true,true,false,false,100,10,actor)
 ON CONFLICT(account_id) DO UPDATE SET multi_agent_enabled=true,admin_plane_enabled=true,native_tools_enabled=true,
  proposal_tools_enabled=true,recovery_worker_enabled=true,outbound_task_delivery_enabled=true,kill_switch=false,task_worker_enabled=false,
  max_runs_per_minute=100,daily_message_budget=10,updated_by=actor;
 INSERT INTO public.whatsapp_connection_guardrails(connection_id,account_id,pilot_enabled,manual_paused,circuit_open_until)
 VALUES(conn,a,false,false,NULL)
 ON CONFLICT(connection_id) DO UPDATE SET pilot_enabled=false,manual_paused=false,circuit_open_until=NULL;
 INSERT INTO public.ai_agent_tasks(id,account_id,task_type,task_type_version,agent_id,agent_revision_id,trigger_type,status,
  objective,task_context,target_policy,channel,max_targets,max_attempts_per_target,budget_policy,idempotency_key,correlation_id,created_by)
 VALUES(task,a,'coverage.sourcing',2,agent,rev,'manual','running','Synthetic SOF103 fixture','{}',
  jsonb_build_object('whatsappConnectionId',conn::text,'selectedContactIds',jsonb_build_array(c::text)),
  'whatsapp',1,1,'{}','sof103-task-'||task::text,'sof103-correlation-'||task::text,actor);
 INSERT INTO public.ai_agent_task_targets(id,account_id,task_id,contact_id,counterparty_role,status,conversation_id,attempt_count,idempotency_key)
 VALUES(target,a,task,c,'supplier','in_progress',cv,1,'sof103-target-'||target::text);
 SET LOCAL ROLE service_role;
 result:=public.record_agent_task_normal_owner_review(a,actor,req,task,target,c,cv,conn,ch,m,fp,1,gen_random_uuid(),1);
 IF result->>'reason' IS DISTINCT FROM 'target_not_materialized' THEN RAISE EXCEPTION 'review recorded without a queued run: %',result; END IF;
 RESET ROLE;
 run:=public.create_agent_execution(a,cv,NULL,agent,rev,model_conn,NULL,'SOF103 synthetic','customer','outbound',
   task,target,'task_target','attempt:1','supplier','sof103-run-'||task::text);
 result:=public.record_agent_task_recipient_consent(a,c,conn,ch,m,actor,'grant',gen_random_uuid(),0,fp,
  clock_timestamp()-interval '1 minute',clock_timestamp()+interval '10 minutes');
 IF result->>'updated' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'stage fixture grant failed: %',result; END IF;

 SET LOCAL ROLE service_role;
 result:=public.record_agent_task_normal_owner_review(a,current_setting('sof103.viewer_a')::uuid,req,task,target,c,cv,conn,ch,m,fp,1,gen_random_uuid(),1);
 IF result->>'reason' IS DISTINCT FROM 'owner_required' THEN RAISE EXCEPTION 'non-owner approved: %',result; END IF;
 result:=public.record_agent_task_normal_owner_review(a,actor,req,task,target,c,cv,conn,ch,m,fp,1,gen_random_uuid(),1);
 IF result->>'reason' IS DISTINCT FROM 'w07_approval_required' THEN RAISE EXCEPTION 'no W07 accepted: %',result; END IF;
 result:=public.set_openwa_operational_consent(a,actor,'accept','sof103-review-ci',repeat('a',64),0,gen_random_uuid());
 IF result->>'updated' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'W07 fixture failed: %',result; END IF;
 SELECT accepted_event_id INTO w07 FROM public.whatsapp_openwa_consent_state WHERE account_id=a;
 result:=public.set_openwa_operational_activation(a,conn,actor,'enabled',0,gen_random_uuid());
 IF result->>'updated' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'activation fixture failed: %',result; END IF;
 result:=public.record_agent_task_normal_owner_review(a,actor,req,task,target,c,cv,conn,ch,m,fp,2,w07,1);
 IF result->>'reason' IS DISTINCT FROM 'recipient_evidence_changed' THEN RAISE EXCEPTION 'stale revision accepted: %',result; END IF;
 result:=public.record_agent_task_normal_owner_review(a,actor,req,task,target,c,cv,conn,ch,m,fp,1,w07,1);
 IF result->>'recorded' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'owner review failed: %',result; END IF;
 result:=public.record_agent_task_normal_owner_review(a,actor,req,task,target,c,cv,conn,ch,m,fp,1,w07,1);
 IF result->>'idempotent' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'repeat owner request duplicated: %',result; END IF;
 result:=public.record_agent_task_normal_owner_review(a,actor,gen_random_uuid(),task,target,c,cv,conn,ch,m,fp,1,w07,1);
 IF result->>'reason' IS DISTINCT FROM 'review_limit_or_existing' THEN RAISE EXCEPTION 'duplicate target review accepted: %',result; END IF;
 IF NOT EXISTS(SELECT 1 FROM wacrm_internal.agent_task_normal_owner_reviews
 WHERE account_id=a AND request_id=req AND task_id=task AND target_id=target AND outbound_run_id=run)
 THEN RAISE EXCEPTION 'owner review was not bound to the exact queued outbound run'; END IF;
 IF public.agent_task_normal_test_selected(a,run) IS DISTINCT FROM false THEN RAISE EXCEPTION 'review unexpectedly authorized run'; END IF;
 IF (SELECT count(*) FROM wacrm_internal.agent_task_normal_owner_reviews WHERE account_id=a)<>1
 OR EXISTS(SELECT 1 FROM wacrm_internal.agent_task_normal_test_scope WHERE account_id=a)
 OR EXISTS(SELECT 1 FROM wacrm_internal.agent_task_normal_test_reservations WHERE account_id=a)
 THEN RAISE EXCEPTION 'review changed execution state'; END IF;
 RESET ROLE;
END $owner_cases$;
ROLLBACK;
