-- REVIEW ONLY; after SOF-115 ingress evidence, suppression, and reviewed automation candidate.
-- No owner grant, recipient-consent evidence, worker claim, or provider send is produced here.
ALTER TABLE wacrm_internal.reviewed_automation_text_occurrences_v1
 DROP CONSTRAINT reviewed_automation_text_occurrences_v1_source_kind_check,
 ADD COLUMN source_message_id uuid REFERENCES public.messages(id) ON DELETE CASCADE,
 ADD COLUMN source_connection_id uuid REFERENCES public.whatsapp_connections(id) ON DELETE CASCADE,
 ADD COLUMN source_conversation_id uuid REFERENCES public.conversations(id) ON DELETE CASCADE,
 ADD COLUMN parked_rule_step_digest text,
 ADD COLUMN parked_payload_digest text,
 ADD CONSTRAINT reviewed_automation_parked_source_scope CHECK (
   (source_kind='owner_test_exact_occurrence' AND source_message_id IS NULL AND source_connection_id IS NULL
     AND source_conversation_id IS NULL AND parked_rule_step_digest IS NULL AND parked_payload_digest IS NULL)
   OR
   (source_kind='verified_openwa_new_message_v1' AND source_message_id IS NOT NULL AND source_connection_id IS NOT NULL
     AND source_conversation_id IS NOT NULL AND parked_rule_step_digest IS NOT NULL AND parked_payload_digest IS NOT NULL
     AND parked_rule_step_digest ~ '^[a-f0-9]{64}$' AND parked_payload_digest ~ '^[a-f0-9]{64}$')
 );

CREATE FUNCTION wacrm_internal.park_reviewed_automation_openwa_occurrence_v1(
 p_account_id uuid,p_rule_id uuid,p_source_message_id uuid
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE source record; r public.automations%ROWTYPE; s public.automation_steps%ROWTYPE;
 v_event uuid; v_log uuid; v_text text;
BEGIN
 IF p_account_id IS NULL OR p_rule_id IS NULL OR p_source_message_id IS NULL THEN RETURN NULL; END IF;
 -- Input is only a pointer. Recipient, original time, connection, conversation,
 -- provider and native identity come from persisted verified ingress, not HTTP.
 SELECT e.contact_id,e.conversation_id,e.occurred_at,m.connection_id
 INTO source
 FROM wacrm_internal.sof115_verified_outreach_inbound e
 JOIN public.messages m ON m.id=e.message_id AND m.conversation_id=e.conversation_id
   AND m.provider=e.provider AND m.provider_message_id=e.native_id AND m.created_at=e.occurred_at
 JOIN public.inbox_message_memberships im ON im.message_id=m.id AND im.account_id=e.account_id
   AND im.conversation_id=e.conversation_id AND im.connection_id=m.connection_id AND im.provider=e.provider
   AND im.evidence_kind='verified_current_ingress'
 JOIN public.conversations v ON v.id=e.conversation_id AND v.account_id=e.account_id AND v.contact_id=e.contact_id
 JOIN public.whatsapp_connections w ON w.id=m.connection_id AND w.account_id=e.account_id AND w.provider='openwa'
 WHERE e.account_id=p_account_id AND e.message_id=p_source_message_id AND e.provider='openwa'
   AND m.sender_type='customer' AND m.content_type='text'
   AND w.status IN ('ready','connected') AND w.archived_at IS NULL
   AND e.occurred_at BETWEEN pg_catalog.clock_timestamp()-interval '10 minutes' AND pg_catalog.clock_timestamp();
 IF NOT FOUND THEN RETURN NULL; END IF;
 v_event:=pg_catalog.substr(pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
   'wacrm-automation-ingress-v1:'||p_source_message_id::text||':'||p_rule_id::text,'UTF8')),'hex'),1,32)::uuid;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
   'wacrm-automation-park-v1:'||p_account_id::text||':'||v_event::text,0));
 SELECT log_id INTO v_log FROM wacrm_internal.reviewed_automation_text_occurrences_v1
 WHERE account_id=p_account_id AND source_event_id=v_event AND rule_id=p_rule_id
   AND source_message_id=p_source_message_id AND source_kind='verified_openwa_new_message_v1';
 IF FOUND THEN RETURN v_log; END IF;

 -- Parent lock prevents a concurrent sibling insert (automation_id FK).
 SELECT * INTO r FROM public.automations a WHERE a.id=p_rule_id AND a.account_id=p_account_id
   AND a.is_active AND a.trigger_type='new_message_received' AND a.updated_at<=source.occurred_at
   AND COALESCE(a.trigger_config,'{}'::jsonb)='{}'::jsonb FOR UPDATE NOWAIT;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT * INTO s FROM public.automation_steps st WHERE st.automation_id=r.id AND st.parent_step_id IS NULL
   AND st.branch IS NULL AND st.step_type='send_message' AND st.position=0 AND st.created_at<=source.occurred_at
   AND pg_catalog.jsonb_typeof(st.step_config->'text')='string'
   AND NOT EXISTS(SELECT 1 FROM public.automation_steps other WHERE other.automation_id=r.id AND other.id<>st.id)
 FOR SHARE OF st NOWAIT;
 IF NOT FOUND THEN RETURN NULL; END IF;
 v_text:=s.step_config->>'text';
 IF pg_catalog.length(v_text) NOT BETWEEN 1 AND 4096 OR pg_catalog.btrim(v_text)=''
   OR pg_catalog.strpos(v_text,'{{')>0
   OR public.check_whatsapp_outreach_dispatch_v1(p_account_id,source.contact_id,source.occurred_at) IS DISTINCT FROM true
 THEN RETURN NULL; END IF;

 -- Transactional paired rows; mark only as a pristine parked log. No worker
 -- looks up this table or can send from it without a distinct trusted grant.
 v_log:=pg_catalog.gen_random_uuid();
 INSERT INTO public.automation_logs(id,automation_id,account_id,user_id,contact_id,trigger_event,
   steps_executed,status,created_at)
 VALUES(v_log,r.id,p_account_id,r.user_id,source.contact_id,r.trigger_type,'[]'::jsonb,
   'failed',source.occurred_at);
 INSERT INTO wacrm_internal.reviewed_automation_text_occurrences_v1(
   account_id,rule_id,step_id,log_id,contact_id,source_event_id,source_kind,original_work_at,
   source_message_id,source_connection_id,source_conversation_id,parked_rule_step_digest,parked_payload_digest)
 VALUES(p_account_id,r.id,s.id,v_log,source.contact_id,v_event,'verified_openwa_new_message_v1',source.occurred_at,
   p_source_message_id,source.connection_id,source.conversation_id,
   wacrm_internal.reviewed_automation_text_rule_digest_v1(r,s),
   pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
     '["wacrm-reviewed-outbound-content-v1",null,{"kind":"text","text":'||pg_catalog.to_json(v_text)::text||'}]',
     'UTF8')),'hex'));
 RETURN v_log;
