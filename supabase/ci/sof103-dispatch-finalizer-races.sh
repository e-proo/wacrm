#!/usr/bin/env bash
# Disposable local CI Postgres only. Creates synthetic rows; no provider I/O.
set -euo pipefail
cd "$(dirname "$0")"
db='postgresql://postgres:postgres@127.0.0.1:54322/postgres'
tmp="$(mktemp -d)"
psql_local() { psql "$db" -X -qAt -v ON_ERROR_STOP=1 "$@"; }
cleanup() {
  if [[ -n "${account:-}" ]]; then
    # Remove FK dependants before the exact connection, and isolate cleanup
    # statements so one nonessential cleanup failure cannot skip policy restore.
    psql_local -c "DELETE FROM wacrm_internal.agent_task_normal_test_reservations WHERE account_id='$account'::uuid;
      DELETE FROM public.ai_agent_task_outbound_messages WHERE account_id='$account'::uuid;" >/dev/null || true
    psql_local -c "DELETE FROM public.whatsapp_openwa_activation_state WHERE account_id='$account'::uuid;
      DELETE FROM public.whatsapp_openwa_activation_audit WHERE account_id='$account'::uuid;
      DELETE FROM public.whatsapp_openwa_consent_state WHERE account_id='$account'::uuid;
      DELETE FROM public.whatsapp_openwa_consent_audit WHERE account_id='$account'::uuid;" >/dev/null || true
    psql_local -c "DELETE FROM public.whatsapp_channel_memberships
      WHERE connection_id IN (SELECT id FROM public.whatsapp_connections
        WHERE account_id IN ('$account'::uuid,'$account_b'::uuid));" >/dev/null || true
    psql_local -c "DELETE FROM public.whatsapp_connections WHERE account_id IN ('$account'::uuid,'$account_b'::uuid);" >/dev/null || true
    psql_local -c "DELETE FROM public.whatsapp_openwa_policy_versions WHERE version='$policy_version';" >/dev/null || true
    psql_local -c "UPDATE public.whatsapp_openwa_policy_versions SET is_current=true WHERE version='$previous_policy_version';" >/dev/null || true
    psql_local -c "DELETE FROM auth.users WHERE id IN ('$owner'::uuid,'$owner_b'::uuid,'$viewer'::uuid);" >/dev/null || true
  fi
  rm -rf "$tmp"
}
trap cleanup EXIT

# Build one W07-enabled synthetic account and three exact normal TEST reservations.
IFS='|' read -r account account_b owner owner_b viewer contact conversation connection channel membership run_dispatch reservation_dispatch run_finalizer reservation_finalizer run_claim reservation_claim policy_version previous_policy_version <<< "$(psql_local -F '|' <<'SQL'
BEGIN;
\ir sof103-recipient-consent-fixture.sql
DO $setup$
DECLARE
 a uuid:=current_setting('sof103.a')::uuid;
 actor uuid:=current_setting('sof103.owner_a')::uuid;
 c uuid:=current_setting('sof103.contact_a')::uuid;
 cv uuid:=current_setting('sof103.conversation_a')::uuid;
 conn uuid:=current_setting('sof103.conn_a')::uuid;
 ch uuid:=current_setting('sof103.channel_a')::uuid;
 member_id uuid:=current_setting('sof103.member_a')::uuid;
 model_conn uuid:=gen_random_uuid(); agent uuid:=gen_random_uuid(); rev uuid:=gen_random_uuid();
 tasks uuid[]:=ARRAY[gen_random_uuid(),gen_random_uuid(),gen_random_uuid()];
 targets uuid[]:=ARRAY[gen_random_uuid(),gen_random_uuid(),gen_random_uuid()];
 runs uuid[]; reservations uuid[]:=ARRAY[gen_random_uuid(),gen_random_uuid(),gen_random_uuid()];
 workers text[]:=ARRAY['sof103-w07-worker','sof103-finalizer-worker','sof103-claim-worker'];
 version text:='sof103-race-w07-'||substr(a::text,1,8);
 previous_policy_version text;
 owner_b uuid;
 viewer uuid:=current_setting('sof103.viewer_a')::uuid;
 result jsonb; i integer;
