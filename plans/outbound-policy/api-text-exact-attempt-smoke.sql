\set ON_ERROR_STOP on
BEGIN;
\ir ../sof-115/ingress-evidence-candidate.sql
\ir ../sof-115/outreach-release-candidate.sql
\ir api-text-exact-attempt-candidate.sql
\ir ../../supabase/ci/sof103-recipient-consent-fixture.sql

DO $test$
<<fixture>>
DECLARE
 a uuid:=current_setting('sof103.a')::uuid;
 b uuid:=current_setting('sof103.b')::uuid;
 actor uuid:=current_setting('sof103.owner_a')::uuid;
 c uuid:=current_setting('sof103.contact_a')::uuid;
 cv uuid:=current_setting('sof103.conversation_a')::uuid;
 conn uuid:=current_setting('sof103.conn_a')::uuid;
 key_id uuid:=gen_random_uuid();
 grant_id uuid;
 approved jsonb;
 viewer uuid:=current_setting('sof103.viewer_a')::uuid;
 consent_id uuid:=gen_random_uuid();
 work_time timestamptz:=clock_timestamp();
 payload text:=E'Fixture عربي "نص"\nline 2';
 payload_digest text;
 attempt_key text:='api:'||key_id::text||':synthetic';
 policy_version constant text:='openwa-internal-test-v4-all-path-review';
 policy_digest constant text:=repeat('d',64);
