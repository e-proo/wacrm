-- Disposable PostgreSQL only. Includes both candidates in the rolled-back transaction.
\set ON_ERROR_STOP on
BEGIN;
\ir ingress-evidence-candidate.sql
\ir outreach-release-candidate.sql
\ir task-origin-candidate.sql

DO $fixture$
DECLARE u uuid:='00000000-0000-4000-8000-000000001151';
        a uuid; p uuid; c uuid; meta uuid; d timestamptz; cv timestamptz;
        t timestamptz; before_cutoff timestamptz; after_cutoff timestamptz;
        m uuid; m2 uuid; ver uuid:=gen_random_uuid(); next_ver uuid:=gen_random_uuid();
        req uuid:=gen_random_uuid(); v jsonb; cutoff timestamptz;
BEGIN
  INSERT INTO auth.users(id,email,raw_user_meta_data) VALUES(u,'sof115-local@example.test','{"full_name":"SOF115"}');
  SELECT account_id INTO STRICT a FROM public.profiles WHERE user_id=u;
  INSERT INTO public.whatsapp_config(user_id,account_id,phone_number_id,access_token,status)
    VALUES(u,a,'15555550115','fixture-only','connected') RETURNING updated_at INTO cv;
  INSERT INTO public.whatsapp_connections(account_id,provider,status,provider_external_id)
    VALUES(a,'meta_cloud','connected','15555550115') RETURNING id,updated_at INTO meta,d;
  PERFORM public.inbox_enroll_verified_channel(a,u,meta,'meta_cloud','15555550115',NULL,NULL,d,cv,clock_timestamp(),'sof115-fixture',true);
  INSERT INTO public.contacts(user_id,account_id,phone,name) VALUES(u,a,'+15555550215','SOF115 local') RETURNING id INTO p;
  INSERT INTO public.conversations(user_id,account_id,contact_id,status,unread_count) VALUES(u,a,p,'pending',0) RETURNING id INTO c;

  EXECUTE 'SET LOCAL ROLE service_role';
  IF public.inspect_whatsapp_outreach_release_v1(a,u,p)->>'state' IS DISTINCT FROM 'not_suppressed' THEN RAISE EXCEPTION 'initial status'; END IF;
  before_cutoff:=clock_timestamp();
  PERFORM public.record_agent_outreach_suppression_v1(a,u,p,ver,'opted_out',NULL);
  IF public.inspect_whatsapp_outreach_release_v1(a,u,p)->>'state' IS DISTINCT FROM 'waiting' THEN RAISE EXCEPTION 'waiting expected'; END IF;
  IF public.release_whatsapp_outreach_v1(a,u,p,req,ver)->>'released' IS DISTINCT FROM 'false' THEN RAISE EXCEPTION 'release without evidence'; END IF;
  IF public.check_whatsapp_outreach_dispatch_v1(a,p,before_cutoff) THEN RAISE EXCEPTION 'active optout did not block'; END IF;
  EXECUTE 'RESET ROLE';
  -- Provider occurrence is assigned after the exact opt-out for this fixture.
  t:=clock_timestamp();
  INSERT INTO public.messages(conversation_id,sender_type,content_type,content_text,status,provider,connection_id,provider_message_id,created_at)
    VALUES(c,'customer','text','synthetic only','delivered','meta_cloud',meta,'sof115-meta-original-one',t) RETURNING id INTO m;
  EXECUTE 'SET LOCAL ROLE service_role';
  IF NOT public.inbox_record_meta_signed_ingress(a,meta,c,m,'sof115-meta-original-one','15555550115','15555550215',t)
    THEN RAISE EXCEPTION 'signed inbound membership missing'; END IF;
  IF NOT public.sof115_capture_verified_outreach_inbound(a,c,m,'meta_cloud',meta,'sof115-meta-original-one',t,NULL)
    THEN RAISE EXCEPTION 'signed inbound evidence missing'; END IF;
  IF public.inspect_whatsapp_outreach_release_v1(a,u,p) IS DISTINCT FROM jsonb_build_object('state','eligible','version',ver) THEN
    RAISE EXCEPTION 'expected eligible state'; END IF;
  v:=public.release_whatsapp_outreach_v1(a,u,p,req,ver);
  IF v IS DISTINCT FROM '{"released":true,"replayed":false}'::jsonb THEN RAISE EXCEPTION 'release missing: %',v; END IF;
  SELECT released_at INTO STRICT cutoff FROM wacrm_internal.sof115_release_receipts WHERE account_id=a AND request_id=req;
  after_cutoff:=clock_timestamp();
  IF public.check_whatsapp_outreach_dispatch_v1(a,p,before_cutoff)
     OR public.check_whatsapp_outreach_dispatch_v1(a,p,cutoff)
     OR public.check_whatsapp_outreach_dispatch_v1(a,p,after_cutoff)
     OR NOT EXISTS (SELECT 1 FROM public.ai_outreach_contact_controls WHERE account_id=a AND contact_id=p
       AND channel='whatsapp' AND state='opted_out' AND suppressed_until IS NULL)
     THEN RAISE EXCEPTION 'scoped release weakened shared suppression'; END IF;
  IF public.preview_sof115_agent_task_text_v1(a,gen_random_uuid()) IS DISTINCT FROM 'out_of_scope'
     THEN RAISE EXCEPTION 'preview accepted unknown reservation'; END IF;
  IF public.release_whatsapp_outreach_v1(a,u,p,req,ver) IS DISTINCT FROM '{"released":true,"replayed":true}'::jsonb
     OR (SELECT count(*) FROM wacrm_internal.sof115_release_receipts WHERE account_id=a AND contact_id=p)<>1
     THEN RAISE EXCEPTION 'idempotency failed'; END IF;

  -- A newer C opt-out invalidates the earlier proof; replay never clears it.
  PERFORM public.record_agent_outreach_suppression_v1(a,u,p,next_ver,'opted_out',NULL);
  IF public.inspect_whatsapp_outreach_release_v1(a,u,p)->>'state' IS DISTINCT FROM 'waiting'
     OR public.release_whatsapp_outreach_v1(a,u,p,gen_random_uuid(),ver)->>'released' IS DISTINCT FROM 'false'
     OR public.check_whatsapp_outreach_dispatch_v1(a,p,clock_timestamp()) THEN RAISE EXCEPTION 'newer denial not preserved'; END IF;
  PERFORM public.record_agent_outreach_suppression_v1(a,u,p,gen_random_uuid(),'blocked',NULL);
  EXECUTE 'RESET ROLE';
  t:=clock_timestamp();
  INSERT INTO public.messages(conversation_id,sender_type,content_type,content_text,status,provider,connection_id,provider_message_id,created_at)
    VALUES(c,'customer','text','synthetic only','delivered','meta_cloud',meta,'sof115-meta-original-two',t) RETURNING id INTO m2;
  EXECUTE 'SET LOCAL ROLE service_role';
  IF NOT public.inbox_record_meta_signed_ingress(a,meta,c,m2,'sof115-meta-original-two','15555550115','15555550215',t)
    THEN RAISE EXCEPTION 'second signed membership missing'; END IF;
  IF NOT public.sof115_capture_verified_outreach_inbound(a,c,m2,'meta_cloud',meta,'sof115-meta-original-two',t,NULL)
    THEN RAISE EXCEPTION 'second signed proof missing'; END IF;
  IF public.release_whatsapp_outreach_v1(a,u,p,gen_random_uuid(),next_ver)->>'released' IS DISTINCT FROM 'true'
     OR public.inspect_whatsapp_outreach_release_v1(a,u,p)->>'state' IS DISTINCT FROM 'admin_blocked'
     OR public.check_whatsapp_outreach_dispatch_v1(a,p,clock_timestamp()) THEN RAISE EXCEPTION 'admin block was not preserved'; END IF;
  BEGIN
    PERFORM public.inspect_whatsapp_outreach_release_v1(gen_random_uuid(),u,p);
    RAISE EXCEPTION 'foreign account observed';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  IF has_function_privilege('authenticated','public.release_whatsapp_outreach_v1(uuid,uuid,uuid,uuid,uuid)','EXECUTE')
     OR has_table_privilege('service_role','wacrm_internal.sof115_release_receipts','DELETE')
     OR has_table_privilege('authenticated','wacrm_internal.sof115_outreach_state','UPDATE') THEN
    RAISE EXCEPTION 'outreach ACL widened';
  END IF;
  EXECUTE 'RESET ROLE';
END $fixture$;
SET CONSTRAINTS ALL IMMEDIATE;
ROLLBACK;