BEGIN
 INSERT INTO public.ai_provider_connections(id,account_id,name,preset_id,protocol,api_root,encrypted_api_key,connection_fingerprint,status)
 VALUES(model_conn,a,'SOF103 race model','sof103-ci','openai','https://example.test/v1','synthetic-ci-key','sof103-race-'||model_conn::text,'verified');
 INSERT INTO public.ai_agents(id,account_id,slug,name,purpose,status)
 VALUES(agent,a,'sof103-race-'||substr(agent::text,1,8),'SOF103 race agent','custom','active');
 INSERT INTO public.ai_agent_revisions(id,account_id,agent_id,revision_number,status,provider_connection_id,model)
 VALUES(rev,a,agent,1,'published',model_conn,'synthetic-model');
 UPDATE public.ai_agents SET published_revision_id=rev WHERE id=agent;
 INSERT INTO public.ai_runtime_policies(account_id,multi_agent_enabled,admin_plane_enabled,native_tools_enabled,
   proposal_tools_enabled,recovery_worker_enabled,outbound_task_delivery_enabled,kill_switch,task_worker_enabled,
   max_runs_per_minute,daily_message_budget,updated_by)
 VALUES(a,true,true,true,true,true,true,false,true,100,10,actor)
 ON CONFLICT(account_id) DO UPDATE SET multi_agent_enabled=true,admin_plane_enabled=true,native_tools_enabled=true,
   proposal_tools_enabled=true,recovery_worker_enabled=true,outbound_task_delivery_enabled=true,
   kill_switch=false,task_worker_enabled=true,max_runs_per_minute=100,daily_message_budget=10,updated_by=actor;
 INSERT INTO public.whatsapp_connection_guardrails(connection_id,account_id,pilot_enabled,manual_paused,circuit_open_until)
 VALUES(conn,a,false,false,NULL)
 ON CONFLICT(connection_id) DO UPDATE SET pilot_enabled=false,manual_paused=false,circuit_open_until=NULL;

 SELECT user_id INTO owner_b FROM public.profiles
   WHERE account_id=current_setting('sof103.b')::uuid AND account_role='owner' LIMIT 1;
 SELECT p.version INTO previous_policy_version FROM public.whatsapp_openwa_policy_versions p
   WHERE p.is_current IS TRUE LIMIT 1;
 UPDATE public.whatsapp_openwa_policy_versions SET is_current=false WHERE is_current IS TRUE;
 INSERT INTO public.whatsapp_openwa_policy_versions(version,digest,approved_at,approval_ref,is_current)
 VALUES(version,repeat('d',64),clock_timestamp(),'SOF103-race-rollback-only',true);

 FOR i IN 1..3 LOOP
   INSERT INTO public.ai_agent_tasks(id,account_id,task_type,task_type_version,agent_id,agent_revision_id,
     trigger_type,status,objective,task_context,target_policy,channel,max_targets,max_attempts_per_target,
     budget_policy,idempotency_key,correlation_id,created_by)
   VALUES(tasks[i],a,'coverage.sourcing',1,agent,rev,'manual','running','Synthetic SOF103 race fixture','{}',
     jsonb_build_object('whatsappConnectionId',conn::text,'selectedContactIds',jsonb_build_array(c::text)),
     'whatsapp',1,1,'{}','sof103-race-task-'||tasks[i]::text,'sof103-race-correlation-'||tasks[i]::text,actor);
   INSERT INTO public.ai_agent_task_targets(id,account_id,task_id,contact_id,counterparty_role,status,
     conversation_id,attempt_count,idempotency_key)
   VALUES(targets[i],a,tasks[i],c,'supplier','in_progress',cv,1,'sof103-race-target-'||targets[i]::text);
   runs:=array_append(runs,public.create_agent_execution(a,cv,NULL,agent,rev,model_conn,NULL,
     'SOF103 race fixture','customer','outbound',tasks[i],targets[i],'task_target','attempt:1',
     'supplier','sof103-race-run-'||tasks[i]::text));
   INSERT INTO wacrm_internal.agent_task_normal_test_scope(account_id,slot,task_id,target_id,contact_id,
     conversation_id,connection_id,channel_id,membership_id,approved_by,expires_at)
   VALUES(a,i,tasks[i],targets[i],c,cv,conn,ch,member_id,actor,clock_timestamp()+interval '10 minutes');
 END LOOP;

 SET LOCAL ROLE service_role;
 result:=public.record_agent_task_recipient_consent(a,c,conn,ch,member_id,actor,'grant',
   gen_random_uuid(),0,decode(repeat('a',64),'hex'),clock_timestamp()-interval '1 minute',
   clock_timestamp()+interval '10 minutes');
 IF result->>'updated' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'race recipient consent fixture failed: %',result; END IF;
 result:=public.set_openwa_operational_consent(a,actor,'accept',version,repeat('d',64),0,gen_random_uuid());
 IF result->>'updated' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'race W07 owner acceptance failed: %',result; END IF;
 result:=public.set_openwa_operational_activation(a,conn,actor,'enabled',0,gen_random_uuid());
 IF result->>'updated' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'race W07 activation failed: %',result; END IF;

 FOR i IN 1..3 LOOP
   IF public.claim_agent_run(runs[i],workers[i],300)<>'claimed' THEN
     RAISE EXCEPTION 'race run claim failed at slot %',i;
   END IF;
   result:=public.reserve_normal_test_agent_task_outbound_message_v1(runs[i],
     'coverage.sourcing_message',1,'text','synthetic race fixture',NULL,NULL,'[]',0,60,1440,true,
     conn,ch,member_id,decode(repeat('a',64),'hex'));
   IF result->>'reserved' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'race reservation failed at slot %: %',i,result; END IF;
   reservations[i]:=(result->>'reservation_id')::uuid;
 END LOOP;
 result:=public.claim_normal_test_agent_task_outbound_message_v1(
   reservations[1],workers[1],180,ch,member_id,decode(repeat('a',64),'hex'));
 IF result->>'claimed' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'W07 race dispatch reservation claim failed: %',result; END IF;
 RESET ROLE;

 PERFORM set_config('sof103.race_account',a::text,true);
 PERFORM set_config('sof103.race_owner',actor::text,true);
 PERFORM set_config('sof103.race_contact',c::text,true);
 PERFORM set_config('sof103.race_conversation',cv::text,true);
 PERFORM set_config('sof103.race_connection',conn::text,true);
 PERFORM set_config('sof103.race_channel',ch::text,true);
 PERFORM set_config('sof103.race_membership',member_id::text,true);
 PERFORM set_config('sof103.race_run_dispatch',runs[1]::text,true);
 PERFORM set_config('sof103.race_res_dispatch',reservations[1]::text,true);
 PERFORM set_config('sof103.race_run_finalizer',runs[2]::text,true);
 PERFORM set_config('sof103.race_res_finalizer',reservations[2]::text,true);
 PERFORM set_config('sof103.race_run_claim',runs[3]::text,true);
 PERFORM set_config('sof103.race_res_claim',reservations[3]::text,true);
 PERFORM set_config('sof103.race_policy_version',version,true);
 PERFORM set_config('sof103.race_account_b',current_setting('sof103.b'),true);
 PERFORM set_config('sof103.race_owner_b',owner_b::text,true);
 PERFORM set_config('sof103.race_viewer',viewer::text,true);
 PERFORM set_config('sof103.race_previous_policy',COALESCE(previous_policy_version,''),true);
