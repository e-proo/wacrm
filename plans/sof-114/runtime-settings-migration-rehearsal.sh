#!/usr/bin/env bash
# SOF-114A migration promotion rehearsal ONLY. Never run against hosted databases.
set -euo pipefail
test "${GITHUB_ACTIONS:-}" = true
test "$(supabase --version)" = 2.113.0
test ! -e supabase/.temp/project-ref
test -z "$(git status --porcelain -- supabase/migrations)"
db='postgresql://postgres:postgres@127.0.0.1:54322/postgres'
candidate=plans/sof-114/runtime-settings-candidate.sql
name=sof114_runtime_settings_review
# The repo mixes three-digit migration versions and a timestamped file.
# Preserve the generated name as provenance, but rehearse the next free
# sequential slot ONLY in this disposable checkout. Not a release allocation.
proposed="supabase/migrations/251_${name}.sql"
test ! -e "$proposed"
if compgen -G 'supabase/migrations/251_*' >/dev/null; then
  echo 'Proposed version 251 already occupied; re-review sequence.' >&2
  exit 1
fi
test "$(find supabase/migrations -maxdepth 1 -name '*.sql' -printf '%f\n' | LC_ALL=C sort | tail -1)" = 250_sof109_inbox_filtered_directory_reuse.sql
sql() { psql -X -qAt -v ON_ERROR_STOP=1 "$db" -c "$1"; }
test "$(sql "select count(*) from supabase_migrations.schema_migrations where version='250'")" = 1
test "$(sql "select to_regprocedure('public.update_account_runtime_settings_v1(uuid,uuid,jsonb,boolean)') is null")" = t
# Generate with the same pinned CLI used for clean replay. No remote flags.
supabase migration new --help >/dev/null
supabase migration up --help | grep -q -- '--local'
supabase migration new "$name"
mapfile -t generated < <(find supabase/migrations -maxdepth 1 -name "*_${name}.sql" -print)
test "${#generated[@]}" = 1
original="${generated[0]}"
[[ "$(basename "$original")" =~ ^[0-9]{14}_sof114_runtime_settings_review\.sql$ ]]
cp "$candidate" "$original"
mv "$original" "$proposed"
cmp "$candidate" "$proposed"
# Check only the proposed file was added; never modify a historical migration.
test "$(git status --porcelain -- supabase/migrations)" = "?? $proposed"
verify() {
  test "$(sql "select count(*) from supabase_migrations.schema_migrations where version='251'")" = 1
  test "$(sql "select has_function_privilege('service_role','public.update_account_runtime_settings_v1(uuid,uuid,jsonb,boolean)','EXECUTE') and not has_function_privilege('authenticated','public.update_account_runtime_settings_v1(uuid,uuid,jsonb,boolean)','EXECUTE') and not has_function_privilege('anon','public.update_account_runtime_settings_v1(uuid,uuid,jsonb,boolean)','EXECUTE')")" = t
  test "$(sql "select has_table_privilege('authenticated','public.ai_runtime_policies','SELECT') and not has_table_privilege('authenticated','public.ai_runtime_policies','INSERT') and not has_table_privilege('authenticated','public.ai_runtime_policies','UPDATE') and not has_table_privilege('authenticated','public.ai_runtime_policies','DELETE') and not has_any_column_privilege('authenticated','public.ai_runtime_policies','INSERT') and not has_any_column_privilege('authenticated','public.ai_runtime_policies','UPDATE') and (select relrowsecurity from pg_class where oid='public.ai_runtime_policies'::regclass)")" = t
}
# Upgrade path from a clean 250 ledger, then a fresh replay of the same file.
# These commands target the CI runner only; no link, push or hosted credentials.
supabase migration up --local
verify
echo 'SOF-114A review migration incremental upgrade: PASS'
supabase db reset --local --no-seed
verify
echo 'SOF-114A review migration clean replay: PASS'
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
