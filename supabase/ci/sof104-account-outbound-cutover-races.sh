#!/usr/bin/env bash
# SOF-104: real two-session account cutover races on disposable local CI Postgres.
# Synthetic rows only. This script never calls Meta/OpenWA or any provider.
set -euo pipefail
cd "$(dirname "$0")"
db='postgresql://postgres:postgres@127.0.0.1:54322/postgres'
tmp="$(mktemp -d)"
psql_local() { psql "$db" -X -qAt -v ON_ERROR_STOP=1 "$@"; }
cleanup() {
  if [[ -n "${account:-}" ]]; then
    psql_local -c "DELETE FROM wacrm_internal.agent_task_normal_test_reservations WHERE account_id='$account'::uuid;
      DELETE FROM wacrm_internal.agent_task_normal_test_scope WHERE account_id='$account'::uuid;
      DELETE FROM wacrm_internal.agent_task_recipient_consent_events WHERE account_id='$account'::uuid;
      DELETE FROM public.ai_agent_task_outbound_messages WHERE account_id='$account'::uuid;" >/dev/null || true
    psql_local -c "DELETE FROM public.whatsapp_openwa_activation_state WHERE account_id='$account'::uuid;
      DELETE FROM public.whatsapp_openwa_activation_audit WHERE account_id='$account'::uuid;
      DELETE FROM public.whatsapp_openwa_consent_state WHERE account_id='$account'::uuid;
      DELETE FROM public.whatsapp_openwa_consent_audit WHERE account_id='$account'::uuid;" >/dev/null || true
    psql_local -c "DELETE FROM public.whatsapp_channel_memberships
      WHERE connection_id IN (SELECT id FROM public.whatsapp_connections
        WHERE account_id IN ('$account'::uuid,'$account_b'::uuid));" >/dev/null || true
    psql_local -c "DELETE FROM public.whatsapp_connections
      WHERE account_id IN ('$account'::uuid,'$account_b'::uuid);" >/dev/null || true
    psql_local -c "DELETE FROM public.accounts WHERE id IN ('$account'::uuid,'$account_b'::uuid);" >/dev/null || true
    psql_local -c "DELETE FROM public.whatsapp_openwa_policy_versions WHERE version='$policy_version';" >/dev/null || true
    psql_local -c "UPDATE public.whatsapp_openwa_policy_versions
      SET is_current=true WHERE version='$previous_policy_version';" >/dev/null || true
    # The local DB is disposable. Keep auth-linked fixture rows if any remaining
    # account FK prevents full teardown; Supabase db reset destroys this database.
  fi
  rm -rf "$tmp"
}
trap cleanup EXIT

# Create two Normal TEST reservations plus one legacy bound reservation.
IFS='|' read -r account account_b owner owner_b viewer contact conversation connection channel membership policy_version previous_policy_version run_claim reservation_claim run_dispatch reservation_dispatch run_legacy reservation_legacy <<< "$(psql_local -F '|' <<'SQL'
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
  model_conn uuid:=gen_random_uuid();
  agent uuid:=gen_random_uuid();
  rev uuid:=gen_random_uuid();
  task_claim uuid:=gen_random_uuid();
  task_dispatch uuid:=gen_random_uuid();
  task_legacy uuid:=gen_random_uuid();
  target_claim uuid:=gen_random_uuid();
  target_dispatch uuid:=gen_random_uuid();
  target_legacy uuid:=gen_random_uuid();
  run_claim uuid;
  run_dispatch uuid;
  run_legacy uuid;
  reservation_claim uuid;
  reservation_dispatch uuid;
  reservation_legacy uuid;
  policy_version text:='sof104-cutover-'||substr(a::text,1,8);
  previous_policy_version text;
  owner_b uuid;
  viewer uuid:=current_setting('sof103.viewer_a')::uuid;
  result jsonb;