END $setup$;
SELECT current_setting('sof103.race_account'),current_setting('sof103.race_account_b'),
 current_setting('sof103.race_owner'),current_setting('sof103.race_owner_b'),
 current_setting('sof103.race_viewer'),current_setting('sof103.race_contact'),
 current_setting('sof103.race_conversation'),current_setting('sof103.race_connection'),
 current_setting('sof103.race_channel'),current_setting('sof103.race_membership'),
 current_setting('sof103.race_run_dispatch'),current_setting('sof103.race_res_dispatch'),
 current_setting('sof103.race_run_finalizer'),current_setting('sof103.race_res_finalizer'),
 current_setting('sof103.race_run_claim'),current_setting('sof103.race_res_claim'),
 current_setting('sof103.race_policy_version'),current_setting('sof103.race_previous_policy');
COMMIT;
SQL
)"
test -n "$policy_version"

dispatch_sql() {
  local run="$1" reservation="$2" hold="$3"
  psql_local -v account="$account" -v run="$run" -v reservation="$reservation" \
    -v contact="$contact" -v conversation="$conversation" -v connection="$connection" \
    -v channel="$channel" -v membership="$membership" -v hold="$hold" <<'SQL'
BEGIN;
SET LOCAL ROLE service_role;
SELECT public.begin_normal_test_agent_task_dispatch_v1(
 :'account'::uuid,:'run'::uuid,:'reservation'::uuid,'sof103-w07-worker',
 :'contact'::uuid,:'conversation'::uuid,:'connection'::uuid,:'channel'::uuid,
 :'membership'::uuid,decode(repeat('a',64),'hex'));
SELECT pg_sleep(:'hold'::numeric);
COMMIT;
SQL
}
owner_sql() {
  local action="$1" revision="$2" hold="$3"
  psql_local -v account="$account" -v owner="$owner" -v action="$action" \
    -v revision="$revision" -v version="$policy_version" -v hold="$hold" <<'SQL'
BEGIN;
SET LOCAL ROLE service_role;
SELECT public.set_openwa_operational_consent(
 :'account'::uuid,:'owner'::uuid,:'action',
 CASE WHEN :'action'='accept' THEN :'version' ELSE NULL END,
 CASE WHEN :'action'='accept' THEN repeat('d',64) ELSE NULL END,
 :'revision'::bigint,gen_random_uuid());
SELECT pg_sleep(:'hold'::numeric);
COMMIT;
SQL
}
activation_sql() {
  local status="$1" revision="$2" hold="$3"
  psql_local -v account="$account" -v owner="$owner" -v connection="$connection" \
    -v status="$status" -v revision="$revision" -v hold="$hold" <<'SQL'
BEGIN;
SET LOCAL ROLE service_role;
SELECT public.set_openwa_operational_activation(
 :'account'::uuid,:'connection'::uuid,:'owner'::uuid,:'status',
 :'revision'::bigint,gen_random_uuid());
SELECT pg_sleep(:'hold'::numeric);
COMMIT;
SQL
}
reset_dispatch_marker() {
  psql_local -c "UPDATE wacrm_internal.agent_task_normal_test_reservations
    SET dispatch_started_at=NULL WHERE reservation_id='$reservation_dispatch'::uuid" >/dev/null
}
race() {
  local first_app="$1" first_sql="$2" second_app="$3" second_sql="$4" expected="$5"
  PGAPPNAME="$first_app" psql_local -c "$first_sql" >"$tmp/$first_app" &
  local first_pid=$! ready=false
  for _ in $(seq 1 80); do
    if [[ "$(psql_local -c "SELECT count(*) FROM pg_stat_activity WHERE application_name='$first_app' AND wait_event='PgSleep'")" == "1" ]]; then
      ready=true; break
    fi
    sleep .1
  done
  [[ "$ready" == true ]] || { wait "$first_pid" || true; echo "first race participant did not hold lock: $first_app" >&2; exit 1; }
  PGAPPNAME="$second_app" psql_local -c "$second_sql" >"$tmp/$second_app" &
  local second_pid=$! blocked=false
  for _ in $(seq 1 80); do
    if [[ "$(psql_local -c "SELECT count(*) FROM pg_stat_activity WHERE application_name='$second_app' AND wait_event_type='Lock'")" == "1" ]]; then
      blocked=true; break
    fi
    sleep .1
  done
  wait "$first_pid"
  wait "$second_pid"
  [[ "$blocked" == true ]] || { cat "$tmp/$first_app" "$tmp/$second_app" >&2; echo "second participant did not wait on a lock" >&2; exit 1; }
  grep -q "$expected" "$tmp/$second_app" || { cat "$tmp/$first_app" "$tmp/$second_app" >&2; echo "unexpected race result: $expected" >&2; exit 1; }
}

