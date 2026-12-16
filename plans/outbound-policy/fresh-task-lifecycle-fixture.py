"""Extend the rollback-only real SOF-115 fixture with one fresh task lifecycle."""
def fresh_task_lifecycle(sql: str, seeded_receipt: str, positive_dispatch: str) -> str:
    def replace_once(before, after):
        nonlocal sql
        count = sql.count(before)
        if count != 1:
            raise ValueError(f'expected one fresh-task fixture anchor, got {count}: {before[:100]}')
        sql = sql.replace(before, after, 1)

    replace_once(r"\set ON_ERROR_STOP on" + "\nBEGIN;", r"\set ON_ERROR_STOP on" + """
BEGIN;
CREATE TEMP TABLE synthetic_openwa_provider_receipts (
  task_id uuid PRIMARY KEY, reservation_id uuid NOT NULL UNIQUE, payload text NOT NULL
) ON COMMIT DROP;
GRANT SELECT, INSERT ON synthetic_openwa_provider_receipts TO service_role;""")
    prior_test_policy="'sof103-ci-w07-'||substr(a::text,1,8)"
    if sql.count(prior_test_policy)!=3:
        raise ValueError('expected policy publication and the two fixture acceptances')
    sql=sql.replace(prior_test_policy,"'openwa-internal-test-v3-bounded-task'")
    replace_once(" w07_result jsonb; result jsonb;", """ w07_result jsonb; result jsonb; reviewed jsonb; untouched_task uuid;""")
    replace_once(
        "INSERT INTO public.ai_agent_revisions(id,account_id,agent_id,revision_number,status,provider_connection_id,model)\n VALUES(rev,a,agent,1,'published',model_conn,'synthetic-model');",
        "INSERT INTO public.ai_agent_revisions(id,account_id,agent_id,revision_number,status,provider_connection_id,model,operational_mode)\n VALUES(rev,a,agent,1,'published',model_conn,'synthetic-model','outbound');",
    )
    begin = sql.index(' INSERT INTO public.ai_agent_tasks(id,account_id,task_type,')
    end = sql.index(' result:=public.record_agent_task_recipient_consent', begin)
    sql = sql[:begin] + """ SET LOCAL ROLE service_role;
 task:=public.create_ai_agent_task(a,'coverage.sourcing',2,agent,rev,'manual',NULL,
   'Fresh synthetic one-task acceptance','{}',
   jsonb_build_object('whatsappConnectionId',conn::text,'selectedContactIds',jsonb_build_array(c::text)),
   'whatsapp',1,1,'{}',NULL,'fresh-task-scenario-'||task::text,'fresh-correlation',actor);
 untouched_task:=public.create_ai_agent_task(a,'coverage.sourcing',2,agent,rev,'manual',NULL,
   'Independent queued control; do not touch','{}',
   jsonb_build_object('whatsappConnectionId',conn::text,'selectedContactIds',jsonb_build_array(c::text)),
   'whatsapp',1,1,'{}',NULL,'untouched-control-'||task::text,'untouched-correlation',actor);
 IF task IS NULL OR untouched_task IS NULL OR untouched_task=task OR
   NOT EXISTS(SELECT 1 FROM public.ai_agent_tasks t WHERE t.id=task AND t.account_id=a AND t.status='queued' AND t.started_at IS NULL)
   THEN RAISE EXCEPTION 'fresh queued task not created'; END IF;
 RESET ROLE;
""" + sql[end:]

    # Move prerequisite synthetic scope creation after real target materialization.
    scope_start = sql.index(' INSERT INTO wacrm_internal.agent_task_normal_test_scope(', begin)
    scope_end = sql.index(' -- The policy registry', scope_start)
    old_scope = sql[scope_start:scope_end]
    sql = sql[:scope_start] + sql[scope_end:]
    replace_once(""" RESET ROLE;
 IF public.preview_agent_task_normal_test_stage('preclaim',a,run,NULL,NULL,c,cv,conn,ch,m,fp)""", """ reviewed:=public.review_queued_agent_task_v1(a,actor,task,NULL);
 IF reviewed->>'scopeDigest' IS NULL THEN RAISE EXCEPTION 'fresh owner preview failed: %',reviewed; END IF;
 reviewed:=public.record_bounded_task_text_review_v1(a,actor,task,reviewed->>'scopeDigest',repeat('e',64),
    encode(sha256(convert_to('synthetic no-send fixture','UTF8')),'hex'),
    c,cv,conn,ch,m,fp,repeat('c',64),3);
 IF reviewed->>'recorded' IS DISTINCT FROM 'true' OR reviewed->>'sendAuthorized' IS DISTINCT FROM 'false'
    THEN RAISE EXCEPTION 'fresh exact-text receipt missing: %',reviewed; END IF;
 IF public.claim_exact_reviewed_task_text_v1(a,actor,untouched_task,repeat('e',64),
   encode(sha256(convert_to('synthetic no-send fixture','UTF8')),'hex'),'sof103-ci-worker')
    IS DISTINCT FROM 'current_review_required' THEN RAISE EXCEPTION 'unreviewed control was claimed'; END IF;
 IF public.claim_exact_reviewed_task_text_v1(a,actor,task,repeat('e',64),
   encode(sha256(convert_to('changed','UTF8')),'hex'),'sof103-ci-worker')
    IS DISTINCT FROM 'current_review_required' THEN RAISE EXCEPTION 'changed text claimed a task'; END IF;
 IF public.claim_exact_reviewed_task_text_v1(a,actor,task,repeat('e',64),
   encode(sha256(convert_to('synthetic no-send fixture','UTF8')),'hex'),'sof103-ci-worker')
    IS DISTINCT FROM 'claimed_exact_task' THEN RAISE EXCEPTION 'fresh task was not claimed by exact id'; END IF;
 IF public.claim_exact_reviewed_task_text_v1(a,actor,task,repeat('e',64),
   encode(sha256(convert_to('synthetic no-send fixture','UTF8')),'hex'),'sof103-ci-worker')
    IS DISTINCT FROM 'task_not_fresh' THEN RAISE EXCEPTION 'second exact claim was accepted'; END IF;
 RESET ROLE;
 INSERT INTO public.ai_agent_task_targets(id,account_id,task_id,contact_id,counterparty_role,status,conversation_id,attempt_count,idempotency_key)
 VALUES(target,a,task,c,'supplier','eligible',cv,0,'sof103-target-'||target::text);
 IF public.claim_next_agent_task_target(task,'sof103-ci-worker',120) IS DISTINCT FROM target THEN
   RAISE EXCEPTION 'sole target could not be claimed'; END IF;
 run:=public.create_claimed_agent_task_execution(task,target,'sof103-ci-worker');
 IF run IS NULL THEN RAISE EXCEPTION 'claimed run was not created'; END IF;
""" + old_scope + """ IF public.preview_agent_task_normal_test_stage('preclaim',a,run,NULL,NULL,c,cv,conn,ch,m,fp)""")

    # The encompassing rollback transaction gives SQL default now() the same
    # timestamp for all steps. Model the later reservation transaction's
    # creation clock explicitly in this disposable fixture only.
    replace_once(seeded_receipt, """  RESET ROLE;
  UPDATE public.ai_agent_task_outbound_messages o SET created_at=clock_timestamp()
    WHERE o.id=reservation AND o.account_id=a AND o.task_id=task;
  IF NOT FOUND THEN RAISE EXCEPTION 'no fresh reservation to hand off'; END IF;
  SET LOCAL ROLE service_role;
""")
    success_end = " THEN RAISE EXCEPTION 'normal dispatch fence failed'; END IF;"
    replace_once(positive_dispatch + success_end, positive_dispatch + success_end + """
 INSERT INTO pg_temp.synthetic_openwa_provider_receipts(task_id,reservation_id,payload)
   VALUES(task,reservation,'synthetic no-send fixture');
 IF (SELECT count(*) FROM pg_temp.synthetic_openwa_provider_receipts r WHERE r.task_id=task AND r.reservation_id=reservation
    AND r.payload='synthetic no-send fixture')<>1 THEN RAISE EXCEPTION 'one simulated provider receipt required'; END IF;
 IF NOT EXISTS (SELECT 1 FROM public.ai_agent_tasks t WHERE t.id=untouched_task AND t.account_id=a AND
      t.status='queued' AND t.started_at IS NULL AND t.claimed_by IS NULL AND t.attempt_count=0)
   THEN RAISE EXCEPTION 'unrelated task was touched'; END IF;
 IF EXISTS (SELECT 1 FROM public.ai_agent_task_outbound_messages o WHERE o.account_id=a AND o.task_id=untouched_task)
   THEN RAISE EXCEPTION 'unrelated task reached outbound'; END IF;
""")
    if 'public.claim_next_agent_task(' in sql:
        raise ValueError('global task claim must not be part of this fixture')
    return sql
