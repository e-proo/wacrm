#!/usr/bin/env bash
# SOF-114A migration promotion rehearsal ONLY. Never run against hosted databases.
set -Eeuo pipefail
stage=preflight
trap 'printf "SOF-114A rehearsal failed: stage=%s line=%s exit=%s\n" "$stage" "$LINENO" "$?" >&2' ERR
fail() { printf 'SOF-114A %s: %s\n' "$stage" "$1" >&2; exit 1; }
check() { local message=$1; shift; "$@" || fail "$message"; }
check 'Requires disposable GitHub Actions runner' test "${GITHUB_ACTIONS:-}" = true
version=$(supabase --version)
printf 'SOF-114A CLI version: %s\n' "$version"
check 'Unexpected pinned CLI version' test "$version" = 2.113.0
check 'Linked project reference present; refusing to run' test ! -e supabase/.temp/project-ref
check 'Migration checkout must be clean' test -z "$(git status --porcelain --untracked-files=all -- supabase/migrations)"
db='postgresql://postgres:postgres@127.0.0.1:54322/postgres'
candidate=plans/sof-114/runtime-settings-candidate.sql
name=sof114_runtime_settings_review
# The repo mixes three-digit migration versions and a timestamped file.
# Preserve the generated name as provenance, but rehearse the next free
# sequential slot ONLY in this disposable checkout. Not a release allocation.
proposed="supabase/migrations/251_${name}.sql"
check "Proposed migration path already exists" test ! -e "$proposed"
if compgen -G 'supabase/migrations/251_*' >/dev/null; then
  echo 'Proposed version 251 already occupied; re-review sequence.' >&2
  exit 1
fi
stage=ledger-preflight
last_file=$(find supabase/migrations -maxdepth 1 -name '*.sql' -printf '%f\n' | LC_ALL=C sort | tail -1)
printf 'SOF-114A last migration file: %s\n' "$last_file"
check 'Expected migration 250 at end of checkout' test "$last_file" = 250_sof109_inbox_filtered_directory_reuse.sql
sql() { psql -X -qAt -v ON_ERROR_STOP=1 "$db" -c "$1"; }
check 'Migration 250 absent or duplicated in local ledger' test "$(sql "select count(*) from supabase_migrations.schema_migrations where version='250'")" = 1
check 'Candidate RPC already exists before migration' test "$(sql "select to_regprocedure('public.update_account_runtime_settings_v1(uuid,uuid,jsonb,boolean)') is null")" = t
# Compare the complete local ledger against filenames, not MAX(version):
# the historical timestamp migration is mixed with short numeric versions.
expected_versions=$(find supabase/migrations -maxdepth 1 -name '*.sql' -printf '%f\n' | cut -d_ -f1 | LC_ALL=C sort)
actual_versions=$(sql "select version from supabase_migrations.schema_migrations order by version collate \"C\"")
check 'Local replay ledger differs from checkout migration versions' test "$expected_versions" = "$actual_versions"
printf 'SOF-114A baseline ledger matches checkout\n'
# Generate with the same pinned CLI used for clean replay. No remote flags.
stage=cli-capability
supabase migration new --help >/dev/null
# Capture help before searching: grep -q can close the pipe early under pipefail.
up_help=$(supabase migration up --help)
[[ "$up_help" == *--local* ]] || fail 'Pinned CLI does not advertise local migration up'
[[ "$up_help" == *--include-all* ]] || fail 'Pinned CLI does not advertise include-all'
stage=generate
supabase migration new "$name"
mapfile -t generated < <(find supabase/migrations -maxdepth 1 -name "*_${name}.sql" -print)
check "Expected exactly one generated file" test "${#generated[@]}" = 1
original="${generated[0]}"
[[ "$(basename "$original")" =~ ^[0-9]{14}_sof114_runtime_settings_review\.sql$ ]] || fail 'Unexpected CLI generated filename'
cp "$candidate" "$original"
mv "$original" "$proposed"
cmp "$candidate" "$proposed"
# Check only the proposed file was added; never modify a historical migration.
check 'Expected exactly one added migration file' test "$(git status --porcelain --untracked-files=all -- supabase/migrations)" = "?? $proposed"
verify() {
  check 'Migration 251 absent or duplicated in ledger' test "$(sql "select count(*) from supabase_migrations.schema_migrations where version='251'")" = 1
  local after_versions
  after_versions=$(sql "select version from supabase_migrations.schema_migrations order by version collate \"C\"")
  check 'Post-migration ledger differs from expected baseline plus 251' test "$after_versions" = "$(printf '%s\n251\n' "$expected_versions" | LC_ALL=C sort)"
  check "Candidate RPC ACL mismatch" test "$(sql "select has_function_privilege('service_role','public.update_account_runtime_settings_v1(uuid,uuid,jsonb,boolean)','EXECUTE') and not has_function_privilege('authenticated','public.update_account_runtime_settings_v1(uuid,uuid,jsonb,boolean)','EXECUTE') and not has_function_privilege('anon','public.update_account_runtime_settings_v1(uuid,uuid,jsonb,boolean)','EXECUTE')")" = t
  check "Runtime table ACL or RLS mismatch" test "$(sql "select has_table_privilege('authenticated','public.ai_runtime_policies','SELECT') and not has_table_privilege('authenticated','public.ai_runtime_policies','INSERT') and not has_table_privilege('authenticated','public.ai_runtime_policies','UPDATE') and not has_table_privilege('authenticated','public.ai_runtime_policies','DELETE') and not has_any_column_privilege('authenticated','public.ai_runtime_policies','INSERT') and not has_any_column_privilege('authenticated','public.ai_runtime_policies','UPDATE') and (select relrowsecurity from pg_class where oid='public.ai_runtime_policies'::regclass)")" = t
}
# Upgrade path from a clean 250 ledger, then a fresh replay of the same file.
# These commands target the CI runner only; no link, push or hosted credentials.
stage=incremental-upgrade
# Local ledger was proven identical to checkout before adding exactly one file.
# Include-all is limited to that sole missing version; no remote or repair path.
supabase migration up --local --include-all
verify
echo 'SOF-114A review migration incremental upgrade: PASS'
stage=clean-replay
supabase db reset --local --no-seed
verify
echo 'SOF-114A review migration clean replay: PASS'
stage=artifact
mkdir -p sof114-migration-review
cp "$proposed" sof114-migration-review/
{
  printf 'status=REVIEW_ONLY_NOT_APPROVED\n'
  printf 'source_commit=%s\n' "$(git rev-parse HEAD)"
  printf 'cli_generated_name=%s\n' "$(basename "$original")"
  printf 'disposable_sequence_name=%s\n' "$(basename "$proposed")"
  printf 'cli_version=2.113.0\n'
  sha256sum "$candidate" "$proposed"
  printf 'incremental_upgrade=PASS\nclean_replay=PASS\n'
} > sof114-migration-review/manifest.txt
# Leave the temporary file in this runner until all role/race tests finish.
# The repository remains unchanged; no release migration is committed.