# W07 owner revoke wins: dispatch waits, then denies without setting the marker.
race sof103-owner-revoke-first \
  "BEGIN; SET ROLE service_role; SELECT public.set_openwa_operational_consent('$account'::uuid,'$owner'::uuid,'revoke',NULL,NULL,1,gen_random_uuid()); SELECT pg_sleep(2); COMMIT;" \
  sof103-dispatch-after-revoke \
  "BEGIN; SET ROLE service_role; SELECT public.begin_normal_test_agent_task_dispatch_v1('$account'::uuid,'$run_dispatch'::uuid,'$reservation_dispatch'::uuid,'sof103-w07-worker','$contact'::uuid,'$conversation'::uuid,'$connection'::uuid,'$channel'::uuid,'$membership'::uuid,decode(repeat('a',64),'hex')); COMMIT;" \
  "w07_owner_consent_required"
[[ "$(psql_local -c "SELECT dispatch_started_at IS NULL FROM wacrm_internal.agent_task_normal_test_reservations WHERE reservation_id='$reservation_dispatch'::uuid")" == "t" ]]

# Dispatch wins the W07 lock; a later owner revoke cannot recall an in-flight start.
owner_sql accept 2 0 >/dev/null
activation_sql enabled 1 0 >/dev/null
race sof103-dispatch-before-revoke \
  "BEGIN; SET ROLE service_role; SELECT public.begin_normal_test_agent_task_dispatch_v1('$account'::uuid,'$run_dispatch'::uuid,'$reservation_dispatch'::uuid,'sof103-w07-worker','$contact'::uuid,'$conversation'::uuid,'$connection'::uuid,'$channel'::uuid,'$membership'::uuid,decode(repeat('a',64),'hex')); SELECT pg_sleep(2); COMMIT;" \
  sof103-owner-revoke-after-dispatch \
  "BEGIN; SET ROLE service_role; SELECT public.set_openwa_operational_consent('$account'::uuid,'$owner'::uuid,'revoke',NULL,NULL,3,gen_random_uuid()); COMMIT;" \
  '"updated": true'
