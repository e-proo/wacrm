-- Disposable runner only. All canonical fixtures and temporary function swaps roll back.
BEGIN;
SET LOCAL statement_timeout='120s';
SELECT set_config('wacrm.sof109_bench_extra', :'extra_threads', true);
CREATE TEMP TABLE sof109_bench_context(account_id uuid,actor_id uuid,channel_id uuid,tag_id uuid,extra_threads integer) ON COMMIT DROP;
CREATE TEMP TABLE sof109_bench_reference(operation text PRIMARY KEY,result jsonb NOT NULL) ON COMMIT DROP;
CREATE TEMP TABLE sof109_bench_samples(variant text,phase integer,operation text,elapsed_ms numeric,payload_bytes integer) ON COMMIT DROP;
DO $test$
DECLARE u uuid:='00000000-0000-4000-8000-000000002181';u2 uuid:='00000000-0000-4000-8000-000000002182';a uuid;a2 uuid;pri uuid;sec uuid;x uuid;ch uuid;ch2 uuid;ep uuid;d timestamptz;cv timestamptz;v jsonb;p uuid;c uuid;p2 uuid;c2 uuid;token uuid;mid uuid;t uuid;t2 uuid;raw uuid;anchor uuid;at timestamptz;arr jsonb;z jsonb;scope text;tg uuid;fg uuid; bench_contact uuid; bench_conversation uuid; bench_phone text; bench_key text; bench_session text; bench_instance text;
 extra integer:=current_setting('wacrm.sof109_bench_extra')::integer;