BEGIN
  INSERT INTO public.ai_provider_connections(
    id,account_id,name,preset_id,protocol,api_root,encrypted_api_key,connection_fingerprint,status
  ) VALUES (
    model_conn,a,'SOF104 race model','sof104-ci','openai','https://example.test/v1',
    'synthetic-ci-key','sof104-race-'||model_conn::text,'verified'
  );
  INSERT INTO public.ai_agents(id,account_id,slug,name,purpose,status)
  VALUES(agent,a,'sof104-race-'||substr(agent::text,1,8),'SOF104 race agent','custom','active');
  INSERT INTO public.ai_agent_revisions(
    id,account_id,agent_id,revision_number,status,provider_connection_id,model
  ) VALUES(rev,a,agent,1,'published',model_conn,'synthetic-model');
  UPDATE public.ai_agents SET published_revision_id=rev WHERE id=agent;

  INSERT INTO public.ai_runtime_policies(
    account_id,multi_agent_enabled,admin_plane_enabled,native_tools_enabled,
    proposal_tools_enabled,recovery_worker_enabled,outbound_task_delivery_enabled,
    kill_switch,task_worker_enabled,max_runs_per_minute,daily_message_budget,updated_by
  ) VALUES(a,true,true,true,true,true,true,false,true,100,10,actor)
  ON CONFLICT(account_id) DO UPDATE SET
    multi_agent_enabled=true,admin_plane_enabled=true,native_tools_enabled=true,
    proposal_tools_enabled=true,recovery_worker_enabled=true,outbound_task_delivery_enabled=true,
    kill_switch=false,task_worker_enabled=true,max_runs_per_minute=100,
    daily_message_budget=10,updated_by=actor;

  INSERT INTO public.ai_agent_scope_controls(
    account_id,scope_type,scope_key,is_enabled,daily_run_limit,daily_target_limit,daily_message_limit,created_by
  ) VALUES(a,'channel','whatsapp',true,5,5,10,actor)
  ON CONFLICT(account_id,scope_type,scope_key) DO UPDATE SET
    is_enabled=true,daily_run_limit=5,daily_target_limit=5,daily_message_limit=10,updated_at=now();

  INSERT INTO public.whatsapp_connection_guardrails(
    connection_id,account_id,pilot_enabled,manual_paused,circuit_open_until
  ) VALUES(conn,a,false,false,NULL)
  ON CONFLICT(connection_id) DO UPDATE SET pilot_enabled=false,manual_paused=false,circuit_open_until=NULL;

  -- A same-connection inbound event allows the synthetic legacy bound reservation.
  INSERT INTO public.messages(
    conversation_id,sender_type,content_type,content_text,status,provider,connection_id,created_at
  ) VALUES(cv,'customer','text','synthetic SOF104 inbound','sent','openwa',conn,clock_timestamp());

  SELECT user_id INTO owner_b FROM public.profiles
    WHERE account_id=current_setting('sof103.b')::uuid AND account_role='owner' LIMIT 1;
  SELECT p.version INTO previous_policy_version FROM public.whatsapp_openwa_policy_versions p
    WHERE p.is_current IS TRUE LIMIT 1;
  UPDATE public.whatsapp_openwa_policy_versions SET is_current=false WHERE is_current IS TRUE;
  INSERT INTO public.whatsapp_openwa_policy_versions(version,digest,approved_at,approval_ref,is_current)
  VALUES(policy_version,repeat('d',64),clock_timestamp(),'SOF104-race-rollback-only',true);

  INSERT INTO public.ai_agent_tasks(
    id,account_id,task_type,task_type_version,agent_id,agent_revision_id,trigger_type,status,
    objective,task_context,target_policy,channel,max_targets,max_attempts_per_target,budget_policy,
    idempotency_key,correlation_id,created_by
  ) VALUES
    (task_claim,a,'coverage.sourcing',1,agent,rev,'manual','running','SOF104 normal claim race','{}',
     jsonb_build_object('whatsappConnectionId',conn::text,'selectedContactIds',jsonb_build_array(c::text)),
     'whatsapp',1,1,'{}','sof104-normal-claim-'||task_claim::text,'sof104-normal-claim-correlation',actor),
    (task_dispatch,a,'coverage.sourcing',1,agent,rev,'manual','running','SOF104 normal dispatch race','{}',
     jsonb_build_object('whatsappConnectionId',conn::text,'selectedContactIds',jsonb_build_array(c::text)),
     'whatsapp',1,1,'{}','sof104-normal-dispatch-'||task_dispatch::text,'sof104-normal-dispatch-correlation',actor),
    (task_legacy,a,'coverage.sourcing',1,agent,rev,'manual','running','SOF104 legacy claim race','{}',
     jsonb_build_object('whatsappConnectionId',conn::text,'selectedContactIds',jsonb_build_array(c::text)),
     'whatsapp',1,1,'{}','sof104-legacy-'||task_legacy::text,'sof104-legacy-correlation',actor);

  INSERT INTO public.ai_agent_task_targets(
    id,account_id,task_id,contact_id,counterparty_role,status,conversation_id,attempt_count,idempotency_key
  ) VALUES
    (target_claim,a,task_claim,c,'supplier','in_progress',cv,1,'sof104-normal-claim-target'),
    (target_dispatch,a,task_dispatch,c,'supplier','in_progress',cv,1,'sof104-normal-dispatch-target'),
    (target_legacy,a,task_legacy,c,'supplier','in_progress',cv,1,'sof104-legacy-target');

  run_claim:=public.create_agent_execution(a,cv,NULL,agent,rev,model_conn,NULL,
    'SOF104 normal claim','customer','outbound',task_claim,target_claim,'task_target','attempt:1',
    'supplier','sof104-normal-claim-run');
  run_dispatch:=public.create_agent_execution(a,cv,NULL,agent,rev,model_conn,NULL,
    'SOF104 normal dispatch','customer','outbound',task_dispatch,target_dispatch,'task_target','attempt:1',
    'supplier','sof104-normal-dispatch-run');
  run_legacy:=public.create_agent_execution(a,cv,NULL,agent,rev,model_conn,NULL,
    'SOF104 legacy','customer','outbound',task_legacy,target_legacy,'task_target','attempt:1',
    'supplier','sof104-legacy-run');

  INSERT INTO wacrm_internal.agent_task_normal_test_scope(
    account_id,slot,task_id,target_id,contact_id,conversation_id,connection_id,channel_id,
    membership_id,approved_by,expires_at
  ) VALUES
    (a,1,task_claim,target_claim,c,cv,conn,ch,member_id,actor,clock_timestamp()+interval '10 minutes'),
    (a,2,task_dispatch,target_dispatch,c,cv,conn,ch,member_id,actor,clock_timestamp()+interval '10 minutes');

  SET LOCAL ROLE service_role;
  result:=public.record_agent_task_recipient_consent(a,c,conn,ch,member_id,actor,'grant',
    gen_random_uuid(),0,decode(repeat('a',64),'hex'),clock_timestamp()-interval '1 minute',
    clock_timestamp()+interval '10 minutes');
  IF result->>'updated' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'SOF104 recipient consent fixture failed: %',result;
  END IF;
  result:=public.set_openwa_operational_consent(a,actor,'accept',policy_version,repeat('d',64),0,gen_random_uuid());
  IF result->>'updated' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'SOF104 W07 owner acceptance failed: %',result;
  END IF;
  result:=public.set_openwa_operational_activation(a,conn,actor,'enabled',0,gen_random_uuid());
  IF result->>'updated' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'SOF104 W07 activation failed: %',result;
  END IF;

  IF public.claim_agent_run(run_claim,'sof104-normal-claim-worker',300)<>'claimed'
     OR public.claim_agent_run(run_dispatch,'sof104-normal-dispatch-worker',300)<>'claimed'
     OR public.claim_agent_run(run_legacy,'sof104-legacy-worker',300)<>'claimed' THEN
    RAISE EXCEPTION 'SOF104 synthetic Agent Run claim failed';
  END IF;

  result:=public.reserve_normal_test_agent_task_outbound_message_v1(
    run_claim,'coverage.sourcing_message',1,'text','synthetic SOF104 claim fixture',
    NULL,NULL,'[]',0,60,1440,true,conn,ch,member_id,decode(repeat('a',64),'hex'));
  IF result->>'reserved' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'SOF104 normal claim reservation failed: %',result;
  END IF;
  reservation_claim:=(result->>'reservation_id')::uuid;

  result:=public.reserve_normal_test_agent_task_outbound_message_v1(
    run_dispatch,'coverage.sourcing_message',1,'text','synthetic SOF104 dispatch fixture',
    NULL,NULL,'[]',0,60,1440,true,conn,ch,member_id,decode(repeat('a',64),'hex'));
  IF result->>'reserved' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'SOF104 normal dispatch reservation failed: %',result;
  END IF;
  reservation_dispatch:=(result->>'reservation_id')::uuid;

  result:=public.reserve_bound_agent_task_outbound_message(
    run_legacy,'coverage.sourcing_message',1,'text','synthetic SOF104 legacy fixture',
    NULL,NULL,'[]',0,60,1440,true);
  IF result->>'reserved' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'SOF104 legacy bound reservation failed: %',result;
  END IF;
  reservation_legacy:=(result->>'reservation_id')::uuid;
  RESET ROLE;

  PERFORM set_config('sof104.account',a::text,true);
  PERFORM set_config('sof104.account_b',current_setting('sof103.b'),true);
  PERFORM set_config('sof104.owner',actor::text,true);
  PERFORM set_config('sof104.owner_b',owner_b::text,true);
  PERFORM set_config('sof104.viewer',viewer::text,true);
  PERFORM set_config('sof104.contact',c::text,true);
  PERFORM set_config('sof104.conversation',cv::text,true);
  PERFORM set_config('sof104.connection',conn::text,true);
  PERFORM set_config('sof104.channel',ch::text,true);
  PERFORM set_config('sof104.membership',member_id::text,true);
  PERFORM set_config('sof104.policy_version',policy_version,true);
  PERFORM set_config('sof104.previous_policy_version',COALESCE(previous_policy_version,''),true);
  PERFORM set_config('sof104.run_claim',run_claim::text,true);
  PERFORM set_config('sof104.reservation_claim',reservation_claim::text,true);
  PERFORM set_config('sof104.run_dispatch',run_dispatch::text,true);
  PERFORM set_config('sof104.reservation_dispatch',reservation_dispatch::text,true);
  PERFORM set_config('sof104.run_legacy',run_legacy::text,true);
  PERFORM set_config('sof104.reservation_legacy',reservation_legacy::text,true);