[[ "$(psql_local -c "SELECT dispatch_started_at IS NOT NULL FROM wacrm_internal.agent_task_normal_test_reservations WHERE reservation_id='$reservation_dispatch'::uuid")" == "t" ]]
reset_dispatch_marker

# Exact-session disable wins: dispatch waits and is denied.
owner_sql accept 4 0 >/dev/null
activation_sql enabled 2 0 >/dev/null
race sof103-session-disable-first \
  "BEGIN; SET ROLE service_role; SELECT public.set_openwa_operational_activation('$account'::uuid,'$connection'::uuid,'$owner'::uuid,'disabled',3,gen_random_uuid()); SELECT pg_sleep(2); COMMIT;" \
  sof103-dispatch-after-disable \
  "BEGIN; SET ROLE service_role; SELECT public.begin_normal_test_agent_task_dispatch_v1('$account'::uuid,'$run_dispatch'::uuid,'$reservation_dispatch'::uuid,'sof103-w07-worker','$contact'::uuid,'$conversation'::uuid,'$connection'::uuid,'$channel'::uuid,'$membership'::uuid,decode(repeat('a',64),'hex')); COMMIT;" \
  "w07_session_not_enabled"
[[ "$(psql_local -c "SELECT dispatch_started_at IS NULL FROM wacrm_internal.agent_task_normal_test_reservations WHERE reservation_id='$reservation_dispatch'::uuid")" == "t" ]]

# Dispatch wins before exact-session disable: the started operation remains in flight.
owner_sql accept 5 0 >/dev/null
activation_sql enabled 4 0 >/dev/null
race sof103-dispatch-before-disable \
  "BEGIN; SET ROLE service_role; SELECT public.begin_normal_test_agent_task_dispatch_v1('$account'::uuid,'$run_dispatch'::uuid,'$reservation_dispatch'::uuid,'sof103-w07-worker','$contact'::uuid,'$conversation'::uuid,'$connection'::uuid,'$channel'::uuid,'$membership'::uuid,decode(repeat('a',64),'hex')); SELECT pg_sleep(2); COMMIT;" \
  sof103-session-disable-after-dispatch \
  "BEGIN; SET ROLE service_role; SELECT public.set_openwa_operational_activation('$account'::uuid,'$connection'::uuid,'$owner'::uuid,'disabled',5,gen_random_uuid()); COMMIT;" \
  '"updated": true'
