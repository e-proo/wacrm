-- Disposable runner only, after SOF-114A/B/C candidates. All fixtures rolled back.
\set ON_ERROR_STOP on
BEGIN;
DO $fixture$
DECLARE
  a uuid; b uuid;
  ca uuid:=gen_random_uuid(); cb uuid:=gen_random_uuid();
BEGIN
  SELECT account_id INTO STRICT a FROM public.profiles WHERE user_id='00000000-0000-4000-8000-000000001141';
  SELECT account_id INTO STRICT b FROM public.profiles WHERE user_id='00000000-0000-4000-8000-000000001142';
  INSERT INTO public.contacts(id,user_id,account_id,phone,name) VALUES
    (ca,'00000000-0000-4000-8000-000000001141',a,'+967700000141','CI suppression A'),
    (cb,'00000000-0000-4000-8000-000000001142',b,'+967700000142','CI suppression B');
  PERFORM set_config('sof114c.a',a::text,true);
  PERFORM set_config('sof114c.b',b::text,true);
  PERFORM set_config('sof114c.ca',ca::text,true);
  PERFORM set_config('sof114c.cb',cb::text,true);
END
$fixture$;
DO $acl$
DECLARE r text; p text; c record;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    FOREACH p IN ARRAY ARRAY['INSERT','UPDATE','DELETE','TRUNCATE'] LOOP
      IF has_table_privilege(r,'public.ai_outreach_contact_controls',p) THEN RAISE EXCEPTION 'Browser suppression write'; END IF;
    END LOOP;
    FOR c IN SELECT attname FROM pg_attribute WHERE attrelid='public.ai_outreach_contact_controls'::regclass AND attnum>0 AND NOT attisdropped LOOP
      IF has_column_privilege(r,'public.ai_outreach_contact_controls',c.attname,'INSERT') OR has_column_privilege(r,'public.ai_outreach_contact_controls',c.attname,'UPDATE') THEN RAISE EXCEPTION 'Browser suppression column write'; END IF;
    END LOOP;
    IF has_function_privilege(r,'public.record_agent_outreach_suppression_v1(uuid,uuid,uuid,uuid,text,timestamptz)','EXECUTE') OR
       has_table_privilege(r,'wacrm_internal.outreach_suppression_receipts','SELECT') THEN RAISE EXCEPTION 'Receipt/RPC exposed'; END IF;
  END LOOP;
  IF has_table_privilege('service_role','wacrm_internal.outreach_suppression_receipts','UPDATE') OR
     has_table_privilege('service_role','wacrm_internal.outreach_suppression_receipts','DELETE') OR
     has_table_privilege('service_role','wacrm_internal.outreach_suppression_receipts','TRUNCATE') THEN RAISE EXCEPTION 'Receipt not append-only'; END IF;
END
$acl$;
SET LOCAL ROLE service_role;
DO $test$
DECLARE
  a uuid:=current_setting('sof114c.a')::uuid; b uuid:=current_setting('sof114c.b')::uuid;
  ca uuid:=current_setting('sof114c.ca')::uuid; cb uuid:=current_setting('sof114c.cb')::uuid;
  actor uuid:='00000000-0000-4000-8000-000000001141'; actor_b uuid:='00000000-0000-4000-8000-000000001142';
  viewer uuid:='00000000-0000-4000-8000-000000001145';
  req uuid:=gen_random_uuid(); deadline timestamptz:=now()+interval '2 days'; receipt jsonb;