END
$setup$;
SELECT current_setting('sof104.account'),current_setting('sof104.account_b'),
 current_setting('sof104.owner'),current_setting('sof104.owner_b'),current_setting('sof104.viewer'),
 current_setting('sof104.contact'),current_setting('sof104.conversation'),current_setting('sof104.connection'),
 current_setting('sof104.channel'),current_setting('sof104.membership'),current_setting('sof104.policy_version'),
 current_setting('sof104.previous_policy_version'),current_setting('sof104.run_claim'),
 current_setting('sof104.reservation_claim'),current_setting('sof104.run_dispatch'),
 current_setting('sof104.reservation_dispatch'),current_setting('sof104.run_legacy'),
 current_setting('sof104.reservation_legacy');
COMMIT;
SQL
)"
test -n "$policy_version"

set_cutover_flags() {
  local enabled="$1"
  psql_local -v account="$account" -v enabled="$enabled" <<'SQL' >/dev/null
UPDATE public.ai_runtime_policies
SET outbound_task_delivery_enabled=:'enabled'::boolean,updated_at=clock_timestamp()
WHERE account_id=:'account'::uuid;
UPDATE public.ai_agent_scope_controls
SET is_enabled=:'enabled'::boolean,updated_at=clock_timestamp()
WHERE account_id=:'account'::uuid AND scope_type='channel' AND scope_key='whatsapp';
SQL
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
  [[ "$blocked" == true ]] || { cat "$tmp/$first_app" "$tmp/$second_app" >&2; echo "second participant did not wait on a lock: $second_app" >&2; exit 1; }
  grep -q "$expected" "$tmp/$second_app" || { cat "$tmp/$first_app" "$tmp/$second_app" >&2; echo "unexpected race result: $expected" >&2; exit 1; }
}

