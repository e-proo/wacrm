-- SOF-103 candidate-only contract smoke. Disposable local CI DB only.
-- DDL and synthetic accounts roll back in one transaction; never hosted TEST.
\set ON_ERROR_STOP on
BEGIN;
\ir ../../plans/sof-103/recipient-consent-foundation.sql

DO $acl$
DECLARE t text:='wacrm_internal.agent_task_recipient_consent_events';
  f text:='public.record_agent_task_recipient_consent(uuid,uuid,uuid,uuid,uuid,uuid,text,uuid,bigint,bytea,timestamptz,timestamptz)';
BEGIN
  IF has_function_privilege('anon','public.inspect_agent_task_recipient_consent(uuid,uuid,uuid,uuid,uuid,bytea)','EXECUTE')
     OR has_function_privilege('authenticated','public.inspect_agent_task_recipient_consent(uuid,uuid,uuid,uuid,uuid,bytea)','EXECUTE')
     OR NOT has_function_privilege('service_role','public.inspect_agent_task_recipient_consent(uuid,uuid,uuid,uuid,uuid,bytea)','EXECUTE')
  THEN RAISE EXCEPTION 'SOF103 inspection ACL failed'; END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid=to_regclass(t))
     OR has_table_privilege('anon',t,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
     OR has_table_privilege('authenticated',t,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
     OR NOT has_table_privilege('service_role',t,'SELECT')
     OR NOT has_table_privilege('service_role',t,'INSERT')
     OR has_table_privilege('service_role',t,'UPDATE,DELETE,TRUNCATE')
     OR has_function_privilege('anon',f,'EXECUTE')
     OR has_function_privilege('authenticated',f,'EXECUTE')
     OR NOT has_function_privilege('service_role',f,'EXECUTE')
     OR (SELECT prosecdef FROM pg_proc WHERE oid=to_regprocedure(f))
  THEN RAISE EXCEPTION 'SOF103 evidence ACL failed'; END IF;
END $acl$;

DO $fixture$
DECLARE owner_a uuid:=gen_random_uuid(); owner_b uuid:=gen_random_uuid();
  viewer_a uuid:=gen_random_uuid(); a uuid; b uuid;
  contact_a uuid; contact_b uuid; conversation_a uuid;
  conn_a uuid; conn_b uuid; channel_a uuid; channel_b uuid;
  member_a uuid; member_b uuid; t timestamptz:=clock_timestamp();
BEGIN
  INSERT INTO auth.users(id,email,raw_user_meta_data) VALUES
    (owner_a,'sof103-a-'||owner_a||'@example.test','{"full_name":"SOF103 Owner A"}'),
    (owner_b,'sof103-b-'||owner_b||'@example.test','{"full_name":"SOF103 Owner B"}'),
    (viewer_a,'sof103-viewer-'||viewer_a||'@example.test','{"full_name":"SOF103 Viewer"}');
  SELECT account_id INTO STRICT a FROM public.profiles WHERE user_id=owner_a;
  SELECT account_id INTO STRICT b FROM public.profiles WHERE user_id=owner_b;
  UPDATE public.profiles SET account_id=a,account_role='viewer' WHERE user_id=viewer_a;
  INSERT INTO public.contacts(user_id,account_id,phone,name)
    VALUES(owner_a,a,'+12025550101','Fixture A') RETURNING id INTO contact_a;
  INSERT INTO public.contacts(user_id,account_id,phone,name)
    VALUES(owner_b,b,'+12025550102','Fixture B') RETURNING id INTO contact_b;
  INSERT INTO public.conversations(user_id,account_id,contact_id)
    VALUES(owner_a,a,contact_a) RETURNING id INTO conversation_a;
  INSERT INTO public.whatsapp_connections(account_id,provider,status,session_id,phone_identity)
    VALUES(a,'openwa','ready','sof103-ci-a','12025550111') RETURNING id INTO conn_a;
  INSERT INTO public.whatsapp_connections(account_id,provider,status,session_id,phone_identity)
    VALUES(b,'openwa','ready','sof103-ci-b','12025550112') RETURNING id INTO conn_b;
  INSERT INTO public.whatsapp_channels(account_id,provider,identity_key)
    VALUES(a,'openwa','e164:12025550111') RETURNING id INTO channel_a;
  INSERT INTO public.whatsapp_channels(account_id,provider,identity_key)
    VALUES(b,'openwa','e164:12025550112') RETURNING id INTO channel_b;
  INSERT INTO public.whatsapp_channel_memberships
    (account_id,provider,channel_id,connection_id,session_snapshot,evidence_kind,evidence_ref,verified_at,valid_from)
    VALUES(a,'openwa',channel_a,conn_a,'sof103-ci-a','authenticated_openwa_status','synthetic-ci',t,t)
    RETURNING id INTO member_a;
  INSERT INTO public.whatsapp_channel_memberships
    (account_id,provider,channel_id,connection_id,session_snapshot,evidence_kind,evidence_ref,verified_at,valid_from)
    VALUES(b,'openwa',channel_b,conn_b,'sof103-ci-b','authenticated_openwa_status','synthetic-ci',t,t)
    RETURNING id INTO member_b;
  PERFORM set_config('sof103.a',a::text,true);
  PERFORM set_config('sof103.b',b::text,true);
  PERFORM set_config('sof103.owner_a',owner_a::text,true);
  PERFORM set_config('sof103.viewer_a',viewer_a::text,true);
  PERFORM set_config('sof103.contact_a',contact_a::text,true);
  PERFORM set_config('sof103.contact_b',contact_b::text,true);
  PERFORM set_config('sof103.conversation_a',conversation_a::text,true);
  PERFORM set_config('sof103.conn_a',conn_a::text,true);
  PERFORM set_config('sof103.conn_b',conn_b::text,true);
  PERFORM set_config('sof103.channel_a',channel_a::text,true);
  PERFORM set_config('sof103.channel_b',channel_b::text,true);
  PERFORM set_config('sof103.member_a',member_a::text,true);
  PERFORM set_config('sof103.member_b',member_b::text,true);
END $fixture$;

SET LOCAL ROLE service_role;
DO $cases$
DECLARE
  a uuid:=current_setting('sof103.a')::uuid;
  c uuid:=current_setting('sof103.contact_a')::uuid;
  conn uuid:=current_setting('sof103.conn_a')::uuid;
  ch uuid:=current_setting('sof103.channel_a')::uuid;
  m uuid:=current_setting('sof103.member_a')::uuid;
  actor uuid:=current_setting('sof103.owner_a')::uuid;
  req uuid:=gen_random_uuid();
  t timestamptz:=clock_timestamp()-interval '1 minute';
  expiry timestamptz:=clock_timestamp()+interval '10 minutes';
  fp bytea:=decode(repeat('a',64),'hex');
  r jsonb; blocked boolean:=false;
BEGIN
  r:=public.record_agent_task_recipient_consent(a,c,conn,ch,m,current_setting('sof103.viewer_a')::uuid,'grant',gen_random_uuid(),0,fp,t,expiry);
  IF r->>'reason' IS DISTINCT FROM 'actor_forbidden' THEN RAISE EXCEPTION 'viewer grant accepted'; END IF;
  r:=public.record_agent_task_recipient_consent(a,current_setting('sof103.contact_b')::uuid,conn,ch,m,actor,'grant',gen_random_uuid(),0,fp,t,expiry);
  IF r->>'reason' IS DISTINCT FROM 'scope_mismatch' THEN RAISE EXCEPTION 'cross tenant contact accepted'; END IF;
  r:=public.record_agent_task_recipient_consent(a,c,current_setting('sof103.conn_b')::uuid,current_setting('sof103.channel_b')::uuid,current_setting('sof103.member_b')::uuid,actor,'grant',gen_random_uuid(),0,fp,t,expiry);
  IF r->>'reason' IS DISTINCT FROM 'scope_mismatch' THEN RAISE EXCEPTION 'cross tenant route accepted'; END IF;
  r:=public.record_agent_task_recipient_consent(a,c,conn,ch,m,actor,'grant',gen_random_uuid(),0,fp,t,t);
  IF r->>'reason' IS DISTINCT FROM 'consent_time_invalid' THEN RAISE EXCEPTION 'expired consent accepted'; END IF;
  r:=public.record_agent_task_recipient_consent(a,c,conn,ch,m,actor,'grant',gen_random_uuid(),0,fp,t,t+interval '25 hours');
  IF r->>'reason' IS DISTINCT FROM 'consent_time_invalid' THEN RAISE EXCEPTION 'unbounded evidence accepted'; END IF;
  r:=public.record_agent_task_recipient_consent(a,c,conn,ch,m,actor,'grant',gen_random_uuid(),2147483647,fp,t,expiry);
  IF r->>'reason' IS DISTINCT FROM 'invalid_request' THEN RAISE EXCEPTION 'invalid revision accepted'; END IF;
  IF public.inspect_agent_task_recipient_consent(a,c,conn,ch,m,fp) IS DISTINCT FROM 'recipient_consent_required'
  THEN RAISE EXCEPTION 'missing consent misclassified'; END IF;
  IF public.inspect_agent_task_recipient_consent(a,current_setting('sof103.contact_b')::uuid,conn,ch,m,fp) IS DISTINCT FROM 'recipient_identity_unverified'
  THEN RAISE EXCEPTION 'cross tenant inspection accepted'; END IF;
  r:=public.record_agent_task_recipient_consent(a,c,conn,ch,m,actor,'grant',req,0,fp,t,expiry);
  IF r->>'updated' IS DISTINCT FROM 'true' OR r->>'revision' IS DISTINCT FROM '1' THEN RAISE EXCEPTION 'grant failed: %',r; END IF;
  IF public.inspect_agent_task_recipient_consent(a,c,conn,ch,m,fp) IS DISTINCT FROM 'recipient_consent_evidence_current'
  THEN RAISE EXCEPTION 'current evidence misclassified'; END IF;
  IF public.inspect_agent_task_recipient_consent(a,c,conn,ch,m,decode(repeat('b',64),'hex')) IS DISTINCT FROM 'recipient_identity_unverified'
  THEN RAISE EXCEPTION 'mismatched fingerprint accepted'; END IF;
  r:=public.record_agent_task_recipient_consent(a,c,conn,ch,m,actor,'grant',req,0,fp,t,expiry);
  IF r->>'idempotent' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'grant retry not idempotent'; END IF;
  r:=public.record_agent_task_recipient_consent(a,c,conn,ch,m,actor,'grant',req,0,decode(repeat('b',64),'hex'),t,expiry);
  IF r->>'reason' IS DISTINCT FROM 'request_conflict' THEN RAISE EXCEPTION 'request identity conflict accepted'; END IF;
  -- Candidate evidence must not authorize legacy first touch by itself.
  IF public.openwa_agent_phone_call_authorized(a,conn,c,current_setting('sof103.conversation_a')::uuid) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'candidate evidence changed legacy send permission'; END IF;
  r:=public.record_agent_task_recipient_consent(a,c,conn,ch,m,actor,'revoke',gen_random_uuid(),0,NULL,NULL,NULL);
  IF r->>'reason' IS DISTINCT FROM 'revision_conflict' THEN RAISE EXCEPTION 'stale revoke accepted'; END IF;
  r:=public.record_agent_task_recipient_consent(a,c,conn,ch,m,actor,'revoke',gen_random_uuid(),1,NULL,NULL,NULL);
  IF r->>'updated' IS DISTINCT FROM 'true' OR r->>'revision' IS DISTINCT FROM '2' THEN RAISE EXCEPTION 'revocation failed'; END IF;
  IF public.inspect_agent_task_recipient_consent(a,c,conn,ch,m,fp) IS DISTINCT FROM 'recipient_consent_revoked'
  THEN RAISE EXCEPTION 'revoked evidence misclassified'; END IF;
  r:=public.record_agent_task_recipient_consent(a,c,conn,ch,m,actor,'grant',req,0,fp,t,expiry);
  IF r->>'idempotent' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'old grant retry changed result'; END IF;
  IF (SELECT action FROM wacrm_internal.agent_task_recipient_consent_events
      WHERE account_id=a AND membership_id=m ORDER BY revision DESC LIMIT 1) IS DISTINCT FROM 'revoke'
     OR (SELECT count(*) FROM wacrm_internal.agent_task_recipient_consent_events WHERE account_id=a)<>2
  THEN RAISE EXCEPTION 'revocation overwritten or duplicate event'; END IF;
  BEGIN
    UPDATE wacrm_internal.agent_task_recipient_consent_events SET action='grant' WHERE account_id=a;
  EXCEPTION WHEN insufficient_privilege THEN blocked:=true; END;
  IF NOT blocked THEN RAISE EXCEPTION 'audit mutation allowed'; END IF;
END $cases$;

RESET ROLE;
UPDATE public.whatsapp_channel_memberships
  SET valid_until=clock_timestamp(),is_primary=false
  WHERE id=current_setting('sof103.member_a')::uuid;
SET LOCAL ROLE service_role;
DO $stale$
DECLARE r jsonb;
BEGIN
  r:=public.record_agent_task_recipient_consent(
    current_setting('sof103.a')::uuid,current_setting('sof103.contact_a')::uuid,
    current_setting('sof103.conn_a')::uuid,current_setting('sof103.channel_a')::uuid,
    current_setting('sof103.member_a')::uuid,current_setting('sof103.owner_a')::uuid,
    'grant',gen_random_uuid(),2,decode(repeat('a',64),'hex'),clock_timestamp()-interval '1 minute',clock_timestamp()+interval '10 minutes');
  IF r->>'reason' IS DISTINCT FROM 'route_not_current' THEN RAISE EXCEPTION 'stale membership accepted'; END IF;
  IF public.inspect_agent_task_recipient_consent(
    current_setting('sof103.a')::uuid,current_setting('sof103.contact_a')::uuid,
    current_setting('sof103.conn_a')::uuid,current_setting('sof103.channel_a')::uuid,
    current_setting('sof103.member_a')::uuid,decode(repeat('a',64),'hex')) IS DISTINCT FROM 'recipient_identity_unverified'
  THEN RAISE EXCEPTION 'stale route inspection accepted'; END IF;
END $stale$;
RESET ROLE;
SET LOCAL ROLE authenticated;
DO $browser$
DECLARE blocked boolean:=false;
BEGIN
  BEGIN
    PERFORM * FROM wacrm_internal.agent_task_recipient_consent_events;
  EXCEPTION WHEN insufficient_privilege THEN blocked:=true; END;
  IF NOT blocked THEN RAISE EXCEPTION 'browser evidence access'; END IF;
END $browser$;
RESET ROLE;
ROLLBACK;
