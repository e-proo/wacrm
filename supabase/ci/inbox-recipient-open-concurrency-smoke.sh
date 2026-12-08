#!/usr/bin/env bash
# SOF-99/SOF-100: prove recipient-open concurrency, per-channel thread reuse and tenant isolation.
# Runs only against the disposable clean local database in migrations.yml.
set -Eeuo pipefail

DB='postgresql://postgres:postgres@127.0.0.1:54322/postgres'
psqlq() { psql "$DB" -X -qAt -v ON_ERROR_STOP=1 "$@"; }
WORK="$(mktemp -d)"
OWNER="$(psqlq -c 'SELECT gen_random_uuid()')"
OWNER_OTHER="$(psqlq -c 'SELECT gen_random_uuid()')"
CONNECTION="$(psqlq -c 'SELECT gen_random_uuid()')"
CONNECTION2="$(psqlq -c 'SELECT gen_random_uuid()')"
ACCOUNT=''
ACCOUNT_OTHER=''
CHANNEL=''
CHANNEL2=''
MEMBERSHIP=''
MEMBERSHIP2=''
FOREIGN_CONTACT=''
PHONE='15550000991'
FOREIGN_PHONE='15550000992'
SESSION="sof99-recipient-race-$OWNER"
SESSION2="sof100-second-channel-$OWNER"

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
SQL
  fi
  if [[ -n "$ACCOUNT_OTHER" ]]; then
    psqlq <<SQL >/dev/null
DELETE FROM public.conversations WHERE account_id='$ACCOUNT_OTHER'::uuid;
DELETE FROM public.contacts WHERE account_id='$ACCOUNT_OTHER'::uuid;
DELETE FROM public.accounts WHERE id='$ACCOUNT_OTHER'::uuid;
SQL
  fi
  psqlq -c "DELETE FROM auth.users WHERE id IN ('$OWNER'::uuid,'$OWNER_OTHER'::uuid)" >/dev/null
  rm -rf "$WORK"
  return "$rc"
}
trap cleanup EXIT

if [[ "$(psqlq -c "SELECT count(*) FROM auth.users WHERE id='$OWNER'::uuid")" != '0' ]]; then
  echo 'SOF99 fixture user collision' >&2; exit 1
fi

psqlq -c "INSERT INTO auth.users(id,email,raw_user_meta_data)
VALUES ('$OWNER'::uuid,'sof99-recipient-$OWNER@example.test','{\"full_name\":\"SOF99 concurrency\"}'::jsonb)" >/dev/null
ACCOUNT="$(psqlq -c "SELECT account_id FROM public.profiles WHERE user_id='$OWNER'::uuid")"
[[ "$ACCOUNT" =~ ^[0-9a-f-]{36}$ ]] || { echo 'SOF99 fixture account missing' >&2; exit 1; }

psqlq -c "INSERT INTO auth.users(id,email,raw_user_meta_data)
VALUES ('$OWNER_OTHER'::uuid,'sof100-foreign-$OWNER_OTHER@example.test','{\"full_name\":\"SOF100 foreign scope\"}'::jsonb)" >/dev/null
ACCOUNT_OTHER="$(psqlq -c "SELECT account_id FROM public.profiles WHERE user_id='$OWNER_OTHER'::uuid")"
[[ "$ACCOUNT_OTHER" =~ ^[0-9a-f-]{36}$ && "$ACCOUNT_OTHER" != "$ACCOUNT" ]] || {
  echo 'SOF100 foreign-account fixture missing' >&2; exit 1;
}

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

