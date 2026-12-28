# Invoke rollback-only lifecycle tests using the same synthetic SOF-103 fixture.
psql_local -v account="$account" -v owner="$owner" -v contact="$contact" \
 -v connection="$connection" -v channel="$channel" -v membership="$membership" \
 -v conversation="$conversation" -v run="$run_dispatch" -v reservation="$reservation_dispatch" \
 -f "$SOF113_LIFECYCLE_SMOKE"
