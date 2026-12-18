 -- Inline, synthetic-only subsection of the rollback SOF-115 smoke.
 DECLARE occ uuid:=gen_random_uuid(); sch uuid:=gen_random_uuid();
   sch_task uuid:=gen_random_uuid(); due timestamptz:=clock_timestamp()-interval '1 minute';
   digest text;
 BEGIN
   INSERT INTO public.ai_agent_task_triggers
     (id,account_id,task_type,task_type_version,agent_id,trigger_kind,status,schedule_kind,next_fire_at,
      config,filters,idempotency_key,created_by,approved_by,approved_revision_id)
   VALUES(sch,a,'coverage.sourcing',2,agent,'schedule','enabled','once',due,
     '{}','{}','reviewed-schedule-'||sch::text,actor,actor,rev);
   INSERT INTO public.ai_agent_tasks
     (id,account_id,task_type,task_type_version,agent_id,agent_revision_id,trigger_type,trigger_ref,status,
      objective,task_context,target_policy,channel,max_targets,max_attempts_per_target,budget_policy,idempotency_key,correlation_id,created_by)
   VALUES(sch_task,a,'coverage.sourcing',2,agent,rev,'scheduled','schedule:'||sch::text||':fixture-due-1','queued',
     'Synthetic schedule proof','{}','{}','whatsapp',1,1,'{}','reviewed-schedule-task-'||sch_task::text,'synthetic-schedule',actor);
   INSERT INTO public.ai_agent_task_trigger_firings
     (id,account_id,trigger_id,source_kind,source_key,scheduled_for,status,task_id)
   VALUES(occ,a,sch,'schedule','fixture-due-1',due,'completed',sch_task);
   digest:=wacrm_internal.reviewed_task_occurrence_digest_v1(a,sch_task,'scheduled',occ);
   IF digest IS NULL OR digest !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'exact scheduled occurrence missing'; END IF;
   IF wacrm_internal.reviewed_task_occurrence_digest_v1(a,sch_task,'scheduled',gen_random_uuid()) IS NOT NULL
      OR wacrm_internal.reviewed_task_occurrence_digest_v1(a,sch_task,'agent',NULL) IS NOT NULL
      OR wacrm_internal.reviewed_task_occurrence_digest_v1(a,task,'scheduled',occ) IS NOT NULL
      OR wacrm_internal.reviewed_task_occurrence_digest_v1(a,task,'agent',NULL) IS NULL
    THEN RAISE EXCEPTION 'manual and scheduled origins were not separated'; END IF;
   UPDATE public.ai_agent_task_triggers s SET status='paused' WHERE s.id=sch;
   IF wacrm_internal.reviewed_task_occurrence_digest_v1(a,sch_task,'scheduled',occ) IS NOT NULL
    THEN RAISE EXCEPTION 'paused schedule kept reviewed authority'; END IF;
   UPDATE public.ai_agent_task_triggers s SET status='enabled',policy_version=2 WHERE s.id=sch;
   IF wacrm_internal.reviewed_task_occurrence_digest_v1(a,sch_task,'scheduled',occ) IS NOT NULL
    THEN RAISE EXCEPTION 'an occurrence silently changed to the new schedule revision'; END IF;
   RAISE NOTICE 'Exact schedule occurrence, pause and revision fence: PASS, no provider';
 END;
