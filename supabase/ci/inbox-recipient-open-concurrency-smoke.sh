#!/usr/bin/env bash
# SOF-99: prove two real PostgreSQL sessions serialize contact-or-phone opens.
# Runs only against the disposable clean local database in migrations.yml.
set -Eeuo pipefail

DB='postgresql://postgres:postgres@127.0.0.1:54322/postgres'
psqlq() { psql "$DB" -X -qAt -v ON_ERROR_STOP=1 "$@"; }
WORK="$(mktemp -d)"
OWNER="$(psqlq -c 'SELECT gen_random_uuid()')"
CONNECTION="$(psqlq -c 'SELECT gen_random_uuid()')"
ACCOUNT=''
CHANNEL=''
MEMBERSHIP=''
PHONE='15550000991'
SESSION="sof99-recipient-race-$OWNER"

cleanup() {
  local rc=$?
  set +e
  if [[ -n "$ACCOUNT" ]]; then
    psqlq <<SQL >/dev/null
DELETE FROM public.inbox_threads
WHERE account_id='$ACCOUNT'::uuid
  AND conversation_id IN (
    SELECT id FROM public.conversations
    WHERE account_id='$ACCOUNT'::uuid
      AND contact_id IN (
        SELECT id FROM public.contacts
        WHERE account_id='$ACCOUNT'::uuid AND phone_normalized='$PHONE'
      )
  );
DELETE FROM public.messages
WHERE conversation_id IN (
  SELECT id FROM public.conversations
  WHERE account_id='$ACCOUNT'::uuid
    AND contact_id IN (
      SELECT id FROM public.contacts
      WHERE account_id='$ACCOUNT'::uuid AND phone_normalized='$PHONE'
    )
);
DELETE FROM public.conversations
WHERE account_id='$ACCOUNT'::uuid
  AND contact_id IN (
    SELECT id FROM public.contacts
    WHERE account_id='$ACCOUNT'::uuid AND phone_normalized='$PHONE'
  );
DELETE FROM public.contacts
WHERE account_id='$ACCOUNT'::uuid AND phone_normalized='$PHONE';
DELETE FROM public.whatsapp_channel_memberships WHERE account_id='$ACCOUNT'::uuid;
DELETE FROM public.whatsapp_channels WHERE account_id='$ACCOUNT'::uuid;
DELETE FROM public.whatsapp_connection_credentials WHERE account_id='$ACCOUNT'::uuid;
DELETE FROM public.whatsapp_connections WHERE account_id='$ACCOUNT'::uuid;
DELETE FROM public.accounts WHERE id='$ACCOUNT'::uuid;
DELETE FROM auth.users WHERE id='$OWNER'::uuid;
SQL
  else
    psqlq -c "DELETE FROM auth.users WHERE id='$OWNER'::uuid" >/dev/null
  fi
  rm -rf "$WORK"
  return "$rc"
}
trap cleanup EXIT

if [[ "$(psqlq -c "SELECT count(*) FROM auth.users WHERE id='$OWNER'::uuid")" != '0' ]]; then
  echo 'SOF99 fixture user collision' >&2; exit 1
fi

psqlq -c "INSERT INTO auth.users(id,email,raw_user_meta_data)
VALUES ('$OWNER'::uuid,'sof99-recipient-$OWNER@example.test','{"full_name":"SOF99 concurrency"}'::jsonb)" >/dev/null
ACCOUNT="$(psqlq -c "SELECT account_id FROM public.profiles WHERE user_id='$OWNER'::uuid")"
[[ "$ACCOUNT" =~ ^[0-9a-f-]{36}$ ]] || { echo 'SOF99 fixture account missing' >&2; exit 1; }

