-- Disposable-only campaign candidate smoke. Apply campaign SQL and SOF-115
-- ingress/outreach prerequisites before this fixture; run with psql as the
-- disposable PostgreSQL owner. Every synthetic grant rolls back; no provider I/O.
\set ON_ERROR_STOP on
BEGIN;
\ir ../sof-115/ingress-evidence-candidate.sql
\ir ../sof-115/outreach-release-candidate.sql
\ir campaign-exact-attempt-candidate.sql
\ir campaign-owner-confirmation-candidate.sql

DO $smoke$
DECLARE
 owner_id uuid:=pg_catalog.gen_random_uuid(); foreign_id uuid:=pg_catalog.gen_random_uuid();
 a uuid; foreign_account uuid; p uuid; meta uuid; ch uuid; membership uuid; enrolled jsonb;
 connection_at timestamptz; config_at timestamptz; then_at timestamptz;
 proof_id uuid; policy_id uuid; permit_id uuid; m public.message_templates%ROWTYPE;
 b public.broadcasts%ROWTYPE; r public.broadcast_recipients%ROWTYPE;
 control_b uuid; control_r uuid;
 payload_hash text:=repeat('a',64); policy_hash text:=repeat('b',64);
 key text; wire text:='12025550132'; policy_ref text:='12025550133';
 simulated_dispatches integer:=0;
 rpc1 text:='public.reserve_reviewed_campaign_outbound_attempt_v1(text,uuid,uuid,uuid,text,text,text,text)';
 rpc2 text:='public.begin_reviewed_campaign_outbound_attempt_v1(text,uuid,uuid,uuid,text,text,text,text)';
 rpc3 text:='public.review_bounded_openwa_campaign_v1(uuid,uuid,uuid,text,text)';
 rpc4 text:='public.inspect_owner_openwa_campaign_dispatch_v1(uuid,uuid,uuid,uuid)';
