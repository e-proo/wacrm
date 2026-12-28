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
abd_artifact=sof114-abd-only-review
a=256_sof114_runtime_settings_review.sql
# These slots are disposable sequence numbers only, never allocated hosted IDs.
# D1–D5 are now tracked 251–255; only A/B/D/C remain disposable here.
sources=(
  plans/sof-114/runtime-settings-candidate.sql
  plans/sof-114/task-run-control-candidate.sql
  plans/sof-114/task-target-control-candidate.sql
  plans/sof-114/outreach-suppression-candidate.sql
)
names=(
  sof114_runtime_settings_review
  sof114_task_run_control_review
  sof114_task_target_control_review
  sof114_outreach_suppression_review
)
# Compare the entire ordered ledger, including the existing mixed timestamp.
versions() { find supabase/migrations -maxdepth 1 -name '*.sql' -printf '%f\n' | cut -d_ -f1 | LC_ALL=C sort; }
ledger() { sql 'select version from supabase_migrations.schema_migrations order by version collate "C"'; }
verify_ledger() { check 'Full local ledger differs from checkout' test "$(versions)" = "$(ledger)"; }
verify_files() {
  local expected='' f i count="${1:-4}"
  for ((i=0; i<count; i++)); do
    f="supabase/migrations/$((256+i))_${names[i]}.sql"
    cmp "${sources[i]}" "$f"
    expected+="?? $f"$'\n'
  done
  check 'Unexpected migration tree change' test "$(git status --porcelain --untracked-files=all -- supabase/migrations)" = "$(printf '%s' "$expected" | LC_ALL=C sort)"
}
verify_catalog() {
  # Only return deterministic hashes and assertions, no data or payloads.
  psql -X -qAt -v ON_ERROR_STOP=1 "$db" "$@" -f plans/sof-114/integrated-migration-catalog.sql
}
# Fingerprint the deliberately unchanged C table, including column ACLs and
# policy expressions, not just its existence. No row data is read.
suppression_catalog() {
  sql "select md5(jsonb_build_object(
    'table',(select jsonb_build_array(c.relacl::text,c.relrowsecurity,c.relforcerowsecurity) from pg_class c where c.oid='public.ai_outreach_contact_controls'::regclass),
    'columns',(select jsonb_agg(jsonb_build_array(attname,attacl::text) order by attname) from pg_attribute where attrelid='public.ai_outreach_contact_controls'::regclass and attnum>0 and not attisdropped),
    'policies',(select jsonb_agg(to_jsonb(p) order by policyname) from pg_policies p where schemaname='public' and tablename='ai_outreach_contact_controls'))::text)"
}
verify_c_absent() {
  check 'C objects or ledger entry present in independent A/B/D rehearsal' test "$(sql "select to_regprocedure('public.record_agent_outreach_suppression_v1(uuid,uuid,uuid,uuid,text,timestamptz)') is null and to_regclass('wacrm_internal.outreach_suppression_receipts') is null and not exists(select 1 from supabase_migrations.schema_migrations where version='259')")" = t
  check 'Legacy suppression ACL/policies changed' test "$(suppression_catalog)" = "$(cat "$abd_artifact/baseline-suppression.sha")"
}
# Keep existing lifecycle and recovery regression tests, without C installed.
abd_smokes() {
  psql -X -v ON_ERROR_STOP=1 "$db" -f plans/sof-114/task-run-control-smoke.sql
  for smoke in agent-task-creation-smoke agent-task-orchestrator-smoke agent-target-resolution-smoke; do
    psql -X -v ON_ERROR_STOP=1 "$db" -c BEGIN -f "supabase/ci/$smoke.sql" -c ROLLBACK
  done
  for smoke in plans/sof-109/inbound-recovery-claim-smoke.sql supabase/ci/agent-task-crash-recovery-smoke.sql plans/sof-109/atomic-recovery-smoke.sql; do
    psql -X -v ON_ERROR_STOP=1 "$db" -f "$smoke"
  done
}
generate_candidate() {
      local i="$1" version name source original target
      local -a generated
      version=$((256+i))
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
}
verify_recovery_unchanged() {
  local baseline
  baseline=$(cat sof109-recovery-only-review/final-catalog.sha)
  [[ "$baseline" =~ ^[0-9a-f]{32}$ ]] || fail 'Missing tracked recovery baseline fingerprint'
  check 'Tracked 251–255 function or ACL drift' test "$(verify_catalog -v abd_only=1 -v recovery_fingerprint_only=1)" = "$baseline"
}
case "${1:-}" in
  capture-abd-baseline)
    stage=abd-pre-A
    verify_ledger
    check 'Unexpected migration tree change before A' test -z "$(git status --porcelain --untracked-files=all -- supabase/migrations)"
    check 'A RPC already installed' test "$(sql "select to_regprocedure('public.update_account_runtime_settings_v1(uuid,uuid,jsonb,boolean)') is null")" = t
    mkdir -p "$abd_artifact/migrations"
    suppression_catalog > "$abd_artifact/baseline-suppression.sha"
    [[ "$(cat "$abd_artifact/baseline-suppression.sha")" =~ ^[0-9a-f]{32}$ ]] || fail 'Missing baseline suppression fingerprint'
    verify_c_absent
    ;;
  upgrade-abd)
    stage=baseline
    check 'A rehearsal artifact missing' test -f sof114-migration-review/manifest.txt
    check 'A migration is not the only added migration' test "$(git status --porcelain --untracked-files=all -- supabase/migrations)" = "?? supabase/migrations/$a"
    cmp "${sources[0]}" "supabase/migrations/$a"
    verify_ledger
    check 'A ledger entry missing' test "$(sql "select count(*) from supabase_migrations.schema_migrations where version='256'")" = 1
    check 'Tracked recovery prefix missing or suppression already installed' test "$(sql "select to_regprocedure('public.recover_expired_agent_run_v1(uuid,uuid,integer,text,timestamptz,timestamptz)') is not null and to_regprocedure('public.record_agent_outreach_suppression_v1(uuid,uuid,uuid,uuid,text,timestamptz)') is null")" = t
    up_help=$(supabase migration up --help)
    [[ "$up_help" == *--local* && "$up_help" == *--include-all* ]] || fail 'Pinned CLI local flags missing'
    supabase migration new --help >/dev/null
    mkdir -p "$artifact/migrations"
    {
      echo 'status=REVIEW_ONLY_NOT_APPROVED'
      echo "source_commit=$(git rev-parse HEAD)"
      echo 'cli_version=2.113.0'
      echo 'scope=disposable A/B/D/C on tracked recovery 251-255; C retention approval still required'
      printf 'sequence\tcli_generated_name\tsource_path\tgit_blob\tsha256\n'
      original_a=$(sed -n 's/^cli_generated_name=//p' sof114-migration-review/manifest.txt)
      [[ "$original_a" =~ ^[0-9]{14}_sof114_runtime_settings_review\.sql$ ]] || fail 'Missing A CLI provenance'
      printf '256\t%s\t%s\t%s\t%s\n' "$original_a" "${sources[0]}" "$(git hash-object "${sources[0]}")" "$(sha256sum "${sources[0]}" | cut -d' ' -f1)"
    } > "$artifact/manifest.tsv"
    stage=abd-baseline
    check 'Missing pre-A baseline' test -s "$abd_artifact/baseline-suppression.sha"
    verify_c_absent
    stage=abd-generate
    generate_candidate 1
    generate_candidate 2
    verify_files 3
    check 'Unexpected A/B/D missing migration set' test "$(comm -23 <(versions) <(ledger))" = "$(seq 257 258)"
    check 'Unexpected ledger-only migration' test -z "$(comm -13 <(versions) <(ledger))"
    stage=abd-incremental
    supabase migration up --local --include-all
    verify_ledger
    verify_c_absent
    verify_catalog -v abd_only=1 > "$abd_artifact/incremental-catalog.sha"
    verify_recovery_unchanged
    abd_smokes
    verify_c_absent
    stage=abd-clean-replay
    supabase db reset --local --no-seed
    verify_ledger
    verify_files 3
    verify_c_absent
    verify_catalog -v abd_only=1 > "$abd_artifact/clean-catalog.sha"
    verify_recovery_unchanged
    cp sof109-recovery-only-review/final-catalog.sha "$abd_artifact/unchanged-recovery.sha"
    cmp "$abd_artifact/incremental-catalog.sha" "$abd_artifact/clean-catalog.sha"
    [[ "$(cat "$abd_artifact/clean-catalog.sha")" =~ ^[0-9a-f]{32}$ ]] || fail 'Missing A/B/D catalog fingerprint'
    stage=abd-post-reset-smokes
    psql -X -v ON_ERROR_STOP=1 "$db" -1 -f plans/sof-114/runtime-settings-fixture.sql
    account_a=$(sql "select account_id from public.profiles where user_id='00000000-0000-4000-8000-000000001141'")
    account_b=$(sql "select account_id from public.profiles where user_id='00000000-0000-4000-8000-000000001142'")
    check 'Missing separate A/B/D fixture accounts' test -n "$account_a"
    check 'Missing second A/B/D fixture account' test -n "$account_b"
    check 'A/B/D fixture accounts must differ' test "$account_a" != "$account_b"
    psql -X -v ON_ERROR_STOP=1 "$db" -v account_a="$account_a" -v account_b="$account_b" -v admin_a=00000000-0000-4000-8000-000000001141 -v low_role_a=00000000-0000-4000-8000-000000001143 -f plans/sof-114/runtime-settings-smoke.sql
    psql -X -v ON_ERROR_STOP=1 "$db" -v account_a="$account_a" -v account_b="$account_b" -v admin_a=00000000-0000-4000-8000-000000001144 -v low_role_a=00000000-0000-4000-8000-000000001145 -f plans/sof-114/runtime-settings-smoke.sql
    abd_smokes
    verify_c_absent
    verify_ledger
    verify_files 3
    cp supabase/migrations/25[6-8]_*.sql "$abd_artifact/migrations/"
    sed 's/^scope=.*/scope=disposable A\/B\/D only on tracked recovery 251-255; C excluded; not a deployable app/' "$artifact/manifest.tsv" > "$abd_artifact/manifest.tsv"
    printf 'incremental_upgrade=PASS\nclean_replay=PASS\ncatalog_parity=PASS\npost_reset_smokes=PASS\nlegacy_suppression_unchanged=PASS\nC_absent=PASS\ntracked_recovery_unchanged=PASS\n' > "$abd_artifact/result.txt"
    echo 'Independent A/B/D incremental upgrade, clean replay and no-C regression: PASS'
    ;;
  upgrade)
    stage=abd-to-full
    verify_files 3
    verify_ledger
    verify_c_absent
    check 'Missing independent A/B/D evidence' test -s "$abd_artifact/result.txt"
    cmp "$abd_artifact/incremental-catalog.sha" "$abd_artifact/clean-catalog.sha"
    generate_candidate 3
    verify_files
    check 'Unexpected missing migration set' test "$(comm -23 <(versions) <(ledger))" = "259"
    check 'Unexpected ledger-only migration' test -z "$(comm -13 <(versions) <(ledger))"
    stage=incremental
    supabase migration up --local --include-all
    verify_ledger
    verify_catalog > "$artifact/incremental-catalog.sha"
    cp supabase/migrations/25[6-9]_*.sql "$artifact/migrations/"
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
  verify-artifact|verify-abd-artifact)
    stage=downloaded-artifact
    count=4
    markers='incremental_upgrade=PASS\nclean_replay=PASS\ncatalog_parity=PASS\npost_reset_smokes=PASS\n'
    if [[ "$1" = verify-abd-artifact ]]; then
      artifact="$abd_artifact"
      count=3
      markers+='legacy_suppression_unchanged=PASS\nC_absent=PASS\ntracked_recovery_unchanged=PASS\n'
    fi
    downloaded="${2:?downloaded artifact path required}"
    check 'Missing downloaded manifest' test -f "$downloaded/manifest.tsv"
    # Verify the archive received back from Actions, rather than just the
    # generated working directory or the server-reported archive digest.
    diff -r "$artifact" "$downloaded"
    check 'Artifact source mismatch' grep -Fx "source_commit=$(git rev-parse HEAD)" "$downloaded/manifest.tsv"
    check 'Artifact scope mismatch' grep -Fx 'status=REVIEW_ONLY_NOT_APPROVED' "$downloaded/manifest.tsv"
    check 'Artifact CLI mismatch' grep -Fx 'cli_version=2.113.0' "$downloaded/manifest.tsv"
    check 'Manifest line count mismatch' test "$(wc -l < "$downloaded/manifest.tsv")" -eq "$((5+count))"
    mapfile -t rows < <(tail -n +6 "$downloaded/manifest.tsv")
    check 'Manifest candidate count mismatch' test "${#rows[@]}" -eq "$count"
    check 'Unexpected downloaded SQL file count' test "$(find "$downloaded/migrations" -maxdepth 1 -type f -name '*.sql' | wc -l)" -eq "$count"
    for ((i=0; i<count; i++)); do
      tab="$(printf '\011')"
      IFS="$tab" read -r version original source blob digest extra <<< "${rows[i]}"
      check 'Manifest sequence mismatch' test "$version" = "$((256+i))"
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
    if [[ "$count" = 3 ]]; then
      cmp sof109-recovery-only-review/final-catalog.sha "$downloaded/unchanged-recovery.sha"
      check 'A/B/D artifact scope mismatch' grep -Fx 'scope=disposable A/B/D only on tracked recovery 251-255; C excluded; not a deployable app' "$downloaded/manifest.tsv"
    fi
    check 'Missing completed verification markers' test "$(cat "$downloaded/result.txt")" = "$(printf '%b' "$markers")"
    echo "Downloaded $artifact: exact source, manifest, file hashes and result parity PASS"
    ;;
  *) fail 'Usage: integrated-migration-rehearsal.sh capture-abd-baseline|upgrade-abd|upgrade|replay|verify-abd-artifact|verify-artifact <downloaded directory>' ;;
esac
