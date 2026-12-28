-- Rollback-only synthetic exercise on a disposable database with the full
-- baseline and ingress-evidence-candidate.sql installed. No gateway calls.
BEGIN;
DO $test$
DECLARE
  u uuid:='00000000-0000-4000-8000-000000001151';
  foreign_u uuid:='00000000-0000-4000-8000-000000001152';
  a uuid; foreign_a uuid; meta uuid; ow uuid; p uuid; foreign_p uuid; c uuid;
  m uuid; legacy uuid; n uuid; tok uuid; d timestamptz; cv timestamptz;
  meta_at timestamptz; ow_at timestamptz; v jsonb;
  native text:='false_15550000247@c.us_3EB0ABCD';
BEGIN
  INSERT INTO auth.users(id,email,raw_user_meta_data)
  VALUES(u,'sof115-proof@example.test','{"full_name":"Synthetic inward proof"}'),
        (foreign_u,'sof115-proof-foreign@example.test','{"full_name":"Synthetic isolation"}');
  SELECT account_id INTO STRICT a FROM public.profiles WHERE user_id=u;
  SELECT account_id INTO STRICT foreign_a FROM public.profiles WHERE user_id=foreign_u;
  INSERT INTO public.contacts(user_id,account_id,phone,name)
    VALUES(u,a,'+15550000247','Synthetic') RETURNING id INTO p;
  INSERT INTO public.contacts(user_id,account_id,phone,name)
    VALUES(foreign_u,foreign_a,'+15550000248','Foreign') RETURNING id INTO foreign_p;
  INSERT INTO public.conversations(user_id,account_id,contact_id)
    VALUES(u,a,p) RETURNING id INTO c;

  INSERT INTO public.whatsapp_config(user_id,account_id,phone_number_id,access_token,status)
    VALUES(u,a,'15550000245','synthetic-meta-token','connected') RETURNING updated_at INTO cv;
  INSERT INTO public.whatsapp_connections(account_id,provider,status,provider_external_id)
    VALUES(a,'meta_cloud','connected','15550000245') RETURNING id,updated_at INTO meta,d;
  PERFORM public.inbox_enroll_verified_channel(a,u,meta,'meta_cloud','15550000245',NULL,NULL,d,cv,clock_timestamp(),'synthetic-sof115-meta',true);
  meta_at=clock_timestamp();
  INSERT INTO public.messages(conversation_id,sender_type,content_type,content_text,status,provider,connection_id,provider_message_id,created_at)
    VALUES(c,'customer','text','Synthetic','delivered','meta_cloud',meta,'meta-sof115-verified',meta_at) RETURNING id INTO m;
  INSERT INTO public.messages(conversation_id,sender_type,content_type,content_text,status,provider,connection_id,provider_message_id,created_at)
    VALUES(c,'customer','text','Synthetic','delivered','meta_cloud',meta,'meta-sof115-unsigned',meta_at) RETURNING id INTO legacy;

  EXECUTE 'SET LOCAL ROLE service_role';
  IF public.sof115_capture_verified_outreach_inbound(a,c,legacy,'meta_cloud',meta,'meta-sof115-unsigned',meta_at,NULL)
    THEN RAISE EXCEPTION 'unsigned source acquired proof'; END IF;
  IF public.inbox_record_meta_signed_ingress(a,meta,c,m,'meta-sof115-verified','15550000245','15550000247',meta_at) IS NOT TRUE
    THEN RAISE EXCEPTION 'Meta fixture admission failed'; END IF;
  -- Use separate statements: a SQL subquery in the same expression is
  -- not an ordered postcondition of a volatile writer in that expression.
  IF public.sof115_capture_verified_outreach_inbound(a,c,m,'meta_cloud',meta,'meta-sof115-verified',meta_at,NULL) IS NOT TRUE
    THEN RAISE EXCEPTION 'Meta initial proof capture failed'; END IF;
  IF public.sof115_capture_verified_outreach_inbound(a,c,m,'meta_cloud',meta,'meta-sof115-verified',meta_at,NULL) IS NOT TRUE
    THEN RAISE EXCEPTION 'Meta identical replay failed'; END IF;
  IF (SELECT count(*) FROM wacrm_internal.sof115_verified_outreach_inbound WHERE account_id=a)<>1
    THEN RAISE EXCEPTION 'Meta proof must remain single after capture and replay'; END IF;
  IF public.sof115_capture_verified_outreach_inbound(a,c,m,'meta_cloud',meta,'meta-sof115-verified',meta_at - interval '1 second',NULL)
     OR wacrm_internal.sof115_find_verified_inbound_after(a,p,meta_at) IS NOT NULL
     OR wacrm_internal.sof115_find_verified_inbound_after(a,p,meta_at + interval '1 second') IS NOT NULL
     OR wacrm_internal.sof115_find_verified_inbound_after(foreign_a,p,meta_at - interval '1 second') IS NOT NULL
     OR wacrm_internal.sof115_find_verified_inbound_after(a,foreign_p,meta_at - interval '1 second') IS NOT NULL
     OR wacrm_internal.sof115_find_verified_inbound_after(a,p,meta_at - interval '1 second') IS DISTINCT FROM m
    THEN RAISE EXCEPTION 'scope, false timestamp or strict cutoff'; END IF;
  EXECUTE 'RESET ROLE';

  INSERT INTO public.whatsapp_connections(account_id,provider,status,session_id,phone_identity)
    VALUES(a,'openwa','ready','sof115-verified-original','15550000246') RETURNING id,updated_at INTO ow,d;
  INSERT INTO public.whatsapp_connection_credentials(account_id,connection_id,provider,base_url,api_key_encrypted,webhook_secret_encrypted,webhook_url)
    VALUES(a,ow,'openwa','https://example.test','synthetic','synthetic','https://example.test/api/whatsapp/openwa/webhook')
    RETURNING updated_at INTO cv;
  PERFORM public.inbox_enroll_verified_openwa_namespace(a,u,ow,'15550000246','sof115-verified-original',NULL,d,cv,
    clock_timestamp(),gen_random_uuid(),'whatsapp-web.js','0.32.1');
  ow_at=clock_timestamp();
  tok=gen_random_uuid();
  INSERT INTO public.whatsapp_webhook_event_receipts(account_id,connection_id,provider,provider_event_id,received_at,processing_token,processing_started_at)
    VALUES(a,ow,'openwa','sof115-original-event',clock_timestamp(),tok,clock_timestamp());
  v=public.inbox_commit_canonical_inbound_context(a,ow,'sof115-original-event',tok,c,'sof115-verified-original',NULL,
    native,true,'text','Synthetic',NULL,'15550000247@c.us',ow_at,NULL,'{"chatId":"15550000247@c.us","text":"synthetic"}',false,false);
  n=(v->>'messageId')::uuid;
  IF v->>'state' IS DISTINCT FROM 'inserted' OR n IS NULL THEN RAISE EXCEPTION 'OpenWA fixture admission failed'; END IF;

  EXECUTE 'SET LOCAL ROLE service_role';
  IF public.sof115_capture_verified_outreach_inbound(a,c,n,'openwa',ow,native,ow_at,'wrong-event')
    THEN RAISE EXCEPTION 'wrong signed event acquired proof'; END IF;
  IF public.sof115_capture_verified_outreach_inbound(a,c,n,'openwa',ow,native,ow_at,'sof115-original-event') IS NOT TRUE
    THEN RAISE EXCEPTION 'OpenWA initial proof capture failed'; END IF;
  IF wacrm_internal.sof115_find_verified_inbound_after(a,p,meta_at) IS DISTINCT FROM n
    THEN RAISE EXCEPTION 'OpenWA proof lookup after capture failed'; END IF;
  EXECUTE 'RESET ROLE';
  IF has_function_privilege('authenticated','public.sof115_capture_verified_outreach_inbound(uuid,uuid,uuid,text,uuid,text,timestamptz,text)','EXECUTE')
     OR has_function_privilege('anon','public.sof115_capture_verified_outreach_inbound(uuid,uuid,uuid,text,uuid,text,timestamptz,text)','EXECUTE')
     OR has_table_privilege('authenticated','wacrm_internal.sof115_verified_outreach_inbound','SELECT')
     OR has_table_privilege('service_role','wacrm_internal.sof115_verified_outreach_inbound','UPDATE, DELETE')
    THEN RAISE EXCEPTION 'proof privilege escalation'; END IF;
END $test$;
SET CONSTRAINTS ALL IMMEDIATE;
ROLLBACK;
