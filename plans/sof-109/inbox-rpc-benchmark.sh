#!/usr/bin/env bash
# No provider IO, hosted DB, credentials, release migration or data persistence.
set -Eeuo pipefail
test "${GITHUB_ACTIONS:-}" = true
test ! -e supabase/.temp/project-ref
test ! -e supabase/.temp/linked-project.json
db='postgresql://postgres:postgres@127.0.0.1:54322/postgres'
baseline=supabase/migrations/218_inbox_scoped_list_filters.sql
candidate=supabase/migrations/250_sof109_inbox_filtered_directory_reuse.sql
# Exact base source blob reviewed against bba52fe. Do not substitute a guessed implementation.
test "$(git hash-object "$baseline")" = 67b850043f8d13d66027618c90fd581fbd0e3e34
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
python3 - "$baseline" "$candidate" "$tmp" <<'PY'
import pathlib, re, sys
base, candidate, tmp = map(pathlib.Path, sys.argv[1:])
pattern = r'CREATE (?:OR REPLACE )?FUNCTION public\.inbox_read_filtered_rows\([\s\S]*?\n\$\$;'
for source, dest in ((base, 'baseline.sql'), (candidate, 'candidate.sql')):
    matches = re.findall(pattern, source.read_text())
    assert len(matches) == 1, f'Unexpected definition count: {source}'
    definition = matches[0].replace('CREATE FUNCTION ', 'CREATE OR REPLACE FUNCTION ', 1)
    (tmp / dest).write_text(definition + '\n')
PY
sig='public.inbox_read_filtered_rows(uuid,uuid,text,uuid,text,text,boolean,text,uuid[],text,uuid)'
fingerprint() { psql -X -qAt -v ON_ERROR_STOP=1 "$db" -c "select md5(pg_get_functiondef('$sig'::regprocedure)) || ':' || has_function_privilege('service_role','$sig','EXECUTE')::text || ':' || has_function_privilege('authenticated','$sig','EXECUTE')::text || ':' || has_function_privilege('anon','$sig','EXECUTE')::text"; }
before=$(fingerprint)
[[ "$before" == *:true:false:false ]]
# Counterbalanced A/B/B/A then B/A/A/B on each independent dataset.
# Every phase warms up its own definition, compares full JSON and records
# 12 samples/operation. A complete session rolls back all rows and DDL.
mkdir -p sof109-inbox-rpc-review
for extra in 40 400; do
  {
    cat plans/sof-109/inbox-rpc-benchmark-fixture.sql
    phase=0
    for variant in candidate baseline baseline candidate baseline candidate candidate baseline; do
      phase=$((phase+1))
      cat "$tmp/$variant.sql"
      echo "SELECT pg_temp.sof109_measure_rpc('$variant',$phase);"
    done
    cat plans/sof-109/inbox-rpc-benchmark-summary.sql
  } > "$tmp/benchmark.sql"
  psql -X -q --csv -v ON_ERROR_STOP=1 -v extra_threads="$extra" "$db" -f "$tmp/benchmark.sql" > "$tmp/output.csv"
  awk '/^threads,variant,operation,samples,p50_ms,p95_ms,payload_bytes,phase_p95_min_ms,phase_p95_max_ms$/{emit=1} emit{print}' "$tmp/output.csv" > "$tmp/metrics-$extra.csv"
  test "$(wc -l < "$tmp/metrics-$extra.csv")" -eq 9
  after=$(fingerprint)
  test "$before" = "$after"
  # The previously passing fixture used these dedicated synthetic user IDs.
  # Explicitly verify no fixture rows persisted between scale sessions.
  test "$(psql -X -qAt -v ON_ERROR_STOP=1 "$db" -c "SELECT count(*) FROM auth.users WHERE id IN ('00000000-0000-4000-8000-000000002181','00000000-0000-4000-8000-000000002182')")" = 0
done
{
  cat "$tmp/metrics-40.csv"
  tail -n +2 "$tmp/metrics-400.csv"
} > sof109-inbox-rpc-review/metrics.csv
test "$(wc -l < sof109-inbox-rpc-review/metrics.csv)" -eq 17
cat sof109-inbox-rpc-review/metrics.csv
{
  echo 'status=REVIEW_ONLY_SYNTHETIC_RPC_NOT_API_SLA'
  echo "source_commit=$(git rev-parse HEAD)"
  echo "baseline_blob=$(git hash-object "$baseline")"
  echo "candidate_blob=$(git hash-object "$candidate")"
  echo 'fixtures=42_threads_83_source_messages_82_associated_1_unknown;402_threads_803_source_messages_802_associated_1_unknown'
  echo 'order=candidate_baseline_baseline_candidate_baseline_candidate_candidate_baseline'
  echo 'warmups=2_per_phase_per_operation'
  echo 'samples=48_per_scale_per_variant_per_operation'
  echo 'total_samples=768'
  echo 'phase_p95_range=diagnostic_12_samples_per_phase'
  echo 'fixture_rollback=PASS'
  echo 'full_jsonb_parity=PASS'
  echo 'transaction_rollback_catalog_parity=PASS'
} > sof109-inbox-rpc-review/manifest.txt
echo 'SOF109 actual Inbox filtered RPC same-fixture comparison: PASS'