BEGIN
  receipt:=public.record_agent_outreach_suppression_v1(a,actor,ca,req,'blocked',deadline);
  IF receipt->>'recorded' IS DISTINCT FROM 'true' OR receipt->>'replayed' IS DISTINCT FROM 'false' THEN RAISE EXCEPTION 'Initial receipt invalid'; END IF;
  receipt:=public.record_agent_outreach_suppression_v1(a,actor,ca,req,'blocked',deadline);
  IF receipt->>'replayed' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Replay missing'; END IF;
  BEGIN
    PERFORM public.record_agent_outreach_suppression_v1(a,actor,ca,req,'opted_out',NULL);
    RAISE EXCEPTION 'Conflicting replay accepted';
  EXCEPTION WHEN invalid_parameter_value THEN IF SQLERRM<>'suppression_request_conflict' THEN RAISE; END IF; END;
  PERFORM public.record_agent_outreach_suppression_v1(a,actor,ca,gen_random_uuid(),'blocked',now()+interval '1 day');
  IF NOT EXISTS(SELECT 1 FROM public.ai_outreach_contact_controls WHERE account_id=a AND contact_id=ca AND suppressed_until=deadline) THEN RAISE EXCEPTION 'Shortened block'; END IF;
  PERFORM public.record_agent_outreach_suppression_v1(a,actor,ca,gen_random_uuid(),'opted_out',NULL);
  PERFORM public.record_agent_outreach_suppression_v1(a,actor,ca,gen_random_uuid(),'blocked',deadline);
  IF NOT EXISTS(SELECT 1 FROM public.ai_outreach_contact_controls WHERE account_id=a AND contact_id=ca AND state='opted_out' AND suppressed_until IS NULL) THEN RAISE EXCEPTION 'Opt-out weakened'; END IF;
  IF (SELECT count(*) FROM wacrm_internal.outreach_suppression_receipts WHERE account_id=a AND contact_id=ca)<>4 THEN RAISE EXCEPTION 'Duplicate or missing receipts'; END IF;
  PERFORM public.record_agent_outreach_suppression_v1(b,actor_b,cb,gen_random_uuid(),'blocked',NULL);
  BEGIN
    PERFORM public.record_agent_outreach_suppression_v1(a,actor,cb,gen_random_uuid(),'opted_out',NULL);
    RAISE EXCEPTION 'Cross-tenant contact accepted';
  EXCEPTION WHEN insufficient_privilege THEN IF SQLERRM<>'forbidden' THEN RAISE; END IF; END;
  BEGIN
    PERFORM public.record_agent_outreach_suppression_v1(b,actor,cb,gen_random_uuid(),'opted_out',NULL);
    RAISE EXCEPTION 'Cross-tenant actor accepted';
  EXCEPTION WHEN insufficient_privilege THEN IF SQLERRM<>'forbidden' THEN RAISE; END IF; END;
  BEGIN
    PERFORM public.record_agent_outreach_suppression_v1(a,viewer,ca,gen_random_uuid(),'opted_out',NULL);
    RAISE EXCEPTION 'Viewer accepted';
  EXCEPTION WHEN insufficient_privilege THEN IF SQLERRM<>'forbidden' THEN RAISE; END IF; END;
  BEGIN
    PERFORM public.record_agent_outreach_suppression_v1(a,actor,ca,gen_random_uuid(),'blocked',now()-interval '1 second');
    RAISE EXCEPTION 'Expired block accepted';
  EXCEPTION WHEN invalid_parameter_value THEN IF SQLERRM<>'invalid_suppression_expiry' THEN RAISE; END IF; END;
END
$test$;
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000001141',true);
DO $browser$
DECLARE a uuid:=current_setting('sof114c.a')::uuid; ca uuid:=current_setting('sof114c.ca')::uuid;
BEGIN
  IF (SELECT count(*) FROM public.ai_outreach_contact_controls WHERE account_id=a AND contact_id=ca)<>1 THEN RAISE EXCEPTION 'Own restriction not readable'; END IF;
  IF EXISTS(SELECT 1 FROM public.ai_outreach_contact_controls WHERE account_id=current_setting('sof114c.b')::uuid) THEN RAISE EXCEPTION 'Foreign restriction visible'; END IF;
  BEGIN
    DELETE FROM public.ai_outreach_contact_controls WHERE account_id=a AND contact_id=ca;
    RAISE EXCEPTION 'Direct release accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    UPDATE public.ai_outreach_contact_controls SET suppressed_until=now() WHERE account_id=a AND contact_id=ca;
    RAISE EXCEPTION 'Direct expiry accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    INSERT INTO public.ai_outreach_contact_controls(account_id,contact_id,channel,state) VALUES(a,ca,'whatsapp','blocked');
    RAISE EXCEPTION 'Direct insert accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM public.record_agent_outreach_suppression_v1(a,'00000000-0000-4000-8000-000000001141',ca,gen_random_uuid(),'blocked',NULL);
    RAISE EXCEPTION 'Browser RPC accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END
$browser$;
RESET ROLE;
ROLLBACK;
