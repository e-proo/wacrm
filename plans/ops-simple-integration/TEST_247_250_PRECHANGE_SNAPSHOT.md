# TEST 247–250 pre-change function snapshot (NOT a migration)

Pinned project pqirsnfupofhulmewakq. Observed 2026-12-13T01:06:53.768426+00:00. Exact source review head 2d16aeded429eeedbe35f64b2acc2abb8866454b; implementation CI verified at 04d07fa. Owner reports WACRM stopped and authorized isolated TEST maintenance. This snapshot contains only catalog definitions and ACL metadata, no customer data or secrets. It is not a full database backup or restore rehearsal. It captures the four existing functions affected by the already tracked contiguous 247–250 prefix. The two new 247 functions were absent. These migrations define functions, ACLs and comments only; do not invoke functions, modify stored data, settle held Run, activate W07, or promote the integrated candidate bundle. The full conservative rollout gate remains false. Treat any application of the prefix as separate schema-only maintenance, not integrated release approval. Maintain disabled cutover and stopped processes. If repair is required, review the captured definitions/owners/ACL/comments, prefer a new additive corrective migration and fail closed on the new functions; do not blindly drop, reset, repair ledger, or restore old weaker behavior. Full backup and restore evidence remains required for broader changes.

## begin_normal_test_agent_task_dispatch_v1(uuid,uuid,uuid,text,uuid,uuid,uuid,uuid,uuid,bytea)
Owner: postgres; ACL: `{postgres=X/postgres,service_role=X/postgres}`; comment: null; definition MD5: `3a7238172cd0de94683c00cf1426780a`.

```sql
CREATE OR REPLACE FUNCTION public.begin_normal_test_agent_task_dispatch_v1(p_account uuid, p_run uuid, p_reservation uuid, p_worker text, p_contact uuid, p_conversation uuid, p_connection uuid, p_channel uuid, p_membership uuid, p_identity_fingerprint bytea)
 RETURNS text
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE v_reason text; v_revision bigint;
BEGIN
 PERFORM 1 FROM public.ai_agent_task_outbound_messages WHERE id=p_reservation AND account_id=p_account FOR UPDATE;
 IF NOT FOUND THEN RETURN 'normal_test_stage_invalid'; END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('sof103-evidence:'||p_account::text));
 v_reason:=public.preview_agent_task_normal_test_stage('dispatch',p_account,p_run,p_reservation,p_worker,p_contact,p_conversation,
   p_connection,p_channel,p_membership,p_identity_fingerprint);
 IF v_reason IS DISTINCT FROM 'normal_test_scope_evidence_current' THEN RETURN v_reason; END IF;
 v_revision:=(public.agent_task_recipient_consent_status(p_account,p_contact,p_connection,p_channel,p_membership,p_identity_fingerprint)->>'revision')::bigint;
 UPDATE wacrm_internal.agent_task_normal_test_reservations m SET dispatch_started_at=pg_catalog.clock_timestamp()
 WHERE m.reservation_id=p_reservation AND m.account_id=p_account AND m.channel_id=p_channel
   AND m.membership_id=p_membership AND m.consent_revision=v_revision AND m.dispatch_started_at IS NULL;
 IF NOT FOUND THEN RETURN 'normal_test_consent_revision_changed_or_dispatch_started'; END IF;
 RETURN 'normal_test_dispatch_started';
END $function$
```

## claim_agent_run(uuid,text,integer)
Owner: postgres; ACL: `{postgres=X/postgres,service_role=X/postgres}`; comment: null; definition MD5: `25df6164e78575bc94c8e15f44d2ad1b`.

```sql
CREATE OR REPLACE FUNCTION public.claim_agent_run(p_run_id uuid, p_claimed_by text, p_lease_secs integer DEFAULT 60)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_status text;
begin
  update public.ai_agent_runs
     set status = 'claimed',
         claimed_by = p_claimed_by,
         attempt_count = attempt_count + 1,
         lease_expires_at = now() + make_interval(secs => p_lease_secs),
         available_at = now()
   where id = p_run_id
     and status in ('queued', 'claimed')
     and (lease_expires_at is null or lease_expires_at < now())
  returning status into v_status;

  if v_status is not null then
    perform public.append_agent_run_event(
      (select account_id from public.ai_agent_runs where id = p_run_id),
      p_run_id,
      'claimed',
      'service',
      p_claimed_by,
      jsonb_build_object('lease_secs', p_lease_secs)
    );
  end if;

  return v_status;
end;
$function$
```