# Verify all three transport boundaries use the shared lock helper.
psql_local <<'SQL'
DO $verify$
BEGIN
  IF position('agent_task_outbound_cutover_enabled_v1' IN
    pg_get_functiondef('public.claim_agent_task_outbound_message(uuid,text,integer)'::regprocedure))=0 THEN
    RAISE EXCEPTION 'SOF104 legacy claim does not use the cutover fence';
  END IF;
  IF position('agent_task_outbound_cutover_enabled_v1' IN
    pg_get_functiondef('public.claim_normal_test_agent_task_outbound_message_v1(uuid,text,integer,uuid,uuid,bytea)'::regprocedure))=0 THEN
    RAISE EXCEPTION 'SOF104 Normal TEST claim does not use the cutover fence';
  END IF;
  IF position('agent_task_outbound_cutover_enabled_v1' IN
    pg_get_functiondef('public.begin_normal_test_agent_task_dispatch_v1(uuid,uuid,uuid,text,uuid,uuid,uuid,uuid,uuid,bytea)'::regprocedure))=0 THEN
    RAISE EXCEPTION 'SOF104 Normal TEST final dispatch does not use the cutover fence';
  END IF;
  IF (SELECT prosecdef FROM pg_proc
      WHERE oid='wacrm_internal.agent_task_outbound_cutover_enabled_v1(uuid)'::regprocedure) THEN
    RAISE EXCEPTION 'SOF104 policy helper must remain SECURITY INVOKER';
  END IF;
  IF NOT has_function_privilege('service_role',
      'wacrm_internal.agent_task_outbound_cutover_enabled_v1(uuid)','EXECUTE')
     OR has_function_privilege('authenticated',
      'wacrm_internal.agent_task_outbound_cutover_enabled_v1(uuid)','EXECUTE')
     OR has_function_privilege('anon',
      'wacrm_internal.agent_task_outbound_cutover_enabled_v1(uuid)','EXECUTE') THEN
    RAISE EXCEPTION 'SOF104 helper grants are not service-role-only';
  END IF;
  IF has_any_column_privilege('service_role','public.ai_runtime_policies','UPDATE')
     OR has_function_privilege('service_role',
       'wacrm_internal.fence_agent_task_outbound_policy_write_v1()','EXECUTE')
     OR has_function_privilege('authenticated',
       'wacrm_internal.fence_agent_task_outbound_policy_write_v1()','EXECUTE')
     OR (SELECT prosecdef FROM pg_proc WHERE
       oid='wacrm_internal.fence_agent_task_outbound_policy_write_v1()'::regprocedure)
     OR (SELECT count(*) FROM pg_trigger
       WHERE tgfoid='wacrm_internal.fence_agent_task_outbound_policy_write_v1()'::regprocedure
       AND tgenabled='O' AND NOT tgisinternal) <> 2 THEN
    RAISE EXCEPTION 'SOF104 writer fence changed runtime write authority or lacks both triggers';
  END IF;
  IF NOT has_column_privilege('service_role','public.ai_runtime_policies','account_id','SELECT')
     OR NOT has_column_privilege('service_role','public.ai_runtime_policies','outbound_task_delivery_enabled','SELECT')
     OR NOT has_column_privilege('service_role','public.ai_agent_scope_controls','account_id','SELECT')
     OR NOT has_column_privilege('service_role','public.ai_agent_scope_controls','scope_type','SELECT')
     OR NOT has_column_privilege('service_role','public.ai_agent_scope_controls','scope_key','SELECT')
     OR NOT has_column_privilege('service_role','public.ai_agent_scope_controls','is_enabled','SELECT')
     OR has_table_privilege('service_role','public.ai_runtime_policies','SELECT') THEN
    -- The historical scope table already has a service table-level SELECT.
    -- The rehearsal separately compares all policy write ACLs to baseline.
    RAISE EXCEPTION 'SOF104 helper read grants are missing or runtime SELECT widened';
  END IF;