BEGIN
 IF has_function_privilege('anon',rpc3,'EXECUTE') OR has_function_privilege('authenticated',rpc3,'EXECUTE')
    OR NOT has_function_privilege('service_role',rpc3,'EXECUTE')
    OR has_function_privilege('anon',rpc4,'EXECUTE') OR has_function_privilege('authenticated',rpc4,'EXECUTE')
    OR NOT has_function_privilege('service_role',rpc4,'EXECUTE')
    OR has_function_privilege('anon',rpc1,'EXECUTE') OR has_function_privilege('authenticated',rpc1,'EXECUTE')
    OR has_function_privilege('anon',rpc2,'EXECUTE') OR has_function_privilege('authenticated',rpc2,'EXECUTE')
    OR NOT has_function_privilege('service_role',rpc1,'EXECUTE') OR NOT has_function_privilege('service_role',rpc2,'EXECUTE')
    OR has_table_privilege('service_role','wacrm_internal.reviewed_campaign_grants_v1','INSERT')
    OR has_table_privilege('service_role','wacrm_internal.reviewed_campaign_recipient_consent_v1','INSERT')
 THEN RAISE EXCEPTION 'reviewed campaign SQL ACL incorrect'; END IF;

 INSERT INTO auth.users(id,email,raw_user_meta_data)
 VALUES(owner_id,'campaign-ci-'||owner_id||'@example.test','{"full_name":"Synthetic campaign owner"}'),
       (foreign_id,'campaign-ci-'||foreign_id||'@example.test','{"full_name":"Synthetic foreign owner"}');
 SELECT account_id INTO STRICT a FROM public.profiles WHERE user_id=owner_id;
 SELECT account_id INTO STRICT foreign_account FROM public.profiles WHERE user_id=foreign_id;
 INSERT INTO public.contacts(user_id,account_id,phone,name)
 VALUES(owner_id,a,'+'||wire,'synthetic consenting contact') RETURNING id INTO p;
 INSERT INTO public.whatsapp_config(user_id,account_id,phone_number_id,access_token,status)
 VALUES(owner_id,a,policy_ref,'synthetic-only','connected') RETURNING updated_at INTO config_at;
 INSERT INTO public.whatsapp_connections(account_id,provider,status,provider_external_id)
 VALUES(a,'meta_cloud','connected',policy_ref) RETURNING id,updated_at INTO meta,connection_at;
 enrolled:=public.inbox_enroll_verified_channel(a,owner_id,meta,'meta_cloud',policy_ref,NULL,NULL,
   connection_at,config_at,pg_catalog.clock_timestamp(),'synthetic-campaign-meta',true);
 ch:=(enrolled->>'channel_id')::uuid;
 membership:=(enrolled->>'membership_id')::uuid;
 INSERT INTO public.message_templates(user_id,account_id,name,language,body_text,status)
 VALUES(owner_id,a,'campaign_ci_greeting','en_US','Synthetic test greeting','APPROVED') RETURNING * INTO m;
 INSERT INTO public.broadcasts(user_id,account_id,name,template_name,template_language,total_recipients,status,created_at)
 VALUES(owner_id,a,'sentinel older draft',m.name,m.language,1,'draft',pg_catalog.clock_timestamp()-interval '1 day')
 RETURNING id INTO control_b;
 INSERT INTO public.broadcast_recipients(broadcast_id,contact_id,provider,connection_id,recipient_phone_snapshot)
 VALUES(control_b,p,'meta_cloud',meta,wire) RETURNING id INTO control_r;
 then_at:=pg_catalog.clock_timestamp();
 -- Synthetic direct proof insertion is deliberately not the product writer.
 INSERT INTO wacrm_internal.reviewed_campaign_policy_v1
 (account_id,connection_id,provider,path,owner_id,digest,accepted_at,expires_at)
 VALUES(a,meta,'meta_cloud','campaign',owner_id,policy_hash,then_at,then_at+interval '1 hour') RETURNING id INTO policy_id;
 INSERT INTO wacrm_internal.reviewed_campaign_recipient_consent_v1
 (account_id,contact_id,provider,connection_id,channel_id,membership_id,purpose,revision,source_message_id,challenge_id,
  recipient_identity_digest,granted_at,expires_at)
 VALUES(a,p,'meta_cloud',meta,ch,membership,'campaign_explicit',1,pg_catalog.gen_random_uuid(),pg_catalog.gen_random_uuid(),
 wacrm_internal.reviewed_campaign_identity_digest_v1(a,p,'meta_cloud',meta,membership,wire),
 then_at,then_at+interval '1 hour') RETURNING id INTO proof_id;
 INSERT INTO public.broadcasts(user_id,account_id,name,template_name,template_language,total_recipients,status,created_at)
 VALUES(owner_id,a,'reviewed fresh draft',m.name,m.language,1,'draft',pg_catalog.clock_timestamp()) RETURNING * INTO b;
 INSERT INTO public.broadcast_recipients(broadcast_id,contact_id,provider,connection_id,recipient_phone_snapshot)
 VALUES(b.id,p,'meta_cloud',meta,wire) RETURNING * INTO r;
 key:='broadcast:'||b.id||':'||r.id;
 INSERT INTO wacrm_internal.reviewed_campaign_grants_v1
 (account_id,path,broadcast_id,recipient_id,actor_id,policy_id,policy_digest,consent_id,template_id,finalized_revision_digest,payload_digest,
  original_work_created_at,confirmed_at,expires_at)
 VALUES(a,'campaign',b.id,r.id,owner_id,policy_id,policy_hash,proof_id,m.id,
   wacrm_internal.reviewed_campaign_revision_digest_v1(b,r,m),payload_hash,b.created_at,
   pg_catalog.clock_timestamp(),then_at+interval '1 hour') RETURNING id INTO permit_id;

 SET LOCAL ROLE service_role;
 IF public.begin_reviewed_campaign_outbound_attempt_v1('campaign',permit_id,a,meta,'meta_cloud',wire,key,payload_hash)
    OR public.reserve_reviewed_campaign_outbound_attempt_v1('campaign',permit_id,foreign_account,meta,'meta_cloud',wire,key,payload_hash)
    OR public.reserve_reviewed_campaign_outbound_attempt_v1('broadcast',permit_id,a,meta,'meta_cloud',wire,key,payload_hash)
    OR public.reserve_reviewed_campaign_outbound_attempt_v1('campaign',permit_id,a,meta,'openwa',wire,key,payload_hash)
    OR public.reserve_reviewed_campaign_outbound_attempt_v1('campaign',permit_id,a,meta,'meta_cloud',wire,
      'broadcast:'||control_b||':'||control_r,payload_hash)
    OR public.reserve_reviewed_campaign_outbound_attempt_v1('campaign',permit_id,a,meta,'meta_cloud',wire,key,repeat('c',64))
 THEN RAISE EXCEPTION 'unreserved, mismatched or foreign proof accepted'; END IF;
 IF NOT public.reserve_reviewed_campaign_outbound_attempt_v1('campaign',permit_id,a,meta,'meta_cloud',wire,key,payload_hash)
    OR public.reserve_reviewed_campaign_outbound_attempt_v1('campaign',permit_id,a,meta,'meta_cloud',wire,key,payload_hash)
 THEN RAISE EXCEPTION 'reservation was not exactly once'; END IF;
 -- Model the provider boundary count; TypeScript integration suite additionally
 -- invokes the real registered binder before the stub transport side effect.
 IF public.begin_reviewed_campaign_outbound_attempt_v1('campaign',permit_id,a,meta,'meta_cloud',wire,key,payload_hash)
 THEN simulated_dispatches:=simulated_dispatches+1; END IF;
 IF public.begin_reviewed_campaign_outbound_attempt_v1('campaign',permit_id,a,meta,'meta_cloud',wire,key,payload_hash)
 THEN simulated_dispatches:=simulated_dispatches+1; END IF;
 RESET ROLE;
 IF simulated_dispatches<>1 OR (SELECT count(*) FROM wacrm_internal.reviewed_campaign_attempts_v1
   WHERE grant_id=permit_id AND consumed_at IS NOT NULL)<>1
    OR EXISTS(SELECT 1 FROM public.broadcast_delivery_jobs j WHERE j.broadcast_id IN (control_b,b.id))
    OR (SELECT status FROM public.broadcast_recipients WHERE id=control_r) IS DISTINCT FROM 'pending'
 THEN RAISE EXCEPTION 'one-shot acceptance or old-queue isolation failed'; END IF;

 -- A second fresh fixture reserves, then loses consent immediately before begin.
 INSERT INTO public.broadcasts(user_id,account_id,name,template_name,template_language,total_recipients,status,created_at)
 VALUES(owner_id,a,'fresh revocation fixture',m.name,m.language,1,'draft',pg_catalog.clock_timestamp()) RETURNING * INTO b;
 INSERT INTO public.broadcast_recipients(broadcast_id,contact_id,provider,connection_id,recipient_phone_snapshot)
 VALUES(b.id,p,'meta_cloud',meta,wire) RETURNING * INTO r;
 key:='broadcast:'||b.id||':'||r.id;
 INSERT INTO wacrm_internal.reviewed_campaign_grants_v1
 (account_id,path,broadcast_id,recipient_id,actor_id,policy_id,policy_digest,consent_id,template_id,finalized_revision_digest,payload_digest,
  original_work_created_at,confirmed_at,expires_at)
 VALUES(a,'campaign',b.id,r.id,owner_id,policy_id,policy_hash,proof_id,m.id,
   wacrm_internal.reviewed_campaign_revision_digest_v1(b,r,m),payload_hash,b.created_at,
   pg_catalog.clock_timestamp(),then_at+interval '1 hour') RETURNING id INTO permit_id;

 SET LOCAL ROLE service_role;
 IF NOT public.reserve_reviewed_campaign_outbound_attempt_v1('campaign',permit_id,a,meta,'meta_cloud',wire,key,payload_hash)
 THEN RAISE EXCEPTION 'fresh revocation fixture reservation failed'; END IF;
 RESET ROLE;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('sof103-evidence:'||a::text));
 UPDATE wacrm_internal.reviewed_campaign_recipient_consent_v1 SET revoked_at=pg_catalog.clock_timestamp() WHERE id=proof_id;
 SET LOCAL ROLE service_role;
 IF public.begin_reviewed_campaign_outbound_attempt_v1('campaign',permit_id,a,meta,'meta_cloud',wire,key,payload_hash)
 THEN RAISE EXCEPTION 'revoked campaign proof consumed'; END IF;
 RESET ROLE;
 IF EXISTS (SELECT 1 FROM wacrm_internal.reviewed_campaign_attempts_v1 WHERE grant_id=permit_id AND consumed_at IS NOT NULL)
   THEN RAISE EXCEPTION 'denied attempt stored a consumption'; END IF;
