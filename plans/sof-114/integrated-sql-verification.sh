#!/usr/bin/env bash
# Runs only on the CI runner's disposable loopback DB. No app worker/provider.
set -euo pipefail
db='postgresql://postgres:postgres@127.0.0.1:54322/postgres'
pr9='8a761a8c1a05538094a83ac6b220eadc4f34660a'
pr10='d3525cdead1863fb892e6253efc3ee524360eafd'
# Ref fetches are local to this checkout; fail closed if the reviewed heads move.
git fetch --no-tags origin refs/pull/9/head:refs/sof114-ci/pr9 refs/pull/10/head:refs/sof114-ci/pr10
test "$(git rev-parse refs/sof114-ci/pr9)" = "$pr9"
test "$(git rev-parse refs/sof114-ci/pr10)" = "$pr10"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
for migration in 245_sof103_recipient_consent_evidence 246_sof103_normal_test_execution 247_sof103_w07_dispatch_and_preclaim_finalizer; do
  git show "$pr9:supabase/migrations/$migration.sql" > "$tmp/$migration.sql"
  # Integrated branch already replayed these exact migrations in db reset.
  cmp "supabase/migrations/$migration.sql" "$tmp/$migration.sql"
done
git show "$pr10:supabase/migrations/248_sof104_atomic_worker_pause_claim_fence.sql" > "$tmp/248.sql"
cmp supabase/migrations/248_sof104_atomic_worker_pause_claim_fence.sql "$tmp/248.sql"
# Assert exact replayed RPCs exist rather than applying migrations a second time.
psql -X -v ON_ERROR_STOP=1 "$db" -c "select 'public.begin_normal_test_agent_task_dispatch_v1(uuid,uuid,uuid,text,uuid,uuid,uuid,uuid,uuid,bytea)'::regprocedure, 'public.claim_agent_run(uuid,text,integer)'::regprocedure;"
git show "$pr9:supabase/ci/sof103-recipient-consent-fixture.sql" > "$tmp/sof103-recipient-consent-fixture.sql"
git show "$pr9:supabase/ci/sof103-dispatch-finalizer-races.sh" > "$tmp/original.sh"
# Insert test extension without editing the reviewed upstream harness or fixtures.
python3 - "$tmp" <<'PY'
import pathlib, sys
root = pathlib.Path(sys.argv[1])
original = (root / 'original.sh').read_text()
anchor = '# W07 owner revoke wins: dispatch waits, then denies without setting the marker.'
assert original.count(anchor) == 1
extension = pathlib.Path('plans/sof-113/lifecycle-race-extension.sh').read_text() + '\n' + pathlib.Path('plans/sof-114/suppression-dispatch-race-extension.sh').read_text()
(root / 'integrated.sh').write_text(original.replace(anchor, extension + '\n' + anchor))
PY
bash -n "$tmp/integrated.sh"
export SOF113_LIFECYCLE_SMOKE="$(pwd)/plans/sof-113/lifecycle-smoke.sql"
bash "$tmp/integrated.sh"