END
$verify$;
SQL

# Reserved rows must be visible to cutover readiness before any claim begins.
[[ "$(psql_local -c "SELECT (public.inspect_ai_agent_task_test_cutover_readiness('$account'::uuid)->'counts'->>'reserved_messages')")" == "3" ]]
[[ "$(psql_local -c "SELECT (public.inspect_ai_agent_task_test_cutover_readiness('$account'::uuid)->'blockers') ? 'OUTBOUND_RESERVATIONS_PENDING'")" == "t" ]]

# Normal TEST claim: disable wins the shared account lock, so claim is denied.
race sof104-cutover-disable-first \
  "BEGIN; SET ROLE service_role; SELECT public.set_ai_agent_task_test_cutover_mode('$account'::uuid,'disabled','sof104-race'); SELECT pg_sleep(2); COMMIT;" \
  sof104-normal-claim-after-disable \
  "BEGIN; SET ROLE service_role; SELECT public.claim_normal_test_agent_task_outbound_message_v1('$reservation_claim'::uuid,'sof104-normal-claim-worker',180,'$channel'::uuid,'$membership'::uuid,decode(repeat('a',64),'hex')); COMMIT;" \
  'account_outbound_disabled'
[[ "$(psql_local -c "SELECT status FROM public.ai_agent_task_outbound_messages WHERE id='$reservation_claim'::uuid")" == "reserved" ]]
psql_local -c "SET ROLE service_role; SELECT public.finalize_normal_test_agent_task_preclaim_denial_v1('$account'::uuid,'$reservation_claim'::uuid,'sof104-normal-claim-worker','account_outbound_disabled');" >/dev/null
[[ "$(psql_local -c "SELECT status FROM public.ai_agent_task_outbound_messages WHERE id='$reservation_claim'::uuid")" == "failed" ]]
[[ "$(psql_local -c "SELECT status FROM public.ai_agent_runs WHERE id='$run_claim'::uuid")" == "failed" ]]

