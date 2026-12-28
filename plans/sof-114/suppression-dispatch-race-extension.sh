#!/usr/bin/env bash
# This snippet is injected into the exact pinned SOF-103 no-send race harness
# before its existing W07 tests. Variables/functions come from that harness.
# It is NOT a standalone script. All records are synthetic on disposable CI.
dispatch_cmd="SELECT public.begin_normal_test_agent_task_dispatch_v1('$account'::uuid,'$run_dispatch'::uuid,'$reservation_dispatch'::uuid,'sof103-w07-worker','$contact'::uuid,'$conversation'::uuid,'$connection'::uuid,'$channel'::uuid,'$membership'::uuid,decode(repeat('a',64),'hex'))"
req=$(psql_local -c 'select gen_random_uuid()')
suppress_cmd="SELECT public.record_agent_outreach_suppression_v1('$account'::uuid,'$owner'::uuid,'$contact'::uuid,'$req'::uuid,'opted_out',NULL)"
# A real final-dispatch marker wins first. Later opt-out is recorded but cannot
# recall a started provider operation. No provider is contacted in this test.
race sof114-dispatch-first \
  "BEGIN; SET ROLE service_role; $dispatch_cmd; SELECT pg_sleep(3); COMMIT;" \
  sof114-suppress-after-dispatch \
  "BEGIN; SET ROLE service_role; $suppress_cmd; COMMIT;" \
  '"recorded": true'
grep -q 'normal_test_dispatch_started' "$tmp/sof114-dispatch-first"
[[ "$(psql_local -c "SELECT dispatch_started_at IS NOT NULL FROM wacrm_internal.agent_task_normal_test_reservations WHERE reservation_id='$reservation_dispatch'")" == t ]]
[[ "$(psql_local -c "SELECT count(*) FROM public.ai_outreach_contact_controls WHERE account_id='$account' AND contact_id='$contact' AND channel='whatsapp' AND state='opted_out' AND suppressed_until IS NULL")" == 1 ]]
# Explicit fixture reset ONLY by disposable postgres to test the opposite
# ordering on the same synthetic reservation. Not an application release path.
reset_dispatch_marker
psql_local -c "DELETE FROM public.ai_outreach_contact_controls WHERE account_id='$account' AND contact_id='$contact' AND channel='whatsapp'" >/dev/null
req=$(psql_local -c 'select gen_random_uuid()')
suppress_cmd="SELECT public.record_agent_outreach_suppression_v1('$account'::uuid,'$owner'::uuid,'$contact'::uuid,'$req'::uuid,'opted_out',NULL)"
race sof114-suppress-first \
  "BEGIN; SET ROLE service_role; $suppress_cmd; SELECT pg_sleep(3); COMMIT;" \
  sof114-dispatch-after-suppression \
  "BEGIN; SET ROLE service_role; $dispatch_cmd; COMMIT;" \
  '^suppressed$'
[[ "$(psql_local -c "SELECT dispatch_started_at IS NULL FROM wacrm_internal.agent_task_normal_test_reservations WHERE reservation_id='$reservation_dispatch'")" == t ]]
# Concurrent replay must not add a second receipt or alter the permanent opt-out.
req=$(psql_local -c 'select gen_random_uuid()')
suppress_cmd="SELECT public.record_agent_outreach_suppression_v1('$account'::uuid,'$owner'::uuid,'$contact'::uuid,'$req'::uuid,'opted_out',NULL)"
race sof114-record-first \
  "BEGIN; SET ROLE service_role; $suppress_cmd; SELECT pg_sleep(3); COMMIT;" \
  sof114-replay-second \
  "BEGIN; SET ROLE service_role; $suppress_cmd; COMMIT;" \
  '"replayed": true'
[[ "$(psql_local -c "SELECT count(*) FROM wacrm_internal.outreach_suppression_receipts WHERE account_id='$account' AND request_id='$req'")" == 1 ]]
echo 'PASS SOF114 actual suppression/dispatch both orderings and concurrent idempotency'
# Reset only synthetic projection so original W07/finalizer tests retain their
# preconditions. Receipts stay append-only throughout the test.
psql_local -c "DELETE FROM public.ai_outreach_contact_controls WHERE account_id='$account' AND contact_id='$contact' AND channel='whatsapp'" >/dev/null
