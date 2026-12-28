#!/usr/bin/env bash
# Only the hard-coded disposable CI loopback DB. Never use an environment URL.
set -Eeuo pipefail
db='postgresql://postgres:postgres@127.0.0.1:54322/postgres'
sql() { PGOPTIONS='-c statement_timeout=25000' psql -X -qAt -v ON_ERROR_STOP=1 "$db" "$@"; }
owner='00000000-0000-4000-8000-000000001141'
admin='00000000-0000-4000-8000-000000001144'
account=$(sql -c "select account_id from public.profiles where user_id='$owner'")
[[ "$account" =~ ^[0-9a-f-]{36}$ ]]
tmp=$(mktemp -d)
pids=()
cleanup() {
  for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null || true; done
  rm -rf "$tmp"
}
trap cleanup EXIT
wait_event() {
  local app=$1 event=$2
  for _ in $(seq 1 100); do
    if [[ "$(sql -c "select exists(select 1 from pg_stat_activity where application_name='$app' and $event)")" == t ]]; then return; fi
    sleep 0.05
  done
  echo "Expected overlap not observed: $app" >&2
  return 1
}
race() {
  local name=$1 first=$2 second=$3
  PGAPPNAME="sof114-$name-A" sql -c "begin; set local role service_role; $first; select pg_sleep(8); commit;" > "$tmp/$name-a" &
  local a=$!
  pids+=("$a")
  wait_event "sof114-$name-A" "wait_event='PgSleep'"
  PGAPPNAME="sof114-$name-B" sql -c "begin; set local role service_role; $second; commit;" > "$tmp/$name-b" &
  local b=$!
  pids+=("$b")
  wait_event "sof114-$name-B" "wait_event_type='Lock'"
  wait "$a"
  wait "$b"
  pids=()
  echo "PASS actual PostgreSQL lock overlap: $name"
}
settings() {
  printf "select public.update_account_runtime_settings_v1('%s','%s','%s'::jsonb,false)" "$account" "$1" "$2"
}
stop="select public.set_agent_task_worker_enabled('$account','$owner',false)"
# First-row race should create one disabled policy and exactly one initial audit event.
[[ "$(sql -c "select count(*) from public.ai_runtime_policies where account_id='$account'")" == 0 ]]
[[ "$(sql -c "select count(*) from public.ai_agent_task_worker_control_events where account_id='$account'")" == 0 ]]
race first-row "$(settings "$owner" '{"max_runs_per_minute":41}')" "$(settings "$admin" '{"daily_output_token_budget":42}')"
[[ "$(sql -c "select count(*) from public.ai_runtime_policies where account_id='$account' and not task_worker_enabled and not outbound_task_delivery_enabled and max_runs_per_minute=41 and daily_output_token_budget=42")" == 1 ]]
[[ "$(sql -c "select count(*) from public.ai_agent_task_worker_control_events where account_id='$account' and not enabled")" == 1 ]]
# Simulate historical enabled flag solely in disposable fixture; never call a worker.
sql -c "update public.ai_runtime_policies set task_worker_enabled=true where account_id='$account'" >/dev/null
race stop-first "$stop" "$(settings "$admin" '{"max_runs_per_minute":43}')"
[[ "$(sql -c "select count(*) from public.ai_runtime_policies where account_id='$account' and not task_worker_enabled and max_runs_per_minute=43")" == 1 ]]
sql -c "update public.ai_runtime_policies set task_worker_enabled=true where account_id='$account'" >/dev/null
race settings-first "$(settings "$admin" '{"daily_input_token_budget":44}')" "$stop"
[[ "$(sql -c "select count(*) from public.ai_runtime_policies where account_id='$account' and not task_worker_enabled and daily_input_token_budget=44 and daily_output_token_budget=42")" == 1 ]]
[[ "$(sql -c "select count(*) from public.ai_agent_task_worker_control_events where account_id='$account' and not enabled")" == 3 ]]
echo 'PASS first-row single audit, disjoint updates, both STOP orderings'

# Membership revocation wins: a trusted fixture administrator changes the
# profile in session A; the settings RPC in B waits on that same row, must
# reject the newly revoked admin with its own forbidden error (not an ACL
# failure elsewhere). No service_role grant to account_role is needed.
PGAPPNAME=sof114-membership-A sql -c "begin; update public.profiles set account_role='viewer' where user_id='$admin' and account_id='$account'; select pg_sleep(8); commit;" > "$tmp/member-a" &
pid_a=$!
pids+=("$pid_a")
wait_event 'sof114-membership-A' "wait_event='PgSleep'"
PGAPPNAME=sof114-membership-B sql -c "begin; set local role service_role; do \$deny\$ begin
  perform public.update_account_runtime_settings_v1('$account','$admin','{\"max_runs_per_minute\":99}'::jsonb,false);
  raise exception 'Revoked admin accepted';
exception when insufficient_privilege then if SQLERRM <> 'forbidden' then raise; end if; end \$deny\$; commit;" > "$tmp/member-b" &
pid_b=$!
pids+=("$pid_b")
wait_event 'sof114-membership-B' "wait_event_type='Lock'"
wait "$pid_a"
wait "$pid_b"
pids=()
[[ "$(sql -c "select count(*) from public.ai_runtime_policies where account_id='$account' and not task_worker_enabled and max_runs_per_minute=43")" == 1 ]]
echo 'PASS membership revocation wins: blocked update rejects stale admin'