## inbox_read_filtered_rows(uuid,uuid,text,uuid,text,text,boolean,text,uuid[],text,uuid)
Owner: postgres; ACL: `{postgres=X/postgres,service_role=X/postgres}`; comment: null; definition MD5: `decda84ccdb1c9353721ba92f5671610`.

```sql
CREATE OR REPLACE FUNCTION public.inbox_read_filtered_rows(p_account uuid, p_actor uuid, p_scope text, p_channel uuid, p_status text, p_search text, p_unread boolean, p_assignment text, p_tags uuid[], p_company text, p_exact uuid)
 RETURNS TABLE(row_id uuid, sort_at timestamp with time zone, payload jsonb)
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
 SELECT r.row_id,r.sort_at,r.payload||jsonb_build_object(
 'channel_name',d.display_name,'own_phone',d.own_phone,
 'assigned_agent_id',ap.user_id,'assigned_agent_name',ap.full_name,'assigned_to_me',coalesce(c.assigned_agent_id=p_actor,false))
 FROM public.inbox_read_thread_rows(p_account,p_scope,p_channel,NULL,NULL,p_status,NULL) r
 JOIN public.conversations c ON c.account_id=p_account AND c.id=(r.payload->>'conversation_id')::uuid
 JOIN public.contacts ct ON ct.account_id=p_account AND ct.id=c.contact_id
 LEFT JOIN public.profiles ap ON ap.account_id=p_account AND ap.user_id=c.assigned_agent_id
 LEFT JOIN public.inbox_read_channel_directory(p_account) d ON d.id=(r.payload->>'channel_id')::uuid
 WHERE (p_exact IS NULL OR r.row_id=p_exact)
 AND (NOT p_unread OR CASE WHEN r.payload->>'scope'='unknown' THEN coalesce((r.payload->>'legacy_crm_unread')::bigint,0)>0 ELSE coalesce((r.payload->>'unread_count_known')::bigint,0)>0 END)
 AND (p_assignment='all' OR (p_assignment='mine' AND c.assigned_agent_id=p_actor) OR (p_assignment='unassigned' AND c.assigned_agent_id IS NULL))
 AND (p_company IS NULL OR btrim(ct.company)=p_company)
 AND (coalesce(cardinality(p_tags),0)=0 OR EXISTS(SELECT 1 FROM public.contact_tags x JOIN public.tags tg ON tg.id=x.tag_id AND tg.account_id=p_account WHERE x.contact_id=ct.id AND tg.id=ANY(p_tags)))
 AND (p_search IS NULL OR strpos(lower(concat_ws(' ',ct.name,ct.phone,ct.company,r.payload->>'preview')),lower(p_search))>0)
$function$
```

## openwa_claim_signed_intake_v2(boolean)
Owner: postgres; ACL: `{postgres=X/postgres,service_role=X/postgres}`; comment: null; definition MD5: `ddecf62f66473558304bdf55c64cc79a`.

```sql
CREATE OR REPLACE FUNCTION public.openwa_claim_signed_intake_v2(p_canonical boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE candidate record;
BEGIN
 IF p_canonical IS NULL THEN RAISE EXCEPTION 'OPENWA_INTAKE_MODE_REQUIRED' USING ERRCODE='22023'; END IF;
 IF p_canonical THEN
  FOR candidate IN SELECT q.id,q.account_id,q.connection_id
    FROM public.whatsapp_webhook_event_receipts q
    WHERE q.intake_state='review' AND q.intake_canonical_mode=true
      AND public.openwa_returned_intake_evidence(q.id) IS NOT NULL
    ORDER BY q.received_at,q.id LIMIT 5 FOR UPDATE OF q SKIP LOCKED
  LOOP
   PERFORM public.openwa_recover_returned_intake(candidate.account_id,candidate.connection_id,candidate.id);
  END LOOP;
 END IF;
 -- Retain the single existing FIFO, route-binding and stale-claim pipeline.
 -- A stale running claim swept into review can be reconciled next tick.
 RETURN public.openwa_claim_signed_intake(p_canonical);
END $function$
```
