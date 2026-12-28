#!/usr/bin/env bash
# Disposable CI local DB only. No provider I/O; committed synthetic fixtures
# are required for real cross-session visibility. Run as the final DB test.
set -euo pipefail
cd "$(dirname "$0")"
db='postgresql://postgres:postgres@127.0.0.1:54322/postgres'
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
psql_local() { psql "$db" -X -qAt -v ON_ERROR_STOP=1 "$@"; }
IFS='|' read -r account contact connection channel membership actor req_a req_b req_revoke attested expiry <<< "$(psql_local -F '|' <<'SQL'
BEGIN;
\ir sof103-recipient-consent-fixture.sql
SELECT current_setting('sof103.a'),current_setting('sof103.contact_a'),
 current_setting('sof103.conn_a'),current_setting('sof103.channel_a'),
 current_setting('sof103.member_a'),current_setting('sof103.owner_a'),
 gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),
 clock_timestamp()-interval '1 minute',clock_timestamp()+interval '10 minutes';
COMMIT;
SQL
)"
test -n "$expiry"
run_write() {
  local request="$1" action="$2" revision="$3" hold="$4"
  psql_local -v account="$account" -v contact="$contact" -v connection="$connection" \
    -v channel="$channel" -v membership="$membership" -v actor="$actor" \
    -v request="$request" -v action="$action" -v revision="$revision" \
    -v attested="$attested" -v expiry="$expiry" -v hold="$hold" <<'SQL'
BEGIN;
SET LOCAL ROLE service_role;
SET LOCAL statement_timeout='30s';
SELECT CASE WHEN r->>'updated'='true' THEN 'updated'
 WHEN r->>'idempotent'='true' THEN 'idempotent' ELSE coalesce(r->>'reason','unexpected') END
FROM (SELECT public.record_agent_task_recipient_consent(
 :'account'::uuid,:'contact'::uuid,:'connection'::uuid,:'channel'::uuid,
 :'membership'::uuid,:'actor'::uuid,:'action',:'request'::uuid,:'revision'::bigint,
 CASE WHEN :'action'='grant' THEN decode(repeat('a',64),'hex') END,
 CASE WHEN :'action'='grant' THEN :'attested'::timestamptz END,
 CASE WHEN :'action'='grant' THEN :'expiry'::timestamptz END) AS r) result;
SELECT pg_sleep(:'hold'::numeric);
COMMIT;
SQL
}
race() {
  local first="$1" second="$2" action="$3" revision="$4" expected="$5"
  PGAPPNAME=sof103-race-owner run_write "$first" "$action" "$revision" 8 >"$tmp/first" &
  local pid=$! ready=false
  # Wait until first transaction has written and is holding its xact lock.
  for _ in $(seq 1 60); do
    if [[ "$(psql_local -c "SELECT count(*) FROM pg_stat_activity WHERE application_name='sof103-race-owner' AND wait_event='PgSleep'")" == 1 ]]; then
      ready=true; break
    fi
    sleep .1
  done
  if [[ "$ready" != true ]]; then wait "$pid" || true; echo 'race barrier unavailable' >&2; exit 1; fi
  PGAPPNAME=sof103-race-contender run_write "$second" "$action" "$revision" 0 >"$tmp/second" &
  local contender=$! blocked=false
  for _ in $(seq 1 40); do
    if [[ "$(psql_local -c "SELECT count(*) FROM pg_stat_activity WHERE application_name='sof103-race-contender' AND wait_event_type='Lock' AND wait_event='advisory'")" == 1 ]]; then
      blocked=true; break
    fi
    sleep .1
  done
  wait "$pid"
  wait "$contender"
  [[ "$blocked" == true ]]
  grep -qx updated "$tmp/first"
  grep -qx "$expected" "$tmp/second"
}
race "$req_a" "$req_b" grant 0 revision_conflict
race "$req_revoke" "$req_revoke" revoke 1 idempotent
result="$(psql_local -v account="$account" -v contact="$contact" -v connection="$connection" -v channel="$channel" -v membership="$membership" <<'SQL'
SET ROLE service_role;
SELECT count(*)||':'||max(revision) FROM wacrm_internal.agent_task_recipient_consent_events WHERE account_id=:'account'::uuid;
SELECT public.inspect_agent_task_recipient_consent(:'account'::uuid,:'contact'::uuid,:'connection'::uuid,:'channel'::uuid,:'membership'::uuid,decode(repeat('a',64),'hex'));
SQL
)"
[[ "$result" == $'2:2\nrecipient_consent_revoked' ]]
echo 'SOF-103 competing revisions and concurrent idempotent revoke passed'
