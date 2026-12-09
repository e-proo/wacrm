-- SOF-103 contract smoke against CLI-generated migration on disposable local CI DB.
-- Synthetic accounts roll back in one transaction; never hosted TEST.
\set ON_ERROR_STOP on
BEGIN;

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

\ir sof103-recipient-consent-fixture.sql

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
  -- An expired latest grant must not fall back to an older grant or revoke.
  -- Synthetic historical fixture avoids sleeping or depending on runner speed.
  INSERT INTO wacrm_internal.agent_task_recipient_consent_events
    (account_id,contact_id,connection_id,channel_id,membership_id,actor_id,request_id,
     revision,action,source,identity_fingerprint,fingerprint_key_version,attested_at,expires_at,recorded_at)
  VALUES (a,c,conn,ch,m,actor,gen_random_uuid(),3,'grant','phone_call',fp,1,
    clock_timestamp()-interval '3 hours',clock_timestamp()-interval '1 hour',
    clock_timestamp()-interval '2 hours');
  IF public.inspect_agent_task_recipient_consent(a,c,conn,ch,m,fp) IS DISTINCT FROM 'recipient_consent_expired'
  THEN RAISE EXCEPTION 'expired latest evidence misclassified'; END IF;
  IF public.openwa_agent_phone_call_authorized(a,conn,c,current_setting('sof103.conversation_a')::uuid) IS DISTINCT FROM false
  THEN RAISE EXCEPTION 'expired evidence changed legacy authorization'; END IF;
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
    'grant',gen_random_uuid(),3,decode(repeat('a',64),'hex'),clock_timestamp()-interval '1 minute',clock_timestamp()+interval '10 minutes');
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