CONNECTION2_UPDATED="$(psqlq -c "INSERT INTO public.whatsapp_connections(
  id,account_id,provider,status,session_id,phone_identity
) VALUES (
  '$CONNECTION2'::uuid,'$ACCOUNT'::uuid,'openwa','ready','$SESSION2','15550000112'
) RETURNING updated_at")"
CREDENTIAL2_UPDATED="$(psqlq -c "INSERT INTO public.whatsapp_connection_credentials(
  account_id,connection_id,provider,base_url,api_key_encrypted
) VALUES (
  '$ACCOUNT'::uuid,'$CONNECTION2'::uuid,'openwa','https://example.test','synthetic-sof100-second'
) RETURNING updated_at")"
ENROLLMENT2="$(psqlq -c "SELECT public.inbox_enroll_verified_channel(
  '$ACCOUNT'::uuid,'$OWNER'::uuid,'$CONNECTION2'::uuid,'openwa',
  '15550000112','$SESSION2',NULL,
  '$CONNECTION2_UPDATED'::timestamptz,'$CREDENTIAL2_UPDATED'::timestamptz,
  clock_timestamp(),'SOF100-second-channel-fixture',false
)")"
CHANNEL2="$(psqlq -c "SELECT ('$ENROLLMENT2'::jsonb)->>'channel_id'")"
MEMBERSHIP2="$(psqlq -c "SELECT ('$ENROLLMENT2'::jsonb)->>'membership_id'")"
[[ "$CHANNEL2" =~ ^[0-9a-f-]{36}$ && "$MEMBERSHIP2" =~ ^[0-9a-f-]{36}$ && "$CHANNEL2" != "$CHANNEL" ]] || {
  echo 'SOF100 second channel/membership enrollment failed' >&2; exit 1;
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

SECOND_CHANNEL_RESULT="$(psqlq <<SQL
BEGIN;
SET ROLE service_role;
SELECT concat_ws('|',
  result->>'contact_id',
  result->>'conversation_id',
  result->>'thread_id',
  result->>'contact_resolution'
)
FROM (
  SELECT public.inbox_open_thread_for_recipient_result(
    '$ACCOUNT'::uuid,'$OWNER'::uuid,NULL,'+$PHONE',
    'SOF100 same contact on second channel',
    '$CHANNEL2'::uuid,'$CONNECTION2'::uuid,'$MEMBERSHIP2'::uuid
  ) AS result
) opened;
COMMIT;
SQL
)"
IFS='|' read -r contact_two conversation_two thread_two resolution_two <<< "$SECOND_CHANNEL_RESULT"
[[ "$contact_two" == "$contact_a" && "$conversation_two" == "$conversation_a" \
  && -n "$thread_two" && "$thread_two" != "$thread_a" && "$resolution_two" == 'reused' ]] || {
  echo 'SOF100 second channel did not reuse the CRM contact/conversation with a distinct thread' >&2; exit 1;
}
MULTI_CHANNEL_COUNTS="$(psqlq -c "SELECT
  (SELECT count(*) FROM public.contacts WHERE account_id='$ACCOUNT'::uuid AND phone_normalized='$PHONE') || '|' ||
  (SELECT count(*) FROM public.conversations WHERE account_id='$ACCOUNT'::uuid AND contact_id='$contact_a'::uuid) || '|' ||
  (SELECT count(*) FROM public.inbox_threads WHERE account_id='$ACCOUNT'::uuid AND conversation_id='$conversation_a'::uuid) || '|' ||
  (SELECT count(DISTINCT channel_id) FROM public.inbox_threads WHERE account_id='$ACCOUNT'::uuid AND conversation_id='$conversation_a'::uuid) || '|' ||
  (SELECT count(*) FROM public.messages WHERE conversation_id='$conversation_a'::uuid)")"
[[ "$MULTI_CHANNEL_COUNTS" == '1|1|2|2|0' ]] || {
  echo "SOF100 wrong multi-channel CRM/thread shape: $MULTI_CHANNEL_COUNTS" >&2; exit 1;
}

FOREIGN_CONTACT="$(psqlq -c "INSERT INTO public.contacts(user_id,account_id,phone,name)
VALUES ('$OWNER_OTHER'::uuid,'$ACCOUNT_OTHER'::uuid,'+$FOREIGN_PHONE','SOF100 foreign contact')
RETURNING id")"
[[ "$FOREIGN_CONTACT" =~ ^[0-9a-f-]{36}$ ]] || { echo 'SOF100 foreign contact fixture missing' >&2; exit 1; }
psqlq <<SQL >/dev/null
SET ROLE service_role;
DO \$cross_account\$
DECLARE
  v_rejected boolean := false;
BEGIN
  BEGIN
    PERFORM public.inbox_open_thread_for_recipient_result(
      '$ACCOUNT'::uuid,'$OWNER'::uuid,'$FOREIGN_CONTACT'::uuid,
      NULL,NULL,'$CHANNEL'::uuid,'$CONNECTION'::uuid,'$MEMBERSHIP'::uuid
    );
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM <> 'INBOX_RECIPIENT_CONTACT_SCOPE_OR_PHONE' THEN RAISE; END IF;
    v_rejected := true;
  END;
  IF NOT v_rejected THEN
    RAISE EXCEPTION 'SOF100_CROSS_ACCOUNT_CONTACT_NOT_REJECTED';
  END IF;
END
\$cross_account\$;
RESET ROLE;
SQL
CROSS_ACCOUNT_CONVERSATIONS="$(psqlq -c "SELECT count(*) FROM public.conversations
WHERE account_id='$ACCOUNT'::uuid AND contact_id='$FOREIGN_CONTACT'::uuid")"
[[ "$CROSS_ACCOUNT_CONVERSATIONS" == '0' ]] || {
  echo 'SOF100 cross-account contact attempt created a CRM conversation' >&2; exit 1;
}

echo 'SOF99 concurrency PASS; SOF100 multi-channel reuse PASS (one contact, one conversation, two channel threads, zero messages)'
echo 'SOF100 cross-account contact RPC rejection PASS (no foreign contact disclosure or conversation creation)'
