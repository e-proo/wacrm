-- Disposable PostgreSQL only, with canonical OpenWA receipt/ingress fixture.
\set ON_ERROR_STOP on
BEGIN;
\ir ../../plans/sof-115/ingress-evidence-candidate.sql
\ir ../../plans/sof-115/outreach-release-candidate.sql
\ir ../../plans/outbound-policy/automation-text-exact-attempt-candidate.sql
\ir ../../plans/outbound-policy/automation-verified-occurrence-park-candidate.sql
DO $test$
DECLARE u uuid:=gen_random_uuid(); a uuid; c uuid; p uuid; w uuid; sd timestamptz; cv timestamptz;
 r uuid:=gen_random_uuid(); tok uuid:=gen_random_uuid(); at_source timestamptz;
 n uuid; wire jsonb; v_parked_log_id uuid; event_key text:='synthetic-automation-park';
 native text:='false_15550000247@c.us_3EB0ABCE';
BEGIN
 INSERT INTO auth.users(id,email,raw_user_meta_data)
 VALUES(u,'park-'||u||'@example.test','{"full_name":"Synthetic automation park"}');
 SELECT account_id INTO STRICT a FROM public.profiles WHERE user_id=u;
 INSERT INTO public.contacts(user_id,account_id,phone,name)
 VALUES(u,a,'+15550000247','Synthetic') RETURNING id INTO p;
 INSERT INTO public.conversations(user_id,account_id,contact_id) VALUES(u,a,p) RETURNING id INTO c;
 INSERT INTO public.whatsapp_connections(account_id,provider,status,session_id,phone_identity)
 VALUES(a,'openwa','ready','synthetic-automation-park','15550000246') RETURNING id,updated_at INTO w,sd;
 INSERT INTO public.whatsapp_connection_credentials(account_id,connection_id,provider,base_url,api_key_encrypted,webhook_secret_encrypted,webhook_url)
 VALUES(a,w,'openwa','https://example.test','synthetic','synthetic','https://example.test/api/whatsapp/openwa/webhook')
 RETURNING updated_at INTO cv;
 PERFORM public.inbox_enroll_verified_openwa_namespace(a,u,w,'15550000246','synthetic-automation-park',NULL,sd,cv,
   clock_timestamp(),gen_random_uuid(),'whatsapp-web.js','0.32.1');
 INSERT INTO public.automations(id,account_id,user_id,name,trigger_type,is_active)
 VALUES(r,a,u,'Fixture automation park','new_message_received',true);
 INSERT INTO public.automation_steps(automation_id,step_type,step_config,position)
 VALUES(r,'send_message','{"text":"Only an approved occurrence can send"}',0);
 at_source:=clock_timestamp();
 INSERT INTO public.whatsapp_webhook_event_receipts(account_id,connection_id,provider,provider_event_id,received_at,processing_token,processing_started_at)
 VALUES(a,w,'openwa',event_key,clock_timestamp(),tok,clock_timestamp());
 wire:=public.inbox_commit_canonical_inbound_context(a,w,event_key,tok,c,'synthetic-automation-park',NULL,
    native,true,'text','Synthetic',NULL,'15550000247@c.us',at_source,NULL,'{"chatId":"15550000247@c.us","text":"synthetic"}',false,false);
 n:=(wire->>'messageId')::uuid;
 IF wire->>'state' IS DISTINCT FROM 'inserted' OR n IS NULL THEN RAISE EXCEPTION 'Fixture admission failed: %', wire; END IF;
 SET LOCAL ROLE service_role;
 IF public.park_reviewed_automation_openwa_occurrence_v1(a,r,n) IS NOT NULL
 THEN RAISE EXCEPTION 'Canonical message without captured provider occurrence was parked'; END IF;
 IF public.sof115_capture_verified_outreach_inbound(a,c,n,'openwa',w,native,at_source,event_key) IS NOT TRUE
 THEN RAISE EXCEPTION 'Verified OpenWA source capture failed'; END IF;
 IF public.park_reviewed_automation_openwa_occurrence_v1(gen_random_uuid(),r,n) IS NOT NULL
 OR public.park_reviewed_automation_openwa_occurrence_v1(a,r,gen_random_uuid()) IS NOT NULL
 THEN RAISE EXCEPTION 'Foreign or nonexistent source parked'; END IF;
 v_parked_log_id:=public.park_reviewed_automation_openwa_occurrence_v1(a,r,n);
 IF v_parked_log_id IS NULL OR public.park_reviewed_automation_openwa_occurrence_v1(a,r,n) IS DISTINCT FROM v_parked_log_id
 THEN RAISE EXCEPTION 'Exact source was not parked idempotently'; END IF;
 IF public.load_reviewed_automation_text_resume_v1(a,u,v_parked_log_id) IS NOT NULL
 THEN RAISE EXCEPTION 'Parking granted a send'; END IF;
 RESET ROLE;
 IF NOT EXISTS(SELECT 1 FROM public.automation_logs l WHERE l.id=v_parked_log_id AND l.created_at=at_source
     AND l.status='failed' AND l.steps_executed='[]'::jsonb AND l.error_message IS NULL)
 OR (SELECT count(*) FROM public.automation_logs WHERE automation_id=r)<>1
 OR NOT EXISTS(SELECT 1 FROM wacrm_internal.reviewed_automation_text_occurrences_v1 o
   WHERE o.log_id=v_parked_log_id AND o.source_message_id=n AND o.source_connection_id=w
    AND o.source_conversation_id=c AND o.original_work_at=at_source)
 OR EXISTS(SELECT 1 FROM wacrm_internal.reviewed_automation_text_grants_v1)
 OR EXISTS(SELECT 1 FROM wacrm_internal.reviewed_automation_text_attempts_v1)
 OR has_function_privilege('authenticated','public.park_reviewed_automation_openwa_occurrence_v1(uuid,uuid,uuid)','EXECUTE')
 THEN RAISE EXCEPTION 'Invalid park scope, grants or ACL'; END IF;
END $test$;
SET CONSTRAINTS ALL IMMEDIATE;
ROLLBACK;