EXCEPTION WHEN lock_not_available THEN RETURN NULL;
END $fn$;

CREATE FUNCTION public.park_reviewed_automation_openwa_occurrence_v1(
 p_account_id uuid,p_rule_id uuid,p_source_message_id uuid
) RETURNS uuid LANGUAGE sql SECURITY INVOKER SET search_path='' AS $fn$
 SELECT wacrm_internal.park_reviewed_automation_openwa_occurrence_v1(p_account_id,p_rule_id,p_source_message_id)
$fn$;
REVOKE ALL ON FUNCTION wacrm_internal.park_reviewed_automation_openwa_occurrence_v1(uuid,uuid,uuid),
 public.park_reviewed_automation_openwa_occurrence_v1(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION wacrm_internal.park_reviewed_automation_openwa_occurrence_v1(uuid,uuid,uuid),
 public.park_reviewed_automation_openwa_occurrence_v1(uuid,uuid,uuid) TO service_role;

-- A future trusted approval writer cannot rebind a canonical parked occurrence
-- to freshly edited text, a different session route, or another conversation.
CREATE FUNCTION wacrm_internal.enforce_verified_automation_park_scope_v1()
RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $fn$
DECLARE scope wacrm_internal.reviewed_automation_text_occurrences_v1%ROWTYPE;
BEGIN
 SELECT * INTO scope FROM wacrm_internal.reviewed_automation_text_occurrences_v1 o
 WHERE o.id=NEW.occurrence_id;
 IF FOUND AND scope.source_kind='verified_openwa_new_message_v1' AND (
   NEW.account_id IS DISTINCT FROM scope.account_id OR NEW.contact_id IS DISTINCT FROM scope.contact_id
   OR NEW.connection_id IS DISTINCT FROM scope.source_connection_id
   OR NEW.conversation_id IS DISTINCT FROM scope.source_conversation_id
   OR NEW.rule_step_digest IS DISTINCT FROM scope.parked_rule_step_digest
   OR NEW.payload_digest IS DISTINCT FROM scope.parked_payload_digest
   OR NEW.attempt_key IS DISTINCT FROM 'automation:'||scope.log_id::text||':'||scope.step_id::text
 ) THEN RAISE EXCEPTION 'Approved automation scope differs from parked occurrence'; END IF;
 RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION wacrm_internal.enforce_verified_automation_park_scope_v1() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER reviewed_automation_park_scope_guard
 BEFORE INSERT OR UPDATE ON wacrm_internal.reviewed_automation_text_grants_v1
 FOR EACH ROW EXECUTE FUNCTION wacrm_internal.enforce_verified_automation_park_scope_v1();
