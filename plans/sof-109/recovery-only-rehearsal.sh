#!/usr/bin/env bash
# Tracked recovery prefix verification on disposable CI. Never target hosted DB.
set -Eeuo pipefail
stage=preflight
trap 'printf "Recovery-only rehearsal failed: stage=%s line=%s exit=%s\n" "$stage" "$LINENO" "$?" >&2' ERR
test "${GITHUB_ACTIONS:-}" = true
test -n "${RUNNER_TEMP:-}" && test -d "$RUNNER_TEMP"
test "$(supabase --version)" = 2.113.0
test ! -e supabase/.temp/project-ref
test ! -e supabase/.temp/linked-project.json
test -z "$(git status --porcelain --untracked-files=all -- supabase/migrations)"
db='postgresql://postgres:postgres@127.0.0.1:54322/postgres'
sql() { psql -X -qAt -v ON_ERROR_STOP=1 "$db" -c "$1"; }
versions() { find supabase/migrations -maxdepth 1 -name '*.sql' -printf '%f\n' | cut -d_ -f1 | LC_ALL=C sort; }
ledger() { sql 'select version from supabase_migrations.schema_migrations order by version collate "C"'; }
test "$(versions)" = "$(ledger)"
test "$(sql "select count(*) from supabase_migrations.schema_migrations where version='250'")" = 1
up_help=$(supabase migration up --help)
[[ "$up_help" == *--local* && "$up_help" == *--include-all* ]]
supabase migration new --help >/dev/null
artifact=sof109-recovery-only-review
mkdir -p "$artifact/migrations"
sources=(
  inbound-recovery-claim-candidate.sql
  atomic-recovery-candidate.sql
  inbound-execution-fencing-candidate.sql
  inbound-task-budget-fencing-candidate.sql
  outbound-run-fencing-candidate.sql
)
names=(sof109_inbound_recovery_claim_review sof109_atomic_recovery_review sof109_inbound_execution_fencing_review sof109_task_budget_fencing_review sof109_outbound_run_fencing_review)
tracked_files=()
quarantine=$(mktemp -d "$RUNNER_TEMP/sof109-promotion.XXXXXXXX")
printf 'status=REVIEW_ONLY_NOT_APPROVED\nsource_commit=%s\ncli_version=2.113.0\nscope=250_plus_D1_D2_D3_D4D6_D5_without_ABDC\n' "$(git rev-parse HEAD)" > "$artifact/manifest.tsv"
printf 'sequence\tcli_generated_name\tsource_path\tgit_blob\tsha256\n' >> "$artifact/manifest.tsv"
stage=verify-tracked-prefix
# Slots 251–255 are now allocated tracked repo migrations, not hosted IDs.
# Reuse exact CLI-generated provenance from the independently green rehearsal.
tab=$(printf '\011')
mapfile -t provenance < plans/sof-109/recovery-promotion-provenance.tsv
test "${#provenance[@]}" = 5
for i in "${!sources[@]}"; do
  source="plans/sof-109/${sources[i]}"
  name="${names[i]}"
  version=$((251+i))
  target="supabase/migrations/${version}_${name}.sql"
  IFS="$tab" read -r sequence original path blob extra <<< "${provenance[i]}"
  test "$sequence" = "$version"
  test "$path" = "$source"
  test "$blob" = "$(git hash-object "$source")"
  test -z "$extra"
  [[ "$original" =~ ^[0-9]{14}_${name}\.sql$ ]]
  test "$(git ls-files -- "$target")" = "$target"
  cmp "$source" "$target"
  tracked_files+=("$target")
  cp "$target" "$artifact/migrations/"
  printf '%s\t%s\t%s\t%s\t%s\n' "$version" "$original" "$source" "$blob" "$(sha256sum "$source" | cut -d' ' -f1)" >> "$artifact/manifest.tsv"