BEGIN
 IF extra NOT IN (40,400) THEN RAISE EXCEPTION 'SOF109 unsupported fixture scale'; END IF;
 INSERT INTO auth.users(id,email,raw_user_meta_data) VALUES(u,'inbox218@example.test','{"full_name":"Inbox 217"}'),(u2,'inbox218-foreign@example.test','{"full_name":"Foreign"}');
 SELECT account_id INTO STRICT a FROM public.profiles WHERE user_id=u;
 SELECT account_id INTO STRICT a2 FROM public.profiles WHERE user_id=u2;
 FOR i IN 1..3 LOOP
  INSERT INTO public.whatsapp_connections(account_id,provider,status,session_id,phone_identity,display_name,provider_metadata) VALUES(a,'openwa','ready','inbox218-'||i,CASE WHEN i<3 THEN '15550000191' ELSE '15550000192' END,'Session '||i,'{"secret":"never-return"}') RETURNING id,updated_at INTO x,d;
  INSERT INTO public.whatsapp_connection_credentials(account_id,connection_id,provider,base_url,api_key_encrypted) VALUES(a,x,'openwa','https://example.test','fixture') RETURNING updated_at INTO cv;
  v=public.inbox_enroll_verified_channel(a,u,x,'openwa',CASE WHEN i<3 THEN '15550000191' ELSE '15550000192' END,'inbox218-'||i,NULL,d,cv,clock_timestamp(),'fixture-'||i,i<>2);
  ep=(v->>'membership_id')::uuid;
  INSERT INTO public.inbox_native_namespace_proofs(account_id,provider,channel_id,connection_id,membership_id,namespace_key,evidence_ref) VALUES(a,'openwa',(v->>'channel_id')::uuid,x,ep,'fixture-shared','fixture');
  IF i=1 THEN pri=x;ch=(v->>'channel_id')::uuid;ELSIF i=2 THEN sec=x;ELSE ch2=(v->>'channel_id')::uuid;END IF;
 END LOOP;
 INSERT INTO public.contacts(user_id,account_id,phone,name) VALUES(u,a,'+15550000217','Fixture') RETURNING id INTO p;
 INSERT INTO public.conversations(user_id,account_id,contact_id,unread_count) VALUES(u,a,p,2) RETURNING id INTO c;
 INSERT INTO public.contacts(user_id,account_id,phone,name) VALUES(u2,a2,'+15550000218','Foreign') RETURNING id INTO p2;
 INSERT INTO public.conversations(user_id,account_id,contact_id) VALUES(u2,a2,p2) RETURNING id INTO c2;
 at=clock_timestamp();
 FOR i IN 1..3 LOOP
  token=gen_random_uuid();
  INSERT INTO public.whatsapp_webhook_event_receipts(account_id,connection_id,provider,provider_event_id,received_at,processing_token,processing_started_at) VALUES(a,CASE WHEN i=1 THEN pri WHEN i=2 THEN sec ELSE x END,'openwa','read218-'||i,clock_timestamp(),token,clock_timestamp());
  v=public.inbox_commit_canonical_inbound_context(a,CASE WHEN i=1 THEN pri WHEN i=2 THEN sec ELSE x END,'read218-'||i,token,c,'inbox218-'||i,NULL,'native218',true,'text','body',NULL,'15550000217@c.us',at,NULL,'{}',false,false);
  IF i<>2 AND v->>'state'<>'inserted' THEN RAISE EXCEPTION 'fixture %',v; END IF;
 END LOOP;
 SELECT id INTO STRICT t FROM public.inbox_threads WHERE account_id=a AND channel_id=ch AND conversation_id=c;
 SELECT id INTO STRICT t2 FROM public.inbox_threads WHERE account_id=a AND channel_id=ch2 AND conversation_id=c;
 INSERT INTO public.messages(conversation_id,sender_type,content_type,content_text,provider,connection_id,provider_message_id,created_at,media_url,reply_to_message_id)
 VALUES(c,'customer','text','unknown','openwa',pri,'unknown218',at,'https://evil.test/?token=secret',(SELECT last_message_id FROM public.inbox_threads WHERE id=t)) RETURNING id INTO raw;
 UPDATE public.contacts SET company='Fixture Company' WHERE id=p;
 UPDATE public.conversations SET assigned_agent_id=u WHERE id=c;
 INSERT INTO public.tags(user_id,account_id,name) VALUES(u,a,'SOF77') RETURNING id INTO tg;
 INSERT INTO public.tags(user_id,account_id,name) VALUES(u2,a2,'Other77') RETURNING id INTO fg;
 INSERT INTO public.contact_tags(contact_id,tag_id) VALUES(p,tg);

 -- Extend the already proven smoke fixture via the canonical inbound path.
 -- Bounded scale: 40 or 400 additional conversations x 2 messages, no provider I/O.
 SELECT session_id,instance_id INTO STRICT bench_session,bench_instance
 FROM public.whatsapp_connections WHERE id=pri AND account_id=a AND provider='openwa';
 FOR i IN 1..extra LOOP
  bench_phone:='1555001'||lpad(i::text,4,'0');
  INSERT INTO public.contacts(user_id,account_id,phone,name)
    VALUES(u,a,'+'||bench_phone,'SOF109 Synthetic Contact '||i) RETURNING id INTO bench_contact;
  INSERT INTO public.conversations(user_id,account_id,contact_id)
    VALUES(u,a,bench_contact) RETURNING id INTO bench_conversation;
  FOR j IN 1..2 LOOP
   bench_key:='sof109-bench-'||i||'-'||j;
   token:=gen_random_uuid();
   INSERT INTO public.whatsapp_webhook_event_receipts(account_id,connection_id,provider,provider_event_id,received_at,processing_token,processing_started_at)
     VALUES(a,pri,'openwa',bench_key,clock_timestamp(),token,clock_timestamp());
   v:=public.inbox_commit_canonical_inbound_context(a,pri,bench_key,token,bench_conversation,bench_session,bench_instance,bench_key,true,'text','Synthetic benchmark body',NULL,bench_phone||'@c.us',at+((i*2+j)*interval '0.1 second'),NULL,'{}',false,false);
   IF v->>'state' IS DISTINCT FROM 'inserted' THEN RAISE EXCEPTION 'SOF109 canonical benchmark fixture failed: %',v->>'state'; END IF;
  END LOOP;
 END LOOP;
 IF (SELECT count(*) FROM public.inbox_threads WHERE account_id=a)<>extra+2
    OR (SELECT count(*) FROM public.inbox_message_memberships WHERE account_id=a)<>2*extra+2
    OR (SELECT count(*) FROM public.messages m JOIN public.conversations cv ON cv.id=m.conversation_id WHERE cv.account_id=a)<>2*extra+3 THEN
   RAISE EXCEPTION 'SOF109 benchmark fixture cardinality mismatch';
 END IF;
 INSERT INTO pg_temp.sof109_bench_context VALUES(a,u,ch,tg,extra);
 RAISE NOTICE 'SOF109_RPC_FIXTURE threads=% associated_messages=% source_messages=% unknown_messages=1',extra+2,2*extra+2,2*extra+3;
