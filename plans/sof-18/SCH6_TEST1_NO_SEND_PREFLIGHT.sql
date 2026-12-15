-- SOF-18 / SCH-6 partial hosted no-send evidence only.
-- Run only on empty wacrm-test1. No scheduler tick, no claim, no provider.
BEGIN;
SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '18s';
DO $sch6$
DECLARE
 own uuid := gen_random_uuid(); ordinary uuid := gen_random_uuid();
 acct uuid; agent uuid := gen_random_uuid(); rev uuid := gen_random_uuid();
 model_conn uuid := gen_random_uuid(); subject uuid := gen_random_uuid();
 once_id uuid; recurring_id uuid; event_id uuid; replay_id uuid;
 offset_time text; initial_due timestamptz; changed_due timestamptz;
 def jsonb; p jsonb; health jsonb;
BEGIN
 IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='20261215014211' AND name='test1_wacrm_sof104_114_115_cba8da3')
 OR EXISTS(SELECT 1 FROM auth.users)
 OR EXISTS(SELECT 1 FROM public.whatsapp_connections)
 OR EXISTS(SELECT 1 FROM public.ai_agent_task_triggers)
 OR EXISTS(SELECT 1 FROM public.ai_agent_task_trigger_firings)
 OR EXISTS(SELECT 1 FROM public.ai_agent_tasks)
 OR EXISTS(SELECT 1 FROM public.ai_agent_runs)
 OR EXISTS(SELECT 1 FROM public.ai_agent_task_outbound_messages)
 OR EXISTS(SELECT 1 FROM public.ai_runtime_policies WHERE task_worker_enabled OR outbound_task_delivery_enabled)
 OR EXISTS(SELECT 1 FROM pg_extension WHERE extname IN ('pg_cron','pg_net','http','postgres_fdw','wrappers'))
 THEN RAISE EXCEPTION 'SCH6_TEST1_NO_SEND_PREFLIGHT_FAILED'; END IF;

 INSERT INTO auth.users(id,email,raw_user_meta_data) VALUES
 (own,'sch6-test1-owner@example.test','{"full_name":"SCH6 QA Owner"}'),
 (ordinary,'sch6-test1-member@example.test','{"full_name":"SCH6 QA Member"}');
 SELECT account_id INTO STRICT acct FROM public.profiles WHERE user_id=own;
 UPDATE public.profiles SET account_role='owner' WHERE user_id=own;
 UPDATE public.profiles SET account_id=acct,account_role='agent' WHERE user_id=ordinary;
 INSERT INTO public.ai_provider_connections(id,account_id,name,preset_id,protocol,api_root,encrypted_api_key,connection_fingerprint,status)
 VALUES(model_conn,acct,'SCH6 TEST1 synthetic model','sch6-test1','openai','https://example.test/v1','synthetic-no-send','sch6-test1-synthetic','verified');
 INSERT INTO public.ai_agents(id,account_id,slug,name,purpose,status)
 VALUES(agent,acct,'sch6-test1','SCH6 synthetic agent','custom','active');
 INSERT INTO public.ai_agent_revisions(id,account_id,agent_id,revision_number,status,provider_connection_id,model,operational_mode,outreach_policy)
 VALUES(rev,acct,agent,1,'published',model_conn,'sch6-test-synthetic','outbound','{"bindings":[]}');
 UPDATE public.ai_agents SET published_revision_id=rev WHERE id=agent;

 offset_time := to_char((clock_timestamp()+interval '1 day') AT TIME ZONE 'Asia/Aden','YYYY-MM-DD"T"HH24:MI:SS')||'+03:00';
 initial_due := offset_time::timestamptz;
 changed_due := initial_due+interval '2 hours';
 def := jsonb_build_object('coverageRequestId',subject);
 EXECUTE 'SET LOCAL ROLE service_role';

 BEGIN
   PERFORM public.create_reviewed_agent_task_trigger(acct,'coverage.sourcing',2,agent,'schedule','once',initial_due,null,null,null,def,'{}','sch6-test1-denied',ordinary,rev,'skip');
   RAISE EXCEPTION 'SCH6_ORDINARY_ACTOR_APPROVED';
 EXCEPTION WHEN OTHERS THEN
   IF SQLERRM <> 'AGENT_TASK_TRIGGER_APPROVER_UNAUTHORIZED' THEN RAISE; END IF;
 END;
 once_id:=public.create_reviewed_agent_task_trigger(acct,'coverage.sourcing',2,agent,'schedule','once',initial_due,null,null,null,def,'{}','sch6-test1-once-v1',own,rev,'skip');
 replay_id:=public.create_reviewed_agent_task_trigger(acct,'coverage.sourcing',2,agent,'schedule','once',initial_due,null,null,null,def,'{}','sch6-test1-once-v1',own,rev,'skip');
 IF replay_id IS DISTINCT FROM once_id THEN RAISE EXCEPTION 'SCH6_DUPLICATE_CREATE'; END IF;
 BEGIN
   PERFORM public.create_reviewed_agent_task_trigger(acct,'coverage.sourcing',2,agent,'schedule','once',changed_due,null,null,null,def,'{}','sch6-test1-once-v1',own,rev,'skip');
   RAISE EXCEPTION 'SCH6_CHANGED_INPUT_REUSED_KEY';
 EXCEPTION WHEN OTHERS THEN
   IF SQLERRM <> 'AGENT_TASK_TRIGGER_IDEMPOTENCY_POLICY_CONFLICT' THEN RAISE; END IF;
 END;

 recurring_id:=public.create_reviewed_agent_task_trigger(acct,'coverage.sourcing',2,agent,'schedule','recurring',initial_due,60,null,null,def,'{}','sch6-test1-hourly-v1',own,rev,'skip');
 event_id:=public.create_reviewed_agent_task_trigger(acct,'coverage.sourcing',2,agent,'business_event',null,null,null,'coverage.request.approved',1,def,jsonb_build_object('subject_type','coverage_request','subject_id',subject::text),'sch6-test1-event-v1',own,rev,'skip');
 EXECUTE 'RESET ROLE';
 IF (SELECT count(*) FROM public.ai_agent_task_triggers WHERE account_id=acct AND id IN(once_id,recurring_id,event_id) AND status='paused' AND approved_revision_id=rev AND approved_by=own)<>3
 OR NOT EXISTS(SELECT 1 FROM public.ai_agent_task_triggers WHERE id=once_id AND next_fire_at=initial_due AND schedule_kind='once')
 OR NOT EXISTS(SELECT 1 FROM public.ai_agent_task_triggers WHERE id=recurring_id AND next_fire_at=initial_due AND interval_minutes=60)
 OR NOT EXISTS(SELECT 1 FROM public.ai_agent_task_triggers WHERE id=event_id AND event_type='coverage.request.approved' AND filters->>'subject_id'=subject::text)
 THEN RAISE EXCEPTION 'SCH6_PAUSED_REVIEWED_POLICY_NOT_BOUND'; END IF;

 EXECUTE 'SET LOCAL ROLE service_role';
 p:=public.update_reviewed_agent_task_trigger_policy(acct,once_id,own,1,'once',changed_due,null,'skip');
 IF p->>'updated' IS DISTINCT FROM 'true' OR p->>'status' IS DISTINCT FROM 'paused' OR p->>'policy_version' IS DISTINCT FROM '2'
 THEN RAISE EXCEPTION 'SCH6_PAUSED_EDIT_FAILED'; END IF;
 p:=public.update_reviewed_agent_task_trigger_policy(acct,once_id,own,1,'once',changed_due+interval '1 hour',null,'skip');
 IF p->>'reason' IS DISTINCT FROM 'STALE_POLICY_VERSION' THEN RAISE EXCEPTION 'SCH6_STALE_EDIT_NOT_REJECTED'; END IF;
 EXECUTE 'RESET ROLE';
 IF NOT EXISTS(SELECT 1 FROM public.ai_agent_task_triggers WHERE id=once_id AND next_fire_at=changed_due AND status='paused' AND edited_by=own)
 THEN RAISE EXCEPTION 'SCH6_PAUSED_EDIT_NOT_RECORDED'; END IF;

 EXECUTE 'SET LOCAL ROLE service_role';
 p:=public.cancel_reviewed_agent_task_trigger(acct,once_id,own,2);
 IF p->>'cancelled' IS DISTINCT FROM 'true' OR p->>'existing_tasks_untouched' IS DISTINCT FROM 'true'
 THEN RAISE EXCEPTION 'SCH6_CANCEL_NOT_RECORDED'; END IF;
 p:=public.cancel_reviewed_agent_task_trigger(acct,once_id,own,2);
 IF p->>'already_cancelled' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'SCH6_CANCEL_REPLAY_NOT_IDEMPOTENT'; END IF;
 health:=public.inspect_agent_task_schedule_health(acct);
 IF health->>'enabledSchedules' IS DISTINCT FROM '0' OR health->>'backlog' IS DISTINCT FROM '0'
 THEN RAISE EXCEPTION 'SCH6_UNEXPECTED_SCHEDULER_ACTIVITY'; END IF;
 EXECUTE 'RESET ROLE';
 IF NOT EXISTS(SELECT 1 FROM public.ai_agent_task_triggers WHERE id=once_id AND status='cancelled' AND cancelled_by=own)
 OR EXISTS(SELECT 1 FROM public.ai_agent_task_trigger_firings)
 OR EXISTS(SELECT 1 FROM public.ai_agent_tasks)
 OR EXISTS(SELECT 1 FROM public.ai_agent_runs)
 OR EXISTS(SELECT 1 FROM public.ai_agent_task_outbound_messages)
 OR EXISTS(SELECT 1 FROM public.ai_runtime_policies WHERE task_worker_enabled OR outbound_task_delivery_enabled)
 THEN RAISE EXCEPTION 'SCH6_NO_SEND_INVARIANTS_FAILED'; END IF;
END $sch6$;
ROLLBACK;
BEGIN READ ONLY;
SELECT 'sch6_test1_paused_control_pass' AS verified_result, current_timestamp AS verified_utc,
 (SELECT count(*) FROM auth.users) AS users,
 (SELECT count(*) FROM public.ai_agent_task_triggers) AS rules,
 (SELECT count(*) FROM public.ai_agent_task_trigger_firings) AS firings,
 (SELECT count(*) FROM public.ai_agent_tasks) AS tasks,
 (SELECT count(*) FROM public.ai_agent_runs) AS runs,
 (SELECT count(*) FROM public.ai_agent_task_outbound_messages) AS outbound,
 (SELECT count(*) FROM public.ai_runtime_policies WHERE task_worker_enabled OR outbound_task_delivery_enabled) AS active_controls;
ROLLBACK;