END $smoke$;

-- Separate OpenWA run: one exact synthetic broadcast, no provider. Start
-- with matching manual-only W07, then install a distinct synthetic V4 event.
\ir ../../supabase/ci/sof103-recipient-consent-fixture.sql
DO $openwa$
DECLARE
 a uuid:=current_setting('sof103.a')::uuid; own uuid:=current_setting('sof103.owner_a')::uuid;
 conn uuid:=current_setting('sof103.conn_a')::uuid; ch uuid:=current_setting('sof103.channel_a')::uuid;
 mb uuid:=current_setting('sof103.member_a')::uuid; contact uuid:=current_setting('sof103.contact_a')::uuid;
 wire text:='12025550101'; v2 text:='openwa-internal-test-v2'; v4 text:='openwa-internal-test-v4-all-path-review';
 policy2 text:=repeat('2',64); policy4 text:=repeat('4',64); scope_hash text:=repeat('5',64); payload_hash text:=repeat('6',64);
 accepted2 uuid:=pg_catalog.gen_random_uuid(); accepted4 uuid:=pg_catalog.gen_random_uuid();
 ts timestamptz:=pg_catalog.clock_timestamp(); approved uuid; proof uuid; permit uuid; k text;
 pre jsonb; conf jsonb; repeated jsonb;
 b public.broadcasts%ROWTYPE; r public.broadcast_recipients%ROWTYPE; m public.message_templates%ROWTYPE;