END $test$;

-- Each sample calls the deployed RPC as service_role, including its actor check.
-- Compare full JSONB outputs and payload sizes, not just elapsed time.
CREATE FUNCTION pg_temp.sof109_measure_rpc(p_variant text,p_phase integer,p_iterations integer DEFAULT 14,p_warmups integer DEFAULT 2) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER AS $measure$
DECLARE ctx record; op text; result jsonb; expected jsonb; started timestamptz; elapsed numeric;
BEGIN
 IF p_iterations NOT BETWEEN 1 AND 14 OR p_warmups NOT BETWEEN 0 AND p_iterations-1 THEN RAISE EXCEPTION 'SOF109 invalid measurement bounds'; END IF;
 SELECT * INTO STRICT ctx FROM pg_temp.sof109_bench_context;
 FOREACH op IN ARRAY ARRAY['active_list','exact_filters','active_counts','unknown_list'] LOOP
  FOR i IN 1..p_iterations LOOP
   EXECUTE 'SET LOCAL ROLE service_role';
   started:=clock_timestamp();
   CASE op
    WHEN 'active_list' THEN
     result:=public.inbox_read_filtered_page(ctx.account_id,ctx.actor_id,'threads','active',NULL,NULL,NULL,false,'all',NULL,NULL,NULL,30,NULL,NULL);
    WHEN 'exact_filters' THEN
     result:=public.inbox_read_filtered_page(ctx.account_id,ctx.actor_id,'threads','active',ctx.channel_id,NULL,'body',true,'mine',ARRAY[ctx.tag_id]::uuid[],'Fixture Company',NULL,30,NULL,NULL);
    WHEN 'active_counts' THEN
     result:=public.inbox_read_filtered_page(ctx.account_id,ctx.actor_id,'counts','active',NULL,NULL,NULL,false,'all',NULL,NULL,NULL,30,NULL,NULL);
    ELSE
     result:=public.inbox_read_filtered_page(ctx.account_id,ctx.actor_id,'threads','unknown',NULL,NULL,NULL,false,'all',NULL,NULL,NULL,30,NULL,NULL);
   END CASE;
   elapsed:=extract(epoch FROM clock_timestamp()-started)*1000;
   EXECUTE 'RESET ROLE';
   IF result IS NULL OR result->>'read_only' IS DISTINCT FROM 'true' THEN
     RAISE EXCEPTION 'SOF109 null/invalid result %',op;
   END IF;
   IF (op='active_list' AND jsonb_array_length(result->'rows') IS DISTINCT FROM 31)
      OR (op IN ('exact_filters','unknown_list') AND jsonb_array_length(result->'rows') IS DISTINCT FROM 1)
      OR (op='active_counts' AND (result->'counts'->>'threads' IS DISTINCT FROM (ctx.extra_threads+2)::text
          OR result->'counts'->>'lane_messages' IS DISTINCT FROM (2*ctx.extra_threads+2)::text
          OR result->'counts'->>'source_messages' IS DISTINCT FROM (2*ctx.extra_threads+3)::text)) THEN
     RAISE EXCEPTION 'SOF109 unexpected bounded rows/counts: %',op;
   END IF;
   INSERT INTO pg_temp.sof109_bench_reference(operation,result) VALUES(op,result) ON CONFLICT DO NOTHING;
   SELECT r.result INTO STRICT expected FROM pg_temp.sof109_bench_reference r WHERE operation=op;
   IF result IS DISTINCT FROM expected THEN RAISE EXCEPTION 'SOF109 baseline/candidate JSON mismatch: % %',p_variant,op; END IF;
   -- Default: two warmups; diagnostic phases explicitly control sample counts.
   IF i>p_warmups THEN
     INSERT INTO pg_temp.sof109_bench_samples VALUES(p_variant,p_phase,op,elapsed,octet_length(result::text));
   END IF;
  END LOOP;
 END LOOP;
END
$measure$;