BEGIN
 payload_digest:=encode(sha256(convert_to(
   '["wacrm-reviewed-outbound-content-v1",null,{"kind":"text","text":'||to_json(payload)::text||'}]','UTF8')),'hex');
 IF payload_digest <> '8620d9bae74b3a77b5002eb9b518aece8911c4662ec893dac9d95f745d42e596' THEN RAISE EXCEPTION 'SQL/JavaScript digests differ'; END IF;
 IF has_function_privilege('authenticated','public.inspect_reviewed_api_outbound_attempt_v1(uuid,uuid,text,text,text)','EXECUTE') OR
    has_function_privilege('anon','public.begin_reviewed_api_outbound_attempt_v1(text,uuid,uuid,uuid,text,text,text,text)','EXECUTE') OR
    has_function_privilege('authenticated','public.approve_reviewed_api_text_v1(uuid,uuid,uuid,uuid,uuid,text,text,text)','EXECUTE') OR
    has_function_privilege('anon','public.approve_reviewed_api_text_v1(uuid,uuid,uuid,uuid,uuid,text,text,text)','EXECUTE') OR
    has_table_privilege('service_role','wacrm_internal.reviewed_api_text_grants_v1','INSERT')
 THEN RAISE EXCEPTION 'reviewed API proof writable by an untrusted role'; END IF;

 UPDATE public.whatsapp_connections SET instance_id='synthetic-api-instance' WHERE account_id=a AND id=conn;
 INSERT INTO public.api_keys(id,account_id,created_by,name,key_prefix,key_hash,scopes)
 VALUES(key_id,a,actor,'synthetic','wacrm_test',encode(sha256(uuid_send(key_id)),'hex'),ARRAY['messages:send']);
 UPDATE public.whatsapp_openwa_policy_versions SET is_current=false WHERE is_current;
 INSERT INTO public.whatsapp_openwa_policy_versions(version,digest,approved_at,approval_ref,is_current)
 VALUES(policy_version,policy_digest,work_time,'API-fixture-rollback-only',true);
 SET LOCAL ROLE service_role;
 IF public.set_openwa_operational_consent(a,actor,'accept',policy_version,policy_digest,0,gen_random_uuid())->>'updated'
  IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'synthetic W07 consent failed'; END IF;
 IF public.set_openwa_operational_activation(a,conn,actor,'enabled',0,gen_random_uuid())->>'updated'
  IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'synthetic W07 activation failed'; END IF;
 RESET ROLE;

 SET LOCAL ROLE service_role;
 IF public.approve_reviewed_api_text_v1(a,actor,key_id,cv,conn,'+12025550101','synthetic',payload_digest) IS NOT NULL
 THEN RAISE EXCEPTION 'approval without independent consent accepted'; END IF;
 RESET ROLE;
 -- Only the privileged rollback fixture supplies synthetic independent consent.
 -- The owner approval below uses the same restricted RPC as the application.
 INSERT INTO wacrm_internal.reviewed_api_text_consents_v1
 (id,account_id,contact_id,connection_id,e164,purpose,evidence_ref,verified_at,expires_at)
 VALUES(consent_id,a,c,conn,'+12025550101','api_text_once',gen_random_uuid(),work_time,work_time+interval '10 minutes');
 SET LOCAL ROLE service_role;
 IF public.approve_reviewed_api_text_v1(a,viewer,key_id,cv,conn,'+12025550101','synthetic',payload_digest) IS NOT NULL OR
    public.approve_reviewed_api_text_v1(b,actor,key_id,cv,conn,'+12025550101','synthetic',payload_digest) IS NOT NULL OR
    public.approve_reviewed_api_text_v1(a,actor,key_id,cv,conn,'+12025550102','synthetic',payload_digest) IS NOT NULL
 THEN RAISE EXCEPTION 'foreign or non-owner approval accepted'; END IF;
 approved:=public.approve_reviewed_api_text_v1(a,actor,key_id,cv,conn,'+12025550101','synthetic',payload_digest);
 IF approved->>'approved' IS DISTINCT FROM 'true' OR
    public.approve_reviewed_api_text_v1(a,actor,key_id,cv,conn,'+12025550101','synthetic',payload_digest) IS DISTINCT FROM approved OR
    public.approve_reviewed_api_text_v1(a,actor,key_id,cv,conn,'+12025550101','synthetic',repeat('8',64)) IS NOT NULL OR
    public.approve_reviewed_api_text_v1(a,actor,key_id,cv,conn,'+12025550101','different',payload_digest) IS NOT NULL
 THEN RAISE EXCEPTION 'approval idempotency, digest, or one-consent limit failed'; END IF;
 grant_id:=(public.inspect_reviewed_api_outbound_attempt_v1(a,key_id,attempt_key,'+12025550101',payload_digest)->>'approvalId')::uuid;
 IF grant_id IS NULL THEN RAISE EXCEPTION 'owner approval did not create exact grant'; END IF;
 IF (public.inspect_reviewed_api_outbound_attempt_v1(a,key_id,attempt_key,'+12025550101',payload_digest)->>'approvalId')::uuid
   IS DISTINCT FROM grant_id THEN RAISE EXCEPTION 'exact grant lookup failed'; END IF;
 IF public.inspect_reviewed_api_outbound_attempt_v1(b,key_id,attempt_key,'+12025550101',payload_digest) IS NOT NULL OR
    public.inspect_reviewed_api_outbound_attempt_v1(a,gen_random_uuid(),attempt_key,'+12025550101',payload_digest) IS NOT NULL OR
    public.inspect_reviewed_api_outbound_attempt_v1(a,key_id,attempt_key,'+12025550102',payload_digest) IS NOT NULL OR
    public.begin_reviewed_api_outbound_attempt_v1('api',grant_id,a,conn,'openwa','12025550101@c.us',attempt_key,payload_digest)
 THEN RAISE EXCEPTION 'foreign scope or missing reservation was accepted'; END IF;
 RESET ROLE;

 INSERT INTO public.messages(conversation_id,sender_type,content_type,content_text,provider,connection_id,status,outbound_idempotency_key)
 VALUES(cv,'agent','text',payload,'openwa',conn,'sending',attempt_key);
 SET LOCAL ROLE service_role;
 IF public.begin_reviewed_api_outbound_attempt_v1('api',grant_id,a,conn,'openwa','12025550101@c.us',attempt_key,repeat('8',64)) OR
    public.begin_reviewed_api_outbound_attempt_v1('api',grant_id,a,conn,'openwa','12025550102@c.us',attempt_key,payload_digest) OR
    public.begin_reviewed_api_outbound_attempt_v1('api',grant_id,a,conn,'meta_cloud','12025550101',attempt_key,payload_digest)
 THEN RAISE EXCEPTION 'wrong provider, digest or recipient accepted'; END IF;
 RESET ROLE;

 BEGIN
   INSERT INTO wacrm_internal.sof115_outreach_state(account_id,contact_id,matched,released_at)
   VALUES(a,c,true,clock_timestamp());
   SET LOCAL ROLE service_role;
   IF public.begin_reviewed_api_outbound_attempt_v1('api',grant_id,a,conn,'openwa','12025550101@c.us',attempt_key,payload_digest)
   THEN RAISE EXCEPTION 'old attempt restarted after release'; END IF;
   RESET ROLE;
   RAISE EXCEPTION USING ERRCODE='ZX410',MESSAGE='discard synthetic recontact cutoff';
 EXCEPTION WHEN SQLSTATE 'ZX410' THEN NULL; END;
 BEGIN
   UPDATE public.api_keys SET revoked_at=clock_timestamp() WHERE id=key_id;
   SET LOCAL ROLE service_role;
   IF public.begin_reviewed_api_outbound_attempt_v1('api',grant_id,a,conn,'openwa','12025550101@c.us',attempt_key,payload_digest)
   THEN RAISE EXCEPTION 'revoked owning API key dispatched'; END IF;
   RESET ROLE;
   RAISE EXCEPTION USING ERRCODE='ZX411',MESSAGE='discard synthetic API revocation';
 EXCEPTION WHEN SQLSTATE 'ZX411' THEN NULL; END;

 SET LOCAL ROLE service_role;
 IF public.begin_reviewed_api_outbound_attempt_v1('api',grant_id,a,conn,'openwa','12025550101@c.us',attempt_key,payload_digest)
  IS DISTINCT FROM true THEN RAISE EXCEPTION 'fresh exact API attempt not admitted'; END IF;
 IF public.begin_reviewed_api_outbound_attempt_v1('api',grant_id,a,conn,'openwa','12025550101@c.us',attempt_key,payload_digest)
 OR public.inspect_reviewed_api_outbound_attempt_v1(a,key_id,attempt_key,'+12025550101',payload_digest) IS NOT NULL
 OR public.approve_reviewed_api_text_v1(a,actor,key_id,cv,conn,'+12025550101','synthetic',payload_digest) IS NOT NULL
 THEN RAISE EXCEPTION 'API attempt was allowed twice'; END IF;
 RESET ROLE;

 IF (SELECT count(*) FROM wacrm_internal.reviewed_api_text_attempts_v1 x WHERE x.grant_id=fixture.grant_id)<>1
 THEN RAISE EXCEPTION 'wrong number of API attempt receipts'; END IF;
 RAISE NOTICE 'Exact API dispatch authorization: synthetic one-shot marker; no provider called';
END
$test$;
ROLLBACK;