[[ "$(psql_local -c "SELECT dispatch_started_at IS NOT NULL FROM wacrm_internal.agent_task_normal_test_reservations WHERE reservation_id='$reservation_dispatch'::uuid")" == "t" ]]

# SOF-112: preclaim finalizer wins the reservation row lock; concurrent claim
# sees a terminal row and cannot start provider dispatch.
race sof103-finalizer-wins \
  "BEGIN; SET ROLE service_role; SELECT public.finalize_normal_test_agent_task_preclaim_denial_v1('$account'::uuid,'$reservation_finalizer'::uuid,'sof103-finalizer-worker','normal_test_policy_not_enabled'); SELECT pg_sleep(2); COMMIT;" \
  sof103-claim-after-finalizer \
  "BEGIN; SET ROLE service_role; SELECT public.claim_normal_test_agent_task_outbound_message_v1('$reservation_finalizer'::uuid,'sof103-finalizer-worker',180,'$channel'::uuid,'$membership'::uuid,decode(repeat('a',64),'hex')); COMMIT;" \
  '"reason": "failed"'
[[ "$(psql_local -c "SELECT status FROM public.ai_agent_task_outbound_messages WHERE id='$reservation_finalizer'::uuid")" == "failed" ]]
[[ "$(psql_local -c "SELECT status FROM public.ai_agent_runs WHERE id='$run_finalizer'::uuid")" == "failed" ]]
[[ "$(psql_local -c "SELECT status FROM public.ai_agent_task_targets WHERE id=(SELECT task_target_id FROM public.ai_agent_runs WHERE id='$run_finalizer'::uuid)")" == "exhausted" ]]

# SOF-112: claim wins first; finalizer must return claim_already_started and
# must not assert provider_dispatch_attempted=false or rewrite the row.
race sof103-claim-wins \
  "BEGIN; SET ROLE service_role; SELECT public.claim_normal_test_agent_task_outbound_message_v1('$reservation_claim'::uuid,'sof103-claim-worker',180,'$channel'::uuid,'$membership'::uuid,decode(repeat('a',64),'hex')); SELECT pg_sleep(2); COMMIT;" \
  sof103-finalizer-after-claim \
  "BEGIN; SET ROLE service_role; SELECT public.finalize_normal_test_agent_task_preclaim_denial_v1('$account'::uuid,'$reservation_claim'::uuid,'sof103-claim-worker','normal_test_policy_not_enabled'); COMMIT;" \
  "claim_already_started"
psql_local -c "SET ROLE service_role;
  SELECT public.mark_normal_test_agent_task_preclaim_reconciliation_v1(
    '$account'::uuid,'$reservation_claim'::uuid,'sof103-claim-worker',
    'normal_test_claim_outcome_unknown','claim won but dispatch outcome was not advanced in this test');" >/dev/null
[[ "$(psql_local -c "SELECT status FROM public.ai_agent_task_outbound_messages WHERE id='$reservation_claim'::uuid")" == "requires_reconciliation" ]]
[[ "$(psql_local -c "SELECT status FROM public.ai_agent_runs WHERE id='$run_claim'::uuid")" == "failed" ]]
[[ "$(psql_local -c "SELECT claimed_by IS NULL AND lease_expires_at IS NULL FROM public.ai_agent_runs WHERE id='$run_claim'::uuid")" == "t" ]]
[[ "$(psql_local -c "SELECT claimed_by IS NULL AND lease_expires_at IS NULL FROM public.ai_agent_task_outbound_messages WHERE id='$reservation_claim'::uuid")" == "t" ]]
[[ "$(psql_local -c "SELECT failure_code FROM public.ai_agent_task_targets WHERE id=(SELECT task_target_id FROM public.ai_agent_runs WHERE id='$run_claim'::uuid)")" == "OUTBOUND_REQUIRES_RECONCILIATION" ]]

echo 'SOF-103A W07 revoke/disable dispatch races and SOF-103B claim/finalizer races passed'