BEGIN
 UPDATE public.whatsapp_openwa_policy_versions SET is_current=false WHERE is_current;
 INSERT INTO public.whatsapp_openwa_policy_versions(version,digest,approved_at,approval_ref,is_current)
   VALUES(v2,policy2,ts,'campaign-disposable-v2',true),(v4,policy4,ts,'campaign-disposable-v4',false);
 INSERT INTO public.whatsapp_openwa_consent_audit(id,account_id,actor_id,request_id,action,policy_version,policy_digest,prior_revision,revision,recorded_at)
   VALUES(accepted2,a,own,gen_random_uuid(),'accept',v2,policy2,0,1,ts);
 INSERT INTO public.whatsapp_openwa_consent_state(account_id,status,policy_version,policy_digest,accepted_event_id,revision,updated_by)
   VALUES(a,'accepted',v2,policy2,accepted2,1,own);
 INSERT INTO public.whatsapp_openwa_activation_state(account_id,connection_id,status,consent_event_id,revision,updated_by)
   VALUES(a,conn,'enabled',accepted2,1,own);
 INSERT INTO public.whatsapp_openwa_activation_audit(account_id,connection_id,actor_id,request_id,previous_status,new_status,consent_event_id,prior_revision,revision,recorded_at)
   VALUES(a,conn,own,gen_random_uuid(),'disabled','enabled',accepted2,0,1,ts);
 INSERT INTO public.whatsapp_connection_guardrails(account_id,connection_id,pilot_enabled)
   VALUES(a,conn,false) ON CONFLICT(connection_id) DO UPDATE SET pilot_enabled=false;
 INSERT INTO public.message_templates(user_id,account_id,name,language,body_text,status)
   VALUES(own,a,'campaign_ci_openwa','en_US','Synthetic OpenWA test greeting','DRAFT') RETURNING * INTO m;
 INSERT INTO wacrm_internal.reviewed_campaign_policy_v1(account_id,connection_id,provider,path,owner_id,digest,w07_policy_digest,accepted_at,expires_at)
   VALUES(a,conn,'openwa','broadcast',own,scope_hash,policy2,ts,ts+interval '10 minutes') RETURNING id INTO approved;
 INSERT INTO wacrm_internal.reviewed_campaign_recipient_consent_v1
   (account_id,contact_id,provider,connection_id,channel_id,membership_id,purpose,revision,source_message_id,challenge_id,recipient_identity_digest,granted_at,expires_at)
   VALUES(a,contact,'openwa',conn,ch,mb,'campaign_explicit',1,gen_random_uuid(),gen_random_uuid(),
     wacrm_internal.reviewed_campaign_identity_digest_v1(a,contact,'openwa',conn,mb,wire),ts,ts+interval '10 minutes') RETURNING id INTO proof;
 INSERT INTO public.broadcasts(user_id,account_id,name,template_name,template_language,total_recipients,status,created_at)
   VALUES(own,a,'isolated OpenWA draft',m.name,m.language,1,'draft',pg_catalog.clock_timestamp()) RETURNING * INTO b;
 INSERT INTO public.broadcast_recipients(broadcast_id,contact_id,provider,connection_id,recipient_phone_snapshot)
   VALUES(b.id,contact,'openwa',conn,wire) RETURNING * INTO r;
 k:='broadcast:'||b.id||':'||r.id;
 INSERT INTO wacrm_internal.reviewed_campaign_grants_v1
   (account_id,path,broadcast_id,recipient_id,actor_id,policy_id,policy_digest,consent_id,template_id,finalized_revision_digest,payload_digest,
     original_work_created_at,confirmed_at,expires_at)
   VALUES(a,'broadcast',b.id,r.id,own,approved,scope_hash,proof,m.id,
     wacrm_internal.reviewed_campaign_revision_digest_v1(b,r,m),payload_hash,b.created_at,pg_catalog.clock_timestamp(),ts+interval '10 minutes')
   RETURNING id INTO permit;
 SET LOCAL ROLE service_role;
 IF public.reserve_reviewed_campaign_outbound_attempt_v1('broadcast',permit,a,conn,'openwa',wire,k,payload_hash)
   OR public.review_bounded_openwa_campaign_v1(a,own,b.id,'broadcast',NULL)->>'code' IS DISTINCT FROM 'campaign_not_eligible'
   THEN RAISE EXCEPTION 'Manual-only policy permitted OpenWA broadcast with Pilot disabled'; END IF;
 RESET ROLE;
 UPDATE public.whatsapp_openwa_policy_versions SET is_current=false WHERE version=v2;
 UPDATE public.whatsapp_openwa_policy_versions SET is_current=true WHERE version=v4;
 INSERT INTO public.whatsapp_openwa_consent_audit(id,account_id,actor_id,request_id,action,policy_version,policy_digest,prior_revision,revision,recorded_at)
   VALUES(accepted4,a,own,gen_random_uuid(),'accept',v4,policy4,1,2,ts);
 UPDATE public.whatsapp_openwa_consent_state SET policy_version=v4,policy_digest=policy4,accepted_event_id=accepted4,revision=2 WHERE account_id=a;
 UPDATE public.whatsapp_openwa_activation_state SET consent_event_id=accepted4,revision=2 WHERE account_id=a AND connection_id=conn;
 INSERT INTO public.whatsapp_openwa_activation_audit(account_id,connection_id,actor_id,request_id,previous_status,new_status,consent_event_id,prior_revision,revision,recorded_at)
   VALUES(a,conn,own,gen_random_uuid(),'enabled','enabled',accepted4,1,2,ts);
 UPDATE wacrm_internal.reviewed_campaign_policy_v1 SET w07_policy_digest=policy4 WHERE id=approved;
 DELETE FROM wacrm_internal.reviewed_campaign_grants_v1 WHERE id=permit;
 UPDATE public.broadcast_recipients SET recipient_phone_snapshot=NULL WHERE id=r.id;
 SET LOCAL ROLE service_role;
 IF public.review_bounded_openwa_campaign_v1(a,gen_random_uuid(),b.id,'broadcast',NULL)->>'code' IS DISTINCT FROM 'owner_required'
   THEN RAISE EXCEPTION 'Foreign actor obtained a bounded campaign preview'; END IF;
 pre:=public.review_bounded_openwa_campaign_v1(a,own,b.id,'broadcast',NULL);
 IF pre->>'previewFingerprint' IS NULL OR pre->>'bodyText' IS DISTINCT FROM m.body_text OR pre->>'recipient' IS DISTINCT FROM wire
   THEN RAISE EXCEPTION 'Fresh OpenWA draft did not preview under matching V4: %',pre->>'code'; END IF;
 IF public.review_bounded_openwa_campaign_v1(a,own,b.id,'broadcast',repeat('f',64))->>'code' IS DISTINCT FROM 'review_changed'
   THEN RAISE EXCEPTION 'Arbitrary preview fingerprint confirmed'; END IF;
 RESET ROLE;
 IF EXISTS(SELECT 1 FROM wacrm_internal.reviewed_campaign_grants_v1 WHERE broadcast_id=b.id)
   OR (SELECT recipient_phone_snapshot FROM public.broadcast_recipients WHERE id=r.id) IS NOT NULL
   THEN RAISE EXCEPTION 'Preview modified campaign rows'; END IF;
 UPDATE wacrm_internal.reviewed_campaign_recipient_consent_v1 SET revoked_at=pg_catalog.clock_timestamp() WHERE id=proof;
 SET LOCAL ROLE service_role;
 IF public.review_bounded_openwa_campaign_v1(a,own,b.id,'broadcast',pre->>'previewFingerprint')->>'code'
   IS DISTINCT FROM 'campaign_not_eligible' THEN RAISE EXCEPTION 'Revoked consent could still be confirmed'; END IF;
 RESET ROLE;
 UPDATE wacrm_internal.reviewed_campaign_recipient_consent_v1 SET revoked_at=NULL WHERE id=proof;
 SET LOCAL ROLE service_role;
 conf:=public.review_bounded_openwa_campaign_v1(a,own,b.id,'broadcast',pre->>'previewFingerprint');
 repeated:=public.review_bounded_openwa_campaign_v1(a,own,b.id,'broadcast',pre->>'previewFingerprint');
 IF conf->>'recorded' IS DISTINCT FROM 'true' OR conf IS DISTINCT FROM repeated
   THEN RAISE EXCEPTION 'Owner did not record a single expiring approval: %',conf->>'code'; END IF;
 permit:=(conf->>'grantId')::uuid;
 payload_hash:=pre->>'payloadDigest';
 RESET ROLE;
 IF (SELECT recipient_phone_snapshot FROM public.broadcast_recipients WHERE id=r.id) IS DISTINCT FROM wire
   OR (SELECT status FROM public.broadcast_recipients WHERE id=r.id) IS DISTINCT FROM 'pending'
   OR EXISTS(SELECT 1 FROM wacrm_internal.reviewed_campaign_attempts_v1 WHERE grant_id=permit)
   THEN RAISE EXCEPTION 'Owner approval did not only freeze the recipient'; END IF;
 SET LOCAL ROLE service_role;
 IF public.inspect_owner_openwa_campaign_dispatch_v1(a,gen_random_uuid(),b.id,permit)->>'code'
     IS DISTINCT FROM 'campaign_not_eligible'
   OR public.inspect_owner_openwa_campaign_dispatch_v1(a,own,b.id,permit)->>'payloadDigest' IS DISTINCT FROM payload_hash
   THEN RAISE EXCEPTION 'Dispatch lookup was not confined to the exact grant and owner'; END IF;
 IF NOT public.reserve_reviewed_campaign_outbound_attempt_v1('broadcast',permit,a,conn,'openwa',wire,k,payload_hash)
   THEN RAISE EXCEPTION 'Exact OpenWA fixture did not reserve under matching V4'; END IF;
 IF public.inspect_owner_openwa_campaign_dispatch_v1(a,own,b.id,permit)->>'code'
   IS DISTINCT FROM 'campaign_not_eligible' THEN RAISE EXCEPTION 'In-progress attempt became re-admissible'; END IF;
 RESET ROLE;
 UPDATE public.whatsapp_connection_guardrails SET pilot_enabled=true WHERE connection_id=conn;
 SET LOCAL ROLE service_role;
 IF public.begin_reviewed_campaign_outbound_attempt_v1('broadcast',permit,a,conn,'openwa',wire,k,payload_hash)
   THEN RAISE EXCEPTION 'Pilot re-enabled after reservation did not block without allowlist'; END IF;
 RESET ROLE;
 UPDATE public.whatsapp_connection_guardrails SET pilot_enabled=false,manual_paused=true WHERE connection_id=conn;
 SET LOCAL ROLE service_role;
 IF public.begin_reviewed_campaign_outbound_attempt_v1('broadcast',permit,a,conn,'openwa',wire,k,payload_hash)
   THEN RAISE EXCEPTION 'Connection paused after reservation did not block'; END IF;
 RESET ROLE;
 UPDATE public.whatsapp_connection_guardrails SET manual_paused=false WHERE connection_id=conn;
 SET LOCAL ROLE service_role;
 IF NOT public.begin_reviewed_campaign_outbound_attempt_v1('broadcast',permit,a,conn,'openwa',wire,k,payload_hash)
   OR public.begin_reviewed_campaign_outbound_attempt_v1('broadcast',permit,a,conn,'openwa',wire,k,payload_hash)
   THEN RAISE EXCEPTION 'Exact OpenWA reservation was not consumed exactly once'; END IF;
 RESET ROLE;
 IF EXISTS(SELECT 1 FROM public.broadcast_delivery_jobs j WHERE j.broadcast_id=b.id) THEN
   RAISE EXCEPTION 'Isolated OpenWA test created a general delivery job'; END IF;
END $openwa$;
ROLLBACK;
