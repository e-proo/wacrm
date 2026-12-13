#!/usr/bin/env bash
# Integrated migration review only. This script cannot target a hosted DB.
set -Eeuo pipefail
stage=preflight
trap 'printf "integrated migration rehearsal failed: stage=%s line=%s exit=%s\n" "$stage" "$LINENO" "$?" >&2' ERR
fail() { printf '%s: %s\n' "$stage" "$1" >&2; exit 1; }
check() { local msg=$1; shift; "$@" || fail "$msg"; }
check 'Requires disposable Actions runner' test "${GITHUB_ACTIONS:-}" = true
check 'Unexpected pinned CLI' test "$(supabase --version)" = 2.113.0
check 'Linked project ref present' test ! -e supabase/.temp/project-ref
check 'Linked project metadata present' test ! -e supabase/.temp/linked-project.json
db='postgresql://postgres:postgres@127.0.0.1:54322/postgres'
sql() { psql -X -qAt -v ON_ERROR_STOP=1 "$db" -c "$1"; }
artifact=sof114-integrated-migration-review
a=251_sof114_runtime_settings_review.sql
# These slots are disposable sequence numbers only, never allocated hosted IDs.
# Preserve the previously reviewed A/B/D/C and D1..D5 dependency order.
sources=(
  plans/sof-114/runtime-settings-candidate.sql
  plans/sof-114/task-run-control-candidate.sql
  plans/sof-114/task-target-control-candidate.sql
  plans/sof-114/outreach-suppression-candidate.sql
  plans/sof-109/inbound-recovery-claim-candidate.sql
  plans/sof-109/atomic-recovery-candidate.sql
  plans/sof-109/inbound-execution-fencing-candidate.sql
  plans/sof-109/inbound-task-budget-fencing-candidate.sql
  plans/sof-109/outbound-run-fencing-candidate.sql
)
names=(
  sof114_runtime_settings_review
  sof114_task_run_control_review
  sof114_task_target_control_review
  sof114_outreach_suppression_review
  sof109_inbound_recovery_claim_review
  sof109_atomic_recovery_review
  sof109_inbound_execution_fencing_review
  sof109_task_budget_fencing_review
  sof109_outbound_run_fencing_review
)
# Compare the entire ordered ledger, including the existing mixed timestamp.
versions() { find supabase/migrations -maxdepth 1 -name '*.sql' -printf '%f\n' | cut -d_ -f1 | LC_ALL=C sort; }
ledger() { sql 'select version from supabase_migrations.schema_migrations order by version collate "C"'; }
verify_ledger() { check 'Full local ledger differs from checkout' test "$(versions)" = "$(ledger)"; }
verify_files() {
  local expected='' f i
  for i in "${!sources[@]}"; do
    f="supabase/migrations/$((251+i))_${names[i]}.sql"
    cmp "${sources[i]}" "$f"
    expected+="?? $f"$'\n'
  done
  check 'Unexpected migration tree change' test "$(git status --porcelain --untracked-files=all -- supabase/migrations)" = "$(printf '%s' "$expected" | LC_ALL=C sort)"
}
verify_catalog() {
  # Only return deterministic hashes and assertions, no data or payloads.
  psql -X -qAt -v ON_ERROR_STOP=1 "$db" -f plans/sof-114/integrated-migration-catalog.sql
}
case "${1:-}" in
  upgrade)
    stage=baseline
    check 'A rehearsal artifact missing' test -f sof114-migration-review/manifest.txt
    check 'A migration is not the only added migration' test "$(git status --porcelain --untracked-files=all -- supabase/migrations)" = "?? supabase/migrations/$a"
    cmp "${sources[0]}" "supabase/migrations/$a"
    verify_ledger
    check 'A ledger entry missing' test "$(sql "select count(*) from supabase_migrations.schema_migrations where version='251'")" = 1
    check 'Unexpected candidate already installed' test "$(sql "select to_regprocedure('public.recover_expired_agent_run_v1(uuid,uuid,integer,text,timestamptz,timestamptz)') is null and to_regprocedure('public.record_agent_outreach_suppression_v1(uuid,uuid,uuid,uuid,text,timestamptz)') is null")" = t
    up_help=$(supabase migration up --help)
    [[ "$up_help" == *--local* && "$up_help" == *--include-all* ]] || fail 'Pinned CLI local flags missing'
    supabase migration new --help >/dev/null
    mkdir -p "$artifact/migrations"
    {
      echo 'status=REVIEW_ONLY_NOT_APPROVED'
      echo "source_commit=$(git rev-parse HEAD)"
      echo 'cli_version=2.113.0'
      echo 'scope=full disposable A/B/D/C and recovery review bundle; C retention approval still required'
      printf 'sequence\tcli_generated_name\tsource_path\tgit_blob\tsha256\n'
      original_a=$(sed -n 's/^cli_generated_name=//p' sof114-migration-review/manifest.txt)
      [[ "$original_a" =~ ^[0-9]{14}_sof114_runtime_settings_review\.sql$ ]] || fail 'Missing A CLI provenance'
      printf '251\t%s\t%s\t%s\t%s\n' "$original_a" "${sources[0]}" "$(git hash-object "${sources[0]}")" "$(sha256sum "${sources[0]}" | cut -d' ' -f1)"
    } > "$artifact/manifest.tsv"
    stage=generate
    for i in "${!sources[@]}"; do
      [[ "$i" = 0 ]] && continue
      version=$((251+i))
      name="${names[i]}"
      source="${sources[i]}"
      if compgen -G "supabase/migrations/${version}_*" >/dev/null; then fail "Slot $version already occupied"; fi
      supabase migration new "$name"
      mapfile -t generated < <(find supabase/migrations -maxdepth 1 -name "*_${name}.sql" -print)
      check 'Expected one CLI-generated file' test "${#generated[@]}" = 1
      original="${generated[0]}"
      [[ "$(basename "$original")" =~ ^[0-9]{14}_${name}\.sql$ ]] || fail 'Unexpected CLI filename'
      target="supabase/migrations/${version}_${name}.sql"
      cp "$source" "$original"
      mv "$original" "$target"
      cmp "$source" "$target"
      printf '%s\t%s\t%s\t%s\t%s\n' "$version" "$(basename "$original")" "$source" "$(git hash-object "$source")" "$(sha256sum "$source" | cut -d' ' -f1)" >> "$artifact/manifest.tsv"
    done
    verify_files
    # Only the eight newly generated slots may be absent from the ledger.
    check 'Unexpected missing migration set' test "$(comm -23 <(versions) <(ledger))" = "$(seq 252 259)"
    check 'Unexpected ledger-only migration' test -z "$(comm -13 <(versions) <(ledger))"
    stage=incremental
    supabase migration up --local --include-all
    verify_ledger
    verify_catalog > "$artifact/incremental-catalog.sha"
    cp supabase/migrations/25[1-9]_*.sql "$artifact/migrations/"
    echo 'Integrated candidate incremental upgrade: PASS'
    ;;
  replay)
    stage=verify-before-reset
    verify_files
    verify_ledger
    check 'Missing incremental evidence' test -s "$artifact/incremental-catalog.sha"
    stage=verify-race-fixture-before-reset
    receipt="$RUNNER_TEMP/sof114-race-fixture.txt"
    check 'Missing disposable race fixture receipt' test -s "$receipt"
    mapfile -t race < "$receipt"
    check 'Unexpected disposable race fixture receipt size' test "${#race[@]}" = 6
    for i in 0 1 2 3 4; do
      [[ "${race[i]}" =~ ^[0-9a-f-]{36}$ ]] || fail 'Invalid disposable fixture UUID'
    done
    [[ "${race[5]}" =~ ^sof103-race-w07-[0-9a-f]{8}$ ]] || fail 'Invalid disposable fixture policy'
    race_fixture_absent() {
      psql -X -qAt -v ON_ERROR_STOP=1 "$db" \
      -v a="${race[0]}" -v b="${race[1]}" -v u="${race[2]}" -v u2="${race[3]}" -v viewer="${race[4]}" -v policy="${race[5]}" <<'SQL'
SELECT NOT EXISTS (SELECT 1 FROM public.accounts WHERE id IN (:'a'::uuid,:'b'::uuid))
   AND NOT EXISTS (SELECT 1 FROM auth.users WHERE id IN (:'u'::uuid,:'u2'::uuid,:'viewer'::uuid))
   AND NOT EXISTS (SELECT 1 FROM public.whatsapp_openwa_policy_versions WHERE version=:'policy')
   AND NOT EXISTS (SELECT 1 FROM wacrm_internal.agent_task_recipient_consent_events WHERE account_id IN (:'a'::uuid,:'b'::uuid))
   AND NOT EXISTS (SELECT 1 FROM wacrm_internal.outreach_suppression_receipts WHERE account_id IN (:'a'::uuid,:'b'::uuid));
SQL
    }
    # Resolve and execute the exact same schema-qualified query before reset.
    # Distinguish SQL execution errors from a genuine presence/absence failure.
    before_reset=$(race_fixture_absent)
    check 'Expected disposable race fixture missing before reset' test "$before_reset" = f
    stage=clean-replay
    supabase db reset --local --no-seed
    stage=verify-race-fixture-reset
    after_reset=$(race_fixture_absent)
    check 'Disposable race data survived clean reset' test "$after_reset" = t
    echo 'Disposable race fixture present before and absent after clean reset: PASS'
    verify_ledger
    verify_catalog > "$artifact/clean-catalog.sha"
    cmp "$artifact/incremental-catalog.sha" "$artifact/clean-catalog.sha"
    verify_files
    check 'Linked project ref appeared' test ! -e supabase/.temp/project-ref
    check 'Linked project metadata appeared' test ! -e supabase/.temp/linked-project.json
    stage=post-reset-regression
    psql -X -v ON_ERROR_STOP=1 "$db" -1 -f plans/sof-114/runtime-settings-fixture.sql
    account_a=$(sql "select account_id from public.profiles where user_id='00000000-0000-4000-8000-000000001141'")
    account_b=$(sql "select account_id from public.profiles where user_id='00000000-0000-4000-8000-000000001142'")
    check 'Missing separate accounts' test -n "$account_a"
    check 'Missing second account' test -n "$account_b"
    check 'Fixture accounts must differ' test "$account_a" != "$account_b"
    psql -X -v ON_ERROR_STOP=1 "$db" -v account_a="$account_a" -v account_b="$account_b" -v admin_a=00000000-0000-4000-8000-000000001141 -v low_role_a=00000000-0000-4000-8000-000000001143 -f plans/sof-114/runtime-settings-smoke.sql
    for smoke in plans/sof-114/task-run-control-smoke.sql plans/sof-114/outreach-suppression-smoke.sql plans/sof-109/inbound-recovery-claim-smoke.sql supabase/ci/agent-task-crash-recovery-smoke.sql plans/sof-109/atomic-recovery-smoke.sql; do
      psql -X -v ON_ERROR_STOP=1 "$db" -f "$smoke"
    done
    printf 'incremental_upgrade=PASS\nclean_replay=PASS\ncatalog_parity=PASS\npost_reset_smokes=PASS\n' > "$artifact/result.txt"
    echo 'Integrated candidate clean replay, catalog parity and post-reset regressions: PASS'
    ;;
  verify-artifact)
    stage=downloaded-artifact
    downloaded="${2:?downloaded artifact path required}"
    check 'Missing downloaded manifest' test -f "$downloaded/manifest.tsv"
    # Verify the archive received back from Actions, rather than just the
    # generated working directory or the server-reported archive digest.
    diff -r "$artifact" "$downloaded"
    check 'Artifact source mismatch' grep -Fx "source_commit=$(git rev-parse HEAD)" "$downloaded/manifest.tsv"
    check 'Artifact scope mismatch' grep -Fx 'status=REVIEW_ONLY_NOT_APPROVED' "$downloaded/manifest.tsv"
    check 'Artifact CLI mismatch' grep -Fx 'cli_version=2.113.0' "$downloaded/manifest.tsv"
    check 'Manifest line count mismatch' test "$(wc -l < "$downloaded/manifest.tsv")" -eq 14
    mapfile -t rows < <(tail -n +6 "$downloaded/manifest.tsv")
    check 'Manifest candidate count mismatch' test "${#rows[@]}" -eq "${#sources[@]}"
    for i in "${!sources[@]}"; do
      tab="$(printf '\011')"
      IFS="$tab" read -r version original source blob digest extra <<< "${rows[i]}"
      check 'Manifest sequence mismatch' test "$version" = "$((251+i))"
      check 'Manifest source mismatch' test "$source" = "${sources[i]}"
      [[ "$original" =~ ^[0-9]{14}_${names[i]}\.sql$ ]] || fail 'Manifest CLI name mismatch'
      check 'Unexpected manifest field' test -z "$extra"
      check 'Source Git blob mismatch' test "$blob" = "$(git hash-object "$source")"
      check 'Source SHA256 mismatch' test "$digest" = "$(sha256sum "$source" | cut -d' ' -f1)"
      f="$downloaded/migrations/${version}_${names[i]}.sql"
      cmp "$source" "$f"
      check 'Downloaded SHA256 mismatch' test "$digest" = "$(sha256sum "$f" | cut -d' ' -f1)"
    done
    cmp "$downloaded/incremental-catalog.sha" "$downloaded/clean-catalog.sha"
    check 'Missing completed verification markers' test "$(cat "$downloaded/result.txt")" = "$(printf 'incremental_upgrade=PASS\nclean_replay=PASS\ncatalog_parity=PASS\npost_reset_smokes=PASS\n')"
    echo 'Integrated downloaded artifact: exact source, manifest, file hashes and result parity PASS'
    ;;
  *) fail 'Usage: integrated-migration-rehearsal.sh upgrade|replay|verify-artifact <downloaded directory>' ;;
esac
