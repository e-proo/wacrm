-- Disposable CI only, on existing SOF-103 synthetic race fixture, rollback.
\set ON_ERROR_STOP on
BEGIN;
SELECT set_config('sof113.account',:'account',true),
       set_config('sof113.owner',:'owner',true),
       set_config('sof113.contact',:'contact',true),
       set_config('sof113.connection',:'connection',true),
       set_config('sof113.channel',:'channel',true),
       set_config('sof113.membership',:'membership',true),
       set_config('sof113.conversation',:'conversation',true),
       set_config('sof113.run',:'run',true),
       set_config('sof113.reservation',:'reservation',true);
DO $catalog$
DECLARE x record;
BEGIN
  FOR x IN SELECT * FROM (VALUES
    ('wacrm_internal.agent_task_recipient_consent_events','agent_task_recipient_consent_events_actor_id_fkey','a'),
    ('wacrm_internal.agent_task_recipient_consent_events','agent_task_recipient_consent_events_account_id_fkey','a'),
    ('wacrm_internal.agent_task_normal_test_scope','agent_task_normal_test_scope_approved_by_fkey','a'),
    ('public.whatsapp_openwa_consent_audit','whatsapp_openwa_consent_audit_account_id_fkey','c'),
    ('public.whatsapp_openwa_consent_audit','whatsapp_openwa_consent_audit_actor_id_fkey','a'),
    ('public.whatsapp_openwa_activation_audit','whatsapp_openwa_activation_audit_account_id_fkey','c'),
    ('public.ai_outreach_contact_controls','ai_outreach_contact_controls_account_contact_fk','c'),
    ('public.ai_outreach_contact_controls','ai_outreach_contact_controls_created_by_fkey','n'),
    ('public.ai_agent_task_worker_control_events','ai_agent_task_worker_control_events_changed_by_fkey','n')
  ) AS v(tbl,con,action) LOOP
    IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid=x.tbl::regclass AND conname=x.con AND contype='f' AND confdeltype::text=x.action) THEN
      RAISE EXCEPTION 'Unexpected lifecycle FK: %',x.con;
    END IF;
  END LOOP;
  FOR x IN SELECT * FROM (VALUES ('wacrm_internal.agent_task_recipient_consent_events'),
    ('wacrm_internal.outreach_suppression_receipts'),('public.whatsapp_openwa_consent_audit'),
    ('public.whatsapp_openwa_activation_audit')) AS v(tbl) LOOP
    IF has_table_privilege('authenticated',x.tbl,'SELECT') OR
       has_table_privilege('authenticated',x.tbl,'INSERT') OR
       has_table_privilege('service_role',x.tbl,'UPDATE') OR
       has_table_privilege('service_role',x.tbl,'DELETE') OR
       has_table_privilege('service_role',x.tbl,'TRUNCATE') THEN RAISE EXCEPTION 'Audit ACL weakened: %',x.tbl; END IF;
  END LOOP;
END $catalog$;
-- Privileged fixture creates a historically recorded, now expired latest grant.
-- This is not a production writer; older current grant must NOT be selected.
INSERT INTO wacrm_internal.agent_task_recipient_consent_events
  (account_id,contact_id,connection_id,channel_id,membership_id,actor_id,request_id,revision,
   action,source,identity_fingerprint,fingerprint_key_version,attested_at,expires_at,recorded_at)
SELECT account_id,contact_id,connection_id,channel_id,membership_id,actor_id,gen_random_uuid(),revision+1,
  'grant','phone_call',identity_fingerprint,1,clock_timestamp()-interval '2 hours',
  clock_timestamp()-interval '1 second',clock_timestamp()-interval '1 hour'
FROM wacrm_internal.agent_task_recipient_consent_events
WHERE account_id=current_setting('sof113.account')::uuid AND contact_id=current_setting('sof113.contact')::uuid
ORDER BY revision DESC LIMIT 1;
SET LOCAL ROLE service_role;
DO $test$
DECLARE a uuid:=current_setting('sof113.account')::uuid;
 c uuid:=current_setting('sof113.contact')::uuid; conn uuid:=current_setting('sof113.connection')::uuid;
 ch uuid:=current_setting('sof113.channel')::uuid; m uuid:=current_setting('sof113.membership')::uuid;
 actor uuid:=current_setting('sof113.owner')::uuid; f bytea:=decode(repeat('a',64),'hex');
 rev bigint; result jsonb;
