-- No-send candidate DDL test, disposable local CI only.
\set ON_ERROR_STOP on
BEGIN;
\ir ../../plans/sof-103/normal-test-policy-candidate.sql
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
ROLLBACK;