done
verify_catalog() { psql -X -qAt -v ON_ERROR_STOP=1 "$db" -f plans/sof-109/recovery-only-catalog.sql; }
verify_catalog > "$artifact/initial-catalog.sha"
test -s "$artifact/initial-catalog.sha"
stage=quarantine-tracked-prefix
# Move only the exact five verified files on this disposable runner.
restore_files() {
  for file in "${tracked_files[@]}"; do
    if [[ -f "$quarantine/$(basename "$file")" ]]; then
      test ! -e "$file"
      mv -- "$quarantine/$(basename "$file")" "$file"
    fi
  done
}
trap restore_files EXIT
for file in "${tracked_files[@]}"; do mv -- "$file" "$quarantine/"; done
supabase db reset --local --no-seed
test "$(versions)" = "$(ledger)"
baseline_claim=$(sql "select md5(pg_get_functiondef('public.claim_agent_run(uuid,text,integer)'::regprocedure))")
baseline_acl=$(sql "select md5(jsonb_agg(jsonb_build_array(c.relname,c.relacl::text,c.relrowsecurity) order by c.relname)::text) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relname in ('ai_runtime_policies','ai_agent_tasks','ai_agent_runs','ai_agent_task_targets','ai_outreach_contact_controls')")
baseline_absence() { sql "select to_regprocedure('public.update_account_runtime_settings_v1(uuid,uuid,jsonb,boolean)') is null and to_regclass('wacrm_internal.outreach_suppression_receipts') is null and to_regprocedure('public.recover_expired_agent_run_v1(uuid,uuid,integer,text,timestamptz,timestamptz)') is null"; }
test "$(baseline_absence)" = t
restore_files
trap - EXIT
rmdir "$quarantine"
test -z "$(git status --porcelain --untracked-files=all -- supabase/migrations)"
test "$(comm -23 <(versions) <(ledger))" = "$(seq 251 255)"
test -z "$(comm -13 <(versions) <(ledger))"
stage=upgrade
supabase migration up --local --include-all
test "$(versions)" = "$(ledger)"
verify_catalog > "$artifact/incremental-catalog.sha"
test -s "$artifact/incremental-catalog.sha"
current_acl() { sql "select md5(jsonb_agg(jsonb_build_array(c.relname,c.relacl::text,c.relrowsecurity) order by c.relname)::text) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relname in ('ai_runtime_policies','ai_agent_tasks','ai_agent_runs','ai_agent_task_targets','ai_outreach_contact_controls')"; }
test "$(current_acl)" = "$baseline_acl"
run_smokes() {
  psql -X -v ON_ERROR_STOP=1 "$db" -1 -f plans/sof-114/runtime-settings-fixture.sql
  for smoke in plans/sof-109/inbound-recovery-claim-smoke.sql supabase/ci/agent-task-crash-recovery-smoke.sql plans/sof-109/atomic-recovery-smoke.sql; do
    psql -X -v ON_ERROR_STOP=1 "$db" -f "$smoke"
  done
}
stage=incremental-smokes
run_smokes
stage=clean-replay
supabase db reset --local --no-seed
test "$(versions)" = "$(ledger)"
verify_catalog > "$artifact/clean-catalog.sha"
cmp "$artifact/incremental-catalog.sha" "$artifact/clean-catalog.sha"
cmp "$artifact/initial-catalog.sha" "$artifact/clean-catalog.sha"
test "$(current_acl)" = "$baseline_acl"
run_smokes
stage=restore-clean-tracked-prefix
test -z "$(git status --porcelain --untracked-files=all -- supabase/migrations)"
supabase db reset --local --no-seed
test "$(versions)" = "$(ledger)"
verify_catalog > "$artifact/final-catalog.sha"
cmp "$artifact/clean-catalog.sha" "$artifact/final-catalog.sha"
test "$(sql "select md5(pg_get_functiondef('public.claim_agent_run(uuid,text,integer)'::regprocedure))")" != "$baseline_claim"
test "$(current_acl)" = "$baseline_acl"
test "$(sql "select count(*) from auth.users where id in ('00000000-0000-4000-8000-000000001141','00000000-0000-4000-8000-000000001142')")" = 0
test ! -e supabase/.temp/project-ref
test ! -e supabase/.temp/linked-project.json
printf 'incremental_upgrade=PASS\nclean_replay=PASS\nrecovery_smokes=PASS\ncatalog_parity=PASS\nlegacy_acl_preserved=PASS\nclean_tracked_prefix_restored=PASS\n' > "$artifact/result.txt"
echo 'Tracked D1–D5 recovery incremental/clean replay and clean prefix restoration: PASS'
