-- PostgreSQL disposable loopback only; no provider, all rows and DDL roll back.
\set ON_ERROR_STOP on
BEGIN;
\ir ../../plans/sof-115/ingress-evidence-candidate.sql
\ir ../../plans/sof-115/outreach-release-candidate.sql
\ir ../../plans/outbound-policy/automation-text-exact-attempt-candidate.sql
\ir sof103-recipient-consent-fixture.sql
DO $test$
DECLARE
 a uuid := current_setting('sof103.a')::uuid;
 b uuid := current_setting('sof103.b')::uuid;
 owner_id uuid := current_setting('sof103.owner_a')::uuid;
 contact_id uuid := current_setting('sof103.contact_a')::uuid;
 conversation_id uuid := current_setting('sof103.conversation_a')::uuid;
 connection_id uuid := current_setting('sof103.conn_a')::uuid;
 consent_id uuid := gen_random_uuid();
 grant_id uuid := gen_random_uuid();
 rule_id uuid := gen_random_uuid();
 step_id uuid := gen_random_uuid();
 log_id uuid := gen_random_uuid();
 new_log uuid := gen_random_uuid();
 occurrence_id uuid := gen_random_uuid();
 event_id uuid := gen_random_uuid();
 policy_version text := 'openwa-internal-test-v4-all-path-review';
 policy_digest text := repeat('e',64);
 wire_text text := E'نص تجريبي "اقتباس"\nالسطر الثاني';
 payload_digest text := '7a7537ae093668b782ce8b7faa2e319450714bbff1d8135f785d5621e26f8942';
 native text := '12025550101@c.us';
 attempt_key text := 'automation:'||log_id::text||':'||step_id::text;
 now_at timestamptz := clock_timestamp();
 preview jsonb;
 local_message_id uuid := gen_random_uuid();