# Normal TEST dispatch: the one-shot marker wins first; later cutover is in-flight.
set_cutover_flags true
psql_local -c "SET ROLE service_role;
  SELECT public.claim_normal_test_agent_task_outbound_message_v1(
    '$reservation_dispatch'::uuid,'sof104-normal-dispatch-worker',180,
    '$channel'::uuid,'$membership'::uuid,decode(repeat('a',64),'hex'));" | grep -q '"claimed": true'
race sof104-normal-dispatch-first \
  "BEGIN; SET ROLE service_role; SELECT public.begin_normal_test_agent_task_dispatch_v1('$account'::uuid,'$run_dispatch'::uuid,'$reservation_dispatch'::uuid,'sof104-normal-dispatch-worker','$contact'::uuid,'$conversation'::uuid,'$connection'::uuid,'$channel'::uuid,'$membership'::uuid,decode(repeat('a',64),'hex')); SELECT pg_sleep(2); COMMIT;" \
  sof104-cutover-after-normal-dispatch \
  "BEGIN; SET ROLE service_role; SELECT public.set_ai_agent_task_test_cutover_mode('$account'::uuid,'disabled','sof104-race'); COMMIT;" \
  '"mode": "disabled"'
[[ "$(psql_local -c "SELECT dispatch_started_at IS NOT NULL FROM wacrm_internal.agent_task_normal_test_reservations WHERE reservation_id='$reservation_dispatch'::uuid")" == "t" ]]

# A later normal TEST dispatch must fail closed and be finalized as known-unsent.
psql_local -c "UPDATE wacrm_internal.agent_task_normal_test_reservations SET dispatch_started_at=NULL WHERE reservation_id='$reservation_dispatch'::uuid;" >/dev/null
[[ "$(psql_local -c "SET ROLE service_role; SELECT public.begin_normal_test_agent_task_dispatch_v1('$account'::uuid,'$run_dispatch'::uuid,'$reservation_dispatch'::uuid,'sof104-normal-dispatch-worker','$contact'::uuid,'$conversation'::uuid,'$connection'::uuid,'$channel'::uuid,'$membership'::uuid,decode(repeat('a',64),'hex'));")" == "account_outbound_disabled" ]]
[[ "$(psql_local -c "SELECT dispatch_started_at IS NULL FROM wacrm_internal.agent_task_normal_test_reservations WHERE reservation_id='$reservation_dispatch'::uuid")" == "t" ]]
psql_local -c "SET ROLE service_role; SELECT public.finalize_agent_task_outbound_pre_dispatch_denial('$account'::uuid,'$reservation_dispatch'::uuid,'sof104-normal-dispatch-worker','ACCOUNT_OUTBOUND_DISABLED');" | grep -q 't'
[[ "$(psql_local -c "SELECT status FROM public.ai_agent_task_outbound_messages WHERE id='$reservation_dispatch'::uuid")" == "failed" ]]