CONNECTION_UPDATED="$(psqlq -c "INSERT INTO public.whatsapp_connections(
  id,account_id,provider,status,session_id,phone_identity
) VALUES (
  '$CONNECTION'::uuid,'$ACCOUNT'::uuid,'openwa','ready','$SESSION','15550000111'
) RETURNING updated_at")"
CREDENTIAL_UPDATED="$(psqlq -c "INSERT INTO public.whatsapp_connection_credentials(
  account_id,connection_id,provider,base_url,api_key_encrypted
) VALUES (
  '$ACCOUNT'::uuid,'$CONNECTION'::uuid,'openwa','https://example.test','synthetic-sof99'
) RETURNING updated_at")"
ENROLLMENT="$(psqlq -c "SELECT public.inbox_enroll_verified_channel(
  '$ACCOUNT'::uuid,'$OWNER'::uuid,'$CONNECTION'::uuid,'openwa',
  '15550000111','$SESSION',NULL,
  '$CONNECTION_UPDATED'::timestamptz,'$CREDENTIAL_UPDATED'::timestamptz,
  clock_timestamp(),'SOF99-local-concurrency-fixture',true
)")"
CHANNEL="$(psqlq -c "SELECT ('$ENROLLMENT'::jsonb)->>'channel_id'")"
MEMBERSHIP="$(psqlq -c "SELECT ('$ENROLLMENT'::jsonb)->>'membership_id'")"
[[ "$CHANNEL" =~ ^[0-9a-f-]{36}$ && "$MEMBERSHIP" =~ ^[0-9a-f-]{36}$ ]] || {
  echo 'SOF99 fixture channel/membership enrollment failed' >&2; exit 1;
}

open_thread() {
  local app="$1" output="$2"
  PGAPPNAME="$app" psql "$DB" -X -qAt -v ON_ERROR_STOP=1 >"$output" <<SQL
BEGIN;
SET ROLE service_role;
SELECT concat_ws('|',
  result->>'contact_id',
  result->>'conversation_id',
  result->>'thread_id',
  result->>'contact_resolution'
)
FROM (
  SELECT wacrm_internal.inbox_open_thread_for_recipient_result(
    '$ACCOUNT'::uuid,'$OWNER'::uuid,NULL,'+$PHONE',
    'SOF99 two-session race',
    '$CHANNEL'::uuid,'$CONNECTION'::uuid,'$MEMBERSHIP'::uuid
  ) AS result
) opened;
SELECT pg_sleep(4);
COMMIT;
SQL
}

wait_for_event() {
  local app="$1" event="$2" active=''
  for _ in $(seq 1 100); do
    active="$(psqlq -c "SELECT EXISTS(
      SELECT 1 FROM pg_stat_activity
      WHERE application_name='$app' AND wait_event='$event'
    )")"
    [[ "$active" == 't' ]] && return 0
    sleep 0.1
  done
  echo "SOF99 expected PostgreSQL overlap not observed: $app / $event" >&2
  return 1
}

open_thread sof99-recipient-open-A "$WORK/a" &
pid_a=$!
wait_for_event sof99-recipient-open-A PgSleep
open_thread sof99-recipient-open-B "$WORK/b" &
pid_b=$!
wait_for_event sof99-recipient-open-B advisory
wait "$pid_a"
wait "$pid_b"

read -r contact_a conversation_a thread_a resolution_a < <(awk -F '|' 'NF == 4 {print $1, $2, $3, $4; exit}' "$WORK/a")
read -r contact_b conversation_b thread_b resolution_b < <(awk -F '|' 'NF == 4 {print $1, $2, $3, $4; exit}' "$WORK/b")
[[ -n "$contact_a" && "$contact_a" == "$contact_b" ]] || { echo 'SOF99 duplicate contact under race' >&2; exit 1; }
[[ "$conversation_a" == "$conversation_b" && "$thread_a" == "$thread_b" ]] || {
  echo 'SOF99 duplicate conversation/thread under race' >&2; exit 1;
}
[[ "$resolution_a" == 'created' && "$resolution_b" == 'reused' ]] || {
  echo 'SOF99 unexpected contact resolution order under serialized race' >&2; exit 1;
}

COUNTS="$(psqlq -c "SELECT
  (SELECT count(*) FROM public.contacts WHERE account_id='$ACCOUNT'::uuid AND phone_normalized='$PHONE') || '|' ||
  (SELECT count(*) FROM public.conversations WHERE account_id='$ACCOUNT'::uuid AND contact_id='$contact_a'::uuid) || '|' ||
  (SELECT count(*) FROM public.inbox_threads WHERE account_id='$ACCOUNT'::uuid AND conversation_id='$conversation_a'::uuid) || '|' ||
  (SELECT count(*) FROM public.messages WHERE conversation_id='$conversation_a'::uuid)")"
[[ "$COUNTS" == '1|1|1|0' ]] || { echo "SOF99 wrong post-race shape: $COUNTS" >&2; exit 1; }

echo 'SOF99 real two-session recipient open race PASS: one contact, one conversation, one thread, zero messages'
