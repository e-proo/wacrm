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
  INSERT INTO public.ai_agent_scope_controls(
    account_id,scope_type,scope_key,is_enabled,
    daily_run_limit,daily_target_limit,daily_message_limit,created_by
  ) VALUES(a,'channel','whatsapp',true,1000,1000,1000,owner_a)
  ON CONFLICT(account_id,scope_type,scope_key) DO UPDATE SET
    is_enabled=true,daily_run_limit=1000,daily_target_limit=1000,
    daily_message_limit=1000,updated_at=clock_timestamp();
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