BEGIN
 IF EXISTS (SELECT 1 FROM public.whatsapp_openwa_policy_versions WHERE is_current) THEN
  RAISE EXCEPTION 'Fixture requires disposable database with no current policy';
 END IF;
 IF has_function_privilege('anon','public.inspect_reviewed_automation_outbound_attempt_v1(uuid,uuid,uuid,uuid,uuid,text,text)','EXECUTE')
 OR has_function_privilege('authenticated','public.begin_reviewed_automation_outbound_attempt_v1(text,uuid,uuid,uuid,text,text,text,text)','EXECUTE')
 OR NOT has_function_privilege('service_role','public.begin_reviewed_automation_outbound_attempt_v1(text,uuid,uuid,uuid,text,text,text,text)','EXECUTE')
 OR has_function_privilege('authenticated','public.load_reviewed_automation_text_resume_v1(uuid,uuid,uuid)','EXECUTE')
 OR has_function_privilege('authenticated','public.finish_reviewed_automation_text_resume_v1(uuid,uuid,uuid,uuid,uuid)','EXECUTE')
 OR has_table_privilege('service_role','wacrm_internal.reviewed_automation_text_occurrences_v1','INSERT')
 OR has_table_privilege('service_role','wacrm_internal.reviewed_automation_text_grants_v1','INSERT') THEN
  RAISE EXCEPTION 'Unsafe approval or occurrence ACL';
 END IF;
 UPDATE public.whatsapp_connections w SET instance_id='automation-ci-instance' WHERE w.id=connection_id;
 INSERT INTO public.whatsapp_openwa_policy_versions(version,digest,approved_at,approval_ref,is_current)
 VALUES(policy_version,policy_digest,now_at,'automation-disposable-fixture',true);
 INSERT INTO public.whatsapp_openwa_consent_audit(id,account_id,actor_id,request_id,action,policy_version,policy_digest,prior_revision,revision,recorded_at)
 VALUES(event_id,a,owner_id,gen_random_uuid(),'accept',policy_version,policy_digest,0,1,now_at);
 INSERT INTO public.whatsapp_openwa_consent_state(account_id,status,policy_version,policy_digest,accepted_event_id,revision,updated_by)
 VALUES(a,'accepted',policy_version,policy_digest,event_id,1,owner_id);
 INSERT INTO public.whatsapp_openwa_activation_state(account_id,connection_id,status,consent_event_id,revision,updated_by)
 VALUES(a,connection_id,'enabled',event_id,1,owner_id);
 INSERT INTO public.whatsapp_openwa_activation_audit(account_id,connection_id,actor_id,request_id,previous_status,new_status,consent_event_id,prior_revision,revision,recorded_at)
 VALUES(a,connection_id,owner_id,gen_random_uuid(),'disabled','enabled',event_id,0,1,now_at);

 INSERT INTO public.automations(id,account_id,user_id,name,trigger_type,is_active)
 VALUES(rule_id,a,owner_id,'Synthetic automation exact occurrence','manual',true);
 INSERT INTO public.automation_steps(id,automation_id,step_type,step_config,position)
 VALUES(step_id,rule_id,'send_message',jsonb_build_object('text',wire_text),0);
 INSERT INTO public.automation_logs(id,account_id,automation_id,user_id,contact_id,trigger_event,status,created_at)
 VALUES(log_id,a,rule_id,owner_id,contact_id,'manual','failed',now_at),
       (new_log,a,rule_id,owner_id,contact_id,'manual','failed',now_at);
 INSERT INTO wacrm_internal.reviewed_automation_text_occurrences_v1(id,account_id,rule_id,step_id,log_id,contact_id,source_event_id,source_kind,original_work_at)
 VALUES(occurrence_id,a,rule_id,step_id,log_id,contact_id,gen_random_uuid(),'owner_test_exact_occurrence',now_at);
 INSERT INTO wacrm_internal.reviewed_automation_text_consents_v1(id,account_id,contact_id,connection_id,e164,purpose,evidence_ref,verified_at,expires_at)
 VALUES(consent_id,a,contact_id,connection_id,'+12025550101','automation_text_once',gen_random_uuid(),now_at,now_at+interval '5 min');
 INSERT INTO wacrm_internal.reviewed_automation_text_grants_v1(id,account_id,owner_id,occurrence_id,rule_step_digest,contact_id,
 conversation_id,connection_id,session_snapshot,instance_snapshot,consent_id,attempt_key,e164,policy_digest,payload_digest,approved_at,expires_at)
 SELECT grant_id,a,owner_id,occurrence_id,wacrm_internal.reviewed_automation_text_rule_digest_v1(r,s),
   contact_id,conversation_id,connection_id,'sof103-ci-a','automation-ci-instance',consent_id,
   attempt_key,'+12025550101',policy_digest,payload_digest,now_at,now_at+interval '5 min'
 FROM public.automations r JOIN public.automation_steps s ON s.automation_id=r.id
 WHERE r.id=rule_id AND s.id=step_id;

 SET LOCAL ROLE service_role;
 preview:=public.inspect_reviewed_automation_outbound_attempt_v1(a,rule_id,step_id,log_id,contact_id,attempt_key,payload_digest);
 IF preview->>'approvalId' IS DISTINCT FROM grant_id::text OR preview->>'conversationId' IS DISTINCT FROM conversation_id::text
 OR preview->>'connectionId' IS DISTINCT FROM connection_id::text THEN RAISE EXCEPTION 'Incorrect automation preview: %',preview; END IF;
 IF public.inspect_reviewed_automation_outbound_attempt_v1(b,rule_id,step_id,log_id,contact_id,attempt_key,payload_digest) IS NOT NULL
 OR public.inspect_reviewed_automation_outbound_attempt_v1(a,rule_id,step_id,new_log,contact_id,
    'automation:'||new_log::text||':'||step_id::text,payload_digest) IS NOT NULL
 OR public.inspect_reviewed_automation_outbound_attempt_v1(a,rule_id,step_id,log_id,contact_id,attempt_key,repeat('a',64)) IS NOT NULL
 OR public.begin_reviewed_automation_outbound_attempt_v1('automation',grant_id,a,connection_id,'openwa',native,attempt_key,payload_digest)
 THEN RAISE EXCEPTION 'New log, foreign scope, mutated payload, or absent reservation passed'; END IF;
 preview:=public.load_reviewed_automation_text_resume_v1(a,owner_id,log_id);
 IF preview->>'approvalId' IS DISTINCT FROM grant_id::text OR preview->>'stepId' IS DISTINCT FROM step_id::text
 OR preview->>'text' IS DISTINCT FROM wire_text OR preview->>'payloadDigest' IS DISTINCT FROM payload_digest
 OR public.load_reviewed_automation_text_resume_v1(b,owner_id,log_id) IS NOT NULL
 OR public.load_reviewed_automation_text_resume_v1(a,gen_random_uuid(),log_id) IS NOT NULL
 OR public.load_reviewed_automation_text_resume_v1(a,owner_id,new_log) IS NOT NULL
 OR public.finish_reviewed_automation_text_resume_v1(a,owner_id,log_id,grant_id,local_message_id)
 THEN RAISE EXCEPTION 'Incorrect or unbounded original log resume'; END IF;
 RESET ROLE;
 INSERT INTO public.messages(id,conversation_id,sender_type,content_type,content_text,provider,connection_id,status,
   outbound_idempotency_key,engine_idempotency_key)
 VALUES(local_message_id,conversation_id,'bot','text',wire_text,'openwa',connection_id,'sending',attempt_key,attempt_key);

 -- A pending approval cannot silently permit edits or a newly inserted sibling.
 BEGIN
   UPDATE public.automation_steps s SET step_config=jsonb_build_object('text','changed') WHERE s.id=step_id;
   SET LOCAL ROLE service_role;
   IF public.begin_reviewed_automation_outbound_attempt_v1('automation',grant_id,a,connection_id,'openwa',native,attempt_key,payload_digest)
      THEN RAISE EXCEPTION 'Edited step permitted'; END IF;
   RAISE SQLSTATE 'WAT01';
 EXCEPTION WHEN SQLSTATE 'WAT01' THEN NULL; END;
 BEGIN
   UPDATE public.automations r SET trigger_config='{"changed":true}' WHERE r.id=rule_id;
   SET LOCAL ROLE service_role;
   IF public.begin_reviewed_automation_outbound_attempt_v1('automation',grant_id,a,connection_id,'openwa',native,attempt_key,payload_digest)
      THEN RAISE EXCEPTION 'Edited rule permitted'; END IF;
   RAISE SQLSTATE 'WAT01';
 EXCEPTION WHEN SQLSTATE 'WAT01' THEN NULL; END;
 BEGIN
   INSERT INTO public.automation_steps(automation_id,step_type,step_config,position) VALUES(rule_id,'send_message','{"text":"new sibling"}',1);
   SET LOCAL ROLE service_role;
   IF public.begin_reviewed_automation_outbound_attempt_v1('automation',grant_id,a,connection_id,'openwa',native,attempt_key,payload_digest)
      THEN RAISE EXCEPTION 'Changed step topology permitted'; END IF;
   RAISE SQLSTATE 'WAT01';
 EXCEPTION WHEN SQLSTATE 'WAT01' THEN NULL; END;
 BEGIN
   UPDATE wacrm_internal.reviewed_automation_text_consents_v1 c SET revoked_at=clock_timestamp() WHERE c.id=consent_id;
   SET LOCAL ROLE service_role;
   IF public.begin_reviewed_automation_outbound_attempt_v1('automation',grant_id,a,connection_id,'openwa',native,attempt_key,payload_digest)
      THEN RAISE EXCEPTION 'Revoked consent allowed'; END IF;
   RAISE SQLSTATE 'WAT01';
 EXCEPTION WHEN SQLSTATE 'WAT01' THEN NULL; END;
 BEGIN
   INSERT INTO public.ai_outreach_contact_controls(account_id,contact_id,channel,state) VALUES(a,contact_id,'whatsapp','blocked');
   SET LOCAL ROLE service_role;
   IF public.begin_reviewed_automation_outbound_attempt_v1('automation',grant_id,a,connection_id,'openwa',native,attempt_key,payload_digest)
      THEN RAISE EXCEPTION 'Suppressed contact allowed'; END IF;
   RAISE SQLSTATE 'WAT01';
 EXCEPTION WHEN SQLSTATE 'WAT01' THEN NULL; END;
 SET LOCAL ROLE service_role;
 IF public.begin_reviewed_automation_outbound_attempt_v1('api',grant_id,a,connection_id,'openwa',native,attempt_key,payload_digest)
 OR public.begin_reviewed_automation_outbound_attempt_v1('automation',grant_id,a,connection_id,'openwa','12025550102@c.us',attempt_key,payload_digest)
 THEN RAISE EXCEPTION 'Cross-path or recipient accepted'; END IF;
 IF public.begin_reviewed_automation_outbound_attempt_v1('automation',grant_id,a,connection_id,'openwa',native,attempt_key,payload_digest)
 IS DISTINCT FROM true THEN RAISE EXCEPTION 'Exact original automation occurrence refused'; END IF;
 IF public.begin_reviewed_automation_outbound_attempt_v1('automation',grant_id,a,connection_id,'openwa',native,attempt_key,payload_digest)
 OR public.inspect_reviewed_automation_outbound_attempt_v1(a,rule_id,step_id,log_id,contact_id,attempt_key,payload_digest) IS NOT NULL
 THEN RAISE EXCEPTION 'Exact automation authorization replayed'; END IF;
 IF public.load_reviewed_automation_text_resume_v1(a,owner_id,log_id) IS NOT NULL
 OR public.finish_reviewed_automation_text_resume_v1(a,owner_id,log_id,grant_id,local_message_id)
 THEN RAISE EXCEPTION 'Consumed authority replayed or finalized without provider receipt'; END IF;
 RESET ROLE;
 UPDATE public.messages m SET status='sent',provider_message_id='synthetic-receipt' WHERE m.id=local_message_id;
 SET LOCAL ROLE service_role;
 IF public.finish_reviewed_automation_text_resume_v1(a,gen_random_uuid(),log_id,grant_id,local_message_id)
 OR public.finish_reviewed_automation_text_resume_v1(a,owner_id,new_log,grant_id,local_message_id)
 OR public.finish_reviewed_automation_text_resume_v1(a,owner_id,log_id,grant_id,local_message_id) IS DISTINCT FROM true
 THEN RAISE EXCEPTION 'Receipt did not finalize just the original log'; END IF;
 IF public.finish_reviewed_automation_text_resume_v1(a,owner_id,log_id,grant_id,local_message_id)
 THEN RAISE EXCEPTION 'Original log finalized twice'; END IF;
 RESET ROLE;
 IF NOT EXISTS(SELECT 1 FROM public.automation_logs l WHERE l.id=log_id AND l.status='success')
 OR NOT EXISTS(SELECT 1 FROM public.automation_logs l WHERE l.id=new_log AND l.status='failed')
 THEN RAISE EXCEPTION 'Wrong automation run finalized'; END IF;
 IF (SELECT count(*) FROM wacrm_internal.reviewed_automation_text_attempts_v1)<>1 THEN
  RAISE EXCEPTION 'Expected exactly one disposable automation attempt';
 END IF;
END $test$;
ROLLBACK;