BEGIN
  IF public.inspect_agent_task_recipient_consent(a,c,conn,ch,m,f) IS DISTINCT FROM 'recipient_consent_expired' THEN
    RAISE EXCEPTION 'Expired latest grant fell back or was accepted';
  END IF;
  rev:=(public.agent_task_recipient_consent_status(a,c,conn,ch,m,f)->>'revision')::bigint;
  result:=public.record_agent_task_recipient_consent(a,c,conn,ch,m,actor,'revoke',gen_random_uuid(),rev,NULL,NULL,NULL);
  IF result->>'updated' IS DISTINCT FROM 'true' OR public.inspect_agent_task_recipient_consent(a,c,conn,ch,m,f) IS DISTINCT FROM 'recipient_consent_revoked' THEN
    RAISE EXCEPTION 'Revocation did not remain latest: %',result;
  END IF;
  result:=public.record_agent_task_recipient_consent(a,c,conn,ch,m,actor,'grant',gen_random_uuid(),rev+1,f,clock_timestamp()-interval '1 minute',clock_timestamp()+interval '10 minutes');
  IF result->>'updated' IS DISTINCT FROM 'true' OR public.inspect_agent_task_recipient_consent(a,c,conn,ch,m,f) IS DISTINCT FROM 'recipient_consent_evidence_current' THEN
    RAISE EXCEPTION 'New explicit evidence failed: %',result;
  END IF;
  PERFORM public.record_agent_outreach_suppression_v1(a,actor,c,gen_random_uuid(),'opted_out',NULL);
  IF public.begin_normal_test_agent_task_dispatch_v1(a,current_setting('sof113.run')::uuid,current_setting('sof113.reservation')::uuid,'sof103-w07-worker',c,current_setting('sof113.conversation')::uuid,conn,ch,m,f) IS DISTINCT FROM 'suppressed' THEN
    RAISE EXCEPTION 'New grant overrode opt-out';
  END IF;
  BEGIN
    DELETE FROM wacrm_internal.agent_task_recipient_consent_events WHERE account_id=a;
    RAISE EXCEPTION 'Service direct evidence delete accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $test$;
RESET ROLE;
-- Isolate a new synthetic admin from their personal account before recording
-- an event, so account-owner RESTRICT cannot mask the evidence actor FK.
DO $actor$
DECLARE a uuid:=current_setting('sof113.account')::uuid;
 actor uuid:=gen_random_uuid(); personal uuid;
BEGIN
  INSERT INTO auth.users(id,email,raw_user_meta_data) VALUES(actor,'sof113-'||actor||'@example.test','{"full_name":"Synthetic lifecycle actor"}');
  SELECT account_id INTO STRICT personal FROM public.profiles WHERE user_id=actor;
  UPDATE public.profiles SET account_id=a,account_role='admin' WHERE user_id=actor;
  DELETE FROM public.accounts WHERE id=personal AND owner_user_id=actor;
  IF EXISTS(SELECT 1 FROM public.accounts WHERE owner_user_id=actor) THEN RAISE EXCEPTION 'Fixture actor still owns account'; END IF;
  PERFORM set_config('sof113.actor',actor::text,true);
END $actor$;
SET LOCAL ROLE service_role;
DO $actor$
DECLARE a uuid:=current_setting('sof113.account')::uuid; c uuid:=current_setting('sof113.contact')::uuid;
 conn uuid:=current_setting('sof113.connection')::uuid; ch uuid:=current_setting('sof113.channel')::uuid;
 m uuid:=current_setting('sof113.membership')::uuid; actor uuid:=current_setting('sof113.actor')::uuid;
 f bytea:=decode(repeat('a',64),'hex'); rev bigint; result jsonb;
BEGIN
  rev:=(public.agent_task_recipient_consent_status(a,c,conn,ch,m,f)->>'revision')::bigint;
  result:=public.record_agent_task_recipient_consent(a,c,conn,ch,m,actor,'revoke',gen_random_uuid(),rev,NULL,NULL,NULL);
  IF result->>'updated' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Actor fixture evidence rejected: %',result; END IF;
END $actor$;
RESET ROLE;
DO $actor$
DECLARE actor uuid:=current_setting('sof113.actor')::uuid; con text;
BEGIN
  BEGIN
    DELETE FROM auth.users WHERE id=actor;
    RAISE EXCEPTION 'Referenced actor deleted';
  EXCEPTION WHEN foreign_key_violation THEN
    GET STACKED DIAGNOSTICS con=CONSTRAINT_NAME;
    IF con IS DISTINCT FROM 'agent_task_recipient_consent_events_actor_id_fkey' THEN RAISE; END IF;
  END;
  UPDATE public.profiles SET account_role='viewer' WHERE user_id=actor;
END $actor$;
SET LOCAL ROLE service_role;
DO $actor$
DECLARE a uuid:=current_setting('sof113.account')::uuid; c uuid:=current_setting('sof113.contact')::uuid;
 conn uuid:=current_setting('sof113.connection')::uuid; ch uuid:=current_setting('sof113.channel')::uuid;
 m uuid:=current_setting('sof113.membership')::uuid; actor uuid:=current_setting('sof113.actor')::uuid;
 f bytea:=decode(repeat('a',64),'hex'); rev bigint; result jsonb;
BEGIN
  rev:=(public.agent_task_recipient_consent_status(a,c,conn,ch,m,f)->>'revision')::bigint;
  result:=public.record_agent_task_recipient_consent(a,c,conn,ch,m,actor,'grant',gen_random_uuid(),rev,f,clock_timestamp()-interval '1 minute',clock_timestamp()+interval '10 minutes');
  IF result->>'reason' IS DISTINCT FROM 'actor_forbidden' THEN RAISE EXCEPTION 'Removed role accepted: %',result; END IF;
  IF public.inspect_agent_task_recipient_consent(a,c,conn,ch,m,f) IS DISTINCT FROM 'recipient_consent_revoked' THEN RAISE EXCEPTION 'Historical revocation lost'; END IF;
END $actor$;
RESET ROLE;
ROLLBACK;
\echo 'PASS SOF113 current expiry/revocation/opt-out, audit ACL and actor FK lifecycle'
