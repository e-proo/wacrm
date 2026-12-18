-- Runs against the replayed migration; fixture writes roll back. No outbound or worker calls.
\set ON_ERROR_STOP on
BEGIN;
\ir sof103-recipient-consent-fixture.sql
DO $fixture$
DECLARE
 a uuid:=current_setting('sof103.a')::uuid;
 actor uuid:=current_setting('sof103.owner_a')::uuid;
 c uuid:=current_setting('sof103.contact_a')::uuid;
 conn uuid:=current_setting('sof103.conn_a')::uuid;
 model_conn uuid:=gen_random_uuid(); agent uuid:=gen_random_uuid(); rev uuid:=gen_random_uuid(); task uuid:=gen_random_uuid();
 v_digest text; decision jsonb;
 f text:='public.review_queued_agent_task_v1(uuid,uuid,uuid,text)';
BEGIN
 IF has_function_privilege('anon',f,'EXECUTE') OR has_function_privilege('authenticated',f,'EXECUTE')
    OR NOT has_function_privilege('service_role',f,'EXECUTE') THEN RAISE EXCEPTION 'review ACL incorrect'; END IF;
 INSERT INTO public.ai_provider_connections(id,account_id,name,preset_id,protocol,api_root,encrypted_api_key,connection_fingerprint,status)
 VALUES(model_conn,a,'SOF103 synthetic model','sof103-ci','openai','https://example.test/v1','synthetic-ci-key','sof103-ci-'||model_conn::text,'verified');
 INSERT INTO public.ai_agents(id,account_id,slug,name,purpose,status)
 VALUES(agent,a,'sof103-'||substr(agent::text,1,8),'SOF103 synthetic agent','custom','active');
 INSERT INTO public.ai_agent_revisions(id,account_id,agent_id,revision_number,status,provider_connection_id,model)
 VALUES(rev,a,agent,1,'published',model_conn,'synthetic-model');
 UPDATE public.ai_agents SET published_revision_id=rev WHERE id=agent;
 INSERT INTO public.ai_agent_tasks(id,account_id,task_type,task_type_version,agent_id,agent_revision_id,trigger_type,status,
  objective,task_context,target_policy,channel,max_targets,max_attempts_per_target,budget_policy,idempotency_key,correlation_id,created_by)
 VALUES(task,a,'coverage.sourcing',2,agent,rev,'manual','queued','Synthetic SOF103 fixture','{}',
  jsonb_build_object('whatsappConnectionId',conn::text,'selectedContactId',c::text),
  'whatsapp',1,1,'{}','sof103-task-'||task::text,'sof103-correlation-'||task::text,actor);

 SET LOCAL ROLE service_role;
 decision:=public.review_queued_agent_task_v1(a,current_setting('sof103.viewer_a')::uuid,task,NULL);
 IF decision->>'code' IS DISTINCT FROM 'owner_required' THEN RAISE EXCEPTION 'non-owner accepted'; END IF;
 decision:=public.review_queued_agent_task_v1(a,actor,gen_random_uuid(),NULL);
 IF decision->>'code' IS DISTINCT FROM 'task_not_found' THEN RAISE EXCEPTION 'unknown task accepted'; END IF;
 v_digest:=public.review_queued_agent_task_v1(a,actor,task,NULL)->>'scopeDigest';
 IF v_digest IS NULL THEN RAISE EXCEPTION 'review not available'; END IF;
 decision:=public.review_queued_agent_task_v1(a,actor,task,v_digest);
 IF decision->>'recorded' IS DISTINCT FROM 'true' OR decision->>'sendAuthorized' IS DISTINCT FROM 'false'
    OR decision IS DISTINCT FROM public.review_queued_agent_task_v1(a,actor,task,v_digest)
    THEN RAISE EXCEPTION 'review did not remain single and non-authorizing'; END IF;
 RESET ROLE;
 IF (SELECT count(*) FROM wacrm_internal.queued_task_owner_reviews_v1 WHERE task_id=task)<>1
    OR (SELECT status FROM public.ai_agent_tasks WHERE id=task) IS DISTINCT FROM 'queued'
    OR EXISTS(SELECT 1 FROM public.ai_agent_runs WHERE task_id=task)
    OR EXISTS(SELECT 1 FROM public.ai_agent_task_outbound_messages WHERE task_id=task)
    THEN RAISE EXCEPTION 'review touched execution'; END IF;
 UPDATE public.ai_agent_tasks SET objective='Changed after preview' WHERE id=task;
 SET LOCAL ROLE service_role;
 IF public.review_queued_agent_task_v1(a,actor,task,v_digest)->>'code' IS DISTINCT FROM 'review_changed'
    THEN RAISE EXCEPTION 'stale review accepted'; END IF;
 RESET ROLE;
 UPDATE public.ai_agent_tasks SET target_policy=jsonb_build_object(
   'whatsappConnectionId',conn::text,'selectedContactIds',jsonb_build_array(c::text)) WHERE id=task;
 SET LOCAL ROLE service_role;
 IF public.review_queued_agent_task_v1(a,actor,task,NULL)->>'scopeDigest' IS NULL
   THEN RAISE EXCEPTION 'one-contact array not reviewable'; END IF;
 RESET ROLE;
 UPDATE public.ai_agent_tasks SET target_policy=target_policy ||
   jsonb_build_object('selectedContactId',c::text) WHERE id=task;
 SET LOCAL ROLE service_role;
 IF public.review_queued_agent_task_v1(a,actor,task,NULL)->>'code' IS DISTINCT FROM 'task_not_bounded'
   THEN RAISE EXCEPTION 'ambiguous target format accepted'; END IF;
 RESET ROLE;
 UPDATE public.ai_agent_tasks SET target_policy=(target_policy - 'selectedContactId') ||
   jsonb_build_object('selectedContactIds',jsonb_build_array(c::text, gen_random_uuid()::text)) WHERE id=task;
 SET LOCAL ROLE service_role;
 IF public.review_queued_agent_task_v1(a,actor,task,NULL)->>'code' IS DISTINCT FROM 'task_not_bounded'
   THEN RAISE EXCEPTION 'multiple contacts accepted'; END IF;
 RESET ROLE;
END $fixture$;
ROLLBACK;