# Legacy bound claim wins first: its sending ownership is in flight; cutover waits.
set_cutover_flags true
race sof104-legacy-claim-first \
  "BEGIN; SET ROLE service_role; SELECT public.claim_bound_agent_task_outbound_message('$reservation_legacy'::uuid,'sof104-legacy-worker',120); SELECT pg_sleep(2); COMMIT;" \
  sof104-cutover-after-legacy-claim \
  "BEGIN; SET ROLE service_role; SELECT public.set_ai_agent_task_test_cutover_mode('$account'::uuid,'disabled','sof104-race'); COMMIT;" \
  '"mode": "disabled"'
[[ "$(psql_local -c "SELECT status FROM public.ai_agent_task_outbound_messages WHERE id='$reservation_legacy'::uuid")" == "sending" ]]

# Recreate a known-unsent reserved fixture (no provider was called) and prove
# a disable-first legacy claim is cancelled, never converted to sending.
psql_local -c "UPDATE public.ai_agent_task_outbound_messages
  SET status='reserved',claimed_by=NULL,lease_expires_at=NULL,error_code=NULL,error_detail=NULL
  WHERE id='$reservation_legacy'::uuid AND status='sending';" >/dev/null
race sof104-cutover-disable-before-legacy-claim \
  "BEGIN; SET ROLE service_role; SELECT public.set_ai_agent_task_test_cutover_mode('$account'::uuid,'disabled','sof104-race'); SELECT pg_sleep(2); COMMIT;" \
  sof104-legacy-claim-after-disable \
  "BEGIN; SET ROLE service_role; SELECT public.claim_bound_agent_task_outbound_message('$reservation_legacy'::uuid,'sof104-legacy-worker',120); COMMIT;" \
  'account_outbound_disabled'
[[ "$(psql_local -c "SELECT status FROM public.ai_agent_task_outbound_messages WHERE id='$reservation_legacy'::uuid")" == "cancelled" ]]
[[ "$(psql_local -c "SELECT error_code FROM public.ai_agent_task_outbound_messages WHERE id='$reservation_legacy'::uuid")" == "ACCOUNT_OUTBOUND_DISABLED" ]]

# The policy-write triggers serialize direct DML without giving the caller
# UPDATE authority or having a dispatch reader wait on a policy tuple.
set_cutover_flags true
race sof104-helper-policy-fence-first \
  "BEGIN; SET ROLE service_role; SELECT wacrm_internal.agent_task_outbound_cutover_enabled_v1('$account'::uuid); SELECT pg_sleep(2); COMMIT;" \
  sof104-direct-policy-writer \
  "BEGIN; UPDATE public.ai_runtime_policies SET outbound_task_delivery_enabled=false,updated_at=clock_timestamp() WHERE account_id='$account'::uuid; SELECT 'direct_policy_updated'; COMMIT;" \
  'direct_policy_updated'
grep -q '^t$' "$tmp/sof104-helper-policy-fence-first"
[[ "$(psql_local -c "SET ROLE service_role; SELECT wacrm_internal.agent_task_outbound_cutover_enabled_v1('$account'::uuid)")" == "f" ]]

# A direct scope disable that wins first must be seen after the reader waits.
set_cutover_flags true
race sof104-direct-scope-first \
  "BEGIN; UPDATE public.ai_agent_scope_controls SET is_enabled=false WHERE account_id='$account'::uuid AND scope_type='channel' AND scope_key='whatsapp'; SELECT pg_sleep(2); COMMIT;" \
  sof104-helper-after-direct-scope \
  "BEGIN; SET ROLE service_role; SELECT wacrm_internal.agent_task_outbound_cutover_enabled_v1('$account'::uuid); COMMIT;" \
  '^f$'
set_cutover_flags true
[[ "$(psql_local -c "BEGIN ISOLATION LEVEL REPEATABLE READ; SET ROLE service_role; SELECT wacrm_internal.agent_task_outbound_cutover_enabled_v1('$account'::uuid); ROLLBACK;")" == "f" ]]

echo 'SOF-104 account cutover lock races passed: Normal TEST claim/dispatch, legacy bound claim, both advisory and direct-writer orderings; no provider I/O'
